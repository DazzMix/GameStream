// Лента чата: сообщения, упоминания, реакции, картинки
import { animate } from 'motion';
import { nameHue } from './ui.js';
const $ = (id) => document.getElementById(id);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
export const MAX_IMAGE = 3_500_000; // символов в data-URL
const IMAGE_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12);
export const validId = (id) => typeof id === 'string' && /^[\w-]{1,24}$/.test(id);
export const validImage = (src) => typeof src === 'string' && src.length <= MAX_IMAGE && IMAGE_RE.test(src);

// «@имя» или «@все»
export function mentions(text, name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`@(?:${escaped}|все|all|everyone)(?![\\p{L}\\d])`, 'iu').test(String(text));
}

const messages = new Map(); // id -> { el, reacts: Map(эмодзи -> Set(имён)) }
let hooks = { myName: () => '', sendReaction: () => {} };
export const setupChat = (h) => { hooks = h; };

function scroll() { $('log').scrollTop = $('log').scrollHeight; }

export function clearChat() { messages.clear(); $('log').replaceChildren(); }

export function addSystem(name, text) {
  const line = document.createElement('p');
  const b = document.createElement('b');
  b.textContent = name + ': ';
  line.append(b, text);
  $('log').append(line);
  scroll();
  return line;
}

export function addMessage({ id, name, text, img, mention, own }) {
  const line = document.createElement('p');
  line.className = 'msg' + (own ? ' own' : '');
  if (mention) line.classList.add('mention');
  const b = document.createElement('b');
  b.textContent = name + ': ';
  // имя автора в его фирменном цвете
  b.style.color = `hsl(${nameHue(name)} 70% 72%)`;
  line.append(b);
  if (text) line.append(text);
  if (img) {
    const image = document.createElement('img');
    image.className = 'chat-img';
    image.src = img;
    image.alt = 'Изображение';
    image.onclick = () => { $('viewer-img').src = img; $('viewer').showModal(); };
    image.onload = scroll;
    line.append(document.createElement('br'), image);
  }
  const reacts = document.createElement('span');
  reacts.className = 'reacts';
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'react-add';
  add.title = 'Реакция';
  add.setAttribute('aria-label', 'Поставить реакцию');
  add.textContent = '☺';
  add.onclick = (e) => { e.stopPropagation(); togglePicker(line, id); };
  line.append(reacts, add);
  $('log').append(line);
  if (validId(id)) messages.set(id, { el: line, reacts: new Map(), box: reacts });
  while ($('log').children.length > 300) {
    const first = $('log').firstElementChild;
    for (const [key, m] of messages) if (m.el === first) messages.delete(key);
    first.remove();
  }
  scroll();
  return line;
}

function togglePicker(line, id) {
  const old = line.querySelector('.react-pop');
  document.querySelectorAll('.react-pop').forEach((el) => el.remove());
  if (old) return;
  const pop = document.createElement('span');
  pop.className = 'react-pop';
  for (const e of QUICK) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = e;
    b.onclick = (ev) => { ev.stopPropagation(); pop.remove(); toggleReaction(id, e); };
    pop.append(b);
  }
  line.append(pop);
}
document.addEventListener('click', () => document.querySelectorAll('.react-pop').forEach((el) => el.remove()));

// моя реакция: поставить или убрать
export function toggleReaction(id, emoji) {
  const me = hooks.myName();
  const on = !messages.get(id)?.reacts.get(emoji)?.has(me);
  if (Date.now() - (messages.get(id)?.lastReact || 0) < 500) return;
  const m = messages.get(id);
  if (m) m.lastReact = Date.now();
  setReaction(id, emoji, me, on);
  hooks.sendReaction({ id, emoji, on });
}

export function setReaction(id, emoji, who, on) {
  const m = messages.get(id);
  if (!m || typeof emoji !== 'string' || [...emoji].length > 8) return;
  let set = m.reacts.get(emoji);
  if (on && !set && m.reacts.size >= 16) return;
  if (!set) m.reacts.set(emoji, (set = new Set()));
  if (on) set.add(who); else set.delete(who);
  if (!set.size) m.reacts.delete(emoji);
  const me = hooks.myName();
  m.box.replaceChildren(...[...m.reacts].map(([e, names]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'react' + (names.has(me) ? ' mine' : '');
    b.textContent = `${e} ${names.size}`;
    b.title = [...names].join(', ');
    b.onclick = () => toggleReaction(id, e);
    return b;
  }));
  const mine = [...m.box.children].find((x) => x.classList.contains('mine'));
  if (mine && !reduced) animate(mine, { scale: [0.5, 1.25, 1] }, { type: 'spring', stiffness: 550, damping: 14 });
}

// сжимает картинку для отправки; gif остаётся как есть, чтобы не потерять анимацию
export async function prepareImage(file) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('поддерживаются png, jpeg, gif и webp');
  const read = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('не удалось прочитать файл'));
    r.readAsDataURL(blob);
  });
  if (file.type === 'image/gif') {
    const url = await read(file);
    if (url.length > MAX_IMAGE) throw new Error('gif слишком большой (до 2,5 МБ)');
    return url;
  }
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * k));
  canvas.height = Math.max(1, Math.round(bitmap.height * k));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  for (const quality of [0.85, 0.7, 0.5]) {
    const url = canvas.toDataURL('image/webp', quality);
    if (url.length <= MAX_IMAGE) return url;
  }
  throw new Error('изображение слишком большое');
}

// подсказка «@имя» при вводе
export function setupMentions({ input, list, names }) {
  const hide = () => { list.hidden = true; list.replaceChildren(); };
  const fragment = () => {
    const before = input.value.slice(0, input.selectionStart ?? input.value.length);
    return /(?:^|\s)@([^\s@]*)$/.exec(before);
  };
  function insert(name) {
    const m = fragment();
    if (!m) return;
    const end = input.selectionStart;
    const start = end - m[1].length - 1;
    input.setRangeText('@' + name + ' ', start, end, 'end');
    hide();
    input.focus();
  }
  input.addEventListener('input', () => {
    const m = fragment();
    if (!m) return hide();
    const q = m[1].toLowerCase();
    const found = [...new Set([...names(), 'все'])].filter((n) => n.toLowerCase().startsWith(q) && n.toLowerCase() !== q).slice(0, 6);
    if (!found.length) return hide();
    list.replaceChildren(...found.map((n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '@' + n;
      b.onmousedown = (e) => { e.preventDefault(); insert(n); };
      return b;
    }));
    list.hidden = false;
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'Tab') { e.preventDefault(); list.firstElementChild?.dispatchEvent(new MouseEvent('mousedown', { cancelable: true })); }
    else if (e.key === 'Escape') hide();
  });
  input.addEventListener('blur', hide);
}
