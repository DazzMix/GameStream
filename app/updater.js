// Автообновление портативной версии: скачивает GameStream.exe из последнего релиза и подменяет им запущенный файл
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const REPO = 'DazzMix/GameStream';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const ASSET = 'GameStream.exe';
const MAX_SIZE = 600 * 1024 * 1024;

const hostOk = (host) => host === 'github.com' || host.endsWith('.github.com') || host.endsWith('.githubusercontent.com');

function isNewer(candidate, current) {
  const parts = (v) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v))?.slice(1).map(Number);
  const a = parts(candidate), b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// сведения о более новой версии или null
async function checkLatest({ fetchFn, current, api = API, trusted = hostOk }) {
  const res = await fetchFn(api, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const release = await res.json();
  if (!isNewer(release.tag_name, current)) return null;
  const asset = (release.assets || []).find((a) => a.name === ASSET);
  const version = String(release.tag_name).replace(/^v/, '');
  if (!asset) return { version, asset: null };
  let url;
  try { url = new URL(asset.browser_download_url); } catch (e) { return { version, asset: null }; }
  if (url.protocol !== 'https:' && !trusted.allowInsecure) return { version, asset: null };
  if (!trusted(url.hostname) || !Number.isInteger(asset.size) || asset.size <= 0 || asset.size > MAX_SIZE) return { version, asset: null };
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '')?.[1]?.toLowerCase() || null;
  return { version, asset: { url: url.href, size: asset.size, sha256: sha } };
}

// скачивает файл, считает размер и хеш; при любой неточности удаляет результат
async function download({ fetchFn, asset, dest, onProgress = () => {}, trusted = hostOk }) {
  if (!asset || typeof asset.url !== 'string' || !Number.isInteger(asset.size) || asset.size <= 0 || asset.size > MAX_SIZE) throw new Error('некорректный файл обновления');
  let destination = path.resolve(dest);
  try { fs.rmSync(destination, { force: true }); } catch (e) { throw new Error('не удалось очистить старый файл обновления: ' + e.message); }
  const res = await fetchFn(asset.url);
  if (!res.ok || !res.body) throw new Error('сервер ответил ' + res.status);
  if (res.url && !trusted(new URL(res.url).hostname)) throw new Error('неожиданный адрес загрузки');
  const hash = crypto.createHash('sha256');
  let got = 0, lastReport = 0;
  const meter = new Transform({
    transform(chunk, enc, done) {
      got += chunk.length;
      if (got > asset.size) return done(new Error('файл больше ожидаемого'));
      hash.update(chunk);
      const now = Date.now();
      if (now - lastReport > 200) { lastReport = now; onProgress(got / asset.size); }
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(destination));
    if (got !== asset.size) throw new Error('файл скачан не полностью');
    if (asset.sha256 && hash.digest('hex') !== asset.sha256) throw new Error('контрольная сумма не совпала');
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

module.exports = { checkLatest, download, applyUpdate, isNewer, hostOk, API };
