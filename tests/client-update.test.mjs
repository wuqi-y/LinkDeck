import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { signIndex, verifyIndex, updateFile, compareVersions, verifyFile } from '../client/update/manifest.ts';
import { downloadFile, fetchIndex } from '../client/update/network.ts';
import { ClientUpdater, CHECK_INTERVAL_MS } from '../client/update/controller.ts';
import { UpdateSettings } from '../client/update/storage.ts';
import { decryptCredential } from '../client/credentials.ts';
import { machineDigest } from '../client/identity.ts';
import { keys, releaseFixture, indexOf } from './helpers/updates.mjs';

test.before(() => { process.env.LINKDECK_UPDATE_URL = 'https://updates.example.org/'; });

async function directory(t) { const dir = await mkdtemp(join(tmpdir(), 'linkdeck-update-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
const targets = [['darwin', 'x64'], ['darwin', 'arm64'], ['win32', 'x64']];
function releaseFor(version, platform, arch) {
  const { release } = releaseFixture(version);
  return { ...release, files: release.files.filter(file => file.platform === platform && file.arch === arch) };
}
test('signed index binds all platform files, notes and version; rejects substitution and downgrade formats', () => {
  const key = keys(), { release } = releaseFixture();
  const signed = signIndex(indexOf(release), key.privateKey);
  assert.equal(verifyIndex(signed, key.publicKey).releases[0].version, release.version);
  assert.throws(() => verifyIndex(signed, keys().publicKey), /签名/);
  const changed = JSON.parse(signed); changed.payload = changed.payload.replace('Changes', 'Tampered');
  assert.throws(() => verifyIndex(Buffer.from(JSON.stringify(changed)), key.publicKey), /签名/);
  assert.equal(updateFile(release, 'darwin', 'arm64').arch, 'arm64');
  assert.throws(() => updateFile(release, 'win32', 'arm64'), /架构/);
  assert.throws(() => signIndex(indexOf({ ...release, files: [{ ...release.files[0], path: '../../escape' }, ...release.files.slice(1)] }), key.privateKey), /路径/);
  assert.throws(() => signIndex(indexOf(release, release), key.privateKey), /重复/);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  for (const version of ['0.2.0-beta.1', '1.2', '01.2.3', '1.2.3/../../x']) assert.throws(() => compareVersions(version, '0.1.0'));
});
test('single-platform indexes require complete artifact pairs and retain signature checks', () => {
  const key = keys(), { release } = releaseFixture();
  for (const [platform, arch] of [['darwin', 'x64'], ['darwin', 'arm64'], ['win32', 'x64']]) {
    const files = release.files.filter(file => file.platform === platform && file.arch === arch);
    const signed = signIndex(indexOf({ ...release, files }), key.privateKey);
    const verified = verifyIndex(signed, key.publicKey).releases[0];
    assert.equal(verified.files.length, 2);
    assert.equal(updateFile(verified, platform, arch).kind, platform === 'darwin' ? 'zip' : 'exe');
    for (const file of files) assert.throws(() => signIndex(indexOf({ ...release, files: [file] }), key.privateKey), /同时包含/);
    const changed = JSON.parse(signed); changed.payload = changed.payload.replace('Changes', 'Tampered');
    assert.throws(() => verifyIndex(Buffer.from(JSON.stringify(changed)), key.publicKey), /签名/);
  }
  assert.throws(() => signIndex(indexOf({ ...release, files: [] }), key.privateKey), /至少一个平台/);
  assert.throws(() => signIndex(indexOf({ ...release, files: [release.files[0], release.files[3]] }), key.privateKey), /同时包含/);
});
test('download resumes interrupted bodies, restarts when Range is ignored and checks complete cached files', async t => {
  const dir = await directory(t), { objects } = releaseFixture(), { file, data } = objects[1];
  const destination = join(dir, 'update.zip'); let requests = 0, range;
  await assert.rejects(downloadFile(file, destination, () => {}, async () => {
    requests++; let sent = false;
    return new Response(new ReadableStream({ pull(controller) { if (sent) { controller.error(new Error('connection reset')); return; } sent = true; controller.enqueue(data.subarray(0, 5)); } }));
  }), /connection reset/);
  await downloadFile(file, destination, () => {}, async (_url, options) => {
    requests++; range = options.headers.Range; return new Response(data); // Server does not support Range.
  });
  assert.equal(range, 'bytes=5-'); assert.deepEqual(await readFile(destination), data);
  await downloadFile(file, destination, () => {}, () => assert.fail('valid cache should not download'));
  assert.equal(requests, 2); await verifyFile(destination, file);
});
test('download rejects corrupted bytes, unsafe partial ranges, HTTP errors and unsigned index responses', async t => {
  const dir = await directory(t), { file, data } = releaseFixture().objects[1];
  await assert.rejects(downloadFile(file, join(dir, 'bad.zip'), () => {}, async () => new Response(Buffer.alloc(data.length))), /SHA-512/);
  await assert.rejects(downloadFile(file, join(dir, 'range.zip'), () => {}, async () => new Response(data, { status: 206, headers: { 'content-range': 'bytes 1-3/4' } })), /续传范围/);
  await assert.rejects(downloadFile(file, join(dir, 'missing.zip'), () => {}, async () => new Response('', { status: 404 })), /HTTP 404/);
  await assert.rejects(fetchIndex(async () => new Response('', { status: 503 })), /HTTP 503/);
});
test('download timeout preserves retry and a valid ranged response resumes exact bytes', async t => {
  const dir = await directory(t), { file, data } = releaseFixture().objects[1], destination = join(dir, 'resume.zip');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  const pending = downloadFile(file, destination, () => {}, async (_url, { signal }) => {
    requested();
    return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
  });
  const rejected = assert.rejects(pending, /超时/);
  await started; t.mock.timers.tick(30_000); await rejected;
  const partial = `${destination}.${file.sha512.slice(0, 16).replace(/[/+]/g, '_')}.partial`;
  await writeFile(partial, data.subarray(0, 5));
  await downloadFile(file, destination, () => {}, async (_url, { headers }) => {
    assert.equal(headers.Range, 'bytes=5-');
    return new Response(data.subarray(5), { status: 206, headers: { 'content-range': `bytes 5-${data.length - 1}/${data.length}` } });
  });
  assert.deepEqual(await readFile(destination), data);
});
async function fixture(t, overrides = {}) {
  const dir = await directory(t), key = keys(), { release } = releaseFixture();
  const settings = new UpdateSettings(join(dir, 'settings.json'));
  const calls = { checks: 0, downloads: 0, verifies: 0, installs: 0, available: 0, restart: 0 };
  const options = { version: '0.1.0', platform: 'darwin', arch: 'arm64', enabled: true, settings,
    readIndex: async () => { calls.checks++; return signIndex(indexOf(release), key.privateKey); }, publicKey: async () => key.publicKey,
    backend: { download: async (_release, _file, progress) => { calls.downloads++; progress(10, 10); }, verify: async () => { calls.verifies++; }, install: async () => { calls.installs++; } },
    publish() {}, confirmDownload: async () => { calls.available++; return false; }, confirmInstall: async () => { calls.restart++; return false; }, now: () => 100_000, ...overrides };
  const updater = new ClientUpdater(options); t.after(() => updater.stop());
  return { updater, options, calls, settings, key, release };
}
test('each completed automatic check prompts again after choosing later, including after a restart', async t => {
  const f = await fixture(t);
  await f.updater.check(false); await f.updater.check(false); assert.equal(f.calls.available, 2);
  await f.updater.check(true); assert.equal(f.calls.available, 3);
  await writeFile(f.settings.file, JSON.stringify({ autoCheck: true, lastPromptVersion: f.release.version, lastPromptAt: f.options.now() }));
  const other = new UpdateSettings(f.settings.file); await other.read();
  const restarted = new ClientUpdater({ ...f.options, settings: other });
  await restarted.check(false); assert.equal(f.calls.available, 4);
  assert.equal(f.calls.downloads, 0); assert.equal(f.calls.installs, 0);
});
test('Intel-only release supports version history and update checks without other platform files', async t => {
  const f = await fixture(t, { arch: 'x64' });
  const release = { ...f.release, files: f.release.files.filter(file => file.platform === 'darwin' && file.arch === 'x64') };
  f.options.readIndex = async () => signIndex(indexOf(release), f.key.privateKey);
  assert.deepEqual(await f.updater.history(), [release]);
  assert.equal((await f.updater.check()).status, 'available');
  await f.updater.download();
  assert.equal(f.calls.downloads, 1);
  assert.equal(f.updater.getState().status, 'ready');
  assert.throws(() => updateFile(release, 'darwin', 'arm64'), /架构/);
  f.options.version = release.version;
  const current = new ClientUpdater(f.options);
  assert.equal((await current.check()).status, 'current');
});
test('history exposes only the current OS and architecture while retaining archived notes', async t => {
  for (const [platform, arch] of targets) {
    const f = await fixture(t, { platform, arch });
    const other = platform === 'darwin' ? ['win32', 'x64'] : ['darwin', 'x64'];
    const shared = releaseFixture('0.4.0').release, own = releaseFor('0.3.0', platform, arch);
    const archived = { ...releaseFixture('0.2.0').release, available: false };
    const index = indexOf(releaseFor('0.5.0', ...other), shared, own, archived);
    f.options.readIndex = async () => signIndex(index, f.key.privateKey);
    const history = await f.updater.history();
    assert.deepEqual(history, [releaseFor('0.4.0', platform, arch), own, { ...releaseFor('0.2.0', platform, arch), available: false }]);
    history[0].notes = 'local mutation'; history[0].files.length = 0;
    assert.equal((await f.updater.history())[0].files.length, 2);
    assert.equal(shared.notes, 'Changes for 0.4.0');
    assert.equal(shared.files.length, 6);
  }
});
test('checks and downloads use the newest matching release even when another OS or architecture ships first', async t => {
  for (const [platform, arch] of targets) {
    const f = await fixture(t, { platform, arch });
    const newest = releaseFixture('0.3.0').release;
    newest.files = newest.files.filter(file => file.platform !== platform || file.arch !== arch);
    f.options.readIndex = async () => signIndex(indexOf(newest, f.release), f.key.privateKey);
    const expected = releaseFor('0.2.0', platform, arch);
    f.options.confirmDownload = async release => { assert.deepEqual(release, expected); return false; };
    f.options.backend.download = async (release, file) => {
      f.calls.downloads++;
      assert.deepEqual(release, expected);
      assert.deepEqual(file, updateFile(expected, platform, arch));
    };
    const state = await f.updater.check();
    assert.equal(state.status, 'available'); assert.deepEqual(state.available, expected);
    await f.updater.download();
    assert.equal(f.calls.downloads, 1); assert.equal(f.updater.getState().status, 'ready');
  }
});
test('a newer release for another architecture does not make the current installation outdated', async t => {
  const f = await fixture(t, { version: '0.2.0' });
  f.options.readIndex = async () => signIndex(indexOf(releaseFor('0.3.0', 'darwin', 'x64'), f.release), f.key.privateKey);
  const state = await f.updater.check();
  assert.equal(state.status, 'current'); assert.equal(state.available, null); assert.equal(f.calls.available, 0);
});
test('missing or archived-only current-system releases are unavailable without errors or downloads', async t => {
  const f = await fixture(t);
  await f.updater.check(); // A later check must also clear a previously offered download.
  const other = releaseFor('0.3.0', 'darwin', 'x64');
  f.options.readIndex = async () => signIndex(indexOf(other), f.key.privateKey);
  assert.deepEqual(await f.updater.history(), []);
  const state = await f.updater.check();
  assert.equal(state.status, 'unavailable'); assert.equal(state.available, null); assert.equal(state.error, null);
  assert.equal(state.lastCheckedAt, f.options.now()); assert.equal(f.calls.available, 1);
  await assert.rejects(f.updater.download(), /先检查/); assert.equal(f.calls.downloads, 0);
  const archived = { ...releaseFor('0.2.0', 'darwin', 'arm64'), available: false };
  f.options.readIndex = async () => signIndex(indexOf(other, archived), f.key.privateKey);
  assert.deepEqual(await f.updater.history(), [archived]);
  assert.equal((await f.updater.check()).status, 'unavailable');
});
test('system filtering preserves signature failures and treats an older matching release as current', async t => {
  const f = await fixture(t, { version: '0.3.0' });
  const index = indexOf(releaseFor('0.4.0', 'win32', 'x64'), f.release);
  f.options.readIndex = async () => signIndex(index, keys().privateKey);
  await assert.rejects(f.updater.history(), /签名/);
  await assert.rejects(f.updater.check(), /签名/);
  assert.equal(f.updater.getState().status, 'error');
  f.options.readIndex = async () => signIndex(index, f.key.privateKey);
  const state = await f.updater.check();
  assert.equal(state.status, 'current'); assert.equal(state.error, null); assert.equal(state.available, null);
  assert.equal(state.lastCheckedAt, f.options.now()); assert.equal(f.calls.available, 0);
  await assert.rejects(f.updater.download(), /先检查/);
  assert.equal(f.calls.downloads, 0); assert.equal(f.calls.installs, 0);
});
async function settleCheck() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
test('startup checks immediately, then checks and prompts every six hours until stopped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await fixture(t);
  await Promise.all([f.updater.start(), f.updater.start()]); await settleCheck();
  assert.equal(f.calls.checks, 1); assert.equal(f.calls.available, 1);
  await f.updater.start(); await settleCheck(); assert.equal(f.calls.checks, 1);
  const sixHours = 6 * 60 * 60 * 1000;
  t.mock.timers.tick(sixHours - 1); await settleCheck(); assert.equal(f.calls.checks, 1);
  t.mock.timers.tick(1); await settleCheck(); assert.equal(f.calls.checks, 2); assert.equal(f.calls.available, 2);
  t.mock.timers.tick(sixHours); await settleCheck(); assert.equal(f.calls.checks, 3); assert.equal(f.calls.available, 3);
  f.updater.stop();
  t.mock.timers.tick(sixHours * 2); await settleCheck(); assert.equal(f.calls.checks, 3);
});
test('persisted opt-out skips startup and timers; enabling checks immediately and manual checks remain available', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await fixture(t);
  await writeFile(f.settings.file, JSON.stringify({ autoCheck: false, lastPromptVersion: f.release.version, lastPromptAt: f.options.now() }));
  await f.updater.start();
  t.mock.timers.tick(CHECK_INTERVAL_MS * 2); await settleCheck(); assert.equal(f.calls.checks, 0);
  assert.equal(f.updater.getState().autoCheck, false);
  await f.updater.check(); assert.equal(f.calls.checks, 1); assert.equal(f.calls.available, 1);
  await f.updater.setAutoCheck(true); await settleCheck(); assert.equal(f.calls.checks, 2); assert.equal(f.calls.available, 2);
  t.mock.timers.tick(CHECK_INTERVAL_MS); await settleCheck(); assert.equal(f.calls.checks, 3); assert.equal(f.calls.available, 3);
  await f.updater.setAutoCheck(false);
  t.mock.timers.tick(CHECK_INTERVAL_MS * 2); await settleCheck(); assert.equal(f.calls.checks, 3);
  const saved = new UpdateSettings(f.settings.file); await saved.read(); assert.equal(saved.value.autoCheck, false);
  const persisted = JSON.parse(await readFile(f.settings.file, 'utf8'));
  assert.equal(typeof persisted.lastPromptVersion, 'string');
  assert.ok(Number.isFinite(persisted.lastPromptAt) && persisted.lastPromptAt >= 0);
  await assert.rejects(f.updater.setAutoCheck('true'), /布尔/);
});
test('automatic checks do not overlap a pending request or open update dialog', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await fixture(t); let finishRequest, dismiss;
  f.options.readIndex = () => { f.calls.checks++; return new Promise(resolve => { finishRequest = () => resolve(signIndex(indexOf(f.release), f.key.privateKey)); }); };
  f.options.confirmDownload = () => { f.calls.available++; return new Promise(resolve => { dismiss = () => resolve(false); }); };
  await f.updater.start();
  t.mock.timers.tick(CHECK_INTERVAL_MS); await settleCheck(); assert.equal(f.calls.checks, 1); assert.equal(f.calls.available, 0);
  finishRequest(); await settleCheck(); assert.equal(f.calls.available, 1);
  t.mock.timers.tick(CHECK_INTERVAL_MS); await settleCheck();
  await f.updater.check(); assert.equal(f.calls.checks, 1); assert.equal(f.calls.available, 1);
  dismiss(); await settleCheck();
  t.mock.timers.tick(CHECK_INTERVAL_MS); await settleCheck(); assert.equal(f.calls.checks, 2);
  finishRequest(); await settleCheck(); assert.equal(f.calls.available, 2);
  dismiss(); await settleCheck();
});
test('a failed startup check remains visible and retries at the next six-hour interval', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const warn = t.mock.method(console, 'warn', () => {}), f = await fixture(t);
  const readIndex = f.options.readIndex;
  f.options.readIndex = async () => { f.calls.checks++; throw new Error('offline'); };
  await f.updater.start(); await settleCheck();
  assert.equal(f.updater.getState().status, 'error'); assert.equal(f.updater.getState().error, 'offline');
  assert.equal(warn.mock.callCount(), 1); assert.equal(f.calls.available, 0);
  f.options.readIndex = readIndex;
  t.mock.timers.tick(CHECK_INTERVAL_MS); await settleCheck();
  assert.equal(f.calls.checks, 2); assert.equal(f.calls.available, 1); assert.equal(f.updater.getState().error, null);
});
test('development mode never starts automatic checks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await fixture(t, { enabled: false });
  await f.updater.start();
  t.mock.timers.tick(CHECK_INTERVAL_MS * 2); await settleCheck();
  assert.equal(f.calls.checks, 0); assert.equal(f.calls.available, 0); assert.equal(f.updater.getState().status, 'disabled');
});
test('the startup check keeps the previous installation failure visible', async t => {
  const f = await fixture(t);
  await f.updater.start('已恢复旧版本'); await settleCheck();
  assert.equal(f.updater.getState().status, 'available');
  assert.equal(f.updater.getState().previousInstallError, '已恢复旧版本');
  await f.updater.download();
  assert.equal(f.updater.getState().previousInstallError, undefined);
});
test('downloads deduplicate, require confirmation, verify twice and do not install on quit', async t => {
  let complete;
  const f = await fixture(t); f.options.backend.download = async () => { f.calls.downloads++; await new Promise(resolve => { complete = resolve; }); };
  await f.updater.check(); const first = f.updater.download(); await f.updater.download();
  assert.equal(f.calls.downloads, 1); complete(); await first;
  assert.equal(f.updater.getState().status, 'ready'); assert.equal(f.calls.installs, 0);
  f.options.confirmInstall = async () => true;
  await f.updater.install(); assert.equal(f.calls.verifies, 2); assert.equal(f.calls.installs, 1);
});
test('verification failures never install; retry is explicit and network failure is not latest', async t => {
  const f = await fixture(t); await f.updater.check();
  f.options.backend.verify = async () => { throw new Error('invalid digest'); };
  await assert.rejects(f.updater.download(), /invalid digest/); assert.equal(f.calls.installs, 0); assert.equal(f.updater.getState().status, 'error');
  f.options.readIndex = async () => { throw new Error('offline'); };
  await assert.rejects(f.updater.check(), /offline/); assert.equal(f.updater.getState().status, 'error');
  const dev = await fixture(t, { enabled: false }); await dev.updater.check(); assert.equal(dev.calls.checks, 0);
  await assert.rejects(dev.updater.download(), /开发模式/);
});
test('same or newer installations do not download; history cannot replace a newer verified feed', async t => {
  const f = await fixture(t, { version: '0.2.0' }); await f.updater.check(); assert.equal(f.updater.getState().status, 'current');
  await assert.rejects(f.updater.download(), /先检查/);
  f.options.readIndex = async () => signIndex(indexOf(releaseFixture('0.1.0').release), f.key.privateKey);
  await assert.rejects(f.updater.history(), /倒退/);
  const newer = await fixture(t, { version: '0.3.0' });
  assert.equal((await newer.updater.check()).status, 'current');
  await assert.rejects(newer.updater.download(), /先检查/);
  assert.equal(newer.calls.downloads, 0); assert.equal(newer.calls.available, 0);
});
test('disabling automatic checks suppresses a pending response dialog while manual checks still work', async t => {
  const f = await fixture(t); let complete;
  f.options.readIndex = () => new Promise(resolve => { complete = () => resolve(signIndex(indexOf(f.release), f.key.privateKey)); });
  const pending = f.updater.check(false);
  await f.updater.setAutoCheck(false); complete(); await pending;
  assert.equal(f.calls.available, 0); assert.equal(f.updater.getState().status, 'available');
  f.options.readIndex = async () => signIndex(indexOf(f.release), f.key.privateKey);
  await f.updater.check(); assert.equal(f.calls.available, 1);
});
test('corrupt settings and same-machine credential errors remain visible without regenerating identity', async t => {
  const dir = await directory(t), file = join(dir, 'settings.json'); await writeFile(file, '{broken');
  await assert.rejects(new UpdateSettings(file).read());
  const machine = { machineId: 'original-machine', platform: 'darwin' }, saved = { deviceMachine: machineDigest(machine) };
  const deny = () => { throw new Error('Keychain denied'); };
  assert.throws(() => decryptCredential('YWJj', deny, saved, machine), /原配置和设备身份未修改/);
  assert.equal(decryptCredential('YWJj', deny, saved, { ...machine, machineId: 'another-machine' }), '');
  assert.equal(decryptCredential('YWJj', bytes => bytes.toString(), saved, machine), 'abc');
});
