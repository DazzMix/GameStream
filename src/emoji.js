// Панель смайликов для чата: весь список Unicode (русские названия), поиск, оттенки кожи, недавние
import data from './emoji-data.json';

const FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
const TAB_ICONS = ['😀', '🧑', '🐻', '🍔', '✈️', '⚽', '💡', '🔣', '🏳️'];
const TONES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];
const RECENT_MAX = 24;
const SEARCH_MAX = 300;

// смайлики из текста сообщения (для «прыгающих» смайликов на экране)
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function extractEmoji(text, limit = 8) {
  const found = [];
  for (const { segment } of segmenter.segment(String(text))) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|⃣/u.test(segment)) found.push(segment);
    if (found.length >= limit) break;
  }
  return found;
}

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (e) { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.debug(e.message); } },
};

// старые системы не умеют рисовать новые смайлики: прячем те, что превратятся в «квадратики»
let visible = null;
function supported() {
  if (visible) return visible;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = '32px ' + FONT;
  const base = ctx.measureText('😀').width;
  const ok = (e) => Math.abs(ctx.measureText(e).width - base) < base * 0.25;
  const samples = new Map();
  for (const item of data.items) {
    const list = samples.get(item[3]) || [];
    if (list.length < 5) list.push(item[0]);
    samples.set(item[3], list);
  }
  const good = new Set();
  for (const [version, list] of samples) if (list.filter(ok).length * 2 >= list.length) good.add(version);
  visible = good.size ? (item) => good.has(item[3]) : () => true;
  return visible;
}

export function setupEmoji({ button, panel, input }) {
  const search = Object.assign(document.createElement('input'), { type: 'search', placeholder: 'Поиск смайликов', autocomplete: 'off' });
  search.setAttribute('aria-label', 'Поиск смайликов');
  const tabs = document.createElement('div');
  tabs.className = 'emoji-tabs';
  const tones = document.createElement('div');
  tones.className = 'emoji-tones';
  const grid = document.createElement('div');
  grid.className = 'emoji-grid';
  panel.append(search, tabs, grid, tones);

  let tab = 0; // 0 — недавние, дальше группы
  let tone = Number(store.get('emoji-tone', 0)) || 0;
  let recent = store.get('emoji-recent', []);
  if (!Array.isArray(recent)) recent = [];

  const tabButtons = ['🕘', ...TAB_ICONS].map((icon, i) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: icon, title: i ? data.groups[i - 1] : 'Недавние' });
    b.setAttribute('aria-label', b.title);
    b.onclick = () => { tab = i; search.value = ''; draw(); };
    tabs.append(b);
    return b;
  });
  const toneButtons = TONES.map((icon, i) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: icon, title: i ? 'Оттенок кожи ' + i : 'Без оттенка' });
    b.setAttribute('aria-label', b.title);
    b.onclick = () => { tone = i; store.set('emoji-tone', i); draw(); };
    tones.append(b);
    return b;
  });

  const face = (item) => (tone && item[4] ? item[4][tone - 1] : item[0]);
  const byBase = new Map(data.items.map((item) => [item[0], item]));

  function draw() {
    const q = search.value.trim().toLowerCase();
    const ok = supported();
    let list;
    if (q) {
      const words = q.split(/\s+/);
      list = data.items.filter((item) => ok(item) && words.every((w) => item[1].includes(w))).slice(0, SEARCH_MAX);
    } else if (tab === 0) list = recent.map((e) => byBase.get(e)).filter(Boolean);
    else list = data.items.filter((item) => item[2] === tab - 1 && ok(item));
    tabButtons.forEach((b, i) => b.classList.toggle('on', !q && i === tab));
    toneButtons.forEach((b, i) => b.classList.toggle('on', i === tone));
    grid.replaceChildren(...list.map((item) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = face(item);
      b.dataset.base = item[0];
      return b;
    }));
    if (!list.length) grid.append(Object.assign(document.createElement('p'), { textContent: q ? 'Ничего не найдено' : 'Здесь появятся ваши последние смайлики' }));
    grid.scrollTop = 0;
  }

  function insert(base, text) {
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    if (input.value.length - (end - start) + text.length > input.maxLength) return;
    input.setRangeText(text, start, end, 'end');
    input.focus();
    recent = [base, ...recent.filter((e) => e !== base)].slice(0, RECENT_MAX);
    store.set('emoji-recent', recent);
  }

  grid.onclick = (e) => {
    const b = e.target.closest('button');
    if (b) insert(b.dataset.base, b.textContent);
  };
  search.oninput = draw;

  const close = () => { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); };
  button.setAttribute('aria-expanded', 'false');
  button.onclick = () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (tab === 0 && !recent.length) tab = 1;
    draw();
    search.focus();
  };
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !button.contains(e.target)) close(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); input.focus(); } });
  return { close };
}
