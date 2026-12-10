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

/* ---- 화면 스포이드: 커서 아래 픽셀을 실시간으로 읽음 (Windows) ---- */
const { spawn } = require('child_process');
const HEADER_H = 40; // 앱 상단 헤더(고정/최소화/닫기) 높이
let picking = null;

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public class Grab {
  [StructLayout(LayoutKind.Sequential)] struct PT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool GetCursorPos(out PT p);
  static Bitmap bmp = new Bitmap(11, 11, PixelFormat.Format32bppArgb);
  static Graphics g = Graphics.FromImage(bmp);
  static char[] H = "0123456789ABCDEF".ToCharArray();
  public static void Init() { SetProcessDPIAware(); }
  public static string Read() {
    PT p; GetCursorPos(out p);
    g.CopyFromScreen(p.X - 5, p.Y - 5, 0, 0, new Size(11, 11));
    BitmapData d = bmp.LockBits(new Rectangle(0, 0, 11, 11), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    byte[] b = new byte[d.Stride * 11];
    Marshal.Copy(d.Scan0, b, 0, b.Length);
    bmp.UnlockBits(d);
    char[] o = new char[726]; int k = 0;
    for (int y = 0; y < 11; y++) for (int x = 0; x < 11; x++) {
      int i = y * d.Stride + x * 4;
      byte[] c = new byte[] { b[i + 2], b[i + 1], b[i] };
      foreach (byte v in c) { o[k++] = H[v >> 4]; o[k++] = H[v & 15]; }
    }
    return new string(o);
  }
}
"@
[Grab]::Init()
$o = [Console]::Out
while ($true) { $o.WriteLine([Grab]::Read()); $o.Flush(); Start-Sleep -Milliseconds 15 }
`;

function pickColor() {
  if (picking) return picking.promise;
  if (process.platform !== 'win32') return Promise.resolve(null);
  let resolve; const promise = new Promise(r => { resolve = r; });
  const wins = []; let ps, timer, preview, last = null, lastGrid = null, buf = '', previewReady = false, shown = null;
  const mine = () => picking && picking.promise === promise;
  const finish = hex => {
    if (!mine()) return;
    picking = null; clearInterval(timer);
    try { ps.kill(); } catch (e) {}
    wins.forEach(w => { if (!w.isDestroyed()) w.destroy(); });
    if (win && !win.isDestroyed()) win.focus();
    resolve(hex || null);
  };
  picking = { promise, finish, getColor: () => last };

  ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')], { windowsHide: true });
  ps.stdout.on('data', d => {
    buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop();
    const l = lines.map(x => x.trim()).filter(x => /^[0-9A-F]{726}$/.test(x)).pop();
    if (l) { lastGrid = l; last = '#' + l.substr(360, 6); }
    if (l && previewReady && !preview.isDestroyed() && l !== shown) { shown = l; preview.webContents.send('color', { hex: last, grid: l }); }
  });
  let errText = '';
  ps.stderr.on('data', d => { errText += String(d); console.error('[picker]', String(d)); });
  ps.on('error', () => finish(null));
  ps.on('exit', code => {
    if (mine() && !last) dialog.showErrorBox('스포이드 오류', 'PowerShell 종료 (code ' + code + ')\n' + (errText || '(오류 출력 없음)').slice(0, 1500));
    finish(null);
  });

  // 화면마다 투명 오버레이 (클릭/ESC 수신, 아래 앱으로 클릭이 새지 않게 함). 색은 오버레이를 거치지 않고 읽힘
  screen.getAllDisplays().forEach(d => {
    const ow = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
      skipTaskbar: true, show: false, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    ow.setAlwaysOnTop(true, 'screen-saver');
    ow.loadFile('picker.html');
    ow.webContents.once('did-finish-load', () => { if (!ow.isDestroyed()) { ow.show(); ow.focus(); } });
    wins.push(ow);
  });

  // 커서를 따라다니는 색 미리보기 (마우스 이벤트 통과)
  preview = new BrowserWindow({
    width: 140, height: 166, frame: false, transparent: true, hasShadow: false, resizable: false,
    focusable: false, skipTaskbar: true, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  preview.setIgnoreMouseEvents(true);
  preview.setContentProtection(true); // 미리보기 창 자체가 색 읽기(화면 캡처)에 찍히지 않도록 제외
  preview.setAlwaysOnTop(true, 'screen-saver');
  preview.loadFile('preview.html');
  preview.webContents.once('did-finish-load', () => { previewReady = true; });
  wins.push(preview);

  timer = setInterval(() => {
    if (!win || win.isDestroyed()) return finish(null);
    const p = screen.getCursorScreenPoint(), b = win.getBounds();
    // 커서가 앱 헤더 영역에 들어오면 스포이드 해제 -> 닫기/최소화 버튼 사용 가능
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + HEADER_H) return finish(null);
    if (!previewReady || preview.isDestroyed()) return;
    // 확대 화면(132x132)의 중심이 커서 위치에 오도록 배치 (테두리1+패딩3 + 66 = 70)
    const x = p.x - 70, y = p.y - 70;
    preview.setPosition(Math.round(x), Math.round(y));
    if (last && !preview.isVisible()) preview.showInactive();
  }, 10);
  return promise;
}
ipcMain.handle('pick-color', () => pickColor());
ipcMain.on('picker-done', (e, ok) => { if (picking) picking.finish(ok ? picking.getColor() : null); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
