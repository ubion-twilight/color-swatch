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
    api = {
      GetCursorPos: u32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)'),
      GetDC: u32.func('void *__stdcall GetDC(void *h)'),
      ReleaseDC: u32.func('int __stdcall ReleaseDC(void *h, void *dc)'),
      GetPixel: g32.func('uint32 __stdcall GetPixel(void *dc, int x, int y)')
    };
    dlog('koffi OK');
    return api;
  } catch (e) {
    dlog('koffi FAIL: ' + (e && e.stack || e));
    dialog.showErrorBox('스포이드 오류', 'koffi 로드 실패: ' + (e && e.message));
    return null;
  }
}
const h2 = v => (v < 16 ? '0' : '') + v.toString(16).toUpperCase();

function pickColor() {
  dlog('pickColor called, platform=' + process.platform + ', picking=' + !!picking);
  if (picking) return picking.promise;
  if (process.platform !== 'win32' || !initNative()) return Promise.resolve(null);
  let resolve; const promise = new Promise(r => { resolve = r; });
  const wins = []; let timer, preview, last = null, shown = null, previewReady = false;
  const mine = () => picking && picking.promise === promise;
  const finish = hex => {
    dlog('finish ' + hex);
    if (!mine()) return;
    picking = null; clearInterval(timer);
    wins.forEach(w => { if (!w.isDestroyed()) w.destroy(); });
    if (win && !win.isDestroyed()) win.focus();
    resolve(hex || null);
  };
  dlog('start overlays=' + screen.getAllDisplays().length);
  picking = { promise, finish, getColor: () => last };

  // 클릭/ESC를 받는 거의 투명한 오버레이
  screen.getAllDisplays().forEach(d => {
    const ow = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
      skipTaskbar: true, show: false, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    ow.setContentProtection(true);
    ow.setAlwaysOnTop(true, 'screen-saver');
    ow.webContents.on('did-fail-load', (e, c, d) => dlog('overlay load fail ' + c + ' ' + d));
    ow.webContents.on('console-message', (e, l, m) => dlog('overlay console: ' + m));
    ow.loadFile('picker.html');
    ow.webContents.once('did-finish-load', () => { dlog('overlay loaded'); if (!ow.isDestroyed()) { ow.show(); ow.focus(); } });
    wins.push(ow);
  });

  preview = new BrowserWindow({
    width: 140, height: 166, frame: false, transparent: true, hasShadow: false, resizable: false,
    focusable: false, skipTaskbar: true, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  preview.setIgnoreMouseEvents(true);
  preview.setContentProtection(true);
  preview.setAlwaysOnTop(true, 'screen-saver');
  preview.webContents.on('did-fail-load', (e, c, d) => dlog('preview load fail ' + c + ' ' + d));
  preview.webContents.on('console-message', (e, l, m) => dlog('preview console: ' + m));
  preview.loadFile('preview.html');
  preview.webContents.once('did-finish-load', () => { previewReady = true; dlog('preview loaded'); });
  wins.push(preview);

  const tick = () => {
    if (!mine()) return;
    if (!win || win.isDestroyed()) return finish(null);
    try {
      const pt = {}; api.GetCursorPos(pt); // 물리 픽셀 좌표
      const dip = screen.screenToDipPoint({ x: pt.x, y: pt.y });
      const b = win.getBounds();
      if (dip.x >= b.x && dip.x < b.x + b.width && dip.y >= b.y && dip.y < b.y + HEADER_H) return finish(null);
      const dc = api.GetDC(null);
      let grid = '';
      for (let j = -HALF; j <= HALF; j++) for (let i = -HALF; i <= HALF; i++) {
        const c = api.GetPixel(dc, pt.x + i, pt.y + j);
        grid += c === 0xFFFFFFFF ? '000000' : h2(c & 255) + h2((c >>> 8) & 255) + h2((c >>> 16) & 255);
      }
      api.ReleaseDC(null, dc);
      if (!tick.n) { tick.n = 1; dlog('first tick pt=' + pt.x + ',' + pt.y + ' grid=' + grid.slice(0, 12)); }
      last = '#' + grid.substr((N * HALF + HALF) * 6, 6);
      if (previewReady && !preview.isDestroyed()) {
        preview.setPosition(Math.round(dip.x - 70), Math.round(dip.y - 70));
        if (grid !== shown) { shown = grid; preview.webContents.send('color', { hex: last, grid }); }
        if (!preview.isVisible()) preview.showInactive();
      }
    } catch (e) {
      dlog('tick error: ' + (e && e.stack || e));
      dialog.showErrorBox('스포이드 오류', String(e && e.stack || e).slice(0, 1500));
      finish(null);
    }
  };
  timer = setInterval(tick, 16);
  return promise;
}
ipcMain.handle('pick-color', () => { dlog('ipc pick-color'); return pickColor(); });
ipcMain.on('picker-done', (e, ok) => { if (picking) picking.finish(ok ? picking.getColor() : null); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
