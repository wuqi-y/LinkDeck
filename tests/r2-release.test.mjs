import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { planRetention, STORAGE_LIMIT } from '../scripts/r2-retention.ts';
import { publishR2, prepareRelease } from '../scripts/r2-publish.ts';
import { signIndex, verifyIndex } from '../client/update/manifest.ts';
import { r2Store } from '../scripts/r2-store.ts';
import { keys, releaseFixture, indexOf } from './helpers/updates.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';

function history(count) { return Array.from({ length: count }, (_, i) => releaseFixture(`0.${count - i}.0`).release); }
test('retention enforces 10 versions even when storage is small', () => {
  const releases = history(10), objects = releases.flatMap(r => r.files.map(file => ({ key: file.path, size: 10 })));
  const plan = planRetention(indexOf(...releases), objects, 100);
  assert.deepEqual(plan.remove, ['0.1.0']); assert.equal(plan.keys.length, 6);
});
test('retention enforces 8 GB even with fewer than 10 versions, retaining history and two safe versions', () => {
  const releases = history(4), objects = releases.flatMap(r => r.files.map(file => ({ key: file.path, size: 300_000_000 })));
  const plan = planRetention(indexOf(...releases), objects, 2_000_000_000);
  assert.deepEqual(plan.remove, ['0.1.0']); assert.ok(plan.peak <= STORAGE_LIMIT); assert.equal(releases.length, 4);
  assert.throws(() => planRetention(indexOf(...releases), objects, 7_000_000_000), /空间不足/);
});
test('both retention constraints apply together, including unknown residual files and upload peak', () => {
  const releases = history(11), objects = releases.flatMap(r => r.files.map(file => ({ key: file.path, size: 100_000_000 })));
  objects.push({ key: 'unrelated-residue', size: 2_000_000_000 });
  const plan = planRetention(indexOf(...releases), objects, 1_000_000_000);
  assert.deepEqual(plan.remove, ['0.1.0', '0.2.0', '0.3.0']); assert.equal(plan.keys.includes('unrelated-residue'), false);
  assert.ok(plan.peak <= STORAGE_LIMIT); assert.ok(11 - plan.remove.length + 1 <= 10);
});
function storeFixture(releases = []) {
  const key = keys(), objects = new Map(), changes = []; let revision = 0;
  for (const r of releases) for (const file of r.files) objects.set(file.path, Buffer.alloc(file.size));
  if (releases.length) objects.set('index.json', signIndex(indexOf(...releases), key.privateKey));
  const store = {
    async list() { return [...objects].map(([key, data]) => ({ key, size: data.length })); },
    async getIndex() { return objects.has('index.json') ? { data: objects.get('index.json'), etag: String(revision) } : null; },
    async put(path, data, options) {
      if (options.immutable && objects.has(path)) throw new Error('precondition failed');
      if (options.etag !== undefined && options.etag !== String(revision)) throw new Error('etag conflict');
      changes.push(['put', path]); objects.set(path, data); if (path === 'index.json') revision++; return String(revision);
    },
    async verify(path, size) { assert.equal(objects.get(path).length, size); },
    async delete(paths) { for (const path of paths) { changes.push(['delete', path]); objects.delete(path); } },
  };
  return { key, store, objects, changes, options: { ...releaseFixture('0.12.0'), privateKey: key.privateKey, publicKey: key.publicKey, store, verifyPublic: async () => {}, log() {} } };
}
test('publisher archives then deletes older packages before upload; only commits latest after all files verify', async () => {
  const f = storeFixture(history(10)); await publishR2(f.options);
  const result = verifyIndex(f.objects.get('index.json'), f.key.publicKey);
  assert.equal(result.releases[0].version, '0.12.0'); assert.equal(result.releases.length, 11);
  assert.equal(result.releases.at(-1).available, false); assert.equal(result.releases.filter(r => r.available).length, 10);
  const writes = f.changes.filter(([action, path]) => action === 'put' && path !== '.publish-lock.json');
  assert.equal(writes[0][1], 'index.json'); assert.equal(writes.at(-1)[1], 'index.json');
  assert.equal(f.objects.has('.publish-lock.json'), false);
  assert.ok(f.changes.findIndex(([action]) => action === 'delete') < f.changes.findIndex(([action, path]) => action === 'put' && path.startsWith('releases/')));
});
test('failed upload or public URL verification leaves current release active and releases publication lock', async () => {
  const f = storeFixture(history(3)); f.options.verifyPublic = async () => { throw new Error('domain unavailable'); };
  await assert.rejects(publishR2(f.options), /domain unavailable/);
  assert.equal(verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases[0].version, '0.3.0');
  assert.equal(f.objects.has('.publish-lock.json'), false);
});
test('publisher rechecks final index capacity after concurrent external writes', async () => {
  const f = storeFixture(history(3)), list = f.store.list;
  let verified = 0;
  f.options.verifyPublic = async () => { verified++; };
  f.store.list = async () => {
    const current = await list();
    return verified === f.options.objects.length ? [...current, { key: 'external-upload', size: STORAGE_LIMIT }] : current;
  };
  await assert.rejects(publishR2(f.options), /提交索引前/);
  assert.equal(verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases[0].version, '0.3.0');
  assert.equal(f.objects.has('.publish-lock.json'), false);
});
test('interrupted cleanup retries archived objects without losing version history', async () => {
  const f = storeFixture(history(10)), remove = f.store.delete;
  f.store.delete = async paths => {
    if (paths.some(path => path.startsWith('releases/'))) throw new Error('delete interrupted');
    return remove(paths);
  };
  await assert.rejects(publishR2(f.options), /delete interrupted/);
  const archived = verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases.at(-1);
  assert.equal(archived.available, false);
  assert.ok(f.objects.has(archived.files[0].path));
  f.store.delete = remove; await publishR2(f.options);
  assert.equal(f.objects.has(archived.files[0].path), false);
  const result = verifyIndex(f.objects.get('index.json'), f.key.publicKey);
  assert.equal(result.releases.length, 11);
  assert.equal(result.releases.at(-1).notes, archived.notes);
});
test('publication lock rejects a competing publisher without deleting its lock', async () => {
  const f = storeFixture(history(3)); f.objects.set('.publish-lock.json', Buffer.from('active publisher'));
  await assert.rejects(publishR2(f.options), /precondition failed/);
  assert.deepEqual(f.changes, []);
  assert.equal(f.objects.get('.publish-lock.json').toString(), 'active publisher');
});
test('dry run never mutates, older versions and incorrect signing keys fail safely', async () => {
  const f = storeFixture(history(10)); await publishR2({ ...f.options, dryRun: true }); assert.deepEqual(f.changes, []);
  await assert.rejects(publishR2({ ...f.options, ...releaseFixture('0.9.0') }), /不可覆盖/);
  const other = storeFixture(); await assert.rejects(publishR2({ ...other.options, privateKey: keys().privateKey }), /签名/); assert.deepEqual(other.changes, []);
});
test('adding a platform preserves current release notes, files and version retention count', async () => {
  const releases = history(10);
  releases[0].files = releases[0].files.slice(0, 2);
  const f = storeFixture(releases), next = releaseFixture('0.10.0');
  next.objects = next.objects.filter(({ file }) => file.platform === 'win32');
  next.release.files = next.objects.map(({ file }) => file);
  next.release.notes = 'Do not replace existing notes';
  await publishR2({ ...f.options, ...next });
  const index = verifyIndex(f.objects.get('index.json'), f.key.publicKey);
  assert.equal(index.releases.length, 10);
  assert.equal(index.releases.filter(release => release.available).length, 10);
  assert.equal(index.releases[0].notes, releases[0].notes);
  assert.equal(index.releases[0].publishedAt, releases[0].publishedAt);
  assert.equal(index.releases[0].files.length, 4);
  assert.ok(!f.changes.some(([action, path]) => action === 'delete' && path.startsWith('releases/')));
  const writes = f.changes.filter(([action, path]) => action === 'put' && path.startsWith('releases/'));
  assert.deepEqual(writes.map(([, path]) => path), next.objects.map(({ file }) => file.path));
  f.changes.length = 0;
  await publishR2({ ...f.options, ...next, dryRun: true });
  assert.deepEqual(f.changes, []);
  const changed = structuredClone(next);
  changed.objects[0].data = Buffer.from('changed installer');
  changed.objects[0].file.size = changed.objects[0].data.length;
  changed.objects[0].file.sha512 = createHash('sha512').update(changed.objects[0].data).digest('base64');
  changed.release.files = changed.objects.map(({ file }) => file);
  await assert.rejects(publishR2({ ...f.options, ...changed }), /不可覆盖/);
});
test('failed platform addition never changes the previously signed index', async () => {
  const current = releaseFixture('0.2.0'); current.release.files = current.release.files.slice(0, 2);
  const f = storeFixture([current.release]), next = releaseFixture('0.2.0');
  next.objects = next.objects.filter(({ file }) => file.platform === 'win32');
  next.release.files = next.objects.map(({ file }) => file);
  const before = f.objects.get('index.json');
  await assert.rejects(publishR2({ ...f.options, ...next, verifyPublic: async () => { throw new Error('public URL failed'); } }), /public URL failed/);
  assert.deepEqual(f.objects.get('index.json'), before);
  assert.equal(f.objects.has('.publish-lock.json'), false);
});
test('missing or duplicate installers fail before publication; Windows metadata shares exact digest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linkdeck-release-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(prepareRelease({ version: '0.2.0', notes: 'Fixes', artifacts: dir }), /缺失/);
  for (const { file, data } of releaseFixture().objects.filter(object => object.file.kind !== 'feed')) await writeFile(join(dir, basename(file.path)), data);
  const result = await prepareRelease({ version: '0.2.0', notes: 'Fixes', artifacts: dir });
  const feed = JSON.parse(result.objects.at(-1).data), exe = result.release.files.find(file => file.kind === 'exe');
  assert.equal(feed.files[0].sha512, exe.sha512); assert.equal(feed.files[0].size, exe.size);
  await mkdir(join(dir, 'duplicate')); await writeFile(join(dir, 'duplicate', basename(exe.path)), 'duplicate');
  await assert.rejects(prepareRelease({ version: '0.2.0', notes: 'Fixes', artifacts: dir }), /重复/);
  assert.throws(() => r2Store({}), /R2_ENDPOINT/);
});
test('an explicit platform publishes only its complete artifacts and commits a readable signed index', async t => {
  for (const [target, platform, arch] of [['mac-x64', 'darwin', 'x64'], ['mac-arm64', 'darwin', 'arm64'], ['win-x64', 'win32', 'x64']]) {
    const dir = await mkdtemp(join(tmpdir(), 'linkdeck-platform-release-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const artifacts = releaseFixture().objects.filter(({ file }) => file.platform === platform && file.arch === arch && file.kind !== 'feed');
    for (const { file, data } of artifacts) await writeFile(join(dir, basename(file.path)), data);
    const prepared = await prepareRelease({ version: '0.2.0', notes: 'Platform release', artifacts: dir, target });
    assert.equal(prepared.objects.length, 2);
    assert.ok(prepared.objects.every(({ file }) => file.platform === platform && file.arch === arch));
    const f = storeFixture();
    await publishR2({ ...f.options, ...prepared });
    assert.deepEqual(verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases, [prepared.release]);
    assert.equal(f.objects.size, 3);
    await assert.rejects(prepareRelease({ version: '0.2.0', notes: 'Default still requires all platforms', artifacts: dir }), /缺失/);
    await rm(join(dir, basename(artifacts[0].file.path)));
    await assert.rejects(prepareRelease({ version: '0.2.0', notes: 'Missing selected package', artifacts: dir, target }), /缺失/);
    await assert.rejects(prepareRelease({ version: '0.2.0', notes: 'Invalid target', artifacts: dir, target: 'mac-inter' }), /发布目标/);
  }
});
