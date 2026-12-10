const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  onColor: cb => ipcRenderer.on('color', (e, hex) => cb(hex)),
  done: ok => ipcRenderer.send('picker-done', !!ok)
});
