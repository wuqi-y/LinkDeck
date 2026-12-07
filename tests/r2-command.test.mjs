import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { releaseArguments, runRelease } from '../scripts/r2-release.ts';
import { keys, releaseFixture } from './helpers/updates.mjs';
import { generateReleaseNotes } from '../scripts/release-notes.ts';
import { verifyIndex } from '../client/update/manifest.ts';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'r2-command-')); t.after(() => rm(root, { recursive: true, force: true }));
  const key = keys(), calls = [], objects = new Map(), logs = []; let modelCalls = 0;
  await mkdir(join(root, 'electron')); await mkdir(join(root, 'release/mac-x64'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ version: '0.2.0' }));
  await writeFile(join(root, 'electron/update-public-key.pem'), key.publicKey);
  await writeFile(join(root, 'private.pem'), key.privateKey);
  for (const { file, data } of releaseFixture().objects.slice(0, 2)) await writeFile(join(root, 'release/mac-x64', basename(file.path)), data);
  const store = {
    async list() { return [...objects].map(([key, value]) => ({ key, size: value.length })); },
    async getIndex() { return objects.has('index.json') ? { data: objects.get('index.json'), etag: 'etag' } : null; },
    async put(path, data, options) { assert.ok(!options.immutable || !objects.has(path)); calls.push(['put', path]); objects.set(path, data); return 'etag'; },
    async verify(path, size, hash) { assert.equal(objects.get(path)?.length, size); assert.equal(createHash('sha512').update(objects.get(path)).digest('base64'), hash); },
    async delete(paths) { for (const path of paths) { calls.push(['delete', path]); objects.delete(path); } },
  };
  const options = { root, env: { LINKDECK_UPDATE_PRIVATE_KEY: join(root, 'private.pem'), RELEASE_LLM_BASE_URL: 'https://model.example', RELEASE_LLM_API_KEY: 'test-secret-key' },
    storeFactory: () => store, changes: async () => 'feat: signed update history', verifyPublic: async () => {}, log: line => logs.push(line),
    generateNotes: input => { modelCalls++; return generateReleaseNotes({ ...input, fetchImpl: async () => new Response(JSON.stringify({ content: [{ type: 'text', text: '- 支持签名更新与版本历史。' }] })) }); },
  };
  return { root, key, calls, objects, logs, options, modelCalls: () => modelCalls };
}
test('no-argument command discovers current-version packages, generates notes and publishes the signed index', async t => {
  const f = await fixture(t);
  // Historical backups can contain duplicate names; default discovery must not publish them.
  await mkdir(join(f.root, 'release/backup'), { recursive: true });
  const artifact = releaseFixture().objects[0]; await writeFile(join(f.root, 'release/backup', basename(artifact.file.path)), 'old backup');
  await writeFile(join(f.root, 'release/mac-x64/LinkDeck-0.1.0-macos-x64.dmg'), 'old version');
  await runRelease([], f.options);
  assert.equal(f.modelCalls(), 1);
  const release = verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases[0];
  assert.equal(release.version, '0.2.0'); assert.equal(release.files.length, 2);
  assert.equal(release.notes, '- 支持签名更新与版本历史。');
  assert.ok(release.files.every(file => file.path.startsWith('releases/0.2.0/mac-x64/')));
  assert.equal((await readFile(join(f.root, 'release/notes-0.2.0.md'), 'utf8')).trim(), release.notes);
  assert.equal(f.objects.size, 3);
  f.calls.length = 0;
  await runRelease([], f.options);
  assert.equal(f.modelCalls(), 1, 'already published releases reuse their original notes');
  assert.ok(f.calls.every(([, path]) => path === '.publish-lock.json'));
  assert.ok(f.logs.some(line => line.includes('无需重复上传')));
});
test('dry run may generate notes but makes no storage mutations; manual notes skip the model', async t => {
  const f = await fixture(t);
  await runRelease(['--dry-run'], f.options);
  assert.equal(f.modelCalls(), 1); assert.deepEqual(f.calls, []);
  await writeFile(join(f.root, 'manual.md'), '人工说明');
  await runRelease(['--target', 'mac-x64', '--notes', 'manual.md'], { ...f.options, generateNotes: () => assert.fail('must not call model') });
  assert.equal(verifyIndex(f.objects.get('index.json'), f.key.publicKey).releases[0].notes, '人工说明');
});
test('missing or incomplete current-platform packages fail before invoking the model or uploading', async t => {
  const f = await fixture(t);
  await assert.rejects(runRelease(['--target', 'mac-arm64'], f.options), /缺失/);
  await rm(join(f.root, 'release/mac-x64/LinkDeck-0.2.0-macos-x64.zip'));
  await assert.rejects(runRelease([], f.options), /缺失/);
  await rm(join(f.root, 'release/mac-x64/LinkDeck-0.2.0-macos-x64.dmg'));
  await assert.rejects(runRelease([], f.options), /没有找到当前版本/);
  assert.equal(f.modelCalls(), 0); assert.deepEqual(f.calls, []);
});
test('model and signing errors stop before any remote write', async t => {
  const f = await fixture(t);
  await assert.rejects(runRelease([], { ...f.options, generateNotes: async () => { throw new Error('HTTP 401'); } }), /HTTP 401/);
  assert.deepEqual(f.calls, []);
  await writeFile(join(f.root, 'private.pem'), keys().privateKey);
  await assert.rejects(runRelease([], f.options), /公私钥不匹配/);
  assert.equal(f.modelCalls(), 0); assert.deepEqual(f.calls, []);
});
test('release CLI rejects ambiguous arguments and npm shortcuts forward the chosen target', async () => {
  assert.equal(releaseArguments([]).target, 'auto');
  for (const args of [['--version', '9.0.0'], ['--target'], ['--notes', '--dry-run'], ['--target', 'mac-x64', '--target', 'win-x64'], ['--target', 'linux']]) assert.throws(() => releaseArguments(args));
  const { scripts } = JSON.parse(await readFile('package.json', 'utf8'));
  assert.match(scripts['release:r2::mac:x64'], /--target mac-x64$/);
  assert.match(scripts['release:r2::mac:arm64'], /--target mac-arm64$/);
  assert.match(scripts['release:r2::win:x64'], /--target win-x64$/);
  assert.equal(scripts['release:r2::win'], 'npm run release:r2::win:x64 --');
});
