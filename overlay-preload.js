const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onChat: (fn) => ipcRenderer.on('overlay-chat', (e, msg) => fn(msg)),
});
