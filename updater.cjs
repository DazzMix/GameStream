const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkLatest, download, hostOk } = require('../app/updater');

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
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('updater: OK');
})().catch((error) => { console.error(error); process.exitCode = 1; });
