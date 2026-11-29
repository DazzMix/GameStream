// Голос: выбор устройств, «нажми и говори», громкость участников, индикатор речи
const $ = (id) => document.getElementById(id);
const load = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { console.debug(e.message); } };

let context = null;
const audioContext = () => {
  if (!context) { context = new AudioContext(); applySink(); }
  context.resume();
  return context;
};
const sinkListeners = new Set();
export const outputId = () => load('speaker', '');
export function onOutputChange(fn) { sinkListeners.add(fn); }
// переключаем только если устройство действительно другое
export function applyTo(target) {
  if (!target?.setSinkId || (target.sinkId || '') === outputId()) return;
  target.setSinkId(outputId()).catch((e) => console.debug(e.message));
}
function applySink() {
  applyTo(context);
  for (const voice of voices.values()) applyTo(voice.element);
  sinkListeners.forEach((fn) => fn(outputId()));
}

// уровень сигнала с небольшим удержанием, чтобы индикатор не мигал
function meter(track) {
  const ctx = audioContext();
  const source = ctx.createMediaStreamSource(new MediaStream([track]));
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 4096;
  source.connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  let until = 0;
  return {
    source,
    speaking() {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      if (Math.sqrt(sum / data.length) > 0.015) until = performance.now() + 300;
      return track.enabled && performance.now() < until;
    },
    close() { source.disconnect(); },
  };
}

// голоса участников
const voices = new Map(); // peerId -> voice

export function setVoice(id, name, stream) {
  const track = stream?.getAudioTracks()[0];
  const old = voices.get(id);
  if (old && old.track === track) { old.name = name; return; }
  removeVoice(id);
  if (!track) return;
  const element = new Audio();
  element.autoplay = true;
  element.srcObject = new MediaStream([track]);
  applyTo(element);
  const voice = { name, track, element, meter: meter(track), gain: null };
  voices.set(id, voice);
  setVolume(id, volumeOf(name));
}

export function removeVoice(id) {
  const voice = voices.get(id);
  if (!voice) return;
  voice.meter.close();
  voice.gain?.disconnect();
  voice.element.srcObject = null;
  voices.delete(id);
}

export const hasVoice = (id) => voices.has(id);
export const volumeOf = (name) => Math.min(200, Math.max(0, Number(load('voice:' + name, 100)) || 0));

export function setVolume(id, percent) {
  const voice = voices.get(id);
  if (!voice) return;
  save('voice:' + voice.name, percent);
  // до 100% звук идёт обычным путём (так лучше работает эхоподавление), выше — через усилитель
  const boost = percent > 100;
  if (boost && !voice.gain) {
    voice.gain = audioContext().createGain();
    voice.meter.source.connect(voice.gain).connect(context.destination);
  } else if (!boost && voice.gain) {
    voice.meter.source.disconnect(voice.gain);
    voice.gain.disconnect();
    voice.gain = null;
  }
  if (voice.gain) voice.gain.gain.value = percent / 100;
  voice.element.muted = boost;
  voice.element.volume = Math.min(1, percent / 100);
}

// свой микрофон
let micStream = null, on = false, held = false, own = null, releaseTimer = null, changed = () => {};
const mode = () => $('voice-mode').value;
const constraints = () => ({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true,
  ...(load('mic', '') ? { deviceId: { ideal: load('mic', '') } } : {}) } });

export const micState = () => ({ stream: micStream, on });
function gate() {
  const track = micStream?.getAudioTracks()[0];
  if (track) track.enabled = on && (mode() !== 'ptt' || held);
}

export async function toggleMic() {
  if (!micStream) {
    micStream = await navigator.mediaDevices.getUserMedia(constraints());
    on = true;
    own = meter(micStream.getAudioTracks()[0]);
    gate();
    await listDevices();
    return { created: true };
  }
  on = !on;
  audioContext();
  gate();
  return { created: false };
}

async function changeMic(replace) {
  if (!micStream) return;
  const fresh = (await navigator.mediaDevices.getUserMedia(constraints())).getAudioTracks()[0];
  const [old] = micStream.getAudioTracks();
  micStream.removeTrack(old);
  micStream.addTrack(fresh);
  own?.close();
  own = meter(fresh);
  gate();
  await replace(old, fresh, micStream);
  old.stop();
}

export function speakers() {
  const result = new Set();
  if (own?.speaking()) result.add('self');
  for (const [id, voice] of voices) if (voice.meter.speaking()) result.add(id);
  return result;
}

async function listDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const fill = (select, kind, saved, fallback) => {
    const options = [new Option('По умолчанию', '')];
    devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default')
      .forEach((d, i) => options.push(new Option(d.label || `${fallback} ${i + 1}`, d.deviceId)));
    select.replaceChildren(...options);
    select.value = options.some((o) => o.value === saved) ? saved : '';
  };
  fill($('voice-mic'), 'audioinput', load('mic', ''), 'Микрофон');
  fill($('voice-output'), 'audiooutput', load('speaker', ''), 'Устройство');
}

// «нажми и говори»
const MOUSE = { 1: 4, 3: 5, 4: 6 };
export function windowsKey(code) {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].charCodeAt(0);
  if ((m = /^Digit(\d)$/.exec(code))) return 48 + Number(m[1]);
  if ((m = /^Numpad(\d)$/.exec(code))) return 96 + Number(m[1]);
  if ((m = /^F([1-9]|1[0-2])$/.exec(code))) return 111 + Number(m[1]);
  if ((m = /^Mouse([134])$/.exec(code))) return MOUSE[m[1]];
  return { Space: 32, Tab: 9, CapsLock: 20, Backquote: 192, ShiftLeft: 160, ShiftRight: 161,
    ControlLeft: 162, ControlRight: 163, AltLeft: 164, AltRight: 165 }[code] || 0;
}
const keyName = (code) => code.replace(/^Key|^Digit/, '').replace(/^Mouse1$/, 'средняя кнопка мыши')
  .replace(/^Mouse([34])$/, (_, n) => `боковая кнопка мыши ${n - 2}`).replace('Space', 'Пробел');

let key = load('ptt-key', 'KeyV'), choosing = false, global = false;

function press(down) {
  clearTimeout(releaseTimer);
  // короткий хвост, чтобы не обрезать конец фразы
  if (down) { held = true; gate(); } else releaseTimer = setTimeout(() => { held = false; gate(); }, 200);
}

async function watchKey() {
  held = false;
  gate();
  global = false;
  if (!window.desktop) return;
  await window.desktop.stopKey();
  if (mode() === 'ptt') global = await window.desktop.watchKey(windowsKey(key));
}

function showKey() {
  $('voice-key').textContent = choosing ? 'Нажмите клавишу…' : 'Клавиша: ' + keyName(key);
  $('voice-key').closest('label').hidden = mode() !== 'ptt';
}

function choose(code) {
  choosing = false;
  if (code !== 'Escape' && windowsKey(code)) { key = code; save('ptt-key', code); }
  showKey();
  watchKey();
}

// выход из аккаунта: микрофон выключается, слежение за клавишей прекращается
export function resetVoice() {
  for (const id of [...voices.keys()]) removeVoice(id);
  clearTimeout(releaseTimer);
  own?.close();
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = own = null;
  on = held = choosing = global = false;
  window.desktop?.stopKey();
}

// replace(old, fresh, stream) вызывается при смене микрофона во время разговора
let ready = false;
export function setupVoice({ replace, report, onChange }) {
  changed = onChange;
  if (ready) { showKey(); watchKey(); listDevices(); return; }
  ready = true;
  $('voice-mode').value = load('voice-mode', 'open') === 'ptt' ? 'ptt' : 'open';
  $('voice-mode').onchange = () => { save('voice-mode', mode()); showKey(); watchKey(); changed(); };
  $('voice-mic').onchange = () => {
    save('mic', $('voice-mic').value);
    changeMic(replace).catch((e) => report('Не удалось сменить микрофон: ' + e.message));
  };
  $('voice-output').onchange = () => { save('speaker', $('voice-output').value); applySink(); };
  $('voice-output').closest('label').hidden = !('setSinkId' in AudioContext.prototype);
  $('voice-key').onclick = () => { choosing = true; showKey(); };
  const typing = (e) => e.target.matches?.('input:not([type=range]):not([type=checkbox]), textarea');
  addEventListener('keydown', (e) => {
    if (choosing) { e.preventDefault(); return choose(e.code); }
    if (!global && mode() === 'ptt' && e.code === key && !e.repeat && !typing(e)) press(true);
  });
  addEventListener('keyup', (e) => { if (!global && mode() === 'ptt' && e.code === key) press(false); });
  addEventListener('mousedown', (e) => {
    if (choosing && MOUSE[e.button]) { e.preventDefault(); return choose('Mouse' + e.button); }
    if (!global && mode() === 'ptt' && key === 'Mouse' + e.button) press(true);
  });
  addEventListener('mouseup', (e) => { if (!global && mode() === 'ptt' && key === 'Mouse' + e.button) press(false); });
  addEventListener('blur', () => { if (!global && held) press(false); });
  window.desktop?.onKey(press);
  navigator.mediaDevices.addEventListener?.('devicechange', listDevices);
  showKey();
  watchKey();
  listDevices();
}
