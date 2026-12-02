import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const app = readJson('app/package.json');
const appLock = readJson('app/package-lock.json');
const rootPackage = readJson('package.json');
const rootLock = readJson('package-lock.json');

assert.equal(rootPackage.version, app.version, 'root and app versions differ');
assert.equal(app.version, '2.3.2', 'unexpected release version');
assert.equal(rootLock.version, rootPackage.version, 'root package-lock version differs');
assert.equal(rootLock.packages[''].version, rootPackage.version, 'root lock root package version differs');
assert.equal(appLock.version, app.version, 'app package-lock version differs');
assert.equal(appLock.packages[''].version, app.version, 'app lock root package version differs');

for (const file of [
  'build.js',
  'src/page.html',
  'src/theme.css',
  'src/app.js',
  'src/reconnect.js',
  'src/outbox.js',
  'src/toast.js',
  'app/main.js',
  'app/preload.js',
  'native/audiocap.cpp',
  'app/updater.js',
  'native/keywatch.cpp',
  'native/remoteinput.cpp',
  'src/remote.js',
  'native/targets.h',
  'test/unit.mjs',
]) {
  assert.ok(fs.existsSync(path.join(root, file)), `missing required source file: ${file}`);
}

const theme = fs.readFileSync(path.join(root, 'src/theme.css'), 'utf8');
const template = fs.readFileSync(path.join(root, 'src/page.html'), 'utf8');
const builtPage = fs.readFileSync(path.join(root, 'app/index.html'), 'utf8');
assert.ok(template.includes('/*CSS*/'), 'HTML template must contain CSS insertion point');
assert.ok(theme.includes('--accent: #a99bff'), 'new interface theme is missing');
assert.ok(!builtPage.includes('/*CSS*/'), 'built interface still contains CSS placeholder');
assert.ok(builtPage.includes('ОБЩИЙ ЧАТ'), 'built interface does not contain the chat layout');
assert.ok(template.includes('grid-area: toolbar') || theme.includes('grid-template-areas: "toolbar toolbar toolbar"'), 'top-level control bar layout is missing');
for (const control of ['set-game', 'set-dnd', 'hk-overlay', 'hk-dnd', 'sndIn', 'sndOut', 'sndVol', 'notifyLive', 'overlay', 'corner', 'opacity', 'effects', 'ring', 'fxVol', 'autoupdate']) {
  assert.ok(template.includes(`id=\"${control}\"`) || template.includes(`data-pref=\"${control}\"`), `missing preserved setting: ${control}`);
}
assert.ok(template.includes('desktop-locked') === false, 'browser-only lock must be applied at runtime');
assert.ok(builtPage.includes('ТОЛЬКО WINDOWS'), 'browser version must explain native-only controls');
assert.ok(builtPage.includes('2.3.0'), 'built interface version was not updated');
assert.ok(builtPage.includes('Выдать удалённое управление'), 'remote-control participant menu is missing');

const player = fs.readFileSync(path.join(root, 'src/player.js'), 'utf8');
assert.ok(player.includes("from './remote.js'"), 'player input handlers are not connected to the remote-input protocol');
assert.ok(app.build.files.includes('index.html'), 'Electron package must include index.html');
assert.ok(app.build.extraResources.some((item) => item.to === 'audiocap.exe'), 'audiocap.exe is not packaged');
assert.ok(app.build.extraResources.some((item) => item.to === 'keywatch.exe'), 'keywatch.exe is not packaged');
assert.ok(app.build.extraResources.some((item) => item.to === 'remoteinput.exe'), 'remoteinput.exe is not packaged');

console.log(`build metadata: OK (v${app.version})`);
