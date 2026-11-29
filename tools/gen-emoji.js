// Собирает src/emoji-data.json из emojibase-data (Unicode/CLDR, русские названия).
// Запуск: node tools/gen-emoji.js   (нужен только при обновлении списка смайликов)
const fs = require('fs');
const data = require('emojibase-data/ru/data.json');
const { groups } = require('emojibase-data/ru/messages.json');

const order = groups.filter((g) => g.key !== 'component').sort((a, b) => a.order - b.order);
const index = new Map(order.map((g, i) => [g.order, i]));
const items = [];
for (const e of data) {
  if (!index.has(e.group)) continue; // компоненты (тона кожи, волосы) отдельно не нужны
  const item = [e.emoji, [e.label, ...(e.tags || [])].join(' ').toLowerCase(), index.get(e.group), e.version];
  // оттенки кожи: только варианты, где у всех людей один тон
  const tones = [];
  for (const s of e.skins || []) {
    const t = [].concat(s.tone);
    if (t.every((x) => x === t[0])) tones[t[0] - 1] = s.emoji;
  }
  if (tones.length === 5 && tones.every(Boolean)) item.push(tones);
  items.push(item);
}
fs.writeFileSync('src/emoji-data.json', JSON.stringify({ groups: order.map((g) => g.message), items }));
console.log(items.length, 'смайликов');
