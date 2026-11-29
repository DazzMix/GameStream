// Настройки панели «Чат и оверлей»: хранятся на этом устройстве
const KEY = 'prefs';
const fields = () => [...document.querySelectorAll('#fx-settings [data-pref]')];

export function pref(key) {
  const el = document.querySelector(`#fx-settings [data-pref="${key}"]`);
  return el.type === 'checkbox' ? el.checked : el.value;
}
export const num = (key) => Number(pref(key));

export function setupPrefs(onChange) {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const el of fields()) {
      const v = saved[el.dataset.pref];
      if (v == null) continue;
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.tagName === 'SELECT' ? [...el.options].some((o) => o.value === String(v)) : true) el.value = v;
    }
  } catch (e) { console.debug(e.message); }
  const save = (key) => {
    try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(fields().map((el) => [el.dataset.pref, el.type === 'checkbox' ? el.checked : el.value])))); } catch (e) { console.debug(e.message); }
    onChange(key);
  };
  for (const el of fields()) el.addEventListener(el.type === 'range' ? 'input' : 'change', () => save(el.dataset.pref));
  onChange(null);
}
