const { app, BrowserWindow, ipcMain, screen, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

let win, config;
const configFile = () => path.join(app.getPath('userData'), 'window.json');

function loadConfig() {
  const base = { width: 380, height: 760, pinned: true };
  try { return { ...base, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) }; }
  catch (e) { return base; }
}
function saveConfig() {
  if (win && !win.isDestroyed()) Object.assign(config, win.getNormalBounds());
  try { fs.writeFileSync(configFile(), JSON.stringify(config)); } catch (e) {}
}

const getState = () => ({ pinned: config.pinned });

function createWindow() {
  config = loadConfig();
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    config.x >= a.x - 100 && config.x < a.x + a.width - 100 &&
    config.y >= a.y && config.y < a.y + a.height - 50);
  if (!onScreen) { delete config.x; delete config.y; }
  config.height = Math.min(config.height, screen.getPrimaryDisplay().workArea.height);

  win = new BrowserWindow({
    x: config.x, y: config.y, width: config.width, height: config.height,
    minWidth: 330, minHeight: 400,
    icon: path.join(__dirname, 'icons', 'color-swatch.ico'),
    frame: false, backgroundColor: '#16171b', alwaysOnTop: config.pinned,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault(); });
  win.on('moved', saveConfig);
  win.on('resized', saveConfig);
  win.on('close', saveConfig);
  win.loadFile('index.html');
}

ipcMain.handle('state', () => getState());
ipcMain.handle('pin', () => {
  config.pinned = !config.pinned;
  win.setAlwaysOnTop(config.pinned);
  saveConfig();
  return getState();
});
ipcMain.on('minimize', () => win.minimize());
ipcMain.on('close', () => win.close());

/* ---- 화면 스포이드: koffi로 Win32 API를 앱 안에서 직접 호출 (PowerShell 없음) ---- */
const LOGF = path.join(__dirname, 'picker-debug.log');
const dlog = m => { try { fs.appendFileSync(LOGF, new Date().toISOString() + ' ' + m + '\n'); } catch (e) {} };
process.on('uncaughtException', e => dlog('uncaught: ' + (e && e.stack || e)));
const HEADER_H = 40; // 앱 상단 헤더(고정/최소화/닫기) 높이
const N = 11, HALF = 5;
let picking = null, api = null;

function initNative() {
  if (api) return api;
  try {
    const koffi = require('koffi');
    const u32 = koffi.load('user32.dll'), g32 = koffi.load('gdi32.dll');
    koffi.struct('POINT', { x: 'int32', y: 'int32' });
    koffi.struct('BMIH', { biSize: 'uint32', biWidth: 'int32', biHeight: 'int32', biPlanes: 'uint16', biBitCount: 'uint16',
      biCompression: 'uint32', biSizeImage: 'uint32', biXPelsPerMeter: 'int32', biYPelsPerMeter: 'int32', biClrUsed: 'uint32', biClrImportant: 'uint32' });
    const a = {
      GetCursorPos: u32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)'),
      GetAsyncKeyState: u32.func('int16 __stdcall GetAsyncKeyState(int vk)'),
      GetDC: u32.func('void *__stdcall GetDC(void *h)'),
      ReleaseDC: u32.func('int __stdcall ReleaseDC(void *h, void *dc)'),
      CreateCompatibleDC: g32.func('void *__stdcall CreateCompatibleDC(void *dc)'),
      CreateCompatibleBitmap: g32.func('void *__stdcall CreateCompatibleBitmap(void *dc, int w, int h)'),
      SelectObject: g32.func('void *__stdcall SelectObject(void *dc, void *o)'),
      BitBlt: g32.func('bool __stdcall BitBlt(void *d, int x, int y, int w, int h, void *s, int sx, int sy, uint32 rop)'),
      GetPixel: g32.func('uint32 __stdcall GetPixel(void *dc, int x, int y)'),
      GetDIBits: g32.func('int __stdcall GetDIBits(void *dc, void *bmp, uint32 s, uint32 n, void *bits, _Inout_ BMIH *bi, uint32 u)')
    };
    const sdc = a.GetDC(null);
    a.mdc = a.CreateCompatibleDC(sdc);
    a.hbm = a.CreateCompatibleBitmap(sdc, N, N);
    a.old = a.SelectObject(a.mdc, a.hbm);
    a.ReleaseDC(null, sdc);
    a.buf = Buffer.alloc(N * N * 4);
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
const h2 = v => (v < 16 ? '0' : '') + v.toString(16).toUpperCase();

let pool = null;
// 오버레이/미리보기 창은 미리 만들어 두고 재사용 (창 생성에 ~2초 걸려 끊기던 문제 방지)
function ensureWins() {
  const ds = screen.getAllDisplays();
  if (pool && pool.overlays.length === ds.length && !pool.preview.isDestroyed() && pool.overlays.every(w => !w.isDestroyed())) return pool;
  if (pool) [...pool.overlays, pool.preview].forEach(w => { if (!w.isDestroyed()) w.destroy(); });
  const t0 = Date.now();
  const wp = { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false };
  const overlays = ds.map(d => {
    const ow = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
      skipTaskbar: true, show: false, backgroundColor: '#00000000', webPreferences: wp
    });
    ow.setAlwaysOnTop(true, 'screen-saver');
    ow.loadFile('picker.html');
    return ow;
  });
  const preview = new BrowserWindow({
    width: 140, height: 166, frame: false, transparent: true, hasShadow: false, resizable: false,
    focusable: false, skipTaskbar: true, show: false, backgroundColor: '#00000000', webPreferences: wp
  });
  preview.setIgnoreMouseEvents(true);
  preview.setContentProtection(true);
  preview.setAlwaysOnTop(true, 'screen-saver');
  const p = { overlays, preview, ready: false };
  preview.webContents.once('did-finish-load', () => { p.ready = true; dlog('preview loaded'); });
  preview.webContents.on('console-message', (e, l, m) => { if (!/Security Warning/.test(m)) dlog('preview console: ' + m); });
  preview.webContents.on('render-process-gone', (e, d) => dlog('preview gone: ' + d.reason));
  preview.loadFile('preview.html');
  pool = p;
  dlog('windows built in ' + (Date.now() - t0) + 'ms');
  return p;
}

function pickColor() {
  dlog('pickColor called, platform=' + process.platform + ', picking=' + !!picking);
  if (picking) return picking.promise;
  if (process.platform !== 'win32' || !initNative()) return Promise.resolve(null);
  let resolve; const promise = new Promise(r => { resolve = r; });
  const P = ensureWins(), ds = screen.getAllDisplays();
  let timer, last = null, shown = null, lastPos = '', cnt = 0, lastSend = 0, armed = false;
  const mine = () => picking && picking.promise === promise;
  const finish = (hex, why) => {
    dlog('finish ' + hex + ' (' + (why || '') + ')');
    if (!mine()) return;
    picking = null; clearTimeout(timer);
    P.overlays.forEach(w => { if (!w.isDestroyed()) w.hide(); });
    if (!P.preview.isDestroyed()) P.preview.hide();
    if (win && !win.isDestroyed()) win.focus();
    resolve(hex || null);
  };
  picking = { promise, finish: h => finish(h, 'overlay'), getColor: () => last };
  // 오버레이 없이 키/마우스 상태를 직접 읽음 (오버레이가 화면 색을 바꾸는 문제 제거)

  const tick = () => {
    if (!win || win.isDestroyed()) return finish(null, 'no-win');
    try {
      const t0 = process.hrtime.bigint();
      const pt = {}; api.GetCursorPos(pt); // 물리 픽셀 좌표
      const dip = screen.screenToDipPoint({ x: pt.x, y: pt.y });
      const b = win.getBounds();
      if (dip.x >= b.x && dip.x < b.x + b.width && dip.y >= b.y && dip.y < b.y + HEADER_H) return finish(null, 'header');
      const kL = api.GetAsyncKeyState(0x01) < 0, kR = api.GetAsyncKeyState(0x02) < 0, kE = api.GetAsyncKeyState(0x1B) < 0;
      if (kR || kE) return finish(null, 'cancel');
      if (!kL) armed = true;
      const clickNow = kL && armed;
      // 11x11 영역을 BitBlt 한 번 + GetDIBits 한 번으로 읽음
      const sdc = api.GetDC(null);
      const okBlt = api.BitBlt(api.mdc, 0, 0, N, N, sdc, pt.x - HALF, pt.y - HALF, 0x40CC0020);
      api.SelectObject(api.mdc, api.old);
      api.GetDIBits(api.mdc, api.hbm, 0, N, api.buf, api.bi, 0);
      api.SelectObject(api.mdc, api.hbm);
      const u = api.buf; let grid = '';
      for (let k = 0; k < N * N; k++) { const o = k * 4; grid += h2(u[o + 2]) + h2(u[o + 1]) + h2(u[o]); }
      let src = 'blt';
      if (!okBlt || /^0+$/.test(grid)) {   // BitBlt가 검은색만 돌려주면 GetPixel로 대체
        grid = ''; src = 'getpixel';
        for (let j = -HALF; j <= HALF; j++) for (let i = -HALF; i <= HALF; i++) {
          const c = api.GetPixel(sdc, pt.x + i, pt.y + j);
          grid += c === 0xFFFFFFFF ? '000000' : h2(c & 255) + h2((c >>> 8) & 255) + h2((c >>> 16) & 255);
        }
      }
      api.ReleaseDC(null, sdc);
      if (cnt < 5) { cnt++; dlog('tick#' + cnt + ' ms=' + (Number(process.hrtime.bigint() - t0) / 1e6).toFixed(2) + ' pt=' + pt.x + ',' + pt.y + ' src=' + src + ' blt=' + okBlt + ' center=' + grid.substr((N * HALF + HALF) * 6, 6)); }
      last = '#' + grid.substr((N * HALF + HALF) * 6, 6);
      if (clickNow) return finish(last, 'click');
      if (P.ready && !P.preview.isDestroyed()) {
        const pos = Math.round(dip.x - 70) + ',' + Math.round(dip.y - 70);
        if (pos !== lastPos) { lastPos = pos; P.preview.setBounds({ x: Math.round(dip.x - 70), y: Math.round(dip.y - 70), width: 140, height: 166 }); }
        const nowT = Date.now(); if (grid !== shown && nowT - lastSend > 30) { shown = grid; lastSend = nowT; if (!tick.s) { tick.s = 1; dlog('first send to preview, visible=' + P.preview.isVisible()); } P.preview.webContents.send('color', { hex: last, grid }); }
        if (!P.preview.isVisible()) P.preview.showInactive();
      }
    } catch (e) {
      dlog('tick error: ' + (e && e.stack || e));
      dialog.showErrorBox('스포이드 오류', String(e && e.stack || e).slice(0, 1500));
      finish(null, 'error');
    }
  };
  const loop = () => { if (!mine()) return; tick(); if (mine()) timer = setTimeout(loop, 12); };
  timer = setTimeout(loop, 0);
  return promise;
}
ipcMain.handle('pick-color', () => { dlog('ipc pick-color'); return pickColor(); });
ipcMain.on('picker-done', (e, ok) => { dlog('picker-done ok=' + ok); if (picking) picking.finish(ok ? picking.getColor() : null); });
app.whenReady().then(() => setTimeout(() => {
  if (process.platform !== 'win32') return;
  try { if (initNative()) ensureWins(); } catch (e) { dlog('prewarm fail: ' + (e && e.stack || e)); }
}, 1200));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
