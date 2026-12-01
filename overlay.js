// Оверлей с чатом поверх игры (только в приложении для Windows)
import { extractEmoji } from './emoji.js';
import { pref, num } from './prefs.js';

const available = () => !!window.desktop?.overlayShow;
let shown = false;

// смайлик → особый эффект на весь экран
const EFFECTS = { '💡': 'flash', '💣': 'bomb', '❄': 'snow', '🎉': 'confetti' };

export function pushConfig() {
  if (!available()) return;
  window.desktop.overlayConfig({ corner: pref('corner'), scale: num('size'), opacity: num('opacity'), life: num('life'), stats: pref('ostats') });
}

// показывать оверлей, пока идёт трансляция и стоит галочка; повторный вызов переносит его на нужный монитор
export function syncOverlay(streaming) {
  if (!available()) return;
  const want = !!streaming && pref('overlay');
  if (want) { window.desktop.overlayShow(); pushConfig(); }
  else if (shown) window.desktop.overlayHide();
  shown = want;
}

export function overlayChat(name, text, { mention = false, dnd = false } = {}) {
  if (!shown) return;
  let emoji = dnd ? [] : extractEmoji(text);
  const fx = [];
  // смайлики с эффектами не прыгают: вместо этого играет эффект (вспышка, взрыв, снег, конфетти)
  if (pref('effects') && !dnd) {
    emoji = emoji.filter((e) => {
      const effect = EFFECTS[e.replace(/️/g, '')];
      if (!effect) return true;
      if (!fx.includes(effect)) fx.push(effect);
      return false;
    });
  }
  window.desktop.overlayChat({ name, text, emoji, fx, ring: pref('ring') && !dnd, volume: num('fxVol') / 100, mention });
}

export const overlayStats = (text, warn) => { if (shown && pref('ostats')) window.desktop.overlayStats({ text, warn }); };
export const overlayNotice = (text) => { if (shown) window.desktop.overlayNotice(text); };
