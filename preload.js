const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  sources: () => ipcRenderer.invoke('sources'),
  choose: (id) => ipcRenderer.invoke('choose', id),
  startAudio: (sourceId) => ipcRenderer.invoke('audio-start', sourceId),
  stopAudio: () => ipcRenderer.invoke('audio-stop'),
  setLowPriority: (low) => ipcRenderer.invoke('priority', low),
  openReleases: () => ipcRenderer.invoke('open-releases'),
  watchKey: (code) => ipcRenderer.invoke('key-watch', code),
  stopKey: () => ipcRenderer.invoke('key-stop'),
  overlayShow: () => ipcRenderer.invoke('overlay-show'),
  overlayHide: () => ipcRenderer.invoke('overlay-hide'),
  overlayChat: (msg) => ipcRenderer.send('overlay-chat', msg),
  onKey: (fn) => ipcRenderer.on('key', (e, down) => fn(down)),
  onAudio: (fn) => ipcRenderer.on('audio-data', (e, chunk) => fn(chunk)),
  onAudioStatus: (fn) => ipcRenderer.on('audio-status', (e, status) => fn(status)),
});
