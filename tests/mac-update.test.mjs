import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { chmod, mkdtemp, mkdir, readFile, writeFile, rm, realpath, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macTarget, markMacReady, requireSpace, launchMacHelper } from '../client/update/mac.ts';
const execute = promisify(execFile), helper = new URL('../client/update/mac-install.sh', import.meta.url);
async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'linkdeck-mac-update-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'new/LinkDeck.app'), target = join(dir, 'installed/LinkDeck.app'), user = join(dir, 'profile');
  for (const app of [source, target]) await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
  await mkdir(join(user, 'updates'), { recursive: true });
  await writeFile(join(target, 'Contents/MacOS/LinkDeck'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await writeFile(join(target, 'old-version'), 'keep old');
  await writeFile(join(user, 'config.json'), 'original credentials');
  return { dir, source, target, user };
}
test('mac helper has valid syntax and rejects disk image / symlink / insufficient-space targets', { skip: process.platform !== 'darwin' }, async t => {
  await execute('/bin/sh', ['-n', helper.pathname]);
  const f = await fixture(t); assert.equal(await macTarget(join(f.target, 'Contents/MacOS/LinkDeck')), f.target);
  await assert.rejects(macTarget('/Volumes/LinkDeck/LinkDeck.app/Contents/MacOS/LinkDeck'), /Applications/);
  await mkdir(join(f.dir, 'symlink')); await symlink(f.target, join(f.dir, 'symlink/LinkDeck.app'));
  await assert.rejects(macTarget(join(f.dir, 'symlink/LinkDeck.app/Contents/MacOS/LinkDeck')), /符号链接/);
  await assert.rejects(requireSpace(f.dir, Number.MAX_SAFE_INTEGER), /空间不足/);
  if (process.getuid() !== 0) {
    await chmod(join(f.dir, 'installed'), 0o555);
    try { await assert.rejects(macTarget(join(f.target, 'Contents/MacOS/LinkDeck')), /不可写/); }
    finally { await chmod(join(f.dir, 'installed'), 0o755); }
  }
  await markMacReady(f.user, '0.2.0', ['--linkdeck-update-token=' + 'a'.repeat(32)]);
  assert.equal(await readFile(join(f.user, 'updates/ready-' + 'a'.repeat(32)), 'utf8'), '0.2.0');
});
for (const success of [true, false]) test(`mac replacement helper ${success ? 'commits after readiness' : 'restores old app after launch failure'} without touching credentials`, { skip: process.platform !== 'darwin' }, async t => {
  const f = await fixture(t), token = 'b'.repeat(32);
  const script = success ? '#!/bin/sh\nprintf 0.2.0 > "$LINKDECK_TEST_READY"\nsleep 2\n' : '#!/bin/sh\nexit 1\n';
  await writeFile(join(f.source, 'Contents/MacOS/LinkDeck'), script, { mode: 0o700 });
  await writeFile(join(f.source, 'new-version'), 'new');
  const old = spawn('/bin/sleep', ['20']); await once(old, 'spawn');
  const child = spawn('/bin/sh', [helper.pathname, String(old.pid), f.source, f.target, f.user, token, '0.2.0'], {
    env: { ...process.env, LINKDECK_TEST_READY: join(f.user, `updates/ready-${token}`) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { old.kill(); child.kill(); });
  const completed = once(child, 'exit');
  await new Promise((resolve, reject) => {
    let text = ''; const timer = setTimeout(() => reject(new Error('helper did not acknowledge')), 10_000);
    child.stdout.on('data', data => { text += data; if (text.includes('READY')) { clearTimeout(timer); resolve(); } });
  });
  assert.equal(await readFile(join(f.target, 'old-version'), 'utf8'), 'keep old');
  old.kill(); await once(old, 'exit');
  const [code] = await completed; assert.equal(code, success ? 0 : 1);
  const result = JSON.parse(await readFile(join(f.user, 'updates/install-result.json'), 'utf8'));
  assert.equal(result.status, success ? 'installed' : 'error');
  assert.equal(await readFile(join(f.user, 'config.json'), 'utf8'), 'original credentials');
  assert.equal(await readFile(join(f.target, success ? 'new-version' : 'old-version'), 'utf8'), success ? 'new' : 'keep old');
  assert.equal((await readdir(join(f.dir, 'installed'))).some(name => name.includes('backup')), false);
});
test('main process does not quit on helper spawn failure', { skip: process.platform !== 'darwin' }, async t => {
  const f = await fixture(t);
  await assert.rejects(launchMacHelper({ ...f, userData: f.user, version: '0.2.0', helper: helper.pathname, size: 1,
    spawnImpl: () => { throw new Error('spawn denied'); } }), /spawn denied/);
  assert.equal(await readFile(join(f.target, 'old-version'), 'utf8'), 'keep old');
});
