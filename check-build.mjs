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
assert.equal(app.version, '2.1.0', 'unexpected release version');
assert.equal(rootLock.version, rootPackage.version, 'root package-lock version differs');
assert.equal(rootLock.packages[''].version, rootPackage.version, 'root lock root package version differs');
assert.equal(appLock.version, app.version, 'app package-lock version differs');
assert.equal(appLock.packages[''].version, app.version, 'app lock root package version differs');

for (const file of [
  'build.js',
  'src/page.html',
  'src/app.js',
  'src/reconnect.js',
  'src/outbox.js',
  'src/toast.js',
  'app/main.js',
  'app/preload.js',
  'native/audiocap.cpp',
  'app/updater.js',
  'native/keywatch.cpp',
  'native/targets.h',
]) {
  assert.ok(fs.existsSync(path.join(root, file)), `missing required source file: ${file}`);
}

assert.ok(app.build.files.includes('index.html'), 'Electron package must include index.html');
assert.ok(app.build.extraResources.some((item) => item.to === 'audiocap.exe'), 'audiocap.exe is not packaged');
assert.ok(app.build.extraResources.some((item) => item.to === 'keywatch.exe'), 'keywatch.exe is not packaged');

console.log(`build metadata: OK (v${app.version})`);
