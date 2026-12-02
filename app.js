import { joinRoom } from 'trystero';
import { current, TunedPeerConnection, probeEncoders } from './media.js';
import { parseRelay, newerRelease, isNewer, RELEASES_PAGE } from './util.js';
import { decorate, setIcon, pauseLogos } from './ui.js';
import { createPcmTrack } from './audio.js';
import { describe, numbers } from './stats.js';
import { createPlayer } from './player.js';
import { setupVoice, setVoice, removeVoice, hasVoice, volumeOf, setVolume, toggleMic, micState, speakers, resetVoice } from './voice.js';
import * as sounds from './sounds.js';
import { setupEmoji } from './emoji.js';
import { syncOverlay, overlayChat, overlayStats, overlayNotice, pushConfig } from './overlay.js';
import { setupPrefs, pref, num } from './prefs.js';
import { addMessage, addSystem, clearChat, setupChat, setReaction, setupMentions, prepareImage, mentions, newId, validId, validImage } from './chat.js';
import { startRecording, stopRecording, continueRecording, isRecording } from './record.js';
import { canReconnect, leaveWithTimeout, reconnectDelay } from './reconnect.js';
import { createOutbox, MAX_CHAT_PACKET } from './outbox.js';
import { toast } from './toast.js';
import { ADMIN_PHRASE, openAdmin } from './admin.js';
import { controlPermissions, validateRemoteInput } from './remote.js';

const $ = (id) => document.getElementById(id);
const peers = new Map();
const myId = 'self';
let room, chatAction, reactAction, stateAction, watchAction, adminAction, qualityAction, inputAction, screen = null;
let inputStatus = { ready: false, gamepad: false, reason: 'starting' };
const dnd = () => $('set-dnd').checked;
let roomConfig = null, reconnecting = false, lonelySince = 0;
let reconnectTimer = null, reconnectAttempt = 0;
const roomIsActive = (candidate) => candidate && candidate === room && roomConfig && !reconnecting;
const reportAsync = (operation, message = 'Операция соединения не выполнена') => Promise.resolve(operation)
  .catch((error) => { console.debug(error?.message || error); if (roomConfig) addChat('Система', `${message}: ${error?.message || error}`); return null; });
// чьи трансляции смотрели: после обрыва просмотр возобновится сам
const resume = new Set();
let pcm = null, starting = false;
const myState = () => ({ ver: APP_VERSION, name: $('name').value, screenId: screen?.id || null, micId: micState().stream?.id || null, muted: !micState().on });
const sendState = (target) => stateAction.send(myState(), target ? { target } : undefined);
// качество просмотра хранится на устройстве зрителя; стример подстраивает отдачу под каждого зрителя отдельно
const QUALITY_VALUES = [0, 360, 480, 720, 1080, 1440, 2160];
const QUALITY_MBPS = { 360: 1, 480: 1.8, 720: 4.5, 1080: 9, 1440: 18, 2160: 35 };
const viewQuality = () => { try { const v = Number(localStorage.getItem('viewQuality')); return QUALITY_VALUES.includes(v) ? v : 0; } catch { return 0; } };
const sendQuality = (id) => qualityAction?.send({ height: viewQuality() }, { target: id });
function setViewQuality(value) {
  try { localStorage.setItem('viewQuality', String(value)); } catch (e) { console.debug(e.message); }
  for (const p of peers.values()) if (p.watching) sendQuality(p.id);
  render();
}
const signal = (id, data) => { watchAction.send(data.watch, { target: id }); if (data.watch) sendQuality(id); };

// оформление, версия и проверка обновлений при запуске
decorate();
for (const el of document.querySelectorAll('.version')) el.textContent = 'Версия ' + APP_VERSION;
function updateInputStatus(status) {
  const previous = inputStatus;
  inputStatus = status && typeof status === 'object' ? { ...inputStatus, ...status } : { ready: false, gamepad: false, reason: 'unavailable' };
  if (!inputStatus.ready) {
    for (const p of peers.values()) if (Object.values(p.control || {}).some(Boolean)) {
      p.control = controlPermissions();
      inputAction?.send({ t: 'permission', types: p.control }, { target: p.id });
    }
    window.desktop?.remoteInput({ t: 'reset' });
  } else if (previous.gamepad && !inputStatus.gamepad) {
    for (const p of peers.values()) if (p.control?.gamepad) {
      p.control.gamepad = false;
      inputAction?.send({ t: 'permission', types: p.control }, { target: p.id });
    }
    window.desktop?.remoteInput({ t: 'reset' });
  }
  render();
}
window.desktop?.remoteInputStatus().then(updateInputStatus).catch(() => {});
window.desktop?.onRemoteInputStatus(updateInputStatus);

// обновления: приложение само скачивает новую версию и заменяет себя после перезапуска; в браузере только сообщает
let pendingUpdate = null, updateAction = null;
function banner(text, label, action, disabled = false) {
  $('update').hidden = false;
  $('update-text').textContent = text;
  setIcon($('update-button'), 'download', label);
  $('update-button').disabled = disabled;
  updateAction = action;
}
async function downloadUpdate() {
  const v = pendingUpdate.version;
  banner(`Скачиваю версию ${v}… 0%`, 'Скачивание', null, true);
  try {
    await window.desktop.updateDownload();
    banner(`Версия ${v} скачана`, 'Перезапустить и обновить', applyUpdate);
  } catch (e) {
    banner('Не удалось скачать обновление: ' + String(e.message).replace(/^.*Error: /, ''), 'Страница релизов', () => window.desktop.openReleases());
  }
}
async function applyUpdate() {
  if (screen && !confirm('Сейчас идёт трансляция, она прервётся. Перезапустить и обновить?')) return;
  if (isRecording()) await stopRecording();
  await window.desktop.updateApply();
}
window.desktop?.onUpdateProgress((p) => { if (pendingUpdate) $('update-text').textContent = `Скачиваю версию ${pendingUpdate.version}… ${Math.round(p * 100)}%`; });
async function checkUpdates(manual = false) {
  if (window.desktop) {
    const u = await window.desktop.updateCheck(manual);
    if (manual) {
      $('update-status').textContent = u?.error ? 'Не удалось проверить: ' + u.error
        : u?.none ? `Установлена последняя версия (${APP_VERSION})${u.latest ? ', на GitHub: ' + u.latest : ''}.`
        : u ? `Найдена версия ${u.version}.` : '';
    }
    if (!u || u.error || u.none || pendingUpdate) return;
    pendingUpdate = u;
    if (!u.canInstall) banner(`Доступна версия ${u.version}`, 'Скачать', () => window.desktop.openReleases());
    else if (pref('autoupdate')) downloadUpdate();
    else banner(`Доступна версия ${u.version}`, 'Скачать и обновить', downloadUpdate);
    return;
  }
  const release = await newerRelease(APP_VERSION);
  if (release) banner(`Доступна версия ${release}`, 'Скачать', () => window.open(RELEASES_PAGE, '_blank', 'noopener'));
}
$('update-button').onclick = () => updateAction?.();
$('check-updates').onclick = async () => {
  $('check-updates').disabled = true;
  $('update-status').textContent = 'Проверяю…';
  try { await checkUpdates(true); } catch (e) { $('update-status').textContent = 'Не удалось проверить: ' + e.message; }
  $('check-updates').disabled = false;
};
setTimeout(() => checkUpdates().catch(console.debug), 2500);
setInterval(() => { if (!pendingUpdate) checkUpdates().catch(console.debug); }, 6 * 3600 * 1000);

// анимацию логотипа останавливаем, пока окно не в фокусе
const idle = () => pauseLogos(document.hidden || !document.hasFocus());
for (const ev of ['blur', 'focus']) addEventListener(ev, idle);
document.addEventListener('visibilitychange', idle);

// данные ретранслятора хранятся только на этом устройстве
try { $('relay').value = localStorage.getItem('relay') || ''; } catch (e) { console.debug(e.message); }

// последнее имя входа; общий пароль намеренно не сохраняется в браузерном хранилище
try {
  const saved = JSON.parse(localStorage.getItem('login') || 'null');
  if (saved) $('name').value = saved.name || '';
  localStorage.removeItem('loginPassword');
  if (saved?.password) {
    saved.password = undefined;
    localStorage.setItem('login', JSON.stringify({ name: saved.name || '' }));
  }
} catch (e) { console.debug(e.message); }

let leaving = null;
$('login').onsubmit = async (e) => {
  e.preventDefault();
  await leaving;
  // служебный вход: имя и пароль DazzAdmin открывают панель администратора
  if ($('name').value === ADMIN_PHRASE && $('password').value === ADMIN_PHRASE) {
    $('error').textContent = '';
    openAdmin({ relayText: $('relay').value.trim() });
    return;
  }
  try {
    if ($('remember').checked) localStorage.setItem('login', JSON.stringify({ name: $('name').value }));
    else localStorage.removeItem('login');
    localStorage.removeItem('loginPassword');
  } catch (err) { console.debug(err.message); }
  const config = { appId: 'game-stream-7f3c91ab52e4', password: $('password').value, rtcPolyfill: TunedPeerConnection };
  const relayText = $('relay').value.trim();
  const relay = parseRelay(relayText);
  if (relayText && !relay) {
    $('error').textContent = 'Код ретранслятора не распознан. Нужен вид: адрес:порт|логин|пароль';
    return;
  }
  $('error').textContent = '';
  try { localStorage.setItem('relay', relayText); } catch (err) { console.debug(err.message); }
  // ретранслятор нужен, когда прямое соединение не устанавливается
  if (relay) config.turnConfig = [relay];
  if (typeof TEST_RELAYS !== 'undefined') config.relayConfig = { urls: TEST_RELAYS };
  roomConfig = config;
  if (!window.desktop && 'Notification' in window && Notification.permission === 'default' && pref('notifyLive')) Notification.requestPermission().catch(console.debug);
  connect();
  setupVoice({
    // трансляция и новые участники получают уже новую дорожку
    replace: (old, fresh) => room ? room.replaceTrack(old, fresh) : Promise.reject(new Error('соединение закрыто')),
    report: (text) => addChat('Система', text),
    onChange: render,
  });

  $('login').hidden = true;
  $('app').hidden = false;
  render();
};

function connect() {
  const activeRoom = joinRoom(roomConfig, 'main');
  room = activeRoom;
  reconnectAttempt = 0;
  activeRoom.onError(() => {
    if (roomIsActive(activeRoom)) addChat('Система', 'Не удалось соединиться с участником. Проверьте интернет и пароль.');
  });
  chatAction = activeRoom.makeAction('chat');
  reactAction = activeRoom.makeAction('react');
  stateAction = activeRoom.makeAction('state');
  watchAction = activeRoom.makeAction('watch');
  adminAction = activeRoom.makeAction('admin');
  qualityAction = activeRoom.makeAction('quality');
  inputAction = activeRoom.makeAction('input');
  // не принимаем заведомо oversized-пакеты ещё до их сборки в памяти
  chatAction.onReceive(({ byteLength }) => byteLength <= MAX_CHAT_PACKET);
  reactAction.onReceive(({ byteLength }) => byteLength <= 1024);
  adminAction.onReceive(({ byteLength }) => byteLength <= 2048);
  qualityAction.onReceive(({ byteLength }) => byteLength <= 256);
  inputAction.onReceive(({ byteLength }) => byteLength <= 8192);
  inputAction.onMessage((message, { peerId }) => {
    if (!roomIsActive(activeRoom) || !message || typeof message !== 'object') return;
    const p = getPeer(peerId);
    if (message.t === 'permission') {
      if (!p.screenId) return;
      const previous = p.controlReceived || controlPermissions();
      p.controlReceived = controlPermissions(message.types);
      applyBuffer();
      const removed = Object.keys(previous).some((type) => previous[type] && !p.controlReceived[type]);
      if (removed) sendPeerInput(peerId, { t: 'reset' });
      render();
      if (Object.values(p.controlReceived).some(Boolean)) addSystem('Управление', `${p.name} выдал вам удалённое управление`);
      else if (Object.values(previous).some(Boolean)) addSystem('Управление', `${p.name} отозвал удалённое управление`);
      return;
    }
    if (message.t !== 'event' || !screen || !window.desktop || !inputStatus.ready) return;
    const packet = validateRemoteInput(message.packet);
    if (!packet) return;
    const group = packet.t === 'key' ? 'keyboard' : ['move', 'abs', 'button', 'wheel'].includes(packet.t) ? 'mouse' : packet.t === 'gamepad' ? 'gamepad' : null;
    if (packet.t === 'reset') {
      if (p.wanted && Object.values(p.control || {}).some(Boolean)) window.desktop.remoteInput(packet);
      return;
    }
    if (!p.wanted || !group || p.control?.[group] !== true || (group === 'gamepad' && !inputStatus.gamepad)) return;
    const now = Date.now();
    if (!p.inputWindow || now - p.inputWindow.started >= 1000) p.inputWindow = { started: now, count: 0 };
    if (++p.inputWindow.count > 240) return;
    window.desktop.remoteInput(packet);
  });

  activeRoom.onPeerJoin(({ peerId: id }) => {
    if (!roomIsActive(activeRoom)) return;
    getPeer(id);
    sendState(id);
    const { stream } = micState();
    if (stream) reportAsync(activeRoom.addStream(stream, { target: id }), 'Не удалось передать микрофон');
    render();
  });
  activeRoom.onPeerLeave(({ peerId: id }) => {
    if (!roomIsActive(activeRoom)) return;
    const leavingPeer = peers.get(id);
    if (leavingPeer?.watching) { resume.add(id); sendPeerInput(id, { t: 'reset' }); }
    if (leavingPeer && Object.values(leavingPeer.control || {}).some(Boolean)) window.desktop?.remoteInput({ t: 'reset' });
    removeVoice(id);
    peers.delete(id);
    retuneAll();
    render();
  });
  activeRoom.onPeerStream((stream, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    getPeer(peerId).streams.set(stream.id, stream);
    setTimeout(applyBuffer, 0);
    // при смене окна дорожки меняются внутри того же потока
    stream.onaddtrack = () => { setTimeout(applyBuffer, 0); render(); };
    stream.onremovetrack = () => render();
    render();
  });
  stateAction.onMessage((s, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    const p = getPeer(peerId);
    const restarted = p.screenId !== s.screenId;
    const wentLive = !p.screenId && !!s.screenId && p.known;
    p.known = true;
    Object.assign(p, { ver: typeof s.ver === 'string' ? s.ver.slice(0, 16) : '', name: String(s.name).slice(0, 32), screenId: s.screenId, micId: s.micId, muted: !!s.muted });
    if (!p.screenId) p.watching = false;
    if (p.screenId && resume.delete(peerId)) { p.watching = true; signal(peerId, { watch: true }); }
    else if (p.watching && restarted) signal(peerId, { watch: true });
    if (wentLive) notifyLive(p.name);
    render();
  });
  watchAction.onMessage((watch, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    const p = getPeer(peerId);
    const stoppedWatching = p.wanted && !watch;
    p.wanted = !!watch;
    if (stoppedWatching && Object.values(p.control || {}).some(Boolean)) window.desktop?.remoteInput({ t: 'reset' });
    updateScreenFor(p);
    retuneAll();
  });
  qualityAction.onMessage((q, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    const height = Number(q?.height);
    const p = getPeer(peerId);
    p.quality = QUALITY_VALUES.includes(height) ? height : 0;
    if (p.sent) tune(p.id);
  });
  chatAction.onMessage((data, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    const msg = parseChat(data);
    if (!msg) return;
    const name = getPeer(peerId).name;
    const mention = mentions(msg.text, $('name').value);
    addMessage({ id: msg.id, name, text: msg.text, img: msg.img, mention });
    overlayChat(name, msg.text || '🖼 изображение', { mention, dnd: dnd() });
    if (!dnd()) (mention ? sounds.mention : sounds.received)();
  });
  adminAction.onMessage((msg, { peerId }) => {
    if (!roomIsActive(activeRoom) || !msg || typeof msg !== 'object') return;
    const p = getPeer(peerId);
    if (msg.t === 'hi') {
      if (!p.admin) addSystem('Система', 'К комнате подключился администратор');
      Object.assign(p, { admin: true, name: 'Администратор' });
      render();
      return;
    }
    if (p.admin) adminCommand(msg);
  });
  reactAction.onMessage((r, { peerId }) => {
    if (!roomIsActive(activeRoom)) return;
    if (r && validId(r.id) && typeof r.emoji === 'string') setReaction(r.id, r.emoji, getPeer(peerId).name, r.on === true);
  });
}

// команды администратора принимаются только от участника, назвавшегося администратором
function adminCommand(msg) {
  const text = typeof msg.text === 'string' ? msg.text.slice(0, 300) : '';
  if (msg.cmd === 'say' && text) {
    addSystem('📢 Администратор', text);
    toast('Администратор: ' + text);
  } else if (msg.cmd === 'stop' && screen) {
    stopShare();
    toast('Администратор остановил вашу трансляцию', 'error');
  } else if (msg.cmd === 'mute' && micState().on) {
    $('mic').onclick();
    toast('Администратор выключил ваш микрофон', 'error');
  } else if (msg.cmd === 'kick') {
    const reason = typeof msg.reason === 'string' ? msg.reason.slice(0, 200) : '';
    logout().then(() => { $('error').textContent = 'Вас отключил администратор' + (reason ? ': ' + reason : '') + '.'; });
  }
}

// заново входим в сеть: после обрыва интернета старые соединения не оживают
async function reconnect(reason) {
  if (!canReconnect({ configured: !!roomConfig, online: navigator.onLine, busy: reconnecting })) return;
  reconnecting = true;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  lonelySince = 0;
  if (reason) addChat('Система', reason);
  revokeAllRemoteControls();
  for (const [id, p] of peers) {
    if (p.watching) resume.add(id);
    removeVoice(id);
  }
  peers.clear();
  render();
  const config = roomConfig;
  const oldRoom = room;
  room = null;
  try {
    await leaveWithTimeout(oldRoom);
    // пока отключались, пользователь мог выйти
    if (roomConfig === config && navigator.onLine) connect();
  } catch (e) {
    console.warn(e.message);
    addChat('Система', 'Не удалось переподключиться: ' + e.message);
    if (roomConfig === config && navigator.onLine) {
      reconnectAttempt++;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => reconnect(), reconnectDelay(reconnectAttempt));
    }
  }
  reconnecting = false;
  render();
}
addEventListener('offline', () => {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (roomConfig) addChat('Система', 'Пропал интернет. Переподключусь, когда он вернётся.');
});
addEventListener('online', () => {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => reconnect('Интернет вернулся, переподключаюсь…'), 1500);
});

// если все участники пропали и не возвращаются, пробуем войти заново
let hadPeers = false;
setInterval(() => {
  if (!roomConfig) return;
  if ([...peers.values()].some((p) => !p.admin)) { hadPeers = true; lonelySince = 0; return; }
  if (!hadPeers) return;
  lonelySince ||= Date.now();
  if (Date.now() - lonelySince > (typeof TEST_LONELY !== 'undefined' ? TEST_LONELY : 45000)) {
    hadPeers = false;
    reconnect();
  }
}, 1000);

// выход на экран авторизации
async function logout() {
  if (!roomConfig) return;
  stopShare();
  const old = room;
  roomConfig = null;
  room = null;
  for (const timer of tuning.values()) clearTimeout(timer);
  tuning.clear();
  resetVoice();
  peers.clear();
  resume.clear();
  hadPeers = false;
  lonelySince = 0;
  for (const t of tiles.values()) t.destroy();
  tiles.clear();
  renderUsers([]);
  clearChat();
  $('settings').hidden = $('voice-settings').hidden = $('fx-settings').hidden = true;
  $('app').hidden = true;
  $('login').hidden = false;
  reconnecting = false;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  leaving = leaveWithTimeout(old).catch(console.warn);
}
$('logout').onclick = logout;

function getPeer(id) {
  let p = peers.get(id);
  if (!p) {
    p = { id, name: 'Игрок', screenId: null, micId: null, muted: true, streams: new Map(),
      sent: null, watching: false, wanted: false, control: controlPermissions(), controlReceived: controlPermissions(), inputWindow: null };
    peers.set(id, p);
  }
  return p;
}

// экран отправляется только тем, кто нажал «Смотреть»
function updateScreenFor(p) {
  const activeRoom = room;
  const live = p.wanted && screen;
  if (!activeRoom) return;
  if (live && p.sent !== screen) {
    p.sent = screen;
    reportAsync(activeRoom.addStream(screen, { target: p.id }), 'Не удалось начать передачу экрана').then((result) => {
      if (result !== null && roomIsActive(activeRoom)) tune(p.id);
    });
  } else if (!live && p.sent) {
    reportAsync(activeRoom.removeStream(p.sent, { target: p.id }), 'Не удалось остановить передачу экрана');
    p.sent = null;
  }
}

// настройки применяются после согласования соединения, поэтому с повторами
const tuning = new Map();
function tune(id, attempt = 0) {
  clearTimeout(tuning.get(id));
  apply(id).then((done) => {
    // несколько проходов страхуют от повторного согласования
    if ((!done || attempt < 3) && attempt < 20) tuning.set(id, setTimeout(() => tune(id, attempt + 1), done ? 1000 : 500));
  });
}

// общий лимит отдачи делится между зрителями
function videoBitrate() {
  const viewers = Math.max(1, [...peers.values()].filter((p) => p.sent).length);
  return Math.min(current.mbps, current.total ? current.total / viewers : Infinity) * 1e6;
}

async function apply(id) {
  const pc = room?.getPeers()[id]?.connection;
  if (!pc || !screen || !peers.get(id)?.sent) return true;
  if (pc.signalingState !== 'stable') return false;
  let done = true;
  for (const s of pc.getSenders()) {
    if (!s.track || !screen.getTracks().includes(s.track)) continue;
    const params = s.getParameters();
    if (!params.encodings?.length) { done = false; continue; }
    const e = params.encodings[0];
    e.networkPriority = e.priority = 'high';
    if (s.track.kind === 'video') {
      const height = s.track.getSettings().height;
      e.maxBitrate = Math.round(videoBitrate());
      e.maxFramerate = current.fps;
      // зритель мог выбрать своё качество, но не выше лимита стримера
      const wanted = peers.get(id)?.quality || 0;
      const target = wanted ? (current.height ? Math.min(current.height, wanted) : wanted) : current.height;
      e.scaleResolutionDownBy = target && height ? Math.max(1, height / target) : 1;
      if (wanted) e.maxBitrate = Math.min(e.maxBitrate, Math.round(QUALITY_MBPS[wanted] * 1e6));
      // разрешение держится стабильным, при нехватке канала или процессора падает частота кадров; «плавность» делает наоборот
      params.degradationPreference = !wanted && current.priority === 'smooth' ? 'maintain-framerate' : 'maintain-resolution';
    } else e.maxBitrate = current.audioKbps * 1000;
    await s.setParameters(params).catch((err) => { console.debug(err.message); done = false; });
  }
  return done;
}
const retuneAll = () => peers.forEach((p) => p.sent && tune(p.id));

const videoConstraints = () => ({
  frameRate: { ideal: current.fps, max: current.fps },
  ...(current.height ? { height: { max: current.height }, width: { max: Math.round(current.height * 16 / 9) * 2 } } : {}),
});
// параметры захвата: курсор задаётся только при старте (на лету Chromium его не меняет)
const captureConstraints = () => ({ ...videoConstraints(), ...(current.cursor === 'hide' ? { cursor: 'never' } : {}) });
const contentHint = () => current.priority === 'smooth' ? 'motion' : 'detail';
const rawAudio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

// Windows 10 рисует жёлтую рамку у захвата окна; в Windows 11 (версия платформы 13+) её можно отключить
let win10 = false;
navigator.userAgentData?.getHighEntropyValues(['platformVersion']).then((v) => {
  win10 = navigator.userAgentData.platform === 'Windows' && parseInt(v.platformVersion, 10) < 13;
}).catch(console.debug);

// выбор экрана или окна в приложении
function pickSource() {
  $('picker-hint').hidden = !win10;
  const dialog = $('picker');
  // система может не ответить на запрос списка: не даём кнопкам зависнуть
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('система не отдала список окон, попробуйте ещё раз')), 10000);
  });
  const list = Promise.race([window.desktop.sources(), timeout]).finally(() => clearTimeout(timer));
  return list.then((sources) => new Promise((resolve) => {
    $('sources').replaceChildren(...sources.map((source) => {
      const button = document.createElement('button');
      button.type = 'button';
      const image = document.createElement('img');
      image.src = source.thumbnail;
      const label = document.createElement('span');
      label.textContent = (source.id.startsWith('screen') ? '🖥 ' : '🗔 ') + source.name;
      button.append(image, label);
      button.onclick = () => dialog.close(source.id);
      return button;
    }));
    dialog.returnValue = '';
    dialog.onclose = () => resolve(dialog.returnValue || null);
    dialog.showModal();
  }));
}

async function capture() {
  const mode = current.audio;
  if (!window.desktop) {
    return navigator.mediaDevices.getDisplayMedia({
      video: captureConstraints(),
      audio: mode === 'none' ? false : { ...rawAudio, restrictOwnAudio: true },
      // подсказка браузеру: при выборе окна предлагать звук только этого окна
      windowAudio: mode === 'system' ? 'system' : 'window',
      systemAudio: 'include',
    });
  }
  const id = await pickSource();
  if (!id) return null;
  await window.desktop.choose(id);
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: captureConstraints(),
    audio: mode === 'system' ? rawAudio : false,
  });
  if (mode === 'auto') {
    try {
      pcm = await createPcmTrack();
      if (await window.desktop.startAudio(id)) stream.addTrack(pcm.track);
      else { closePcm(); addChat('Система', 'Захват звука без Discord работает только в Windows. Трансляция идёт без звука.'); }
    } catch (e) {
      closePcm();
      addChat('Система', 'Не удалось захватить звук: ' + e.message);
    }
  }
  return stream;
}

function closePcm() {
  window.desktop?.stopAudio();
  pcm?.close();
  pcm = null;
}

window.desktop?.onAudioStatus((status) => {
  const text = {
    window: 'Звук: только выбранная программа. Discord не захватывается.',
    screen: 'Звук: все программы, кроме Discord и этого приложения. Чужие трансляции в ваш эфир не попадут.',
    stopped: 'Захват звука остановлен.',
  }[status] || (status.startsWith('restarting ') ? 'Захват звука временно прервался, выполняется повторный запуск.' : 'Не удалось захватить звук без Discord, трансляция идёт без звука (' + status.replace(/^error /, '') + ').');
  addChat('Система', text);
});

$('switch').onclick = switchSource;

$('share').onclick = async () => {
  if (screen) return stopShare();
  if (starting) return;
  starting = true;
  try {
    screen = await capture();
  } catch (e) {
    closePcm();
    addChat('Система', 'Не удалось начать трансляцию: ' + e.message);
  }
  starting = false;
  if (!screen) return;
  // пока выбирали окно, пользователь мог выйти
  if (!roomConfig) {
    screen.getTracks().forEach((t) => t.stop());
    screen = null;
    closePcm();
    return;
  }
  const video = screen.getVideoTracks()[0];
  video.contentHint = contentHint();
  video.onended = stopShare;
  if (current.cursor === 'hide' && video.getSettings().cursor !== 'never') addChat('Система', 'Chromium не подтвердил скрытие курсора: в эфире он может быть виден.');
  if (!window.desktop && current.audio !== 'none') {
    const surface = video.getSettings().displaySurface;
    if (!screen.getAudioTracks().length) addChat('Система', 'Трансляция идёт без звука: браузер его не передал.');
    else if (surface === 'monitor') addChat('Система', 'Захватывается весь звук компьютера, включая Discord. Чтобы убрать его, используйте приложение для Windows.');
  }
  lockSettings();
  applyPriority();
  syncOverlay(true);
  sendState();
  render();
};

async function switchSource() {
  if (!screen || starting) return;
  starting = true;
  const active = screen;
  let next = null;
  try {
    if (window.desktop) {
      const id = await pickSource();
      if (id && screen === active) {
        await window.desktop.choose(id);
        next = await navigator.mediaDevices.getDisplayMedia({ video: captureConstraints(), audio: current.audio === 'system' ? rawAudio : false });
        if (pcm && screen === active) await window.desktop.startAudio(id);
      }
    } else next = await capture();
    if (next && screen === active) { await replaceTracks(next); syncOverlay(true); if (isRecording()) await continueRecording(screen); }
    else next?.getTracks().forEach((t) => t.stop());
  } catch (e) {
    if (e.name !== 'NotAllowedError') addChat('Система', 'Не удалось сменить окно: ' + e.message);
  }
  starting = false;
  render();
}

async function replaceTracks(next) {
  const stream = screen;
  let resync = false;
  for (const kind of ['video', 'audio']) {
    // звук от audiocap остаётся той же дорожкой, меняется только его источник
    if (kind === 'audio' && pcm) continue;
    const [old] = stream.getTracks().filter((t) => t.kind === kind);
    const [fresh] = next.getTracks().filter((t) => t.kind === kind);
    if (!old && !fresh) continue;
    if (old) { old.onended = null; stream.removeTrack(old); }
    if (fresh) stream.addTrack(fresh);
    const activeRoom = room;
    if (!activeRoom) throw new Error('соединение закрыто');
    if (old && fresh) await activeRoom.replaceTrack(old, fresh).catch((error) => {
      throw new Error(`не удалось заменить дорожку: ${error.message}`);
    });
    else resync = true;
    old?.stop();
  }
  const video = stream.getVideoTracks()[0];
  video.contentHint = contentHint();
  video.onended = stopShare;
  if (resync && room) for (const p of peers.values()) if (p.sent === stream) await room.addStream(stream, { target: p.id });
  retuneAll();
}

function stopShare() {
  if (!screen) return;
  revokeAllRemoteControls();
  if (isRecording()) stopRecording().then(() => addChat('Система', 'Запись сохранена в папке «Видео\\GameStream».')).catch(console.warn);
  screen.getTracks().forEach((t) => t.stop());
  closePcm();
  peers.forEach((p) => { p.wanted = false; updateScreenFor(p); });
  screen = null;
  syncOverlay(false);
  applyPriority();
  lockSettings();
  sendState();
  render();
}

$('mic').onclick = async () => {
  try {
    const { created } = await toggleMic();
    if (!roomConfig) return resetVoice();
    if (created && room) reportAsync(room.addStream(micState().stream), 'Не удалось передать микрофон');
  } catch (e) { return addChat('Система', 'Микрофон недоступен: ' + e.message); }
  sendState();
  render();
};

// панели настроек открываются по одной
function togglePanel(id) {
  for (const name of ['voice-settings', 'settings', 'fx-settings']) $(name).hidden = name === id ? !$(name).hidden : true;
}
$('voice-button').onclick = () => togglePanel('voice-settings');
$('fx-button').onclick = () => togglePanel('fx-settings');
document.addEventListener('click', (event) => {
  if (!event.target.closest('.user-volume')) document.querySelectorAll('.user-volume-pop').forEach((menu) => { menu.hidden = true; });
});

// расширенные настройки
const controls = { height: 'set-height', fps: 'set-fps', mbps: 'set-mbps', total: 'set-total', codec: 'set-codec',
  priority: 'set-priority', audio: 'set-audio', audioKbps: 'set-audio-kbps', buffer: 'set-buffer', cursor: 'set-cursor' };
// приоритет игры хранится отдельной галочкой
try { $('set-game').checked = localStorage.getItem('gameFirst') === '1'; } catch (e) { console.debug(e.message); }
const applyPriority = () => window.desktop?.setLowPriority(!!(screen && $('set-game').checked));
$('set-game').onchange = () => {
  try { localStorage.setItem('gameFirst', $('set-game').checked ? '1' : '0'); } catch (e) { console.debug(e.message); }
  applyPriority();
};
// настройки чата, оверлея и звуков
function applyPrefs(key) {
  sounds.options.incoming = pref('sndIn');
  sounds.options.outgoing = pref('sndOut');
  sounds.options.volume = num('sndVol') / 100;
  $('out-snd').textContent = pref('sndVol') + '%';
  $('out-opacity').textContent = pref('opacity') + '%';
  $('out-fx').textContent = pref('fxVol') + '%';
  if (key === 'sndVol') sounds.preview();
  if (key === 'overlay') syncOverlay(!!screen);
  else if (key == null || ['corner', 'size', 'opacity', 'life', 'ostats'].includes(key)) pushConfig();
}
setupPrefs(applyPrefs);
$('set-dnd').onchange = () => overlayNotice(dnd() ? 'Не беспокоить: включено' : 'Не беспокоить: выключено');

// горячие клавиши (работают и в игре)
const HOTKEYS = { overlay: 'Ctrl+Shift+O', dnd: 'Ctrl+Shift+D' };
let hotkeys = { ...HOTKEYS };
try { Object.assign(hotkeys, JSON.parse(localStorage.getItem('hotkeys') || '{}')); } catch (e) { console.debug(e.message); }
function applyHotkeys() {
  for (const name of Object.keys(HOTKEYS)) $('hk-' + name).textContent = hotkeys[name] || 'не задано';
  window.desktop?.setHotkeys(hotkeys).then((result) => {
    for (const name of Object.keys(HOTKEYS)) if (hotkeys[name] && result[name] === false) $('hk-' + name).textContent = hotkeys[name] + ' (занято)';
  });
  try { localStorage.setItem('hotkeys', JSON.stringify(hotkeys)); } catch (e) { console.debug(e.message); }
}
const KEY_NAMES = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Space: 'Space', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert' };
const keyName = (code) => /^Key([A-Z])$/.exec(code)?.[1] || /^Digit(\d)$/.exec(code)?.[1] || (/^F([1-9]|1\d|2[0-4])$/.test(code) ? code : KEY_NAMES[code]);
function captureHotkey(name) {
  $('hk-' + name).textContent = 'Нажмите сочетание… (Esc — отмена, Backspace — убрать)';
  const finish = () => { removeEventListener('keydown', onKey, true); applyHotkeys(); };
  function onKey(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') return finish();
    if (e.key === 'Backspace' || e.key === 'Delete') { hotkeys[name] = ''; return finish(); }
    const key = keyName(e.code);
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
    if (!key || !mods.length) return;
    hotkeys[name] = [...mods, key].join('+');
    finish();
  }
  addEventListener('keydown', onKey, true);
}
for (const name of Object.keys(HOTKEYS)) $('hk-' + name).onclick = () => captureHotkey(name);
if (window.desktop) {
  applyHotkeys();
  window.desktop.onHotkey((name) => {
    if (name !== 'dnd') return;
    $('set-dnd').checked = !dnd();
    $('set-dnd').onchange();
  });
}

// уведомление, что кто-то начал трансляцию
function notifyLive(name) {
  if (!pref('notifyLive') || dnd()) return;
  sounds.live();
  addChat('Система', `${name} начал трансляцию`);
  overlayNotice(`${name} начал трансляцию`);
  if (document.hasFocus()) return;
  if (window.desktop) window.desktop.notify({ title: 'GameStream', body: `${name} начал трансляцию` });
  else if ('Notification' in window && Notification.permission === 'granted') new Notification('GameStream', { body: `${name} начал трансляцию` });
}

// запись трансляции
$('rec').onclick = async () => {
  $('rec').disabled = true;
  try {
    if (isRecording()) {
      await stopRecording();
      addChat('Система', 'Запись сохранена в папке «Видео\\GameStream».');
    } else if (screen) {
      await startRecording(screen);
      addChat('Система', 'Запись идёт. Голос из микрофона в неё не попадает.');
    }
  } catch (e) { addChat('Система', 'Запись не удалась: ' + e.message); }
  $('rec').disabled = false;
  render();
};
setupEmoji({ button: $('emoji-button'), panel: $('emoji-panel'), input: $('text') });
const PRESETS = {
  game: { height: 720, fps: 60, mbps: 5, priority: 'smooth', codec: 'auto' },
  low: { height: 720, fps: 30, mbps: 3, priority: 'balanced' },
  medium: { height: 720, fps: 60, mbps: 6, priority: 'balanced' },
  high: { height: 1080, fps: 60, mbps: 12, priority: 'balanced' },
  max: { height: 1440, fps: 60, mbps: 25, priority: 'balanced' },
};

function load() {
  try {
    $('set-preview').checked = localStorage.getItem('preview') === '1';
    const saved = JSON.parse(localStorage.getItem('quality') || '{}');
    for (const [key, id] of Object.entries(controls)) {
      const options = [...($(id).options || [])].map((o) => o.value);
      if (saved[key] != null && (!options.length || options.includes(String(saved[key])))) $(id).value = saved[key];
    }
  } catch (e) { console.debug(e.message); }
  read();
}

// первая проверка кодеков не тормозит запуск: она делается спустя несколько секунд
let probeTimer = 0, probeFirst = true;
function read() {
  for (const [key, id] of Object.entries(controls)) {
    const value = $(id).value;
    current[key] = ['codec', 'priority', 'audio', 'cursor'].includes(key) ? value : Number(value);
  }
  $('out-mbps').textContent = current.mbps + ' Мбит/с';
  current.preview = $('set-preview').checked;
  clearTimeout(probeTimer);
  probeTimer = setTimeout(() => probeEncoders().catch(console.warn), probeFirst ? 3000 : 0);
  probeFirst = false;
  $('preset').value = Object.keys(PRESETS).find((n) => Object.entries(PRESETS[n]).every(([k, v]) => current[k] === v)) || 'custom';
  try { localStorage.setItem('quality', JSON.stringify(current)); } catch (e) { console.debug(e.message); }
}

// кодек и источник звука меняются только до начала трансляции
function lockSettings() {
  $('set-codec').disabled = $('set-audio').disabled = $('set-cursor').disabled = !!screen;
}

async function changed() {
  read();
  applyBuffer();
  if (!screen) return;
  const video = screen.getVideoTracks()[0];
  video.contentHint = contentHint();
  await video.applyConstraints(videoConstraints()).catch(console.warn);
  retuneAll();
}

for (const id of Object.values(controls)) $(id).onchange = changed;
$('set-preview').onchange = () => {
  current.preview = $('set-preview').checked;
  try { localStorage.setItem('preview', current.preview ? '1' : '0'); } catch (e) { console.debug(e.message); }
  render();
};
$('set-mbps').oninput = () => { $('out-mbps').textContent = $('set-mbps').value + ' Мбит/с'; };
$('preset').onchange = () => {
  const preset = PRESETS[$('preset').value];
  if (!preset) return;
  for (const [key, value] of Object.entries(preset)) $(controls[key]).value = value;
  changed();
};
$('settings-button').onclick = () => togglePanel('settings');
if (window.desktop) $('audio-note').textContent = '«Авто»: при выборе окна передаётся только звук этой программы, при выборе экрана — всё, кроме Discord и этого приложения.';
else {
  // Нативные функции не исчезают из интерфейса браузерного HTML: они видны,
  // но отключены с пометкой «Только Windows». В Electron все элементы активны.
  for (const el of document.querySelectorAll('[data-desktop]')) {
    el.classList.add('desktop-locked');
    for (const control of el.querySelectorAll('input, select, button')) control.disabled = true;
  }
  $('set-audio').options[0].textContent = 'Авто (звук окна или вкладки, если браузер позволяет)';
  $('audio-note').textContent = 'Нативные функции (оверлей, системные эффекты и приоритет игры) работают в приложении Windows. В браузере настройки сохранены, но недоступны.';
}
load();

// буфер у зрителя: больше задержка — меньше рывков
function applyBuffer() {
  if (!room) return;
  // пока гостю выдано удалённое управление, буфер сводится к минимуму: важнее отклик, чем плавность
  const controlling = [...peers.values()].some((p) => p.watching && Object.values(p.controlReceived || {}).some(Boolean));
  for (const { connection } of Object.values(room.getPeers())) {
    for (const receiver of connection?.getReceivers() || []) {
      if ('jitterBufferTarget' in receiver) {
        try { receiver.jitterBufferTarget = controlling ? 0 : (current.buffer || null); } catch (e) { console.debug(e.message); }
      }
      if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = controlling ? 0 : (current.buffer ? current.buffer / 1000 : null);
    }
  }
}

// статистика под каждым видео
setInterval(async () => {
  if (!room) return;
  const connections = room.getPeers();
  const mine = [];
  for (const p of peers.values()) {
    const pc = connections[p.id]?.connection;
    if (!pc) continue;
    if (p.sent) {
      const sender = pc.getSenders().find((x) => x.track && x.track === screen?.getVideoTracks()[0]);
      const line = await describe(sender, 'out', p.id + 'out');
      if (line) mine.push(`${p.name}: ${line}`);
    }
    if (p.watching && tiles.has(p.id)) {
      const track = p.streams.get(p.screenId)?.getVideoTracks()[0];
      const receiver = track && pc.getReceivers().find((x) => x.track === track);
      const line = await describe(receiver, 'in', p.id + 'in');
      const tile = tiles.get(p.id);
      if (tile) tile.stats.textContent = line;
    }
  }
  if (tiles.has(myId)) tiles.get(myId).stats.textContent = mine.join('\n') || 'Пока никто не смотрит';
  else if (screen) $('status').textContent = mine.join(' | ') || 'Вы в эфире, пока никто не смотрит';
  if (screen) {
    const viewers = [...peers.values()].filter((p) => p.sent);
    const n = viewers.map((p) => numbers.get(p.id + 'out')).filter(Boolean);
    let text = `👁 ${viewers.length}`;
    if (n.length) {
      text += ` · ${n.reduce((a, x) => a + x.mbps, 0).toFixed(1)} Мбит/с · ${Math.min(...n.map((x) => x.fps))} FPS`;
      const rtt = Math.max(...n.map((x) => x.rtt ?? 0));
      if (rtt) text += ` · ${rtt} мс`;
    }
    overlayStats(text, n.some((x) => x.limited));
  }
}, 1000);

function parseChat(data) {
  // старые версии присылали просто строку
  if (typeof data === 'string') return { id: null, text: data.slice(0, 2000), img: null };
  if (!data || typeof data !== 'object') return null;
  const text = typeof data.text === 'string' ? data.text.slice(0, 2000) : '';
  const img = validImage(data.img) ? data.img : null;
  return text || img ? { id: validId(data.id) ? data.id : null, text, img } : null;
}

let lastChat = 0;
const chatOutbox = createOutbox();

// локальный показ сообщения не ждёт сеть, но ошибка доставки не теряется
function sendP2P(action, data, label) {
  if (!action) return false;
  const config = roomConfig;
  try {
    chatOutbox.send(action, data).catch((error) => {
      if (roomConfig === config) toast(`Не удалось отправить ${label}: ${error.message}`, 'error');
    });
    return true;
  } catch (error) {
    toast(`Не удалось отправить ${label}: ${error.message}`, 'error');
    return false;
  }
}

$('send').onsubmit = (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || !chatAction) return;
  const now = Date.now();
  if (now - lastChat < 500) return;
  const id = newId();
  if (!sendP2P(chatAction, { id, text }, 'сообщение')) return;
  lastChat = now;
  addMessage({ id, name: $('name').value, text, own: true });
  sounds.sent();
  $('text').value = '';
};

let lastImage = 0;
async function sendImage(file) {
  if (!chatAction || Date.now() - lastImage < 1500) return;
  lastImage = Date.now();
  try {
    const img = await prepareImage(file);
    const id = newId();
    if (!sendP2P(chatAction, { id, text: '', img }, 'изображение')) return;
    addMessage({ id, name: $('name').value, text: '', img, own: true });
    sounds.sent();
  } catch (e) { toast('Не удалось отправить изображение: ' + e.message, 'error'); }
}
const imageOf = (list) => [...(list || [])].find((f) => f.type.startsWith('image/'));
$('attach-button').onclick = () => $('attach-file').click();
$('attach-file').onchange = () => { const f = $('attach-file').files[0]; $('attach-file').value = ''; if (f) sendImage(f); };
$('text').addEventListener('paste', (e) => { const f = imageOf(e.clipboardData?.files); if (f) { e.preventDefault(); sendImage(f); } });
$('chat').addEventListener('dragover', (e) => e.preventDefault());
$('chat').addEventListener('drop', (e) => { e.preventDefault(); const f = imageOf(e.dataTransfer?.files); if (f) sendImage(f); });
setupChat({ myName: () => $('name').value, sendReaction: (r) => sendP2P(reactAction, r, 'реакцию') });
setupMentions({ input: $('text'), list: $('mention-list'), names: () => [...peers.values()].filter((p) => !p.admin).map((p) => p.name) });

// системные сообщения
function addChat(name, text) {
  if (name === 'Система') toast(text, /не удалось|ошиб|недоступ|пропал интернет/i.test(text) ? 'error' : '');
  else addSystem(name, text);
}

// окно громкости: fixed, позиция считается при открытии и не выходит за границы окна
function placeVolumeMenu(button, menu) {
  const gap = 8, edge = 8;
  const rect = button.getBoundingClientRect();
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const left = Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge));
  const below = rect.bottom + gap;
  const up = below + height > window.innerHeight - edge && rect.top - gap - height >= edge;
  const top = up ? rect.top - gap - height : Math.max(edge, Math.min(below, window.innerHeight - height - edge));
  menu.classList.toggle('up', up);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.style.setProperty('--arrow-x', Math.max(14, Math.min(rect.left + rect.width / 2 - left, width - 14)) + 'px');
}
window.addEventListener('resize', () => {
  document.querySelectorAll('.user-volume-pop:not([hidden])').forEach((menu) => placeVolumeMenu(menu.parentElement.querySelector('button'), menu));
});

const rows = new Map();
let userContextMenu = null;
function closeUserContextMenu() {
  if (userContextMenu) userContextMenu.hidden = true;
  document.removeEventListener('pointerdown', outsideUserContextMenu, true);
  document.removeEventListener('keydown', escapeUserContextMenu, true);
}
function outsideUserContextMenu(event) {
  if (userContextMenu && !userContextMenu.contains(event.target)) closeUserContextMenu();
}
function escapeUserContextMenu(event) {
  if (event.key === 'Escape') closeUserContextMenu();
}
function openUserContextMenu(peerId, x, y) {
  const peer = peers.get(peerId);
  if (!peer || peer.admin) return;
  if (!userContextMenu) {
    userContextMenu = document.createElement('div');
    userContextMenu.className = 'user-context-menu';
    userContextMenu.hidden = true;
    document.body.append(userContextMenu);
  }
  userContextMenu.replaceChildren();
  const heading = document.createElement('strong');
  heading.textContent = `Управление: ${peer.name}`;
  userContextMenu.append(heading);
  const labels = { keyboard: 'Клавиатура', mouse: 'Мышь', gamepad: 'Геймпад' };
  for (const type of ['keyboard', 'mouse', 'gamepad']) {
    const granted = peer.control?.[type] === true;
    const supportsRemote = !!peer.ver && !isNewer('2.3.0', peer.ver);
    const available = supportsRemote && !!screen && !!inputStatus.ready && (type !== 'gamepad' || !!inputStatus.gamepad);
    const canGrant = available && !!peer.wanted;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = granted ? 'on' : '';
    button.disabled = !granted && !canGrant;
    button.append(document.createElement('span'));
    button.firstChild.textContent = labels[type];
    const status = document.createElement('small');
    status.textContent = granted ? 'Выдано ✓' : !supportsRemote ? 'Нужна версия 2.3.0+' : type === 'gamepad' && inputStatus.ready && !inputStatus.gamepad ? 'Нужен ViGEm' : !peer.wanted ? 'Сначала Смотреть' : canGrant ? 'Выдать' : 'Недоступно';
    button.append(status);
    button.onclick = () => { closeUserContextMenu(); setRemoteControl(peerId, type, !granted); };
    userContextMenu.append(button);
  }
  const note = document.createElement('p');
  note.textContent = !peer.ver || isNewer('2.3.0', peer.ver) ? 'У участника устаревшая версия. Для управления обеим сторонам нужна GameStream 2.3.0 или новее.' : !screen ? 'Сначала запустите трансляцию.' : !inputStatus.ready ? 'Системное управление доступно только в приложении GameStream для Windows.' : !peer.wanted ? 'Сначала участник должен нажать «Смотреть» на вашей трансляции.' : !inputStatus.gamepad ? 'Для виртуального геймпада нужны ViGEmBus и x64 ViGEmClient.dll рядом с remoteinput.exe. Компонент снят с поддержки.' : 'Управление получит один участник; права на разные устройства можно комбинировать.';
  userContextMenu.append(note);
  userContextMenu.hidden = false;
  const width = userContextMenu.offsetWidth, height = userContextMenu.offsetHeight, edge = 8;
  userContextMenu.style.left = Math.max(edge, Math.min(x, innerWidth - width - edge)) + 'px';
  userContextMenu.style.top = Math.max(edge, Math.min(y, innerHeight - height - edge)) + 'px';
  document.addEventListener('pointerdown', outsideUserContextMenu, true);
  document.addEventListener('keydown', escapeUserContextMenu, true);
}
function setRemoteControl(peerId, type, enabled) {
  const peer = peers.get(peerId);
  if (!peer || !['keyboard', 'mouse', 'gamepad'].includes(type)) return;
  if (!peer.ver || isNewer('2.3.0', peer.ver)) return toast('Для удалённого управления обеим сторонам нужна GameStream 2.3.0 или новее', 'error');
  if (enabled && !screen) return toast('Сначала запустите трансляцию', 'error');
  if (enabled && !peer.wanted) return toast('Сначала участник должен нажать «Смотреть» на вашей трансляции', 'error');
  if (enabled && !inputStatus.ready) return toast('Системное управление доступно в приложении GameStream для Windows', 'error');
  if (enabled && type === 'gamepad' && !inputStatus.gamepad) return toast('Для геймпада нужны ViGEmBus и x64 ViGEmClient.dll рядом с remoteinput.exe', 'error');
  // Не допускаем одновременный ввод от нескольких зрителей.
  let revokedOther = false;
  if (enabled) for (const other of peers.values()) {
    if (other.id === peerId || !Object.values(other.control || {}).some(Boolean)) continue;
    other.control = controlPermissions();
    inputAction?.send({ t: 'permission', types: other.control }, { target: other.id });
    revokedOther = true;
  }
  peer.control = { ...controlPermissions(peer.control), [type]: enabled === true };
  inputAction?.send({ t: 'permission', types: peer.control }, { target: peerId });
  // Освобождаем удерживаемые клавиши/кнопки при любом отзыве прав.
  if (revokedOther || !enabled || !Object.values(peer.control).some(Boolean)) window.desktop?.remoteInput({ t: 'reset' });
  addSystem('Управление', `${labelsForControl(type)} ${enabled ? 'выдано' : 'отозвано'}: ${peer.name}`);
  render();
}
function labelsForControl(type) {
  return ({ keyboard: 'Клавиатура', mouse: 'Мышь', gamepad: 'Геймпад' })[type] || 'Управление';
}
function sendPeerInput(peerId, message) {
  const packet = validateRemoteInput(message);
  if (!packet || !inputAction || !roomConfig) return;
  inputAction.send({ t: 'event', packet }, { target: peerId });
}
function revokeAllRemoteControls() {
  for (const peer of peers.values()) {
    if (!Object.values(peer.control || {}).some(Boolean)) continue;
    peer.control = controlPermissions();
    inputAction?.send({ t: 'permission', types: peer.control }, { target: peer.id });
  }
  window.desktop?.remoteInput({ t: 'reset' });
  closeUserContextMenu();
}
function renderUsers(list) {
  for (const [id, row] of rows) if (!list.some((u) => u.id === id)) { row.item.remove(); rows.delete(id); if (userContextMenu && !userContextMenu.hidden) closeUserContextMenu(); }
  document.querySelectorAll('.user-volume-pop').forEach((menu) => {
    const row = menu.closest('li');
    const user = list.find((entry) => entry.id === row?.dataset.id);
    if (!user) return;
    const audible = user.id !== myId && hasVoice(user.id);
    if (!audible) menu.hidden = true;
  });
  for (const user of list) {
    let row = rows.get(user.id);
    if (!row) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const volume = document.createElement('input');
      Object.assign(volume, { type: 'range', min: 0, max: 200, step: 5 });
      const percent = document.createElement('small');
      const volumeBox = document.createElement('div');
      volumeBox.className = 'user-volume';
      const volumeButton = document.createElement('button');
      volumeButton.type = 'button';
      volumeButton.textContent = '🔊';
      volumeButton.title = 'Настроить громкость участника';
      volumeButton.setAttribute('aria-label', 'Настроить громкость участника');
      const volumeMenu = document.createElement('div');
      volumeMenu.className = 'user-volume-pop';
      volumeMenu.hidden = true;
      const volumeTitle = document.createElement('strong');
      volumeTitle.textContent = 'Громкость участника';
      const volumeLabel = document.createElement('label');
      volumeLabel.append(volumeTitle, volume);
      const volumeActions = document.createElement('div');
      volumeActions.className = 'volume-actions';
      const percentText = document.createElement('span');
      const muteButton = document.createElement('button');
      muteButton.type = 'button';
      muteButton.textContent = 'Без звука';
      muteButton.onclick = () => { volume.value = Number(volume.value) === 0 ? 100 : 0; volume.oninput(); };
      volumeActions.append(percentText, muteButton);
      volumeMenu.append(volumeLabel, volumeActions);
      volumeBox.append(volumeButton, volumeMenu);
      const menuTrigger = document.createElement('button');
      menuTrigger.type = 'button';
      menuTrigger.className = 'user-menu-trigger';
      menuTrigger.textContent = '⋯';
      menuTrigger.title = 'Выдать удалённое управление';
      menuTrigger.setAttribute('aria-label', 'Выдать удалённое управление');
      item.append(label, volumeBox, percent, menuTrigger);
      volumeMenu.onclick = (event) => event.stopPropagation();
      volumeButton.onclick = () => {
        const open = volumeMenu.hidden;
        document.querySelectorAll('.user-volume-pop').forEach((menu) => { menu.hidden = true; });
        volumeMenu.hidden = !open;
        if (open) placeVolumeMenu(volumeButton, volumeMenu);
      };
      volume.oninput = () => { setVolume(user.id, Number(volume.value)); percent.textContent = volume.value + '%'; percentText.textContent = volume.value + '%'; muteButton.textContent = Number(volume.value) === 0 ? 'Включить звук' : 'Без звука'; };
      $('users').append(item);
      row = { item, label, volume, percent, volumeBox, volumeMenu, volumeButton, percentText, muteButton, menuTrigger };
      rows.set(user.id, row);
    }
    row.item.dataset.id = user.id;
    row.item.dataset.initial = [...user.text][0].toUpperCase();
    // устойчивый цвет аватара: из суммы кодов символов id
    let hue = 0;
    for (const char of user.id) hue = (hue * 31 + char.codePointAt(0)) % 360;
    row.item.style.setProperty('--avatar', `hsl(${hue} 45% 45%)`);
    row.label.textContent = user.text;
    const hostPeer = peers.get(user.id);
    row.item.classList.toggle('controlling', !!hostPeer && Object.values(hostPeer.control || {}).some(Boolean));
    row.menuTrigger.hidden = user.id === myId || user.admin;
    row.menuTrigger.disabled = user.id === myId || user.admin;
    row.menuTrigger.onclick = (event) => { event.stopPropagation(); const rect = row.menuTrigger.getBoundingClientRect(); openUserContextMenu(user.id, rect.right, rect.bottom + 5); };
    row.item.oncontextmenu = (event) => { if (user.id === myId || user.admin) return; event.preventDefault(); openUserContextMenu(user.id, event.clientX, event.clientY); };
    const audible = user.id !== myId && hasVoice(user.id);
    row.volumeBox.hidden = !audible;
    row.volumeButton.disabled = !audible;
    if (!audible) row.volumeMenu.hidden = true;
    if (audible) {
      row.volume.setAttribute('aria-label', 'Громкость голоса: ' + user.name);
      row.volume.value = Math.max(0, Math.min(200, volumeOf(user.name)));
      row.percent.textContent = row.volume.value + '%';
      row.percentText.textContent = row.volume.value + '%';
      row.muteButton.textContent = Number(row.volume.value) === 0 ? 'Включить звук' : 'Без звука';
    }
  }
}

// подсветка говорящих
setInterval(() => {
  if (!roomConfig || !document.hasFocus()) return;
  const active = speakers();
  for (const [id, row] of rows) row.item.classList.toggle('speaking', active.has(id));
}, 100);

const tiles = new Map();
function tile(key, options) {
  let t = tiles.get(key);
  if (!t) {
    t = createPlayer(options);
    $('stage').append(t.el);
    tiles.set(key, t);
  }
  return t;
}

function render() {
  if (!roomConfig) return;
  const used = new Set();
  const users = [{ id: myId, name: $('name').value, text: `${$('name').value} (вы) ${micState().on ? '🎤' : '🔇'}${screen ? ' 🔴' : ''}` }];
  if (screen) {
    if (current.preview) {
      used.add(myId);
      tile(myId, { own: true, volumeKey: 'volume:self' }).update('Ваша трансляция', screen, true);
    }
  }
  for (const p of peers.values()) {
    // голос — поток микрофона, номер которого участник сообщил сам
    if (p.admin) { users.push({ id: p.id, name: p.name, text: '🛡 Администратор', admin: true }); continue; }
    setVoice(p.id, p.name, p.micId ? p.streams.get(p.micId) : null);
    users.push({ id: p.id, name: p.name, text: `${p.name} ${p.muted ? '🔇' : '🎤'}${p.screenId ? ' 🔴' : ''}` });
    if (!p.screenId) continue;
    used.add(p.id);
    const toggle = (watching) => () => {
      p.watching = watching;
      signal(p.id, { watch: watching });
      render();
    };
    tile(p.id, { volumeKey: 'volume:' + p.name, onWatch: toggle(true), onStop: toggle(false), quality: viewQuality, onQuality: setViewQuality, qualitySupported: () => !!p.ver && !isNewer('2.1.4', p.ver), control: () => p.watching ? p.controlReceived : controlPermissions(), sendInput: (packet) => sendPeerInput(p.id, packet) })
      .update(p.name, p.watching ? p.streams.get(p.screenId) || null : null, p.watching);
  }
  for (const [key, t] of tiles) if (!used.has(key)) { t.destroy(); tiles.delete(key); }
  const others = [...peers.values()].filter((p) => !p.admin).length;
  if (!screen || !others) $('status').textContent = others ? '' : 'Ждём остальных… (поиск может занять до минуты)';
  renderUsers(users);
  $('switch').hidden = !screen;
  $('rec').hidden = !window.desktop || !screen;
  setIcon($('rec'), 'rec', isRecording() ? 'Остановить запись' : 'Запись');
  $('rec').classList.toggle('danger', isRecording());
  setIcon($('share'), screen ? 'stop' : 'share', screen ? 'Остановить трансляцию' : 'Начать трансляцию');
  $('share').classList.toggle('danger', !!screen);
  const talking = micState().on;
  setIcon($('mic'), talking ? 'mic' : 'micOff', talking ? 'Выключить микрофон' : 'Включить микрофон');
}
