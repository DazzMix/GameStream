// Оверлей с чатом поверх игры (только в приложении для Windows)
import { extractEmoji } from './emoji.js';

const available = () => !!window.desktop?.overlayShow;
let shown = false;

// показывать оверлей, пока идёт трансляция и стоит галочка; повторный вызов переносит его на нужный монитор
export function syncOverlay(streaming) {
  if (!available()) return;
  const want = !!streaming && document.getElementById('set-overlay').checked;
  if (want) window.desktop.overlayShow();
  else if (shown) window.desktop.overlayHide();
  shown = want;
}

const checked = (id) => document.getElementById(id).checked;
const isBulb = (e) => e.replace(/\uFE0F/g, '') === '💡';

export function overlayChat(name, text) {
  if (!shown) return;
  let emoji = extractEmoji(text);
  // 💡 в чате — вспышка, как от светошумовой гранаты в CS:GO; сама лампочка при этом не прыгает
  const flash = checked('set-flash') && emoji.some(isBulb);
  if (flash) emoji = emoji.filter((e) => !isBulb(e));
  window.desktop.overlayChat({ name, text, emoji, flash, ring: flash && checked('set-ring') });
}
