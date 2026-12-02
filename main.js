const { app, BrowserWindow, session, desktopCapturer, ipcMain, shell, net, Notification, globalShortcut, screen: displays } = require('electron');
const fs = require('fs');
const updater = require('./updater');
const os = require('os');
const { spawn } = require('child_process');
const path = require('path');
const { pathToFileURL } = require('url');

const helperPath = () => app.isPackaged
  ? path.join(process.resourcesPath, 'audiocap.exe')
  : path.join(__dirname, 'audiocap.exe');

// просим Chromium не требовать рамку захвата (действует там, где это позволяет Windows)
app.commandLine.appendSwitch('disable-features', 'WebRtcWgcRequireBorder');

// пробуем аппаратное кодирование и на видеокартах из чёрного списка Chromium
app.commandLine.appendSwitch('ignore-gpu-blocklist');

let win, chosen = null, listed = [], helper = null, overlay = null;
let helperSpec = null, helperRestart = null;
const maxHelperRestarts = 2;

// оверлей с чатом поверх игры: прозрачное окно, мышь пропускает, в трансляцию не попадает.
// Обычно окно маленькое (только угол с сообщениями), на весь монитор оно растягивается лишь на время эффектов
const overlayCfg = { corner: 'tr', scale: 1 };
let overlayBase = null, overlayFull = false, overlayHidden = false, lastConfig = null;

function overlayDisplay() {
  const id = listed.find((s) => s.id === chosen)?.display_id;
  const all = displays.getAllDisplays();
  // для экрана — именно он, для окна — монитор, где сейчас курсор (игрок обычно там)
  return (id && all.find((d) => String(d.id) === id)) || displays.getDisplayNearestPoint(displays.getCursorScreenPoint());
}
function overlayRect() {
  const b = overlayBase;
  if (overlayFull) return b;
  const k = overlayCfg.scale;
  const width = Math.round(Math.min(b.width, 360 * k)), height = Math.round(Math.min(b.height, 720 * k));
  return {
    x: overlayCfg.corner.endsWith('r') ? b.x + b.width - width : b.x,
    y: overlayCfg.corner.startsWith('t') ? b.y : b.y + b.height - height,
    width, height,
  };
}
const toOverlay = (msg) => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send('overlay-msg', msg); };

function showOverlay() {
  overlayBase = overlayDisplay().bounds;
  overlayFull = false;
  if (overlay && !overlay.isDestroyed()) {
    overlay.setBounds(overlayRect());
    return;
  }
  overlayHidden = false;
  overlay = new BrowserWindow({ ...overlayRect(), transparent: true, frame: false, focusable: false, skipTaskbar: true, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, show: false,
    webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', preload: path.join(__dirname, 'overlay-preload.js') } });
  const self = overlay;
  self.setAlwaysOnTop(true, 'screen-saver');
  self.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  self.setIgnoreMouseEvents(true);
  // исключает окно из захвата экрана: зрители оверлей не видят
  self.setContentProtection(true);
  self.webContents.on('will-navigate', (e) => e.preventDefault());
  self.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  self.webContents.once('did-finish-load', () => { if (lastConfig) toOverlay(lastConfig); });
  self.once('ready-to-show', () => { if (!overlayHidden) self.showInactive(); });
  self.on('closed', () => { if (overlay === self) overlay = null; });
  self.loadFile(path.join(__dirname, 'overlay.html'));
}
function hideOverlay() {
  const o = overlay;
  overlay = null;
  overlayHidden = false;
  if (o && !o.isDestroyed()) o.destroy();
}
function toggleOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  overlayHidden = !overlayHidden;
  if (overlayHidden) overlay.hide(); else overlay.showInactive();
}

// горячие клавиши: действуют и когда игра в фокусе
function setHotkeys(map) {
  globalShortcut.unregisterAll();
  const result = {};
  for (const [name, accel] of Object.entries(map || {})) {
    result[name] = false;
    if (typeof accel !== 'string' || !/^[\w+]{1,40}$/.test(accel) || !['overlay', 'dnd'].includes(name)) continue;
    try {
      result[name] = globalShortcut.register(accel, () => {
        if (name === 'overlay') toggleOverlay();
        if (win && !win.isDestroyed()) win.webContents.send('hotkey', name);
      });
    } catch (e) { console.warn(e.message); }
  }
  return result;
}

// запись трансляции в папку «Видео»
let recFile = null, recStream = null;
function recOpen(ext) {
  recClose();
  if (!['mp4', 'webm'].includes(ext)) throw new Error('формат');
  const dir = path.join(app.getPath('videos'), 'GameStream');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  let file = path.join(dir, `Stream-${stamp}.${ext}`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `Stream-${stamp}-${i}.${ext}`);
  recFile = file;
  recStream = fs.createWriteStream(file);
  recStream.on('error', (e) => console.warn(e.message));
  return file;
}
function recClose() {
  const s = recStream;
  recStream = null;
  return new Promise((resolve) => (s ? s.end(resolve) : resolve()));
}

// слежение за клавишей «нажми и говори»
let keys = null;
function stopKey() {
  const k = keys;
  keys = null;
  k?.kill();
}
function watchKey(code) {
  stopKey();
  if (process.platform !== 'win32' || !Number.isInteger(code) || code < 1 || code > 254) return false;
  const file = app.isPackaged ? path.join(process.resourcesPath, 'keywatch.exe') : path.join(__dirname, 'keywatch.exe');
  const child = spawn(file, [String(code)], { windowsHide: true });
  keys = child;
  child.stdout.on('data', (d) => {
    if (keys !== child || win.isDestroyed()) return;
    for (const line of String(d).split(/\s+/).filter(Boolean)) win.webContents.send('key', line === '1');
  });
  child.stdin.on('error', () => {});
  child.on('error', (e) => console.warn(e.message));
  return true;
}

function stopAudio() {
  clearTimeout(helperRestart);
  helperRestart = null;
  helperSpec = null;
  const h = helper;
  helper = null;
  if (h && !h.killed) {
    try { h.stdin.end(); } catch (e) { console.debug(e.message); }
    h.kill();
  }
}

function startAudio(sourceId, restartCount = 0) {
  stopAudio();
  const match = /^(window|screen):(\d+)(?::\d+)?$/.exec(String(sourceId));
  if (!match) return false;
  const [, kind, handle] = match;
  const args = kind === 'window' ? ['window', handle, String(process.pid)] : ['screen', String(process.pid)];
  helperSpec = { sourceId, restartCount };
  const status = (s) => !win.isDestroyed() && win.webContents.send('audio-status', s);
  let child;
  try { child = spawn(helperPath(), args, { windowsHide: true }); } catch (e) { helperSpec = null; status('error ' + e.message); return false; }
  helper = child;
  let rest = Buffer.alloc(0), log = '';
  child.stdout.on('data', (d) => {
    if (helper !== child || win.isDestroyed()) return;
    const all = Buffer.concat([rest, d]);
    const whole = all.length - (all.length % 4); // целые стерео-кадры
    rest = all.subarray(whole);
    if (whole) win.webContents.send('audio-data', new Uint8Array(all.subarray(0, whole)));
  });
  child.stderr.on('data', (d) => {
    log += d;
    const mode = /mode (\S+)\r?\n[\s\S]*ready/.exec(log);
    if (mode && helper === child) { status(mode[1]); log = ''; }
  });
  child.stdin.on('error', () => {});
  child.on('error', (e) => helper === child && status('error ' + e.message));
  child.on('close', (code, signal) => {
    if (helper !== child) return;
    helper = null;
    const spec = helperSpec;
    helperSpec = null;
    if (code === 0 || signal === 'SIGTERM') { status('stopped'); return; }
    const detail = log.trim() || `код ${code ?? 'неизвестен'}`;
    if (spec && spec.restartCount < maxHelperRestarts && win && !win.isDestroyed()) {
      status(`restarting ${spec.restartCount + 1}`);
      helperRestart = setTimeout(() => { helperRestart = null; startAudio(spec.sourceId, spec.restartCount + 1); }, 500 * 2 ** spec.restartCount);
    } else status('error ' + detail);
  });
  return true;
}

// второй запуск показывает уже открытое окно
const first = app.requestSingleInstanceLock();
if (!first) app.exit(0);
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  win.restore();
  win.focus();
});

// «приоритет игре»: процессы приложения уступают процессор
function setLowPriority(low) {
  const level = low ? os.constants.priority.PRIORITY_BELOW_NORMAL : os.constants.priority.PRIORITY_NORMAL;
  for (const { pid } of app.getAppMetrics()) {
    try { os.setPriority(pid, level); } catch (e) { console.debug(e.message); }
  }
}

app.whenReady().then(() => {
  if (!first) return;
  win = new BrowserWindow({ width: 1280, height: 800, autoHideMenuBar: true, backgroundColor: '#0f1320',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') } });
  const page = path.join(__dirname, 'index.html');
  const origin = pathToFileURL(page).href;

  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    done((details.requestingUrl || '').startsWith(origin) && ['media', 'display-capture', 'fullscreen', 'speaker-selection'].includes(permission));
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const fromApp = (e) => e.sender === win.webContents;
  ipcMain.handle('sources', async (e) => {
    if (!fromApp(e)) return [];
    const list = () => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 240, height: 135 } });
    listed = await list();
    // сразу после запуска система иногда отдаёт пустой список
    for (let i = 0; !listed.length && i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      listed = await list();
    }
    // окно оверлея в списке не нужно
    const mine = overlay && !overlay.isDestroyed() ? overlay.getMediaSourceId() : null;
    listed = listed.filter((s) => s.id !== mine);
    return listed.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL() }));
  });
  ipcMain.handle('choose', (e, id) => {
    if (!fromApp(e) || typeof id !== 'string' || !listed.some((source) => source.id === id)) return false;
    chosen = id;
    return true;
  });
  ipcMain.handle('audio-start', (e, id) => {
    if (!fromApp(e) || process.platform !== 'win32') return false;
    return startAudio(id);
  });
  ipcMain.handle('audio-stop', (e) => { if (fromApp(e)) stopAudio(); });
  ipcMain.handle('key-watch', (e, code) => (fromApp(e) ? watchKey(code) : false));
  ipcMain.handle('key-stop', (e) => { if (fromApp(e)) stopKey(); });
  ipcMain.handle('overlay-show', (e) => { if (fromApp(e)) showOverlay(); });
  ipcMain.handle('overlay-hide', (e) => { if (fromApp(e)) hideOverlay(); });
  ipcMain.on('overlay-config', (e, c) => {
    if (!fromApp(e) || !c || typeof c !== 'object') return;
    const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
    lastConfig = { type: 'config', corner: ['tr', 'tl', 'br', 'bl'].includes(c.corner) ? c.corner : 'tr', scale: num(c.scale, 0.5, 2, 1),
      opacity: num(c.opacity, 20, 100, 100), life: num(c.life, 0.3, 4, 1), stats: c.stats === true };
    Object.assign(overlayCfg, { corner: lastConfig.corner, scale: lastConfig.scale });
    toOverlay(lastConfig);
    if (overlay && !overlay.isDestroyed() && overlayBase) overlay.setBounds(overlayRect());
  });
  ipcMain.on('overlay-chat', (e, msg) => {
    if (!fromApp(e) || !msg || typeof msg !== 'object') return;
    toOverlay({ type: 'chat',
      name: String(msg.name ?? '').slice(0, 32), text: String(msg.text ?? '').slice(0, 300), mention: msg.mention === true, ring: msg.ring === true,
      volume: Math.min(1, Math.max(0, Number(msg.volume) || 0)),
      fx: (Array.isArray(msg.fx) ? msg.fx : []).filter((x) => ['flash', 'bomb', 'snow', 'confetti'].includes(x)),
      emoji: (Array.isArray(msg.emoji) ? msg.emoji : []).slice(0, 8).map((x) => String(x).slice(0, 24)) });
  });
  ipcMain.on('overlay-stats', (e, m) => { if (fromApp(e) && m) toOverlay({ type: 'stats', text: String(m.text ?? '').slice(0, 120), warn: m.warn === true }); });
  ipcMain.on('overlay-notice', (e, text) => { if (fromApp(e) && !overlayHidden) toOverlay({ type: 'notice', text: String(text).slice(0, 80) }); });
  // окно оверлея растягивается на весь монитор только на время эффектов
  ipcMain.on('overlay-size', (e, full) => {
    if (e.sender !== overlay?.webContents || !overlayBase) return;
    overlayFull = full === true;
    overlay.setBounds(overlayRect());
  });
  ipcMain.handle('hotkeys', (e, map) => (fromApp(e) ? setHotkeys(map) : {}));
  ipcMain.on('notify', (e, n) => {
    if (!fromApp(e) || !n || !Notification.isSupported()) return;
    const note = new Notification({ title: String(n.title ?? '').slice(0, 80), body: String(n.body ?? '').slice(0, 200), icon: path.join(__dirname, 'icon.png') });
    note.on('click', () => { win.show(); win.focus(); });
    note.show();
  });

  ipcMain.handle('rec-open', (e, ext) => (fromApp(e) ? recOpen(String(ext)) : null));
  ipcMain.handle('rec-write', (e, chunk) => new Promise((resolve) => {
    if (!fromApp(e) || !recStream || !chunk || typeof chunk !== 'object' || chunk.byteLength > 16 * 1024 * 1024) return resolve(false);
    recStream.write(Buffer.from(chunk), (error) => resolve(!error));
  }));
  ipcMain.handle('rec-close', async (e) => { if (fromApp(e)) await recClose(); });
  ipcMain.handle('rec-show', (e) => { if (fromApp(e) && recFile) shell.showItemInFolder(recFile); });

  // автообновление портативной версии
  const upd = { info: null, file: null, ready: false, busy: false };
  const portable = () => process.env.PORTABLE_EXECUTABLE_FILE || null;
  // manual: проверка по кнопке сообщает и «нет обновлений», и причину ошибки; фоновая молчит
  ipcMain.handle('update-check', async (e, manual) => {
    if (!fromApp(e)) return null;
    const report = {};
    try {
      upd.info = await updater.checkLatest({ fetchFn: (u, o) => net.fetch(u, o), current: app.getVersion(), report });
    } catch (err) { console.debug(err.message); return manual === true ? { error: String(err.message).slice(0, 200) } : null; }
    if (!upd.info) return manual === true ? { none: true, latest: report.latest || null } : null;
    return { version: upd.info.version, canInstall: !!(upd.info.asset && portable()) };
  });
  ipcMain.handle('update-download', async (e) => {
    if (!fromApp(e) || !upd.info?.asset || !portable() || upd.busy) return upd.ready;
    if (upd.ready) return true;
    upd.busy = true;
    const dest = portable() + '.update';
    try {
      await updater.download({ fetchFn: (u, o) => net.fetch(u, o), asset: upd.info.asset, dest,
        onProgress: (p) => win.isDestroyed() || win.webContents.send('update-progress', p) });
      upd.file = dest;
      upd.ready = true;
    } catch (err) {
      console.warn('обновление:', err.message);
      upd.busy = false;
      throw new Error(err.message);
    }
    upd.busy = false;
    return true;
  });
  ipcMain.handle('update-apply', (e) => {
    if (!fromApp(e) || !upd.ready || !portable()) return false;
    updater.applyUpdate({ newPath: upd.file, oldPath: portable(), spawnFn: spawn });
    hideOverlay();
    stopAudio();
    stopKey();
    win.destroy();
    app.exit(0);
    return true;
  });
  ipcMain.handle('priority', (e, low) => { if (fromApp(e)) setLowPriority(low === true); });
  // открывается только страница релизов этого проекта
  ipcMain.handle('open-releases', (e) => { if (fromApp(e)) return shell.openExternal('https://github.com/DazzMix/GameStream/releases/latest'); });

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      // берём именно тот источник, что был показан в списке
      const video = listed.find((s) => s.id === chosen);
      if (!video) return callback({});
      // звук отсюда идёт только в режиме «весь системный», иначе его даёт audiocap
      const choice = { video };
      if (process.platform === 'win32' && request.audioRequested) choice.audio = 'loopback';
      callback(choice);
    } catch (e) {
      console.warn(e.message);
      try { callback({}); } catch (err) { console.warn(err.message); }
    }
  });

  // крестик всегда закрывает программу полностью, даже во время трансляции
  win.on('close', () => {
    hideOverlay();
    recClose();
    stopAudio();
    stopKey();
    setTimeout(() => app.exit(0), 1500);
    win.destroy();
    app.quit();
  });
  win.loadFile(page);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { stopAudio(); stopKey(); globalShortcut.unregisterAll(); });
