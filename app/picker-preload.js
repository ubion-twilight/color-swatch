const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  onInit: cb => ipcRenderer.on('init', (e, d) => cb(d)),
  done: hex => ipcRenderer.send('picker-done', hex)
});
