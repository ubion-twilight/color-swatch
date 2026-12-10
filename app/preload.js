// 메인 창(index.html)용 preload.
// contextIsolation 환경에서 렌더러가 쓸 수 있는 API(window.widget)만 안전하게 노출한다.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('widget', {
  getState: () => ipcRenderer.invoke('state'),        // 현재 상태(고정 여부) 조회
  togglePin: () => ipcRenderer.invoke('pin'),         // 항상 위 고정 토글
  minimize: () => ipcRenderer.send('minimize'),       // 창 최소화
  close: () => ipcRenderer.send('close'),             // 창 닫기
  pickColor: () => ipcRenderer.invoke('pick-color')   // 화면 스포이드 실행 -> '#RRGGBB' 또는 null
});
