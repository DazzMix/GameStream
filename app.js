import { joinRoom } from 'trystero';
import { current, TunedPeerConnection, probeEncoders } from './media.js';
import { parseRelay, newerRelease, RELEASES_PAGE } from './util.js';
import { decorate, setIcon } from './ui.js';
import { createPcmTrack } from './audio.js';
import { describe } from './stats.js';
import { createPlayer } from './player.js';
import { setupVoice, setVoice, removeVoice, hasVoice, volumeOf, setVolume, toggleMic, micState, speakers, resetVoice } from './voice.js';
import * as sounds from './sounds.js';
import { setupEmoji } from './emoji.js';
import { syncOverlay, overlayChat } from './overlay.js';

const $ = (id) => document.getElementById(id);
const peers = new Map();
const myId = 'self';
let room, chatAction, stateAction, watchAction, screen = null;
let roomConfig = null, reconnecting = false, lonelySince = 0;
// чьи трансляции смотрели: после обрыва просмотр возобновится сам
const resume = new Set();
let pcm = null, starting = false;
const myState = () => ({ name: $('name').value, screenId: screen?.id || null, micId: micState().stream?.id || null, muted: !micState().on });
const sendState = (target) => stateAction.send(myState(), target ? { target } : undefined);
const signal = (id, data) => watchAction.send(data.watch, { target: id });

// оформление, версия и проверка обновлений при запуске
decorate();
for (const el of document.querySelectorAll('.version')) el.textContent = 'Версия ' + APP_VERSION;
setTimeout(() => newerRelease(APP_VERSION).then((release) => {
  if (!release) return;
  $('update').hidden = false;
  $('update-text').textContent = `Доступна версия ${release}`;
}), 1500);
$('update-button').onclick = () => {
  if (window.desktop) window.desktop.openReleases();
  else window.open(RELEASES_PAGE, '_blank', 'noopener');
};

// данные ретранслятора хранятся только на этом устройстве
try { $('relay').value = localStorage.getItem('relay') || ''; } catch (e) { console.debug(e.message); }

// последние данные входа
try {
  const saved = JSON.parse(localStorage.getItem('login') || 'null');
  if (saved) {
    $('name').value = saved.name || '';
    $('password').value = saved.password || '';
  }
} catch (e) { console.debug(e.message); }

let leaving = null;
$('login').onsubmit = async (e) => {
  e.preventDefault();
  await leaving;
  try {
    if ($('remember').checked) localStorage.setItem('login', JSON.stringify({ name: $('name').value, password: $('password').value }));
    else localStorage.removeItem('login');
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
  connect();
  setupVoice({
    // трансляция и новые участники получают уже новую дорожку
    replace: (old, fresh) => room.replaceTrack(old, fresh),
    report: (text) => addChat('Система', text),
    onChange: render,
  });

  $('login').hidden = true;
  $('app').hidden = false;
  render();
};

function connect() {
  room = joinRoom(roomConfig, 'main');
  room.onError(() => addChat('Система', 'Не удалось соединиться с участником. Проверьте интернет и пароль.'));
  chatAction = room.makeAction('chat');
  stateAction = room.makeAction('state');
  watchAction = room.makeAction('watch');

  room.onPeerJoin(({ peerId: id }) => {
    getPeer(id);
    sendState(id);
    const { stream } = micState();
    if (stream) room.addStream(stream, { target: id });
    render();
  });
  room.onPeerLeave(({ peerId: id }) => {
    if (peers.get(id)?.watching) resume.add(id);
    removeVoice(id);
    peers.delete(id);
    retuneAll();
    render();
  });
  room.onPeerStream((stream, { peerId }) => {
    getPeer(peerId).streams.set(stream.id, stream);
    setTimeout(applyBuffer, 0);
    // при смене окна дорожки меняются внутри того же потока
    stream.onaddtrack = () => { setTimeout(applyBuffer, 0); render(); };
    stream.onremovetrack = () => render();
    render();
  });
  stateAction.onMessage((s, { peerId }) => {
    const p = getPeer(peerId);
    const restarted = p.screenId !== s.screenId;
    Object.assign(p, { name: String(s.name).slice(0, 32), screenId: s.screenId, micId: s.micId, muted: !!s.muted });
    if (!p.screenId) p.watching = false;
    if (p.screenId && resume.delete(peerId)) { p.watching = true; signal(peerId, { watch: true }); }
    else if (p.watching && restarted) signal(peerId, { watch: true });
    render();
  });
  watchAction.onMessage((watch, { peerId }) => {
    const p = getPeer(peerId);
    p.wanted = !!watch;
    updateScreenFor(p);
    retuneAll();
  });
  chatAction.onMessage((text, { peerId }) => {
    const name = getPeer(peerId).name, message = String(text).slice(0, 2000);
    addChat(name, message);
    overlayChat(name, message);
    sounds.received();
  });
}

// заново входим в сеть: после обрыва интернета старые соединения не оживают
async function reconnect(reason) {
  if (!roomConfig || reconnecting || !navigator.onLine) return;
  reconnecting = true;
  lonelySince = 0;
  if (reason) addChat('Система', reason);
  for (const [id, p] of peers) {
    if (p.watching) resume.add(id);
    removeVoice(id);
  }
  peers.clear();
  render();
  const config = roomConfig;
  try {
    await Promise.race([room.leave(), new Promise((r) => setTimeout(r, 3000))]);
    // пока отключались, пользователь мог выйти
    if (roomConfig === config) connect();
  } catch (e) {
    console.warn(e.message);
    addChat('Система', 'Не удалось переподключиться: ' + e.message);
  }
  reconnecting = false;
  render();
}
addEventListener('offline', () => { if (roomConfig) addChat('Система', 'Пропал интернет. Переподключусь, когда он вернётся.'); });
addEventListener('online', () => setTimeout(() => reconnect('Интернет вернулся, переподключаюсь…'), 1500));

// если все участники пропали и не возвращаются, пробуем войти заново
let hadPeers = false;
setInterval(() => {
  if (!roomConfig) return;
  if (peers.size) { hadPeers = true; lonelySince = 0; return; }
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
  $('log').replaceChildren();
  $('settings').hidden = $('voice-settings').hidden = true;
  $('app').hidden = true;
  $('login').hidden = false;
  leaving = Promise.race([old.leave(), new Promise((r) => setTimeout(r, 3000))]).catch(console.warn);
}
$('logout').onclick = logout;

function getPeer(id) {
  let p = peers.get(id);
  if (!p) {
    p = { id, name: 'Игрок', screenId: null, micId: null, muted: true, streams: new Map(),
      sent: null, watching: false, wanted: false };
    peers.set(id, p);
  }
  return p;
}

// экран отправляется только тем, кто нажал «Смотреть»
function updateScreenFor(p) {
  const live = p.wanted && screen;
  if (live && p.sent !== screen) {
    p.sent = screen;
    Promise.resolve(room.addStream(screen, { target: p.id })).then(() => tune(p.id)).catch(console.warn);
  } else if (!live && p.sent) {
    room.removeStream(p.sent, { target: p.id });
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
      e.scaleResolutionDownBy = current.height && height ? Math.max(1, height / current.height) : 1;
      params.degradationPreference = { smooth: 'maintain-framerate', sharp: 'maintain-resolution' }[current.priority] || 'balanced';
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
const contentHint = () => current.priority === 'sharp' ? 'detail' : 'motion';
const rawAudio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

// выбор экрана или окна в приложении
function pickSource() {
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
      video: videoConstraints(),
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
    video: videoConstraints(),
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
  }[status] || 'Не удалось захватить звук без Discord, трансляция идёт без звука (' + status.replace(/^error /, '') + ').';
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
        next = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints(), audio: current.audio === 'system' ? rawAudio : false });
        if (pcm && screen === active) await window.desktop.startAudio(id);
      }
    } else next = await capture();
    if (next && screen === active) { await replaceTracks(next); syncOverlay(true); }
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
    if (old && fresh) await room.replaceTrack(old, fresh);
    else resync = true;
    old?.stop();
  }
  const video = stream.getVideoTracks()[0];
  video.contentHint = contentHint();
  video.onended = stopShare;
  if (resync) for (const p of peers.values()) if (p.sent === stream) await room.addStream(stream, { target: p.id });
  retuneAll();
}

function stopShare() {
  if (!screen) return;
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
    if (created) room.addStream(micState().stream);
  } catch (e) { return addChat('Система', 'Микрофон недоступен: ' + e.message); }
  sendState();
  render();
};

$('voice-button').onclick = () => { $('voice-settings').hidden = !$('voice-settings').hidden; $('settings').hidden = true; };

// расширенные настройки
const controls = { height: 'set-height', fps: 'set-fps', mbps: 'set-mbps', total: 'set-total', codec: 'set-codec',
  priority: 'set-priority', audio: 'set-audio', audioKbps: 'set-audio-kbps', buffer: 'set-buffer' };
// приоритет игры хранится отдельной галочкой
try { $('set-game').checked = localStorage.getItem('gameFirst') === '1'; } catch (e) { console.debug(e.message); }
const applyPriority = () => window.desktop?.setLowPriority(!!(screen && $('set-game').checked));
$('set-game').onchange = () => {
  try { localStorage.setItem('gameFirst', $('set-game').checked ? '1' : '0'); } catch (e) { console.debug(e.message); }
  applyPriority();
};
// оверлей с чатом поверх игры, вспышка и звуки чата
const flags = { overlay: 'set-overlay', flash: 'set-flash', ring: 'set-ring', sndIn: 'set-snd-in', sndOut: 'set-snd-out' };
function loadFlags() {
  try {
    const saved = JSON.parse(localStorage.getItem('chatFx') || '{}');
    for (const [key, id] of Object.entries(flags)) if (typeof saved[key] === 'boolean') $(id).checked = saved[key];
    if (Number.isFinite(saved.volume)) $('set-snd-vol').value = Math.min(100, Math.max(0, saved.volume));
  } catch (e) { console.debug(e.message); }
}
function applyFlags() {
  sounds.options.incoming = $('set-snd-in').checked;
  sounds.options.outgoing = $('set-snd-out').checked;
  sounds.options.volume = Number($('set-snd-vol').value) / 100;
  $('out-snd').textContent = $('set-snd-vol').value + '%';
  try {
    localStorage.setItem('chatFx', JSON.stringify({ ...Object.fromEntries(Object.entries(flags).map(([k, id]) => [k, $(id).checked])), volume: Number($('set-snd-vol').value) }));
  } catch (e) { console.debug(e.message); }
}
loadFlags();
applyFlags();
for (const id of Object.values(flags)) $(id).onchange = () => { applyFlags(); if (id === 'set-overlay') syncOverlay(!!screen); };
$('set-snd-vol').oninput = applyFlags;
$('set-snd-vol').onchange = () => sounds.preview();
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
    current[key] = ['codec', 'priority', 'audio'].includes(key) ? value : Number(value);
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
  $('set-codec').disabled = $('set-audio').disabled = !!screen;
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
$('settings-button').onclick = () => { $('settings').hidden = !$('settings').hidden; $('voice-settings').hidden = true; };
if (window.desktop) $('audio-note').textContent = '«Авто»: при выборе окна передаётся только звук этой программы, при выборе экрана — всё, кроме Discord и этого приложения.';
else {
  $('set-game').closest('label').hidden = true;
  for (const el of document.querySelectorAll('[data-desktop]')) el.hidden = true;
  $('set-audio').options[0].textContent = 'Авто (звук окна или вкладки, если браузер позволяет)';
  $('audio-note').textContent = 'Браузер не умеет исключать Discord. Для этого нужно приложение для Windows.';
}
load();

// буфер у зрителя: больше задержка — меньше рывков
function applyBuffer() {
  if (!room) return;
  for (const { connection } of Object.values(room.getPeers())) {
    for (const receiver of connection?.getReceivers() || []) {
      if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = current.buffer || null;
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
}, 1000);

$('send').onsubmit = (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  chatAction.send(text);
  addChat($('name').value, text);
  sounds.sent();
  $('text').value = '';
};

function addChat(name, text) {
  const line = document.createElement('p');
  const b = document.createElement('b');
  b.textContent = name + ': ';
  line.append(b, text);
  $('log').append(line);
  $('log').scrollTop = $('log').scrollHeight;
}

const rows = new Map();
function renderUsers(list) {
  for (const [id, row] of rows) if (!list.some((u) => u.id === id)) { row.item.remove(); rows.delete(id); }
  for (const user of list) {
    let row = rows.get(user.id);
    if (!row) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const volume = document.createElement('input');
      Object.assign(volume, { type: 'range', min: 0, max: 200, step: 5 });
      const percent = document.createElement('small');
      item.append(label, volume, percent);
      volume.oninput = () => { setVolume(user.id, Number(volume.value)); percent.textContent = volume.value + '%'; };
      $('users').append(item);
      row = { item, label, volume, percent };
      rows.set(user.id, row);
    }
    row.item.dataset.id = user.id;
    row.item.dataset.initial = [...user.text][0].toUpperCase();
    row.label.textContent = user.text;
    const audible = user.id !== myId && hasVoice(user.id);
    row.volume.hidden = row.percent.hidden = !audible;
    if (audible) {
      row.volume.setAttribute('aria-label', 'Громкость голоса: ' + user.name);
      row.volume.value = volumeOf(user.name);
      row.percent.textContent = row.volume.value + '%';
    }
  }
}

// подсветка говорящих
setInterval(() => {
  if (!roomConfig) return;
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
    setVoice(p.id, p.name, p.micId ? p.streams.get(p.micId) : null);
    users.push({ id: p.id, name: p.name, text: `${p.name} ${p.muted ? '🔇' : '🎤'}${p.screenId ? ' 🔴' : ''}` });
    if (!p.screenId) continue;
    used.add(p.id);
    const toggle = (watching) => () => {
      p.watching = watching;
      signal(p.id, { watch: watching });
      render();
    };
    tile(p.id, { volumeKey: 'volume:' + p.name, onWatch: toggle(true), onStop: toggle(false) })
      .update(p.name, p.watching ? p.streams.get(p.screenId) || null : null, p.watching);
  }
  for (const [key, t] of tiles) if (!used.has(key)) { t.destroy(); tiles.delete(key); }
  if (!screen || !peers.size) $('status').textContent = peers.size ? '' : 'Ждём остальных… (поиск может занять до минуты)';
  renderUsers(users);
  $('switch').hidden = !screen;
  setIcon($('share'), screen ? 'stop' : 'share', screen ? 'Остановить трансляцию' : 'Начать трансляцию');
  $('share').classList.toggle('danger', !!screen);
  const talking = micState().on;
  setIcon($('mic'), talking ? 'mic' : 'micOff', talking ? 'Выключить микрофон' : 'Включить микрофон');
}
