import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const utilSource = fs.readFileSync(path.join(root, 'src/util.js'), 'utf8');
const reconnectSource = fs.readFileSync(path.join(root, 'src/reconnect.js'), 'utf8');
const outboxSource = fs.readFileSync(path.join(root, 'src/outbox.js'), 'utf8');
const { parseRelay, isNewer } = await import(`data:text/javascript,${encodeURIComponent(utilSource)}`);
const { canReconnect, reconnectDelay } = await import(`data:text/javascript,${encodeURIComponent(reconnectSource)}`);
const { createOutbox, payloadBytes } = await import(`data:text/javascript,${encodeURIComponent(outboxSource)}`);

assert.deepEqual(parseRelay('turn.example.com:3478|user|secret'), {
  urls: ['turn:turn.example.com:3478?transport=udp', 'turn:turn.example.com:3478?transport=tcp'],
  username: 'user',
  credential: 'secret',
});
assert.equal(parseRelay('turn.example.com|user|secret'), null);
assert.equal(parseRelay('turn.example.com:3478|user|secret|extra'), null);
assert.equal(parseRelay('turn.example.com:70000|user|secret'), null);

assert.equal(isNewer('v1.7.1', '1.7.0'), true);
assert.equal(isNewer('1.7.0', '1.7.0'), false);
assert.equal(isNewer('1.6.9', '1.7.0'), false);
assert.equal(isNewer('latest', '1.7.0'), false);

assert.equal(canReconnect({ configured: true, online: true, busy: false }), true);
assert.equal(canReconnect({ configured: false, online: true, busy: false }), false);
assert.equal(canReconnect({ configured: true, online: false, busy: false }), false);
assert.equal(canReconnect({ configured: true, online: true, busy: true }), false);
assert.equal(reconnectDelay(0), 1000);
assert.equal(reconnectDelay(4), 16000);
assert.equal(reconnectDelay(99), 30000);

const packet = { id: 'abc', text: 'привет' };
assert.equal(payloadBytes(packet), Buffer.byteLength(JSON.stringify(packet)));
const box = createOutbox(payloadBytes(packet));
let deliver;
const delivery = new Promise((resolve) => { deliver = resolve; });
const sending = box.send({ send: () => delivery }, packet);
assert.equal(box.pendingBytes, payloadBytes(packet));
assert.throws(() => box.send({ send: () => delivery }, packet), /очередь отправки переполнена/);
deliver();
await sending;
assert.equal(box.pendingBytes, 0);
await assert.rejects(box.send({ send: async () => { throw new Error('offline'); } }, packet), /offline/);
assert.equal(box.pendingBytes, 0);
assert.throws(() => createOutbox(1).send({ send: async () => {} }, packet), /очередь отправки переполнена/);


// Remote input packets are reduced to a strict, bounded schema before P2P and Win32 input.
{
  const remoteSource = fs.readFileSync(path.join(root, 'src/remote.js'), 'utf8');
  const { CONTROL_TYPES, controlPermissions, keyCodeToVk, validateRemoteInput } = await import(`data:text/javascript,${encodeURIComponent(remoteSource)}`);
  assert.deepEqual(CONTROL_TYPES, ['keyboard', 'mouse', 'gamepad']);
  assert.deepEqual(controlPermissions({ keyboard: true, mouse: 1, gamepad: true, extra: true }), { keyboard: true, mouse: false, gamepad: true });
  assert.equal(keyCodeToVk('KeyW'), 0x57);
  assert.equal(keyCodeToVk('Digit0'), 0x30);
  assert.equal(keyCodeToVk('F1'), 0x70);
  assert.equal(keyCodeToVk('Escape'), 0x1b);
  assert.equal(keyCodeToVk('NumpadEnter'), 0x0d);
  assert.equal(keyCodeToVk('MetaLeft'), 0);
  assert.deepEqual(validateRemoteInput({ t: 'move', dx: 1200, dy: -1400 }), { t: 'move', dx: 1000, dy: -1000 });
  assert.deepEqual(validateRemoteInput({ t: 'abs', x: 1.5, y: -2 }), { t: 'abs', x: 1, y: 0 });
  assert.deepEqual(validateRemoteInput({ t: 'abs', x: 0.25, y: 0.5 }), { t: 'abs', x: 0.25, y: 0.5 });
  assert.equal(validateRemoteInput({ t: 'abs', x: NaN, y: 0 }), null);
  assert.deepEqual(validateRemoteInput({ t: 'key', vk: 0x57, down: true }), { t: 'key', vk: 0x57, down: true });
  assert.equal(validateRemoteInput({ t: 'key', vk: 0x5b, down: true }), null);
  assert.deepEqual(validateRemoteInput({ t: 'button', button: 4, down: false }), { t: 'button', button: 4, down: false });
  assert.equal(validateRemoteInput({ t: 'button', button: 5, down: true }), null);
  assert.deepEqual(validateRemoteInput({ t: 'reset' }), { t: 'reset' });
  assert.equal(validateRemoteInput({ t: 'gamepad', buttons: [0], axes: [0, 0, 0, 0] }), null);
  const gamepad = validateRemoteInput({ t: 'gamepad', buttons: Array(17).fill(1.5), axes: Array(4).fill(-2) });
  assert.deepEqual(gamepad.buttons, Array(17).fill(1));
  assert.deepEqual(gamepad.axes, Array(4).fill(-1));
}

console.log('unit: OK');

// панель администратора: чистые функции банов и времени
const adminSource = fs.readFileSync(path.join(root, 'src/admin.js'), 'utf8')
  .split('\n').filter((l) => !/^import /.test(l)).join('\n')
  .replace(/\n\/\/ ---- состояние ----[\s\S]*$/, '\n');
const { nameKey, activeBans, findBan, addBan, removeBan, minutesLeft, formatSpan } = await import(`data:text/javascript,${encodeURIComponent(adminSource)}`);
{
  const now = 1_000_000;
  let list = addBan([], 'Вася', 10, now);
  assert.equal(findBan(list, ' вася ', now + 1000).name, 'Вася');
  assert.equal(findBan(list, 'Вася', now + 11 * 60000), null);
  list = addBan(list, 'ВАСЯ', 60, now);
  assert.equal(list.length, 1);
  assert.equal(minutesLeft(list[0].until, now), 60);
  assert.equal(removeBan(list, 'вася').length, 0);
  assert.equal(activeBans('мусор').length, 0);
  assert.equal(nameKey(null), '');
  assert.equal(formatSpan(3_900_000), '1 ч 5 мин');
}

// SDP: стартовый и минимальный битрейт видео, повторная настройка не дублирует параметры
{
  const mediaSource = fs.readFileSync(path.join(root, 'src/media.js'), 'utf8');
  globalThis.RTCPeerConnection ??= class {};
  const { tuneSdp } = await import(`data:text/javascript,${encodeURIComponent(mediaSource)}`);
  const sdp = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=rtpmap:102 H264/90000\r\na=fmtp:102 profile-level-id=42e01f\r\n';
  const once = tuneSdp(sdp, { mbps: 12, audioKbps: 192 });
  assert.match(once, /x-google-start-bitrate=6000;x-google-min-bitrate=2400/);
  assert.equal(tuneSdp(once, { mbps: 12, audioKbps: 192 }), once);
  assert.match(tuneSdp(sdp, { mbps: 50, audioKbps: 192 }), /x-google-min-bitrate=3000/);
}
