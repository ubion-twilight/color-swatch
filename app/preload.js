const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('widget', {
  getState: () => ipcRenderer.invoke('state'),
  togglePin: () => ipcRenderer.invoke('pin'),
  minimize: () => ipcRenderer.send('minimize'),
  close: () => ipcRenderer.send('close'),
  pickColor: () => ipcRenderer.invoke('pick-color')
});
