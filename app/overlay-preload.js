const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  size: (full) => ipcRenderer.send('overlay-size', !!full),
  on: (fn) => ipcRenderer.on('overlay-msg', (e, msg) => fn(msg)),
});
