// Панель администратора: вход по имени и паролю DazzAdmin.
// Центрального сервера нет, поэтому панель подключается к комнатам по их паролям
// (можно к нескольким сразу) и управляет участниками через P2P-действие 'admin'.
// Защита номинальная: фраза входа лежит в клиенте, а баны действуют, пока панель открыта.
import { joinRoom } from 'trystero';
import { TunedPeerConnection } from './media.js';
import { parseRelay } from './util.js';
import { leaveWithTimeout } from './reconnect.js';
import { toast } from './toast.js';

export const ADMIN_PHRASE = 'DazzAdmin';
const APP_ID = 'game-stream-7f3c91ab52e4';
const BANS_KEY = 'adminBans';
const FOREVER = 3650 * 24 * 60; // минут
const $ = (id) => document.getElementById(id);

// ---- чистые функции (проверяются в test/unit.mjs) ----
export const nameKey = (name) => String(name ?? '').trim().toLowerCase();
export const activeBans = (list, now = Date.now()) => (Array.isArray(list) ? list : [])
  .filter((b) => b && typeof b.name === 'string' && Number(b.until) > now);
export const findBan = (list, name, now = Date.now()) => activeBans(list, now).find((b) => nameKey(b.name) === nameKey(name)) || null;
export const addBan = (list, name, minutes, now = Date.now()) => [
  ...activeBans(list, now).filter((b) => nameKey(b.name) !== nameKey(name)),
  { name: String(name).slice(0, 32), until: now + Math.min(minutes, FOREVER) * 60000 },
];
export const removeBan = (list, name) => (Array.isArray(list) ? list : []).filter((b) => nameKey(b.name) !== nameKey(name));
export const minutesLeft = (until, now = Date.now()) => Math.max(1, Math.ceil((until - now) / 60000));
export function formatSpan(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} ч ${m} мин` : m ? `${m} мин` : `${s} с`;
}
export const formatUntil = (until) => until - Date.now() > 365 * 24 * 3600 * 1000 ? 'навсегда' : 'до ' + new Date(until).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

// ---- состояние ----
const rooms = [];
let counter = 0, session = null, tick = null, queued = false;
let bans = [];
const loadBans = () => { try { bans = activeBans(JSON.parse(localStorage.getItem(BANS_KEY) || '[]')); } catch (e) { bans = []; console.debug(e.message); } };
const saveBans = () => { try { localStorage.setItem(BANS_KEY, JSON.stringify(bans)); } catch (e) { console.debug(e.message); } };

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el[key] = value;
    else if (key === 'text') el.textContent = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) el.append(child);
  return el;
}

// ---- диалог вместо prompt/confirm (в Electron prompt не работает) ----
const DURATIONS = [['10 минут', 10], ['1 час', 60], ['24 часа', 1440], ['7 дней', 10080], ['Навсегда', FOREVER]];
function ask({ title, hint = '', text = null, required = false, durations = null, confirm = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const dialog = $('adm-dialog'), area = $('adm-text'), select = $('adm-minutes');
    $('adm-title').textContent = title;
    $('adm-hint').textContent = hint;
    area.hidden = text === null;
    area.value = '';
    area.placeholder = text || '';
    $('adm-minutes-label').hidden = !durations;
    select.replaceChildren(...(durations || []).map(([label, value]) => h('option', { value, text: label })));
    const ok = $('adm-ok');
    ok.textContent = confirm;
    ok.classList.toggle('danger', danger);
    ok.classList.toggle('primary', !danger);
    dialog.returnValue = '';
    $('adm-form').onsubmit = (e) => {
      if (e.submitter?.value === 'ok' && required && !area.value.trim()) { e.preventDefault(); area.focus(); }
    };
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? { text: area.value.trim().slice(0, 300), minutes: Number(select.value) || 0 } : null), { once: true });
    dialog.showModal();
    if (text !== null) area.focus();
  });
}

// ---- комнаты ----
function log(r, text) {
  r.chat.push({ sys: true, text, at: Date.now() });
  if (r.chat.length > 200) r.chat.shift();
}

function kick(r, p, reason = '', minutes = 0) {
  r.admin.send({ cmd: 'kick', reason, minutes }, { target: p.id });
}

function enforce(r, p) {
  if (p.admin || !p.name) return;
  const ban = findBan(bans, p.name);
  if (r.lockedUntil > Date.now()) {
    kick(r, p, 'Комната закрыта администратором', minutesLeft(r.lockedUntil));
    log(r, `Закрыта: ${p.name} не пропущен`);
  } else if (ban) {
    kick(r, p, 'Вам запрещён вход', minutesLeft(ban.until));
    log(r, `Бан: ${p.name} отключён`);
  }
}

function connectRoom(password) {
  const config = { appId: APP_ID, password, rtcPolyfill: TunedPeerConnection };
  if (session.relay) config.turnConfig = [session.relay];
  if (typeof TEST_RELAYS !== 'undefined') config.relayConfig = { urls: TEST_RELAYS };
  const r = { id: ++counter, password, config, peers: new Map(), chat: [], lockedUntil: 0, chatOpen: false, status: 'connecting', room: null };
  rooms.push(r);
  join(r);
  return r;
}

function join(r) {
  const room = joinRoom(r.config, 'main');
  r.room = room;
  r.peers.clear();
  r.status = 'connecting';
  const state = room.makeAction('state');
  const chat = room.makeAction('chat');
  r.admin = room.makeAction('admin');
  room.makeAction('react');
  room.makeAction('watch');
  room.onError(() => { if (r.room === room) { r.status = 'error'; draw(); } });
  room.onPeerJoin(({ peerId: id }) => {
    if (r.room !== room) return;
    r.status = 'ok';
    r.peers.set(id, { id, name: null, screenId: null, micId: null, muted: true, since: Date.now(), admin: false });
    r.admin.send({ t: 'hi' }, { target: id });
    draw();
  });
  room.onPeerLeave(({ peerId: id }) => {
    if (r.room !== room) return;
    const p = r.peers.get(id);
    if (p?.name && !p.admin) log(r, `${p.name} вышел`);
    r.peers.delete(id);
    draw();
  });
  state.onMessage((s, { peerId }) => {
    if (r.room !== room || !s || typeof s !== 'object') return;
    const p = r.peers.get(peerId);
    if (!p || p.admin) return;
    const first = !p.name;
    Object.assign(p, { name: String(s.name ?? 'Игрок').slice(0, 32), screenId: s.screenId || null, micId: s.micId || null, muted: !!s.muted });
    if (first) log(r, `${p.name} вошёл`);
    enforce(r, p);
    draw();
  });
  r.admin.onMessage((msg, { peerId }) => {
    if (r.room !== room) return;
    const p = r.peers.get(peerId);
    if (p && msg?.t === 'hi') { p.admin = true; p.name = 'Администратор'; draw(); }
  });
  chat.onMessage((data, { peerId }) => {
    if (r.room !== room) return;
    const text = typeof data === 'string' ? data : typeof data?.text === 'string' ? data.text : '';
    const has = text || data?.img;
    if (!has) return;
    r.chat.push({ name: r.peers.get(peerId)?.name || 'Игрок', text: text.slice(0, 500) || '🖼 изображение', at: Date.now() });
    if (r.chat.length > 200) r.chat.shift();
    draw();
  });
}

async function leaveRoom(r) {
  const room = r.room;
  r.room = null;
  await leaveWithTimeout(room);
}

async function dropRoom(r) {
  rooms.splice(rooms.indexOf(r), 1);
  draw();
  await leaveRoom(r);
}

async function reconnectRoom(r) {
  await leaveRoom(r);
  join(r);
  draw();
}

// ---- действия ----
async function actKick(r, p) {
  const a = await ask({ title: `Отключить «${p.name}»`, hint: 'Участник будет отключён, но сможет войти снова.', text: 'Причина (необязательно)', confirm: 'Отключить', danger: true });
  if (!a) return;
  kick(r, p, a.text);
  log(r, `Отключён: ${p.name}`);
  draw();
}
async function actBan(r, p) {
  const a = await ask({ title: `Заблокировать «${p.name}»`, hint: 'Бан по нику: пока панель открыта, при входе с этим ником участника сразу отключит.', text: 'Причина (необязательно)', durations: DURATIONS, confirm: 'Заблокировать', danger: true });
  if (!a) return;
  bans = addBan(bans, p.name, a.minutes);
  saveBans();
  kick(r, p, a.text || 'Вам запрещён вход', a.minutes);
  log(r, `Бан: ${p.name} (${formatUntil(findBan(bans, p.name).until)})`);
  draw();
}
function actStop(r, p) { r.admin.send({ cmd: 'stop' }, { target: p.id }); log(r, `Остановлена трансляция: ${p.name}`); draw(); }
function actMute(r, p) { r.admin.send({ cmd: 'mute' }, { target: p.id }); log(r, `Выключен микрофон: ${p.name}`); draw(); }
async function actSay(r, p) {
  const a = await ask({ title: p ? `Сообщение для «${p.name}»` : 'Объявление для всей комнаты', text: 'Текст сообщения', required: true, confirm: 'Отправить' });
  if (!a) return;
  r.admin.send({ cmd: 'say', text: a.text }, p ? { target: p.id } : undefined);
  log(r, `${p ? 'Личное сообщение → ' + p.name : 'Объявление'}: ${a.text}`);
  draw();
}
async function actClose(r) {
  const a = await ask({ title: 'Закрыть комнату', hint: 'Все будут отключены, а новые входы отклонятся, пока панель открыта.', text: 'Причина (необязательно)', durations: [['5 минут', 5], ['15 минут', 15], ['1 час', 60], ['24 часа', 1440]], confirm: 'Закрыть', danger: true });
  if (!a) return;
  r.lockedUntil = Date.now() + (a.minutes || 5) * 60000;
  for (const p of r.peers.values()) if (!p.admin) kick(r, p, a.text || 'Комната закрыта администратором', a.minutes || 5);
  log(r, 'Комната закрыта');
  draw();
}
function actOpen(r) { r.lockedUntil = 0; log(r, 'Комната снова открыта'); draw(); }
function actUnban(name) { bans = removeBan(bans, name); saveBans(); draw(); }

// ---- отрисовка ----
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; paint(); });
}

const button = (label, onclick, cls = '', title = '') => h('button', { type: 'button', class: cls, onclick, title: title || label, text: label });

function userRow(r, p) {
  const flags = [];
  if (p.admin) flags.push(h('span', { class: 'adm-tag', text: '🛡 админ' }));
  else if (!p.name) flags.push(h('span', { class: 'adm-tag', text: 'подключается…' }));
  else {
    if (p.screenId) flags.push(h('span', { class: 'adm-tag live', text: '🔴 в эфире' }));
    flags.push(h('span', { class: 'adm-tag', text: p.micId ? (p.muted ? '🔇 микрофон выкл.' : '🎤 говорит') : '🔇 без микрофона' }));
    if (findBan(bans, p.name)) flags.push(h('span', { class: 'adm-tag live', text: 'в бане' }));
  }
  const actions = p.admin || !p.name ? [] : [
    button('Написать', () => actSay(r, p)),
    button('Стоп', () => actStop(r, p), '', 'Остановить трансляцию'),
    button('Мут', () => actMute(r, p), '', 'Выключить микрофон'),
    button('Кик', () => actKick(r, p), 'danger'),
    button('Бан', () => actBan(r, p), 'danger'),
  ];
  return h('div', { class: 'adm-user' },
    h('div', { class: 'adm-who' }, h('strong', { text: p.name || 'Игрок' }), h('small', { text: `${formatSpan(Date.now() - p.since)} · id ${p.id.slice(0, 6)}` })),
    h('div', { class: 'adm-flags' }, flags),
    h('div', { class: 'adm-actions' }, actions));
}

function roomCard(r) {
  const people = [...r.peers.values()];
  const members = people.filter((p) => !p.admin);
  const live = members.filter((p) => p.screenId).length;
  const locked = r.lockedUntil > Date.now();
  const status = r.status === 'error' ? 'ошибка соединения' : r.status === 'connecting' ? 'поиск участников…' : `${members.length} уч. · в эфире ${live}`;
  const chat = h('div', { class: 'adm-chat' }, r.chat.slice(-60).map((m) => h('div', { class: m.sys ? 'sys' : '' },
    h('time', { text: new Date(m.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) + ' ' }),
    m.sys ? m.text : [h('b', { text: m.name + ': ' }), m.text])));
  const details = h('details', { class: 'adm-log', open: r.chatOpen, ontoggle: (e) => { r.chatOpen = e.target.open; } },
    h('summary', { text: `Чат и события (${r.chat.length})` }), chat);
  queueMicrotask(() => { chat.scrollTop = chat.scrollHeight; });
  return h('div', { class: 'adm-room' + (locked ? ' locked' : '') },
    h('div', { class: 'adm-head' },
      h('div', {}, h('h3', { text: `Комната ${r.id}` }), h('small', { text: status + (locked ? ` · 🔒 закрыта ${formatUntil(r.lockedUntil)}` : '') })),
      h('div', { class: 'adm-actions' },
        button('Объявление', () => actSay(r, null)),
        locked ? button('Открыть', () => actOpen(r)) : button('Закрыть комнату', () => actClose(r), 'danger'),
        button('↻', () => reconnectRoom(r), '', 'Переподключиться'),
        button('Отключиться', () => dropRoom(r), '', 'Перестать следить за комнатой'))),
    members.length || people.length ? h('div', { class: 'adm-users' }, people.map((p) => userRow(r, p))) : h('p', { class: 'adm-empty', text: r.status === 'connecting' ? 'Ищем участников… это может занять до минуты.' : 'В комнате никого нет.' }),
    details);
}

function paint() {
  if (!session) return;
  const all = rooms.flatMap((r) => [...r.peers.values()].filter((p) => !p.admin));
  $('adm-summary').textContent = `Комнат: ${rooms.length} · участников: ${all.length} · в эфире: ${all.filter((p) => p.screenId).length}`;
  $('adm-rooms').replaceChildren(...(rooms.length ? rooms.map(roomCard) : [h('p', { class: 'adm-empty', text: 'Введите пароль комнаты сверху, чтобы подключиться к ней. Можно подключить несколько комнат.' })]));
  bans = activeBans(bans);
  $('adm-bans').hidden = !bans.length;
  $('adm-bans-list').replaceChildren(...bans.map((b) => h('div', { class: 'adm-ban' }, h('strong', { text: b.name }), h('small', { text: formatUntil(b.until) }), button('Разбанить', () => actUnban(b.name)))));
}

// ---- вход и выход ----
export function openAdmin({ relayText = '' } = {}) {
  const relay = relayText ? parseRelay(relayText) : null;
  session = { relay };
  loadBans();
  $('login').hidden = true;
  $('admin').hidden = false;
  $('adm-pass').value = '';
  paint();
  tick = setInterval(paint, 5000);
  $('adm-pass').focus();
}

$('adm-add').onsubmit = (e) => {
  e.preventDefault();
  const password = $('adm-pass').value;
  if (!password) return;
  if (rooms.some((r) => r.password === password)) { toast('Эта комната уже подключена'); return; }
  $('adm-pass').value = '';
  connectRoom(password);
  draw();
};

$('adm-exit').onclick = async () => {
  if (!session) return;
  const left = rooms.splice(0).map(leaveRoom);
  session = null;
  clearInterval(tick);
  $('admin').hidden = true;
  $('login').hidden = false;
  $('password').value = '';
  $('adm-rooms').replaceChildren();
  await Promise.allSettled(left);
};
