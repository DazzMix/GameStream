// Оформление: значки (Lucide), шрифт заголовков (Unbounded), анимированный логотип
import share from 'lucide-static/icons/monitor-up.svg';
import stop from 'lucide-static/icons/square.svg';
import mic from 'lucide-static/icons/mic.svg';
import micOff from 'lucide-static/icons/mic-off.svg';
import settings from 'lucide-static/icons/settings-2.svg';
import windows from 'lucide-static/icons/app-window.svg';
import volume from 'lucide-static/icons/volume-2.svg';
import muted from 'lucide-static/icons/volume-x.svg';
import info from 'lucide-static/icons/info.svg';
import pip from 'lucide-static/icons/picture-in-picture-2.svg';
import full from 'lucide-static/icons/maximize.svg';
import download from 'lucide-static/icons/download.svg';
import logout from 'lucide-static/icons/log-out.svg';
import smile from 'lucide-static/icons/smile.svg';
import sparkles from 'lucide-static/icons/sparkles.svg';
import rec from 'lucide-static/icons/circle-dot.svg';
import attach from 'lucide-static/icons/paperclip.svg';
import logo from './logo.svg';
import cyrillic from '@fontsource/unbounded/files/unbounded-cyrillic-600-normal.woff2';
import latin from '@fontsource/unbounded/files/unbounded-latin-600-normal.woff2';
import onestCyrillic from '@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2';
import onestLatin from '@fontsource-variable/onest/files/onest-latin-wght-normal.woff2';

const icons = { share, stop, mic, micOff, settings, windows, volume, muted, info, pip, full, download, logout, smile, sparkles, rec, attach };

// значок и подпись; без подписи кнопка остаётся только со значком
export function setIcon(button, name, label = '') {
  const key = name + '|' + label;
  if (button.dataset.icon === key) return;
  button.dataset.icon = key;
  button.innerHTML = icons[name];
  if (label) button.append(Object.assign(document.createElement('span'), { textContent: label }));
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
export { reduced };

// устойчивый цвет по имени: хеш строки -> оттенок 0..359
export function nameHue(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}
// анимация логотипа стоит, пока окно не в фокусе (например, во время игры): так она ничего не рисует впустую
export function pauseLogos(paused) {
  for (const svg of document.querySelectorAll('[data-logo] svg')) {
    if (paused || reduced) svg.pauseAnimations(); else svg.unpauseAnimations();
  }
}

export function decorate() {
  const face = (url, range) => `@font-face { font-family: Unbounded; font-weight: 600; font-display: swap; src: url(${url}) format('woff2'); unicode-range: ${range}; }`;
  const onestFace = (url, range) => `@font-face { font-family: OnestVariable; font-weight: 100 900; font-display: swap; src: url(${url}) format('woff2'); unicode-range: ${range}; }`;
  document.head.append(Object.assign(document.createElement('style'), {
    textContent: face(cyrillic, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116') + face(latin, 'U+0000-00FF, U+2000-206F')
      + onestFace(onestCyrillic, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116') + onestFace(onestLatin, 'U+0000-00FF, U+2000-206F'),
  }));
  for (const el of document.querySelectorAll('[data-logo]')) {
    el.innerHTML = logo;
    if (reduced) el.querySelector('svg').pauseAnimations();
  }
  for (const el of document.querySelectorAll('[data-button]')) setIcon(el, el.dataset.button, el.textContent.trim());
}
