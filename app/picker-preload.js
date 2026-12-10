// 스포이드 확대경 창(preview.html)용 preload.
// 메인 프로세스가 보내는 색 데이터를 받는 window.picker API 를 노출한다.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  onColor: cb => ipcRenderer.on('color', (e, hex) => cb(hex)), // { hex, grid } 수신 (인자 이름은 hex 지만 객체가 전달됨)
  done: ok => ipcRenderer.send('picker-done', !!ok)            // 스포이드 종료 알림 (ok=true 면 현재 색 선택)
});
