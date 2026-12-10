const { app, BrowserWindow, ipcMain, screen } = require('electron');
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

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
