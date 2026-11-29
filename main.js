const { app, BrowserWindow, session, desktopCapturer, ipcMain, shell, screen: displays } = require('electron');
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

// оверлей с чатом поверх игры: прозрачное окно на весь монитор, мышь пропускает, в трансляцию не попадает
function overlayDisplay() {
  const id = listed.find((s) => s.id === chosen)?.display_id;
  const all = displays.getAllDisplays();
  // для экрана — именно он, для окна — монитор, где сейчас курсор (игрок обычно там)
  return (id && all.find((d) => String(d.id) === id)) || displays.getDisplayNearestPoint(displays.getCursorScreenPoint());
}
function showOverlay() {
  const { bounds } = overlayDisplay();
  if (overlay && !overlay.isDestroyed()) {
    overlay.setBounds(bounds);
    return;
  }
  overlay = new BrowserWindow({ ...bounds, transparent: true, frame: false, focusable: false, skipTaskbar: true, hasShadow: false,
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
  self.once('ready-to-show', () => self.showInactive());
  self.on('closed', () => { if (overlay === self) overlay = null; });
  self.loadFile(path.join(__dirname, 'overlay.html'));
}
function hideOverlay() {
  const o = overlay;
  overlay = null;
  if (o && !o.isDestroyed()) o.destroy();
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
  const h = helper;
  helper = null;
  h?.kill();
}

function startAudio(sourceId) {
  stopAudio();
  const [kind, handle] = String(sourceId).split(':');
  const args = kind === 'window' && /^\d+$/.test(handle) ? ['window', handle, String(process.pid)] : ['screen', String(process.pid)];
  const status = (s) => !win.isDestroyed() && win.webContents.send('audio-status', s);
  let child;
  try { child = spawn(helperPath(), args, { windowsHide: true }); } catch (e) { return status('error ' + e.message); }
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
  child.on('close', (code) => {
    if (helper !== child) return;
    helper = null;
    status('error ' + (log.trim() || code));
  });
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

  ipcMain.handle('sources', async () => {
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
  ipcMain.handle('choose', (e, id) => { chosen = id; });
  ipcMain.handle('audio-start', (e, id) => {
    if (process.platform !== 'win32') return false;
    startAudio(id);
    return true;
  });
  ipcMain.handle('audio-stop', stopAudio);
  ipcMain.handle('key-watch', (e, code) => watchKey(code));
  ipcMain.handle('key-stop', stopKey);
  ipcMain.handle('overlay-show', (e) => { if (e.sender === win.webContents) showOverlay(); });
  ipcMain.handle('overlay-hide', (e) => { if (e.sender === win.webContents) hideOverlay(); });
  ipcMain.on('overlay-chat', (e, msg) => {
    if (e.sender !== win.webContents || !overlay || overlay.isDestroyed() || !msg || typeof msg !== 'object') return;
    overlay.webContents.send('overlay-chat', {
      name: String(msg.name ?? '').slice(0, 32),
      text: String(msg.text ?? '').slice(0, 300),
      flash: msg.flash === true,
      ring: msg.ring === true,
      emoji: (Array.isArray(msg.emoji) ? msg.emoji : []).slice(0, 8).map((x) => String(x).slice(0, 24)),
    });
  });
  ipcMain.handle('priority', (e, low) => setLowPriority(!!low));
  // открывается только страница релизов этого проекта
  ipcMain.handle('open-releases', () => shell.openExternal('https://github.com/DazzMix/GameStream/releases/latest'));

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
    stopAudio();
    stopKey();
    setTimeout(() => app.exit(0), 1500);
    win.destroy();
    app.quit();
  });
  win.loadFile(page);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { stopAudio(); stopKey(); });
