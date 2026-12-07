import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installSidecar, sessionsEnabled, setSessionsEnabled } from '../client/agy/sidecar-config.ts';

const id = 'remote-ssh-sessions';
async function profile(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-switch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, config: join(dir, 'config.json'), manifest: join(dir, 'sidecars', id, 'sidecar.json') };
}

test('first-run switch is off; installation alone does not enable writing', async t => {
  const { dir, config, manifest } = await profile(t);
  assert.equal(await sessionsEnabled(dir), false);
  await setSessionsEnabled(dir, false);
  await assert.rejects(readFile(config), { code: 'ENOENT' });
  await assert.rejects(readFile(manifest), { code: 'ENOENT' });
  await installSidecar(dir);
  assert.equal(await sessionsEnabled(dir), false);
  await setSessionsEnabled(dir, true);
  assert.deepEqual(JSON.parse(await readFile(config)), { sidecars: { [id]: { enabled: true } } });
  assert.equal(JSON.parse(await readFile(manifest)).restart_policy, 'always');
  await setSessionsEnabled(dir, false);
  assert.equal(await sessionsEnabled(dir), false);
});

test('switch retains unrelated settings, sidecar permissions and linked config on repeated changes', async t => {
  const { dir, config } = await profile(t);
  const target = join(dir, 'linked.json');
  const original = { sidecars: { other: { enabled: true }, [id]: { projectId: 'local', enabled: false } }, plugins: { example: {} } };
  await writeFile(target, JSON.stringify(original));
  await symlink(target, config);
  for (const enabled of [true, true, false]) {
    await setSessionsEnabled(dir, enabled);
    assert.equal(await sessionsEnabled(dir), enabled);
    const expected = structuredClone(original);
    expected.sidecars[id].enabled = enabled;
    assert.deepEqual(JSON.parse(await readFile(target)), expected);
  }
});

test('enabled installations upgrade old manifests and source revisions without toggling permission', async t => {
  const { dir, config, manifest } = await profile(t);
  await setSessionsEnabled(dir, true);
  const settings = await readFile(config, 'utf8');
  const current = JSON.parse(await readFile(manifest, 'utf8'));
  assert.match(current.env.REMOTE_SSH_SESSIONS_REVISION, /^[a-f0-9]{64}$/);
  for (const env of [undefined, { REMOTE_SSH_SESSIONS_REVISION: 'old-version' }]) {
    await writeFile(manifest, JSON.stringify({ ...current, env }));
    await installSidecar(dir);
    assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), current);
    assert.equal(await readFile(config, 'utf8'), settings);
    assert.equal(await sessionsEnabled(dir), true);
  }
  await writeFile(manifest, JSON.stringify({ ...current, args: [current.args.at(-1).replace(/\.ts$/, '.mjs')], env: undefined }));
  await installSidecar(dir);
  assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), current);
  const installed = await stat(manifest);
  await installSidecar(dir);
  assert.equal((await stat(manifest)).mtimeMs, installed.mtimeMs);
  await writeFile(manifest, JSON.stringify({ ...current, env: { ...current.env, CUSTOM_SETTING: 'keep' } }));
  await assert.rejects(installSidecar(dir), /同名扩展/);
  assert.equal(JSON.parse(await readFile(manifest)).env.CUSTOM_SETTING, 'keep');
});

test('refuses invalid settings or a conflicting manifest without enabling writes', async t => {
  const { dir, config, manifest } = await profile(t);
  await assert.rejects(setSessionsEnabled(dir, 'false'), /布尔值/);
  for (const invalid of ['{', '[]', '{"sidecars":[]}', '{"sidecars":{"remote-ssh-sessions":{"enabled":1}}}']) {
    await writeFile(config, invalid);
    await assert.rejects(setSessionsEnabled(dir, true));
    assert.equal(await readFile(config, 'utf8'), invalid);
    await assert.rejects(readFile(manifest), { code: 'ENOENT' });
  }
  await writeFile(config, '{}');
  await mkdir(join(dir, 'sidecars', id), { recursive: true });
  await writeFile(manifest, '{"command":"custom"}');
  await assert.rejects(setSessionsEnabled(dir, true), /同名扩展/);
  assert.equal(await sessionsEnabled(dir), false);
  assert.equal(await readFile(manifest, 'utf8'), '{"command":"custom"}');
});

test('upgrades manifests across dev checkouts and packaged/relocated builds while rejecting foreign entries', async t => {
  const { dir, config, manifest } = await profile(t);
  await setSessionsEnabled(dir, true);
  const current = JSON.parse(await readFile(manifest, 'utf8'));
  const settings = await readFile(config, 'utf8');

  const variants = [
    {
      ...current,
      command: '/Applications/LinkDeck.app/Contents/MacOS/LinkDeck',
      args: ['/Applications/LinkDeck.app/Contents/Resources/agy-sidecar.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1', REMOTE_SSH_SESSIONS_REVISION: 'pkg-mac' },
    },
    {
      ...current,
      command: 'C:\\Program Files\\LinkDeck\\LinkDeck.exe',
      args: ['C:\\Program Files\\LinkDeck\\resources\\agy-sidecar.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1', REMOTE_SSH_SESSIONS_REVISION: 'pkg-win' },
    },
    {
      ...current,
      command: '/opt/node/bin/node',
      args: ['--import', 'file:///other/repo/node_modules/tsx/dist/loader.mjs', '/other/repo/client/agy/sidecar/main.ts'],
      env: { REMOTE_SSH_SESSIONS_REVISION: 'other-checkout' },
    },
  ];
  for (const variant of variants) {
    await writeFile(manifest, JSON.stringify(variant));
    await installSidecar(dir);
    assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), current);
    assert.equal(await readFile(config, 'utf8'), settings);
  }

  for (const foreign of [
    { ...current, args: ['/custom/sidecar.mjs'] },
    { ...current, cwd: '/tmp' },
  ]) {
    await writeFile(manifest, JSON.stringify(foreign));
    await assert.rejects(installSidecar(dir), /同名扩展/);
  }
});
