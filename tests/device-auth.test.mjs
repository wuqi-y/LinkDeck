import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatDeviceId, normalizeDeviceId, validatePassword, validateVerifier } from '../shared/device-auth.ts';
import { PASSWORD_ALPHABET, createVerifier, randomPassword, verifyPassword } from '../shared/device-crypto.ts';
import { createIdentity, generateDeviceId, identityProblem, machineDigest } from '../client/identity.ts';
import { DeviceRegistry } from '../server/registry.ts';
import { AttemptGuard } from '../server/auth.ts';
import { Relay } from '../server/relay.ts';
import { DeviceConflictError } from '../server/registry.ts';

const machine = (overrides = {}) => ({ machineId: 'IOPLATFORM-UUID-1', platform: 'darwin', arch: 'arm64', hostname: 'mac', user: 'me',
  cpus: 'Apple M3', memory: 17179869184, macs: ['aa:bb:cc:dd:ee:ff'], ...overrides });
const secret = fill => fill.repeat(43);

test('device IDs and passwords accept what people copy and reject what they cannot type', () => {
  assert.equal(normalizeDeviceId('123 456 789'), '123456789');
  assert.equal(normalizeDeviceId('123-456-789'), '123456789');
  for (const bad of ['023456789', '12345678', '1234567890', 'abc', 42, '']) assert.throws(() => normalizeDeviceId(bad), /设备 ID/);
  assert.equal(formatDeviceId('123456789'), '123 456 789');
  assert.equal(validatePassword('correct-horse'), 'correct-horse');
  for (const bad of ['short', ' leading-space', 'trailing-space ', 'tab\there', 'x'.repeat(129), null]) assert.throws(() => validatePassword(bad), /设备密码/);
  assert.throws(() => validateVerifier({ salt: 'A'.repeat(21), hash: 'A'.repeat(43) }), /盐值/);
  assert.throws(() => validateVerifier({ salt: 'A'.repeat(22), hash: 'A'.repeat(43) + '=' }), /摘要/);
});

test('the Client publishes a salted scrypt verifier that proves only the exact password', async () => {
  const first = await createVerifier('Correct Horse 9'), second = await createVerifier('Correct Horse 9');
  assert.deepEqual(validateVerifier(first), first);
  assert.notEqual(first.hash, second.hash, 'a fresh salt hides that two devices share a password');
  assert.equal(await verifyPassword('Correct Horse 9', first), true);
  assert.equal(await verifyPassword('correct horse 9', first), false);
  assert.equal(await verifyPassword('', first), false);
  assert.equal(await verifyPassword(undefined, first), false);
  // NFC normalization: a precomposed and a decomposed "é" are the same password.
  const accented = await createVerifier('café-password');
  assert.equal(await verifyPassword('café-password', accented), true);
  const password = randomPassword();
  assert.equal(password.length, 16);
  assert.ok([...password].every(char => PASSWORD_ALPHABET.includes(char)));
  assert.doesNotMatch(PASSWORD_ALPHABET, /[0O1lI]/);
});

test('identical machines and repeated draws never share a device ID', () => {
  const twin = machine();
  const ids = new Set();
  for (let i = 0; i < 2000; i++) ids.add(generateDeviceId(twin));
  assert.equal(ids.size, 2000, 'the random salt separates clones with the same fingerprint');
  for (const id of ids) assert.match(id, /^[1-9]\d{8}$/);
  // A known-taken ID is skipped even when the random source repeats.
  const fixed = () => Buffer.alloc(32);
  const first = generateDeviceId(twin, [], fixed);
  assert.notEqual(generateDeviceId(twin, [first], fixed), first);
  const identity = createIdentity(twin);
  assert.match(identity.secret, /^[\w-]{43}$/);
  assert.equal(identity.password.length, 16);
  assert.equal(identity.machine, machineDigest(twin));
});

test('a config copied to another machine is detected and must get a new identity', () => {
  const saved = createIdentity(machine());
  assert.equal(identityProblem(saved, machine({ hostname: 'renamed', macs: [] })), null, 'renaming or new network cards keep the ID');
  assert.match(identityProblem(saved, machine({ machineId: 'OTHER-UUID' })), /另一台机器/);
  assert.match(identityProblem(saved, machine({ platform: 'win32' })), /另一台机器/);
  assert.equal(identityProblem({ ...saved, machine: null }, machine()), null, 'an OS without a stable ID keeps its saved identity');
  assert.match(identityProblem({ ...saved, deviceId: '12345' }, machine()), /尚未生成/);
  assert.match(identityProblem({ ...saved, secret: '' }, machine()), /缺失/);
  assert.equal(machineDigest(machine({ machineId: null })), null);
});

test('the registry binds an ID to the first installation and persists only secret digests', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linkdeck-registry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'nested', 'devices.json');
  let now = 1_000;
  const registry = await DeviceRegistry.open(file, { now: () => now, maxAge: 10_000 });
  assert.equal(registry.claim('123456789', secret('a')), true);
  assert.equal(registry.claim('123456789', secret('a')), true, 'the owner reconnects');
  assert.equal(registry.claim('123456789', secret('b')), false, 'a clone with the same ID is refused');
  assert.throws(() => registry.claim('123 456 789', secret('a')), /格式/);
  assert.throws(() => registry.claim('123456780', 'short'), /凭据/);
  await registry.flush();
  const body = await readFile(file, 'utf8');
  assert.doesNotMatch(body, new RegExp(secret('a')));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const reopened = await DeviceRegistry.open(file, { now: () => now, maxAge: 10_000 });
  assert.equal(reopened.claim('123456789', secret('b')), false, 'ownership survives a Server restart');
  now += 10_001;
  reopened.prune();
  assert.equal(reopened.size, 0, 'IDs unseen for maxAge are released');
  assert.equal(reopened.claim('123456789', secret('b')), true);
});

const raw = message => JSON.stringify(message);
class Socket {
  readyState = 1; bufferedAmount = 0; messages = [];
  send(data) { this.messages.push(JSON.parse(data)); }
  close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
  results(deviceId) { return this.messages.filter(m => m.type === 'auth-result' && (!deviceId || m.deviceId === deviceId)).map(m => m.status); }
  catalog() { return this.messages.filter(m => m.type === 'catalog').at(-1).devices.map(d => d.id); }
}
async function relayFixture(t, options = {}) {
  const relay = new Relay({ registry: new DeviceRegistry(), ...options });
  t.after(() => relay.close());
  const devices = {};
  const online = async (id, password, fill = id[0]) => {
    const socket = new Socket();
    const device = relay.addDevice(socket, { deviceId: id, name: `Device ${id}`, secret: secret(fill), verifier: await createVerifier(password) });
    relay.handleDevice(device, raw({ type: 'status', status: 'ready' }));
    relay.handleDevice(device, raw({ type: 'sessions', sessions: [{ id: 'pane', title: 'shell', window: '1', tab: '1' }] }));
    devices[id] = { socket, device };
    return device;
  };
  let pages = 0;
  const page = (ip = '203.0.113.1', browser = browserOf(++pages)) => { const socket = new Socket(); return { socket, browser, viewer: relay.addViewer(socket, ip) }; };
  const auth = (p, list, extra = {}) => relay.handleViewer(p.viewer, raw({ type: 'auth', devices: list, browser: p.browser, ...extra }));
  return { relay, devices, online, page, auth };
}
const mac = '111111111', win = '222222222';
const info = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', platform: 'iPhone', language: 'zh-CN', timezone: 'Asia/Shanghai', screen: '390×844 @3x', cores: 6, memory: null, touch: true };
function browserOf(n, fingerprint = String(n).padStart(16, 'f')) { return { id: String(n).padStart(32, 'a'), fingerprint, info }; }

test('device probes receive the iTerm2 capability after the host announces its type', async t => {
  const f = await relayFixture(t, { verify: async password => password === 'device-password' });
  const verifier = await createVerifier('device-password');
  const macDevice = f.relay.addDevice(new Socket(), { deviceId: mac, name: 'Desk', secret: secret('a'), verifier });
  const winDevice = f.relay.addDevice(new Socket(), { deviceId: win, name: 'MacBook', secret: secret('b'), verifier });
  const page = f.page();
  const answer = deviceId => page.socket.messages.filter(m => m.type === 'auth-result' && m.deviceId === deviceId).at(-1);
  await f.auth(page, [mac, win].map(deviceId => ({ deviceId, password: 'device-password' })), { probe: true });
  assert.equal(answer(win).supportsITerm2, undefined);

  f.relay.handleDevice(macDevice, raw({ type: 'status', status: 'ready', terminal: 'shell', iterm2: { status: 'error', detail: 'iTerm2 未连接' } }));
  f.relay.handleDevice(winDevice, raw({ type: 'status', status: 'ready', terminal: 'powershell' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(answer(mac).supportsITerm2, true);
  assert.equal(answer(win).supportsITerm2, false);
  assert.deepEqual(page.socket.catalog(), [], 'the probe still receives no device sessions');
});

test('one Server relays many devices and each page sees only devices whose password it proved', async t => {
  const f = await relayFixture(t);
  await f.online(mac, 'mac-password'); await f.online(win, 'win-password');
  const a = f.page(), b = f.page('198.51.100.7');
  assert.deepEqual(a.socket.catalog(), [], 'a new page has no access');
  await f.auth(a, [{ deviceId: mac, password: 'mac-password' }]);
  await f.auth(b, [{ deviceId: mac, password: 'mac-password' }, { deviceId: win, password: 'win-password' }]);
  assert.deepEqual(a.socket.catalog(), [mac]);
  assert.deepEqual(b.socket.catalog().sort(), [mac, win]);
  assert.equal(a.socket.messages.find(m => m.type === 'auth-result').name, `Device ${mac}`);
  assert.throws(() => f.relay.handleViewer(a.viewer, raw({ type: 'attach', deviceId: win, sessionId: 'pane' })), /不可用/);
  await f.relay.handleViewer(a.viewer, raw({ type: 'attach', deviceId: mac, sessionId: 'pane' }));
  assert.equal(a.socket.messages.at(-2).type, 'attached');
  // A change on the Windows machine reaches only the page that may see it.
  const before = a.socket.messages.length;
  f.relay.handleDevice(f.devices[win].device, raw({ type: 'sessions', sessions: [] }));
  assert.equal(a.socket.messages.length, before);
  // Dropping a device from the page's set revokes it at once.
  await f.auth(b, [{ deviceId: win, password: 'win-password' }]);
  assert.deepEqual(b.socket.catalog(), [win]);
});

test('wrong passwords are denied, offline devices are checked when they come back', async t => {
  const f = await relayFixture(t);
  await f.online(mac, 'mac-password');
  const p = f.page();
  await f.auth(p, [{ deviceId: mac, password: 'wrong-password' }, { deviceId: win, password: 'win-password' }]);
  assert.deepEqual(p.socket.results(mac), ['denied']);
  assert.deepEqual(p.socket.results(win), ['offline']);
  assert.deepEqual(p.socket.catalog(), []);
  await f.online(win, 'win-password');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(p.socket.results(win), ['offline', 'ok']);
  assert.deepEqual(p.socket.catalog(), [win]);
  // Going offline keeps the password on the page and hides the device.
  f.relay.removeDevice(f.devices[win].device);
  assert.deepEqual(p.socket.results(win).at(-1), 'offline');
  assert.deepEqual(p.socket.catalog(), []);
});

test('a password change on the Client revokes pages until they prove the new one', async t => {
  const f = await relayFixture(t);
  await f.online(mac, 'old-password');
  const p = f.page();
  await f.auth(p, [{ deviceId: mac, password: 'old-password' }]);
  await f.relay.handleViewer(p.viewer, raw({ type: 'attach', deviceId: mac, sessionId: 'pane' }));
  f.relay.handleDevice(f.devices[mac].device, raw({ type: 'verifier', ...await createVerifier('new-password') }));
  assert.equal(p.socket.messages.find(m => m.type === 'detached').reason, '设备密码已更改，请重新验证');
  assert.deepEqual(p.socket.catalog(), []);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(p.socket.results(mac), ['ok', 'denied']);
  // The owner's change is not counted as a guess against the IP.
  assert.equal(f.relay.guard.blocked('203.0.113.1', mac), false);
  await f.auth(p, [{ deviceId: mac, password: 'new-password' }]);
  assert.deepEqual(p.socket.catalog(), [mac]);
});

test('repeated wrong passwords lock the device for that page and a second ID claim is refused', async t => {
  const f = await relayFixture(t, { guard: new AttemptGuard({ failures: 3 }) });
  await f.online(mac, 'mac-password');
  const p = f.page();
  for (let i = 0; i < 3; i++) await f.auth(p, [{ deviceId: mac, password: `guess-${i}-password` }]);
  await f.auth(p, [{ deviceId: mac, password: 'mac-password' }]);
  assert.deepEqual(p.socket.results(mac), ['denied', 'denied', 'denied', 'locked']);
  assert.deepEqual(p.socket.catalog(), []);
  // Another installation that drew the same ID cannot take the device's traffic.
  await assert.rejects(f.online(mac, 'clone-password', 'z'), DeviceConflictError);
  assert.equal(f.devices[mac].socket.readyState, 1);
});

test('messages sent while a password is being checked wait for the answer', async t => {
  let release;
  const f = await relayFixture(t, { verify: () => new Promise(resolve => { release = resolve; }) });
  await f.online(mac, 'mac-password');
  const p = f.page();
  const checking = f.auth(p, [{ deviceId: mac, password: 'mac-password' }]);
  const attach = f.relay.handleViewer(p.viewer, raw({ type: 'attach', deviceId: mac, sessionId: 'pane' }));
  assert.equal(p.socket.messages.some(m => m.type === 'attached'), false);
  release(true); await checking; await attach;
  assert.equal(p.socket.messages.some(m => m.type === 'attached'), true);
  await assert.rejects(async () => f.relay.handleViewer(p.viewer, raw({ type: 'auth', devices: 'nope', browser: p.browser })), /最多/);
  // Leaving out the browser identity is no way around an owner's block.
  await assert.rejects(async () => f.relay.handleViewer(p.viewer, raw({ type: 'auth', devices: [] })), /浏览器标识/);
});
