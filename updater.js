// Автообновление портативной версии: скачивает GameStream.exe из последнего релиза и подменяет им запущенный файл
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const REPO = 'DazzMix/GameStream';
// весь список, а не /latest: релизы бывают помечены как предварительные и называются как угодно
const API = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
const ASSET = 'GameStream.exe';
const LATEST_PAGE = `https://github.com/${REPO}/releases/latest`;
const MAX_SIZE = 600 * 1024 * 1024;

const hostOk = (host) => host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.githubusercontent.com');

const parts = (v) => /(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''))?.slice(1).map(Number) || null;
function isNewer(candidate, current) {
  const a = parts(candidate), b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// версия релиза: из тега («v2.1.0», «Version_2.1.0»), названия, имён файлов или описания
function versionOf(release) {
  for (const text of [release?.tag_name, release?.name, ...(release?.assets || []).map((a) => a.name), release?.body]) {
    const found = parts(text);
    if (found) return found.join('.');
  }
  return null;
}

// файл обновления: GameStream.exe или части GameStream.part0, part1, … (склеиваются при скачивании)
function pickAsset(release, trusted) {
  const ok = (a) => {
    let url;
    try { url = new URL(a.browser_download_url); } catch (e) { return null; }
    if (url.protocol !== 'https:' || !trusted(url.hostname) || !Number.isInteger(a.size) || a.size <= 0 || a.size > MAX_SIZE) return null;
    return { url: url.href, size: a.size, sha256: /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '')?.[1]?.toLowerCase() || null };
  };
  const assets = release.assets || [];
  const exe = assets.find((a) => a.name === ASSET);
  if (exe) return ok(exe);
  const numbered = assets.map((a) => ({ a, n: /^GameStream\.part(\d+)$/.exec(a.name)?.[1] })).filter((x) => x.n != null)
    .sort((x, y) => Number(x.n) - Number(y.n));
  if (!numbered.length || numbered.some((x, i) => Number(x.n) !== i)) return null;
  const list = numbered.map((x) => ok(x.a));
  const size = list.reduce((sum, p) => sum + (p?.size || 0), 0);
  if (list.some((p) => !p) || size > MAX_SIZE) return null;
  return { parts: list, size };
}

// сведения о более новой версии или null
// если API GitHub недоступен (лимит запросов, блокировка), версию берём со страницы «последний релиз»,
// а файл — по прямой ссылке GameStream.exe (размер тогда узнаём при скачивании)
async function viaLatestPage({ fetchFn, current, report }) {
  const res = await fetchFn(LATEST_PAGE, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`страница релизов ответила ${res.status}`);
  const tag = /\/releases\/tag\/([^/?#]+)/.exec(res.url || '')?.[1];
  const version = parts(decodeURIComponent(tag || ''))?.join('.');
  if (!version) throw new Error('не удалось определить версию последнего релиза');
  report.latest = version;
  if (!isNewer(version, current)) return null;
  return { version, asset: { url: `https://github.com/${REPO}/releases/download/${tag}/${ASSET}`, size: null, sha256: null } };
}

async function checkLatest({ fetchFn, current, api = API, trusted = hostOk, report = {}, fallback = true }) {
  let body;
  try {
    const res = await fetchFn(api, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`GitHub API ответил ${res.status}`);
    body = await res.json();
  } catch (apiError) {
    if (!fallback) throw apiError;
    try { return await viaLatestPage({ fetchFn, current, report }); } catch (pageError) {
      throw new Error(`${apiError.message}; ${pageError.message}`);
    }
  }
  // самая новая по номеру версии среди опубликованных релизов
  let best = null;
  for (const release of Array.isArray(body) ? body : [body]) {
    if (!release || release.draft) continue;
    const version = versionOf(release);
    if (version && (!report.latest || isNewer(version, report.latest))) report.latest = version;
    if (version && isNewer(version, current) && (!best || isNewer(version, best.version))) best = { version, release };
  }
  if (!best) return null;
  return { version: best.version, asset: pickAsset(best.release, trusted) };
}

// скачивает файл, считает размер и хеш; при любой неточности удаляет результат
async function download({ fetchFn, asset, dest, onProgress = () => {}, trusted = hostOk }) {
  const list = asset?.parts || [asset];
  const total = list.reduce((sum, p) => sum + (p?.size || 0), 0);
  if (!asset || list.some((p) => !p || typeof p.url !== 'string' || (p.size != null && !(Number.isInteger(p.size) && p.size > 0))) || total > MAX_SIZE) throw new Error('некорректный файл обновления');
  let destination = path.resolve(dest);
  try { fs.rmSync(destination, { force: true }); } catch (e) { throw new Error('не удалось очистить старый файл обновления: ' + e.message); }
  let done = 0;
  try {
    for (const part of list) {
      const res = await fetchFn(part.url);
      if (!res.ok || !res.body) throw new Error('сервер ответил ' + res.status);
      if (res.url && !trusted(new URL(res.url).hostname)) throw new Error('неожиданный адрес загрузки');
      // размер известен из описания релиза; при загрузке по прямой ссылке берём его из заголовка
      const expected = part.size ?? Number(res.headers.get('content-length'));
      if (!Number.isInteger(expected) || expected <= 0 || expected > MAX_SIZE) throw new Error('сервер не сообщил размер файла');
      const hash = crypto.createHash('sha256');
      let got = 0, lastReport = 0;
      const meter = new Transform({
        transform(chunk, enc, next) {
          got += chunk.length;
          if (got > expected) return next(new Error('файл больше ожидаемого'));
          hash.update(chunk);
          const now = Date.now();
          if (now - lastReport > 200) { lastReport = now; onProgress((done + got) / (total || expected)); }
          next(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(destination, { flags: 'a' }));
      if (got !== expected) throw new Error('файл скачан не полностью');
      if (part.sha256 && hash.digest('hex') !== part.sha256) throw new Error('контрольная сумма не совпала');
      done += got;
    }
    const head = Buffer.alloc(2);
    const fd = fs.openSync(destination, 'r');
    try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
    if (head.toString('latin1') !== 'MZ') throw new Error('это не программа для Windows');
    onProgress(1);
  } catch (e) {
    try { fs.rmSync(destination, { force: true }); } catch (cleanupError) { console.warn('очистка обновления:', cleanupError.message); }
    throw e;
  }
}

// после выхода из программы файл подменяется и запускается заново (пока старый exe занят, подмена ждёт)
function applyUpdate({ newPath, oldPath, spawnFn }) {
  const script = path.join(os.tmpdir(), 'GameStream-update.cmd');
  fs.writeFileSync(script, [
    '@echo off', 'set n=0', ':retry',
    'move /y "%~1" "%~2" >nul 2>&1', 'if not errorlevel 1 goto done',
    'set /a n+=1', 'if %n% GEQ 120 exit /b 1',
    'ping -n 2 127.0.0.1 >nul', 'goto retry',
    ':done', 'start "" "%~2"', '(goto) 2>nul & del "%~f0"', '',
  ].join('\r\n'));
  const child = spawnFn('cmd.exe', ['/d', '/s', '/c', `""${script}" "${newPath}" "${oldPath}""`],
    { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  child.unref();
}

module.exports = { checkLatest, download, applyUpdate, isNewer, versionOf, pickAsset, hostOk, API };
