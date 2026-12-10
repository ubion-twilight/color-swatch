const { app, BrowserWindow, ipcMain, screen, desktopCapturer } = require('electron');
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

/* ---- 화면 스포이드: 전체 화면 캡처 + 오버레이 ---- */
const HEADER_H = 40; // 앱 상단 헤더(고정/최소화/닫기) 높이
let picking = null;

async function pickColor() {
  if (picking) return picking.promise;
  const displays = screen.getAllDisplays();
  const maxW = Math.max(...displays.map(d => Math.round(d.size.width * d.scaleFactor)));
  const maxH = Math.max(...displays.map(d => Math.round(d.size.height * d.scaleFactor)));
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxW, height: maxH } });

  let resolve; const promise = new Promise(r => { resolve = r; });
  const overlays = []; let timer;
  const finish = hex => {
    if (!picking) return;
    clearInterval(timer);
    const list = overlays.slice(); picking = null;
    list.forEach(w => { if (!w.isDestroyed()) w.close(); });
    if (win && !win.isDestroyed()) win.focus();
    resolve(hex || null);
  };
  picking = { promise, finish };

  displays.forEach((d, i) => {
    const src = sources.find(s => s.display_id === String(d.id)) || sources[i];
    if (!src) return;
    const ow = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, resizable: false, movable: false, skipTaskbar: true, show: false,
      enableLargerThanScreen: true, backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    ow.setAlwaysOnTop(true, 'screen-saver');
    ow.loadFile('picker.html');
    ow.webContents.on('did-finish-load', () => {
      ow.webContents.send('init', { url: src.thumbnail.toDataURL() });
      ow.show(); ow.focus();
    });
    ow.on('closed', () => { const k = overlays.indexOf(ow); if (k >= 0) overlays.splice(k, 1); });
    overlays.push(ow);
  });
  if (!overlays.length) { picking = null; return null; }

  // 커서가 앱 헤더 영역에 들어오면 스포이드 해제 -> 닫기/최소화 버튼 사용 가능
  timer = setInterval(() => {
    if (!win || win.isDestroyed()) return finish(null);
    const p = screen.getCursorScreenPoint(), b = win.getBounds();
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + HEADER_H) finish(null);
  }, 30);
  return promise;
}
ipcMain.handle('pick-color', () => pickColor());
ipcMain.on('picker-done', (e, hex) => { if (picking) picking.finish(typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex : null); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
