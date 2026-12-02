// Свой проигрыватель: кнопки поверх видео, громкость до 200%, полный экран
import { setIcon } from './ui.js';
import { applyTo, onOutputChange } from './voice.js';
import { CONTROL_TYPES, keyCodeToVk, validateRemoteInput } from './remote.js';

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

export function createPlayer({ own, volumeKey, onWatch, onStop, quality = () => 0, onQuality, qualitySupported = () => true, control = () => ({}), sendInput }) {
  const el = make('div', 'tile player');
  const video = make('video');
  video.autoplay = video.playsInline = video.muted = true; // звук идёт через усилитель ниже
  const top = make('div', 'top');
  const live = make('span', 'live', 'В ЭФИРЕ');
  const label = make('span', 'title');
  top.append(live, label);
  const stats = make('small', 'stats');
  const controlHint = make('div', 'control-hint');
  controlHint.hidden = true;
  el.tabIndex = 0;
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
  el.append(video, top, stats, controlHint, watch, bar, menu);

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
  let isWatching = false;
  let windowActive = document.hasFocus() && !document.hidden;
  let controlState = Object.fromEntries(CONTROL_TYPES.map((name) => [name, false]));
  let gamepadTimer = null, lastGamepadState = null, mouseCaptured = false, pointerLocked = false;
  let mouseFrame = null, pendingMouseX = 0, pendingMouseY = 0;
  const pressedMouse = new Set();
  let sentRemoteInput = false;
  const permissions = () => {
    try { return control() || {}; } catch { return {}; }
  };
  const allowed = (type) => !own && isWatching && controlState[type] === true && (type !== 'gamepad' || windowActive);
  const sendRemote = (message) => {
    const packet = validateRemoteInput(message);
    if (!packet || typeof sendInput !== 'function') return;
    sendInput(packet);
    if (packet.t === 'reset') sentRemoteInput = false;
    else sentRemoteInput = true;
  };
  const resetRemote = () => {
    if (mouseFrame !== null) cancelAnimationFrame(mouseFrame);
    mouseFrame = null;
    pendingMouseX = pendingMouseY = 0;
    if (sentRemoteInput || pressedMouse.size || lastGamepadState !== null) sendRemote({ t: 'reset' });
    pressedMouse.clear();
    mouseCaptured = false;
    lastGamepadState = null;
  };
  const keyboardFocused = () => document.activeElement === el || document.pointerLockElement === el;
  const isRemoteSurface = (event) => {
    const target = event.target;
    if (target === el || target === video) return true;
    if (!(target instanceof Element) || !el.contains(target)) return false;
    return !target.closest('.bar, .watch, .qmenu, .top, .control-hint');
  };
  // F8 — режим игры: мышь захватывается и передаётся смещением (для шутеров); без него курсор передаётся точной позицией
  let gameMode = false;
  const setGameMode = (on) => {
    gameMode = on;
    if (on) {
      try {
        const result = el.requestPointerLock({ unadjustedMovement: true });
        result?.catch?.(() => { try { el.requestPointerLock(); } catch { /* недоступно */ } });
      } catch { try { el.requestPointerLock(); } catch { /* недоступно */ } }
    } else if (document.pointerLockElement === el) document.exitPointerLock?.();
    updateControlHint();
  };
  const keyEvent = (event, down) => {
    if (event.code === 'F8' && allowed('mouse') && keyboardFocused()) {
      event.preventDefault();
      if (down && !event.repeat) setGameMode(!gameMode);
      return;
    }
    if (!allowed('keyboard') || !keyboardFocused()) return;
    const vk = keyCodeToVk(event.code);
    if (!vk) return;
    event.preventDefault();
    event.stopPropagation();
    sendRemote({ t: 'key', vk, down });
    if (down && event.code === 'Escape' && document.pointerLockElement === el) document.exitPointerLock?.();
  };
  const onKeyDown = (event) => keyEvent(event, true);
  const onKeyUp = (event) => keyEvent(event, false);
  const buttonIndex = (button) => button >= 0 && button <= 4 ? button : null;
  const onPointerDown = (event) => {
    wake();
    if (event.pointerType === 'touch' || !isRemoteSurface(event)) return;
    el.focus({ preventScroll: true });
    updateControlHint();
    if (!allowed('mouse')) return;
    const button = buttonIndex(event.button);
    if (!gameMode && document.pointerLockElement !== el) { const point = absPoint(event); if (point) sendRemote({ t: 'abs', ...point }); }
    if (button !== null && !pressedMouse.has(button)) {
      pressedMouse.add(button);
      mouseCaptured = true;
      sendRemote({ t: 'button', button, down: true });
      event.preventDefault();
    }
  };
  // положение курсора в долях видимой картинки (с учётом чёрных полос object-fit: contain)
  const absPoint = (event) => {
    const box = video.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!box.width || !box.height || !vw || !vh) return null;
    const k = Math.min(box.width / vw, box.height / vh);
    const w = vw * k, h = vh * k;
    const x = (event.clientX - (box.left + (box.width - w) / 2)) / w;
    const y = (event.clientY - (box.top + (box.height - h) / 2)) / h;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  };
  let pendingAbs = null;
  const onPointerUp = (event) => {
    if (!allowed('mouse') || !mouseCaptured) return;
    const button = buttonIndex(event.button);
    if (button !== null && pressedMouse.has(button)) {
      pressedMouse.delete(button);
      sendRemote({ t: 'button', button, down: false });
    }
    if (!pressedMouse.size) mouseCaptured = false;
  };
  const onPointerMove = (event) => {
    wake();
    if (event.pointerType === 'touch' || !allowed('mouse')) return;
    const locked = document.pointerLockElement === el;
    if (!locked && !isRemoteSurface(event) && !pressedMouse.size) return;
    if (locked) {
      pendingMouseX += Number(event.movementX) || 0;
      pendingMouseY += Number(event.movementY) || 0;
    } else pendingAbs = absPoint(event);
    if (mouseFrame === null) mouseFrame = requestAnimationFrame(() => {
      mouseFrame = null;
      const dx = pendingMouseX, dy = pendingMouseY, point = pendingAbs;
      pendingMouseX = pendingMouseY = 0; pendingAbs = null;
      if (!allowed('mouse')) return;
      if (point) sendRemote({ t: 'abs', ...point });
      else if (dx || dy) sendRemote({ t: 'move', dx, dy });
    });
  };
  const onWheel = (event) => {
    if (!allowed('mouse') || !isRemoteSurface(event)) return;
    const multiplier = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 120 : 1;
    const delta = -Math.round(event.deltaY * multiplier);
    if (delta) { event.preventDefault(); sendRemote({ t: 'wheel', delta }); }
  };
  const onContextMenu = (event) => { if (allowed('mouse') && isRemoteSurface(event)) event.preventDefault(); };
  const onPointerLockChange = () => {
    const locked = document.pointerLockElement === el;
    if (pointerLocked && !locked) { resetRemote(); gameMode = false; }
    pointerLocked = locked;
    updateControlHint();
  };
  const onWindowBlur = () => { windowActive = false; resetRemote(); syncGamepad(); };
  const onWindowFocus = () => { windowActive = !document.hidden; syncGamepad(); };
  const onVisibilityChange = () => {
    windowActive = !document.hidden && document.hasFocus();
    if (!windowActive) resetRemote();
    syncGamepad();
  };
  function pollGamepad() {
    if (!allowed('gamepad')) return;
    let gamepad = null;
    try { gamepad = [...(navigator.getGamepads?.() || [])].find((item) => item?.connected) || null; } catch { /* unsupported or blocked */ }
    if (!gamepad) {
      if (lastGamepadState !== null) sendRemote({ t: 'gamepad', buttons: Array(17).fill(0), axes: Array(4).fill(0) });
      lastGamepadState = null;
      return;
    }
    const buttons = Array.from({ length: 17 }, (_, index) => {
      const button = gamepad?.buttons?.[index];
      return button ? Math.max(0, Math.min(1, Number(button.value) || (button.pressed ? 1 : 0))) : 0;
    });
    const axes = Array.from({ length: 4 }, (_, index) => Math.max(-1, Math.min(1, Number(gamepad?.axes?.[index]) || 0)));
    const state = JSON.stringify([...buttons, ...axes].map((value) => Math.round(value * 100) / 100));
    if (state !== lastGamepadState) {
      sendRemote({ t: 'gamepad', buttons, axes });
      lastGamepadState = state;
    }
  }
  function syncGamepad() {
    if (allowed('gamepad')) {
      if (gamepadTimer === null) gamepadTimer = setInterval(pollGamepad, 33);
    } else if (gamepadTimer !== null) {
      clearInterval(gamepadTimer);
      gamepadTimer = null;
      if (lastGamepadState !== null) {
        sendRemote({ t: 'gamepad', buttons: Array(17).fill(0), axes: Array(4).fill(0) });
        lastGamepadState = null;
      }
    }
  }
  function updateControlHint() {
    const active = Object.values(controlState).some(Boolean) && isWatching;
    controlHint.hidden = !active;
    if (!active) return;
    const parts = [];
    if (allowed('keyboard')) parts.push(keyboardFocused() ? 'клавиатура' : 'кликните по видео для клавиатуры');
    if (allowed('mouse')) parts.push(pointerLocked ? 'режим игры: мышь захвачена (F8 или Esc — выйти)' : 'мышь по позиции (F8 — режим игры для шутеров)');
    if (allowed('gamepad')) parts.push('геймпад');
    controlHint.textContent = `Удалённое управление: ${parts.join(' · ')}`;
  }
  const onWindowPointerUp = (event) => onPointerUp(event);
  el.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointerup', onWindowPointerUp, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('pointerlockchange', onPointerLockChange);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('focus', onWindowFocus);
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('contextmenu', onContextMenu);

  if (own) el.classList.add('show-stats');
  const toggleFull = () => (document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen?.() ?? video.webkitEnterFullscreen?.());
  full.onclick = toggleFull;
  video.ondblclick = (event) => { if (allowed('mouse')) { event.preventDefault(); return; } toggleFull(); };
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
  el.onpointermove = wake;
  el.onfocusin = wake;
  wake();
  applyVolume();

  return {
    el, video, stats,
    update(title, stream, watching) {
      label.textContent = title;
      const wasActive = Object.values(controlState).some(Boolean) && isWatching;
      const nextState = permissions();
      controlState = Object.fromEntries(CONTROL_TYPES.map((name) => [name, nextState[name] === true]));
      isWatching = !own && watching && !!stream;
      const hasControl = Object.values(controlState).some(Boolean) && isWatching;
      if (wasActive && !hasControl) resetRemote();
      if ((!controlState.mouse || !isWatching) && document.pointerLockElement === el) document.exitPointerLock?.();
      if (controlState.gamepad && !isWatching && gamepadTimer !== null) { clearInterval(gamepadTimer); gamepadTimer = null; }
      syncGamepad();
      updateControlHint();
      el.classList.toggle('remote-control', hasControl);
      el.classList.toggle('remote-mouse', isWatching && controlState.mouse);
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
      resetRemote();
      if (document.pointerLockElement === el) document.exitPointerLock?.();
      if (gamepadTimer !== null) clearInterval(gamepadTimer);
      document.removeEventListener('pointerup', onWindowPointerUp, true);
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onContextMenu);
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
