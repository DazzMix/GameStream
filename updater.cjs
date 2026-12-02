const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkLatest, download, hostOk, versionOf } = require('../app/updater');

assert.equal(hostOk('github.com'), true);
assert.equal(hostOk('evilgithub.com'), false);

(async () => {
  const release = {
    tag_name: 'v1.8.0',
    assets: [{
      name: 'GameStream.exe',
      browser_download_url: 'https://github.com/DazzMix/GameStream/releases/download/v1.8.0/GameStream.exe',
      size: 4,
      digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    }],
  };
  const info = await checkLatest({ fetchFn: async () => new Response(JSON.stringify(release), { status: 200 }), current: '1.7.0' });
  assert.equal(info.version, '1.8.0');
  assert.equal(info.asset.size, 4);

  // теги вроде «Version_2.1.0», список релизов, части GameStream.partN
  assert.equal(versionOf({ tag_name: 'Version_2.1.0' }), '2.1.0');
  assert.equal(versionOf({ tag_name: 'AutoUpdate_release', name: 'GameStream 1.7.0' }), '1.7.0');
  assert.equal(versionOf({ tag_name: 'Release' }), null);
  const asset = (name, size) => ({ name, size, browser_download_url: 'https://github.com/DazzMix/GameStream/releases/download/x/' + name });
  const list = [
    { tag_name: 'Version_2.1.0', assets: [asset('GameStream.part0', 3), asset('GameStream.part1', 2)] },
    { tag_name: 'AutoUpdate_release', name: 'v1.7.0', assets: [asset('GameStream.exe', 4)] },
    { tag_name: 'Version_9.9.9', draft: true, assets: [] },
  ];
  const found = await checkLatest({ fetchFn: async () => new Response(JSON.stringify(list), { status: 200 }), current: '2.0.0' });
  assert.equal(found.version, '2.1.0');
  assert.equal(found.asset.parts.length, 2);
  assert.equal(found.asset.size, 5);
  assert.equal(await checkLatest({ fetchFn: async () => new Response(JSON.stringify(list), { status: 200 }), current: '2.1.0' }), null);
  const gap = [{ tag_name: 'v3.0.0', assets: [asset('GameStream.part0', 3), asset('GameStream.part2', 2)] }];
  assert.equal((await checkLatest({ fetchFn: async () => new Response(JSON.stringify(gap), { status: 200 }), current: '2.0.0' })).asset, null);

  // API недоступен: версия берётся со страницы последнего релиза, размер файла — из заголовка
  const pageFetch = (apiStatus, pageUrl) => async (u) => (u.includes('api.github.com')
    ? new Response('{}', { status: apiStatus })
    : { ok: true, status: 200, url: pageUrl, headers: new Headers() });
  const report = {};
  const viaPage = await checkLatest({ fetchFn: pageFetch(403, 'https://github.com/DazzMix/GameStream/releases/tag/v2.1.5'), current: '1.7.0', report });
  assert.equal(viaPage.version, '2.1.5');
  assert.equal(viaPage.asset.url, 'https://github.com/DazzMix/GameStream/releases/download/v2.1.5/GameStream.exe');
  assert.equal(viaPage.asset.size, null);
  assert.equal(await checkLatest({ fetchFn: pageFetch(403, 'https://github.com/DazzMix/GameStream/releases/tag/v2.1.5'), current: '2.1.5', report }), null);
  assert.equal(report.latest, '2.1.5');
  await assert.rejects(checkLatest({ fetchFn: async () => { throw new Error('нет сети'); }, current: '1.7.0' }), /нет сети/);
  const sized = path.join(os.tmpdir(), 'gamestream-sized.update');
  await download({ fetchFn: async () => new Response(Buffer.from('MZxyz'), { headers: { 'content-length': '5' } }), asset: { url: 'https://github.com/x', size: null }, dest: sized });
  assert.equal(fs.readFileSync(sized, 'latin1'), 'MZxyz');
  fs.rmSync(sized, { force: true });
  await assert.rejects(download({ fetchFn: async () => new Response(Buffer.from('MZ')), asset: { url: 'https://github.com/x', size: null }, dest: sized }), /не сообщил размер/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamestream-updater-'));
  const dest = path.join(dir, 'GameStream.exe.update');
  fs.writeFileSync(dest, 'stale');
  await assert.rejects(
    download({ fetchFn: async () => new Response(Buffer.from('MZok')), asset: { url: 'https://github.com/file', size: 4, sha256: '0'.repeat(64) }, dest }),
    /контрольная сумма не совпала/,
  );
  await assert.rejects(fs.promises.access(dest));

  await assert.rejects(
    download({ fetchFn: async () => new Response(Buffer.from('MZ')), asset: { url: 'https://github.com/file', size: 0 }, dest }),
    /некорректный файл обновления/,
  );
  // скачивание из частей склеивает файл по порядку
  const bodies = { 'https://github.com/p0': Buffer.from('MZa'), 'https://github.com/p1': Buffer.from('bc') };
  const joined = path.join(dir, 'joined.update');
  await download({ fetchFn: async (u) => new Response(bodies[u]), asset: { parts: [{ url: 'https://github.com/p0', size: 3 }, { url: 'https://github.com/p1', size: 2 }], size: 5 }, dest: joined });
  assert.equal(fs.readFileSync(joined, 'latin1'), 'MZabc');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('updater: OK');
})().catch((error) => { console.error(error); process.exitCode = 1; });
