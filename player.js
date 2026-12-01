// Свой проигрыватель: кнопки поверх видео, громкость до 200%, полный экран
import { setIcon } from './ui.js';
import { applyTo, onOutputChange } from './voice.js';

// звук трансляций идёт на выбранное устройство вывода
const toOutput = () => applyTo(context);
onOutputChange(toOutput);

let context = null;
const load = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { console.debug(e.message); } };

const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
};

// качество просмотра: 0 — авто (как настроил стример и подстраивается по сети)
export const QUALITIES = [[0, 'Авто'], [360, '360p'], [480, '480p'], [720, '720p'], [1080, '1080p'], [1440, '2K (1440p)'], [2160, '4K (2160p)']];

export function createPlayer({ own, volumeKey, onWatch, onStop, quality = () => 0, onQuality, qualitySupported = () => true }) {
  const el = make('div', 'tile player');
  const video = make('video');
  video.autoplay = video.playsInline = video.muted = true; // звук идёт через усилитель ниже
  const top = make('div', 'top');
  const live = make('span', 'live', 'В ЭФИРЕ');
  const label = make('span', 'title');
  top.append(live, label);
  const stats = make('small', 'stats');
  const watch = make('button', 'watch', 'Смотреть');
  const bar = make('div', 'bar');
  const mute = make('button');
  const slider = make('input', 'volume');
  Object.assign(slider, { type: 'range', min: 0, max: 200, step: 5 });
  slider.setAttribute('aria-label', 'Громкость');
  const percent = make('span', 'percent');
  const spacer = make('span', 'spacer');
  const gear = make('button');
  const info = make('button');
  const pip = make('button');
  const full = make('button');
  setIcon(gear, 'settings');
  setIcon(info, 'info');
  setIcon(pip, 'pip');
  setIcon(full, 'full');
  const stop = make('button', 'stop', 'Перестать смотреть');
  mute.title = 'Выключить звук';
  for (const b of [mute]) b.setAttribute('aria-label', 'Выключить звук');
  info.setAttribute('aria-label', 'Статистика'); pip.setAttribute('aria-label', 'Окно поверх других'); full.setAttribute('aria-label', 'Во весь экран'); info.title = 'Статистика'; pip.title = 'Окно поверх других'; full.title = 'Во весь экран';
  if (!own) bar.append(mute, slider, percent);
  gear.setAttribute('aria-label', 'Качество просмотра'); gear.title = 'Качество просмотра';
  if (!own) bar.append(spacer, gear, info, pip, full);
  else bar.append(spacer, info, pip, full);
  if (!own) bar.append(stop);
  const menu = make('div', 'qmenu');
  menu.hidden = true;
  el.append(video, top, stats, watch, bar, menu);

  const saved = Number(load(volumeKey, 100));
  let volume = Number.isFinite(saved) ? Math.min(200, Math.max(0, saved)) : 100;
  let muted = false, source = null, gain = null, trackId = null;

  function applyVolume() {
    if (gain) gain.gain.value = muted ? 0 : volume / 100;
    slider.value = volume;
    percent.textContent = volume + '%';
    setIcon(mute, muted || !volume ? 'muted' : 'volume');
  }
  function disconnect() {
    source?.disconnect();
    gain?.disconnect();
    source = gain = trackId = null;
  }
  function setAudio(stream) {
    const track = own ? null : stream?.getAudioTracks()[0];
    slider.disabled = mute.disabled = !track;
    if ((track?.id || null) === trackId) return;
    disconnect();
    if (!track) return;
    if (!context) { context = new AudioContext(); toOutput(); }
    context.resume();
    source = context.createMediaStreamSource(new MediaStream([track]));
    gain = context.createGain();
    source.connect(gain).connect(context.destination);
    trackId = track.id;
    applyVolume();
  }

  slider.oninput = () => { volume = Number(slider.value); muted = false; save(volumeKey, volume); context?.resume(); applyVolume(); };
  mute.onclick = () => { muted = !muted; context?.resume(); applyVolume(); };
  info.onclick = () => el.classList.toggle('show-stats');
  const closeMenu = () => {
    menu.hidden = true;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escape, true);
  };
  const outside = (e) => { if (!menu.contains(e.target) && !gear.contains(e.target)) closeMenu(); };
  const escape = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
  gear.onclick = () => {
    if (!menu.hidden) return closeMenu();
    const current = Number(quality()) || 0;
    menu.replaceChildren(make('h4', '', 'Качество просмотра'), ...QUALITIES.map(([value, name]) => {
      const item = make('button', value === current ? 'on' : '');
      item.append(make('span', '', name), make('span', '', value === current ? '✓' : ''));
      item.onclick = () => { closeMenu(); if (value !== current) onQuality?.(value); };
      return item;
    }), make('p', qualitySupported() ? '' : 'warn', qualitySupported() ? 'Не выше, чем разрешил стример в своих настройках.' : 'У стримера старая версия приложения (нужна 2.1.4 или новее): выбор качества на него не действует, оно подстраивается само.'));
    menu.hidden = false;
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    wake();
  };
  if (own) el.classList.add('show-stats');
  const toggleFull = () => (document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen?.() ?? video.webkitEnterFullscreen?.());
  full.onclick = toggleFull;
  video.ondblclick = toggleFull;
  pip.hidden = !document.pictureInPictureEnabled;
  pip.onclick = () => (document.pictureInPictureElement === video ? document.exitPictureInPicture() : video.requestPictureInPicture()).catch(console.warn);
  watch.onclick = () => { if (!context) { context = new AudioContext(); toOutput(); } context.resume(); onWatch?.(); };
  stop.onclick = () => onStop?.();

  // панель прячется, когда мышь не двигается
  let timer;
  const wake = () => {
    el.classList.remove('idle');
    clearTimeout(timer);
    timer = setTimeout(() => (menu.hidden ? el.classList.add('idle') : wake()), 2500);
  };
  el.onpointermove = el.onpointerdown = wake;
  el.onfocusin = wake;
  wake();
  applyVolume();

  return {
    el, video, stats,
    update(title, stream, watching) {
      label.textContent = title;
      watch.hidden = own || watching;
      bar.hidden = !watching && !own;
      el.classList.toggle('waiting', !stream);
      const key = stream ? stream.getTracks().map((t) => t.id).join() : '';
      if (video.srcObject !== (stream || null) || (own && video.dataset.tracks !== key)) video.srcObject = stream || null;
      video.dataset.tracks = key;
      setAudio(stream);
      if (!watching && !own) stats.textContent = '';
    },
    destroy() {
      clearTimeout(timer);
      closeMenu();
      disconnect();
      if (document.fullscreenElement === el) document.exitFullscreen().catch(console.warn);
      if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(console.warn);
      video.srcObject = null;
      el.remove();
    },
  };
}
