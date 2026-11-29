// Тосты: краткие уведомления сверху экрана — сами исчезают, закрываются кликом
import { animate } from 'motion';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_VISIBLE = 3;
let box = null;

function dismiss(el) {
  if (!el.isConnected) return;
  const gone = () => el.remove();
  if (reduced) gone();
  else animate(el, { opacity: [1, 0], y: [0, -8] }, { duration: 0.18, ease: 'easeIn' }).then(gone);
}

export function toast(text, kind = '') {
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = text;
  el.onclick = () => dismiss(el);
  box.append(el);
  while (box.children.length > MAX_VISIBLE) box.firstElementChild.remove();
  if (!reduced) animate(el, { opacity: [0, 1], y: [-10, 0] }, { type: 'spring', stiffness: 380, damping: 26 });
  setTimeout(() => dismiss(el), kind === 'error' ? 7000 : 4500);
}
