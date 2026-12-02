export const RELEASES_PAGE = 'https://github.com/DazzMix/GameStream/releases/latest';
const API = 'https://api.github.com/repos/DazzMix/GameStream/releases?per_page=20';

// «адрес:порт|логин|пароль»
export function parseRelay(text) {
  const [host, username, credential, extra] = String(text).split('|').map((p) => p.trim());
  const match = /^(?<hostname>[\w.-]+):(?<port>\d{1,5})$/.exec(host);
  const port = Number(match?.groups?.port);
  if (extra !== undefined || !username || !credential || !match || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { urls: [`turn:${host}?transport=udp`, `turn:${host}?transport=tcp`], username, credential };
}

export function isNewer(candidate, current) {
  const parts = (v) => /(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''))?.slice(1).map(Number);
  const a = parts(candidate), b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// номер более новой версии или null; без сети и без релизов молчит
export async function newerRelease(current) {
  try {
    const response = await fetch(API, { signal: AbortSignal.timeout(5000), headers: { Accept: 'application/vnd.github+json' } });
    if (!response.ok) return null;
    // версия берётся из тега, названия релиза или имён файлов («v2.1.0», «Version_2.1.0»)
    const found = (await response.json()).filter((r) => r && !r.draft)
      .map((r) => [r.tag_name, r.name, ...(r.assets || []).map((a) => a.name), r.body].map((t) => /(\d+\.\d+\.\d+)/.exec(String(t ?? ''))?.[1]).find(Boolean))
      .filter((v) => v && isNewer(v, current)).sort((a, b) => (isNewer(a, b) ? -1 : 1));
    return found[0] || null;
  } catch (e) {
    console.debug(e.message);
    return null;
  }
}
