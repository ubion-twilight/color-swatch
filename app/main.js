/**
 * Color Swatch - Electron 메인 프로세스
 *
 * 구성
 *  1) 메인 위젯 창 생성 / 위치·크기·고정 상태 저장
 *  2) 화면 스포이드 (Windows 전용, koffi 로 Win32 API 직접 호출)
 *     - 커서 아래 11x11 픽셀을 읽어 확대경 창(preview.html)에 전달
 *     - 저수준 마우스 훅으로 클릭을 소비해 아래 창으로 전달되지 않게 함
 */
const { app, BrowserWindow, ipcMain, screen, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

let win, config; // win: 메인 위젯 창, config: 저장되는 창 설정(window.json)
const configFile = () => path.join(app.getPath('userData'), 'window.json');

/* ---------------------------------------------------------------
 * 1) 메인 창 / 설정
 * ------------------------------------------------------------- */

// 저장된 설정을 읽어 기본값과 합침. 파일이 없거나 깨졌으면 기본값 사용
function loadConfig() {
  const base = { width: 380, height: 760, pinned: true };
  try { return { ...base, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) }; }
  catch (e) { return base; }
}

// 현재 창 위치/크기(최소화·최대화 전 기준)를 설정에 반영해 파일로 저장
function saveConfig() {
  if (win && !win.isDestroyed()) Object.assign(config, win.getNormalBounds());
  try { fs.writeFileSync(configFile(), JSON.stringify(config)); } catch (e) {}
}

// 렌더러에 넘겨 주는 상태 (항상 위 고정 여부)
const getState = () => ({ pinned: config.pinned });

function createWindow() {
  config = loadConfig();

  // 저장된 위치가 현재 연결된 모니터 안에 없으면(모니터 구성 변경 등) 위치를 버려 기본 위치로 띄움
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    config.x >= a.x - 100 && config.x < a.x + a.width - 100 &&
    config.y >= a.y && config.y < a.y + a.height - 50);
  if (!onScreen) { delete config.x; delete config.y; }
  // 창 높이가 주 모니터 작업 영역보다 커지지 않게 제한
  config.height = Math.min(config.height, screen.getPrimaryDisplay().workArea.height);

  win = new BrowserWindow({
    x: config.x, y: config.y, width: config.width, height: config.height,
    minWidth: 330, minHeight: 400,
    icon: path.join(__dirname, 'icons', 'color-swatch.ico'),
    frame: false, backgroundColor: '#16171b', alwaysOnTop: config.pinned,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  // 외부 페이지로 이동하는 것을 막음 (현재 로드된 페이지만 허용)
  win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault(); });
  // 창을 옮기거나 크기를 바꾸거나 닫을 때 설정 저장
  win.on('moved', saveConfig);
  win.on('resized', saveConfig);
  win.on('close', saveConfig);
  // 메인 창이 닫히면 숨겨 둔 확대경 창도 정리하고 앱 종료
  // (숨은 창이 남으면 프로세스가 살아 있어 단일 인스턴스 잠금 때문에 재실행이 안 됨)
  win.on('closed', () => { if (pool && pool.preview && !pool.preview.isDestroyed()) pool.preview.destroy(); app.quit(); });
  win.loadFile('index.html');
}

// 렌더러 -> 메인 IPC
ipcMain.handle('state', () => getState());          // 현재 상태 조회
ipcMain.handle('pin', () => {                       // 항상 위 고정 토글
  config.pinned = !config.pinned;
  win.setAlwaysOnTop(config.pinned);
  saveConfig();
  return getState();
});
ipcMain.on('minimize', () => win.minimize());       // 최소화
ipcMain.on('close', () => win.close());             // 닫기

/* ---------------------------------------------------------------
 * 2) 화면 스포이드: koffi로 Win32 API를 앱 안에서 직접 호출 (PowerShell 없음)
 * ------------------------------------------------------------- */

// 디버그 로그 (app 폴더의 picker-debug.log). 기록 실패는 무시
const LOGF = path.join(__dirname, 'picker-debug.log');
const dlog = m => { try { fs.appendFileSync(LOGF, new Date().toISOString() + ' ' + m + '\n'); } catch (e) {} };
process.on('uncaughtException', e => dlog('uncaught: ' + (e && e.stack || e)));

const HEADER_H = 40;  // 앱 상단 헤더(고정/최소화/닫기) 높이. 이 영역에 커서가 올라가면 스포이드 취소
const N = 11, HALF = 5; // 확대경이 읽는 영역: 커서 중심 11x11 픽셀 (중심에서 좌우상하 5픽셀)
let picking = null;   // 진행 중인 스포이드 세션 (없으면 null)
let api = null;       // 초기화된 Win32 함수/버퍼 모음

// Win32 API 바인딩과 캡처용 비트맵/버퍼를 한 번만 준비. 실패하면 null 반환
function initNative() {
  if (api) return api;
  try {
    const koffi = require('koffi');
    const u32 = koffi.load('user32.dll'), g32 = koffi.load('gdi32.dll');
    // 구조체 정의: 커서 좌표, 비트맵 헤더(GetDIBits 용)
    koffi.struct('POINT', { x: 'int32', y: 'int32' });
    koffi.struct('BMIH', { biSize: 'uint32', biWidth: 'int32', biHeight: 'int32', biPlanes: 'uint16', biBitCount: 'uint16',
      biCompression: 'uint32', biSizeImage: 'uint32', biXPelsPerMeter: 'int32', biYPelsPerMeter: 'int32', biClrUsed: 'uint32', biClrImportant: 'uint32' });
    const a = {
      GetCursorPos: u32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)'),          // 커서의 물리 픽셀 좌표
      GetAsyncKeyState: u32.func('int16 __stdcall GetAsyncKeyState(int vk)'),         // 키/마우스 버튼 상태
      GetDC: u32.func('void *__stdcall GetDC(void *h)'),                              // 화면 DC 획득
      ReleaseDC: u32.func('int __stdcall ReleaseDC(void *h, void *dc)'),
      CreateCompatibleDC: g32.func('void *__stdcall CreateCompatibleDC(void *dc)'),
      CreateCompatibleBitmap: g32.func('void *__stdcall CreateCompatibleBitmap(void *dc, int w, int h)'),
      SelectObject: g32.func('void *__stdcall SelectObject(void *dc, void *o)'),
      BitBlt: g32.func('bool __stdcall BitBlt(void *d, int x, int y, int w, int h, void *s, int sx, int sy, uint32 rop)'), // 화면 -> 메모리 비트맵 복사
      GetPixel: g32.func('uint32 __stdcall GetPixel(void *dc, int x, int y)'),        // 한 픽셀 읽기 (BitBlt 실패 시 대체)
      GetDIBits: g32.func('int __stdcall GetDIBits(void *dc, void *bmp, uint32 s, uint32 n, void *bits, _Inout_ BMIH *bi, uint32 u)') // 비트맵 -> 바이트 버퍼
    };
    // 저수준 마우스 훅용 선언 (클릭 소비에 사용)
    a.koffi = koffi;
    a.HookProc = koffi.proto('intptr_t __stdcall HookProc(int nCode, uintptr_t wParam, intptr_t lParam)');
    a.SetHook = u32.func('void *__stdcall SetWindowsHookExW(int id, HookProc *fn, void *hmod, uint32 tid)');
    a.CallNext = u32.func('intptr_t __stdcall CallNextHookEx(void *h, int n, uintptr_t w, intptr_t l)');
    a.Unhook = u32.func('bool __stdcall UnhookWindowsHookEx(void *h)');
    // 11x11 캡처용 메모리 DC/비트맵을 한 번 만들어 계속 재사용
    const sdc = a.GetDC(null);
    a.mdc = a.CreateCompatibleDC(sdc);
    a.hbm = a.CreateCompatibleBitmap(sdc, N, N);
    a.old = a.SelectObject(a.mdc, a.hbm);
    a.ReleaseDC(null, sdc);
    a.buf = Buffer.alloc(N * N * 4); // BGRA 픽셀 버퍼
    // biHeight 가 음수면 위에서 아래 순서(top-down)로 읽힘, 32비트 무압축
    a.bi = { biSize: 40, biWidth: N, biHeight: -N, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0,
      biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
    api = a;
    dlog('koffi OK (BitBlt)');
    return api;
  } catch (e) {
    dlog('koffi FAIL: ' + (e && e.stack || e));
    dialog.showErrorBox('스포이드 오류', 'koffi 로드 실패: ' + (e && e.message));
    return null;
  }
}
// 0~255 값을 두 자리 대문자 16진수로
const h2 = v => (v < 16 ? '0' : '') + v.toString(16).toUpperCase();

let pool = null; // 미리 만들어 둔 확대경 창 { preview, ready }
// 확대경 창은 미리 만들어 두고 재사용 (창 생성에 ~2초 걸려 끊기던 문제 방지)
function ensureWins() {
  if (pool && !pool.preview.isDestroyed()) return pool;
  const t0 = Date.now();
  const wp = { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false };
  // 불투명 창: 투명(레이어드) 창은 화면 읽기를 느리게 만들 수 있음
  const preview = new BrowserWindow({
    width: 140, height: 166, frame: false, transparent: false, hasShadow: false, resizable: false,
    focusable: false, skipTaskbar: true, show: false, backgroundColor: '#14151a', webPreferences: wp
  });
  preview.setIgnoreMouseEvents(true);               // 마우스 이벤트는 모두 통과
  preview.setAlwaysOnTop(true, 'screen-saver');     // 다른 창 위에 항상 표시
  const p = { preview, ready: false };
  preview.webContents.once('did-finish-load', () => { p.ready = true; dlog('preview loaded'); });
  preview.webContents.on('console-message', (e, l, m) => { if (!/Security Warning/.test(m)) dlog('preview console: ' + m); });
  preview.webContents.on('render-process-gone', (e, d) => dlog('preview gone: ' + d.reason));
  preview.loadFile('preview.html');
  pool = p;
  dlog('windows built in ' + (Date.now() - t0) + 'ms');
  return p;
}

/**
 * 스포이드 실행. 선택한 색을 '#RRGGBB' 로 resolve, 취소하면 null.
 * - 왼쪽 클릭: 선택 / 오른쪽 클릭, Esc, 앱 헤더 위로 이동: 취소
 * - 이미 실행 중이면 기존 Promise 를 그대로 반환
 */
function pickColor() {
  dlog('pickColor called, platform=' + process.platform + ', picking=' + !!picking);
  if (picking) return picking.promise;
  if (process.platform !== 'win32' || !initNative()) return Promise.resolve(null);
  let resolve; const promise = new Promise(r => { resolve = r; });
  const P = ensureWins(), ds = screen.getAllDisplays();
  // timer: 반복 타이머, last: 마지막으로 읽은 중심색, shown: 확대경에 마지막으로 보낸 격자
  // lastPos: 확대경 마지막 위치, cnt: 로그 출력 횟수, lastSend: 마지막 전송 시각, armed: 클릭 감지 준비 여부
  let timer, last = null, shown = null, lastPos = '', cnt = 0, lastSend = 0, armed = false;
  const dbs = ds.map(d => d.bounds); // 모니터 경계는 시작 때 한 번만 조회 (틱마다 조회하면 느려짐)
  const mine = () => picking && picking.promise === promise; // 이 세션이 아직 유효한지

  // 저수준 마우스 훅: 스포이드 중 클릭을 소비(return 1)해 아래 창으로 전달되지 않게 함
  // 0x201/0x202: 왼쪽 누름/뗌, 0x204/0x205: 오른쪽 누름/뗌
  const ms = { l: false, r: false }; // 훅이 받은 클릭 기록
  let hook = null, cb = null;
  try {
    cb = api.koffi.register((n, w, l) => {
      if (n >= 0) {
        if (w === 0x201) { ms.l = true; return 1; }
        if (w === 0x204) { ms.r = true; return 1; }
        if (w === 0x202 || w === 0x205) return 1;
      }
      return api.CallNext(null, n, w, l);
    }, api.koffi.pointer(api.HookProc));
    hook = api.SetHook(14, cb, null, 0); // 14 = WH_MOUSE_LL
    dlog('mouse hook ' + (hook ? 'OK' : 'FAIL'));
  } catch (e) { dlog('hook error: ' + (e && e.stack || e)); hook = null; }

  // 훅 해제. 버튼을 뗄 때 이벤트까지 소비하도록 250ms 늦게 해제
  const release = () => {
    if (!cb) return; const h = hook, c = cb; hook = null; cb = null;
    setTimeout(() => { try { if (h) api.Unhook(h); } catch (e) {} try { api.koffi.unregister(c); } catch (e) {} }, 250);
  };

  // 스포이드 종료: 정리 후 결과(hex 또는 null)를 돌려줌
  const finish = (hex, why) => {
    dlog('finish ' + hex + ' (' + (why || '') + ')');
    if (!mine()) return;
    picking = null; clearTimeout(timer); release();
    if (!P.preview.isDestroyed()) P.preview.hide();
    if (win && !win.isDestroyed()) win.focus();
    resolve(hex || null);
  };
  // 'picker-done' IPC 에서 외부 종료할 때 쓰는 핸들
  picking = { promise, finish: h => finish(h, 'overlay'), getColor: () => last };
  // 오버레이 없이 키/마우스 상태를 직접 읽음 (오버레이가 화면 색을 바꾸는 문제 제거)

  // 한 번의 읽기 주기: 커서/키 확인 -> 화면 읽기 -> 확대경 갱신
  const tick = () => {
    if (!win || win.isDestroyed()) return finish(null, 'no-win');
    try {
      const t0 = process.hrtime.bigint();
      const pt = {}; api.GetCursorPos(pt); // 물리 픽셀 좌표
      const dip = screen.screenToDipPoint({ x: pt.x, y: pt.y }); // Electron 창 좌표계(DIP)로 변환
      const b = win.getBounds();
      // 커서가 앱 헤더 위에 있으면 취소
      if (dip.x >= b.x && dip.x < b.x + b.width && dip.y >= b.y && dip.y < b.y + HEADER_H) return finish(null, 'header');
      // 0x01=왼쪽, 0x02=오른쪽, 0x1B=Esc. 훅이 있으면 훅이 기록한 클릭을 사용
      const kE = api.GetAsyncKeyState(0x1B) < 0;
      const kL = hook ? ms.l : api.GetAsyncKeyState(0x01) < 0, kR = hook ? ms.r : api.GetAsyncKeyState(0x02) < 0;
      if (kR || kE) return finish(null, 'cancel');
      // 스포이드 버튼을 누른 클릭이 곧바로 선택으로 처리되지 않도록, 버튼이 한 번 떼어진 뒤부터 클릭 인정
      if (hook || !kL) armed = true;
      const clickNow = kL && armed;

      // 11x11 영역을 BitBlt 한 번 + GetDIBits 한 번으로 읽음 (0x00CC0020 = SRCCOPY)
      const sdc = api.GetDC(null);
      const okBlt = api.BitBlt(api.mdc, 0, 0, N, N, sdc, pt.x - HALF, pt.y - HALF, 0x00CC0020);
      api.SelectObject(api.mdc, api.old);   // GetDIBits 전에 비트맵을 DC 에서 분리해야 함
      api.GetDIBits(api.mdc, api.hbm, 0, N, api.buf, api.bi, 0);
      api.SelectObject(api.mdc, api.hbm);
      // BGRA 버퍼를 'RRGGBB' 문자열 121개를 이어 붙인 격자 문자열로 변환
      const u = api.buf; let grid = '';
      for (let k = 0; k < N * N; k++) { const o = k * 4; grid += h2(u[o + 2]) + h2(u[o + 1]) + h2(u[o]); }
      let src = 'blt';
      // BitBlt 가 실패했거나 검은색만 돌려주는 환경이면 GetPixel 로 대체.
      // 전부 검정이면 중앙 1픽셀만 GetPixel 로 확인 (검은 바탕화면에서 121번 호출하던 병목 제거)
      const cpx = (okBlt && /^0+$/.test(grid)) ? api.GetPixel(sdc, pt.x, pt.y) : 0;
      if (!okBlt || (cpx !== 0 && cpx !== 0xFFFFFFFF)) {
        grid = ''; src = 'getpixel';
        for (let j = -HALF; j <= HALF; j++) for (let i = -HALF; i <= HALF; i++) {
          const c = api.GetPixel(sdc, pt.x + i, pt.y + j);
          // GetPixel 은 0x00BBGGRR 형식. 실패(0xFFFFFFFF)는 검정 처리
          grid += c === 0xFFFFFFFF ? '000000' : h2(c & 255) + h2((c >>> 8) & 255) + h2((c >>> 16) & 255);
        }
      }
      api.ReleaseDC(null, sdc);
      // 처음 5틱만 소요 시간/좌표/색을 로그에 남김 (성능 진단용)
      if (cnt < 5) { cnt++; dlog('tick#' + cnt + ' ms=' + (Number(process.hrtime.bigint() - t0) / 1e6).toFixed(2) + ' pt=' + pt.x + ',' + pt.y + ' src=' + src + ' blt=' + okBlt + ' center=' + grid.substr((N * HALF + HALF) * 6, 6)); }
      last = '#' + grid.substr((N * HALF + HALF) * 6, 6); // 격자 중앙 픽셀이 커서 위치의 색
      if (clickNow) return finish(last, 'click');

      // 확대경 창 위치 갱신 + 색 데이터 전송
      if (P.ready && !P.preview.isDestroyed()) {
        // 커서가 있는 모니터의 경계를 찾아, 확대경이 화면 밖으로 나가면 커서 반대편으로 배치
        const db = dbs.find(r => dip.x >= r.x && dip.x < r.x + r.width && dip.y >= r.y && dip.y < r.y + r.height) || dbs[0];
        let px = Math.round(dip.x) + 24, py = Math.round(dip.y) + 24; // 기본: 커서 오른쪽 아래 24px
        if (px + 140 > db.x + db.width) px = Math.round(dip.x) - 24 - 140;
        if (py + 166 > db.y + db.height) py = Math.round(dip.y) - 24 - 166;
        const pos = px + ',' + py;
        // 창 이동은 최대 16ms 에 한 번만 (빠르게 움직일 때 호출이 쌓이는 것 방지)
        const mvT = Date.now(); if (pos !== lastPos && mvT - (tick.mv || 0) >= 16) { tick.mv = mvT; lastPos = pos; P.preview.setPosition(px, py); }
        // 격자가 바뀌었을 때만, 최대 16ms 간격으로 확대경에 전송
        const nowT = Date.now(); if (grid !== shown && nowT - lastSend > 16) { shown = grid; lastSend = nowT; if (!tick.s) { tick.s = 1; dlog('first send to preview, visible=' + P.preview.isVisible()); } P.preview.webContents.send('color', { hex: last, grid }); }
        if (!P.preview.isVisible()) P.preview.showInactive(); // 포커스를 뺏지 않고 표시
      }
    } catch (e) {
      dlog('tick error: ' + (e && e.stack || e));
      dialog.showErrorBox('스포이드 오류', String(e && e.stack || e).slice(0, 1500));
      finish(null, 'error');
    }
  };
  // 8ms 간격으로 tick 반복 (세션이 끝나면 중단)
  const loop = () => { if (!mine()) return; tick(); if (mine()) timer = setTimeout(loop, 8); };
  timer = setTimeout(loop, 0);
  return promise;
}

// 렌더러의 스포이드 버튼 -> 스포이드 실행
ipcMain.handle('pick-color', () => { dlog('ipc pick-color'); return pickColor(); });
// 외부(렌더러)에서 스포이드 종료를 알릴 때 (현재는 거의 사용되지 않음)
ipcMain.on('picker-done', (e, ok) => { dlog('picker-done ok=' + ok); if (picking) picking.finish(ok ? picking.getColor() : null); });

// 앱 시작 1.2초 뒤 Win32 초기화와 확대경 창 생성을 미리 해 두어 첫 스포이드 실행 지연을 없앰
app.whenReady().then(() => setTimeout(() => {
  if (process.platform !== 'win32') return;
  try { if (initNative()) ensureWins(); } catch (e) { dlog('prewarm fail: ' + (e && e.stack || e)); }
}, 1200));

/* ---------------------------------------------------------------
 * 앱 시작 / 단일 인스턴스
 * ------------------------------------------------------------- */
if (!app.requestSingleInstanceLock()) app.quit(); // 이미 실행 중이면 종료
else {
  // 두 번째 실행 시: 기존 창을 복원/포커스 (창이 없으면 새로 생성)
  app.on('second-instance', () => { if (win && !win.isDestroyed()) { win.restore(); win.focus(); } else createWindow(); });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
