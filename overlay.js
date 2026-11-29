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

export function overlayChat(name, text) {
  if (shown) window.desktop.overlayChat({ name, text, emoji: extractEmoji(text) });
}
