import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import test from 'node:test';
import { packageTargets, electronConfig } from '../scripts/electron-config.ts';
import { macSigning } from '../scripts/macos-signing.ts';

test('release target selection rejects ambiguous and unsupported CPUs', () => {
  assert.deepEqual(packageTargets(['--mac']).arches, ['x64', 'arm64']);
  assert.deepEqual(packageTargets(['--win']).arches, ['x64']);
  assert.deepEqual(packageTargets(['--mac', '--arm64', '--dir']), { platform: 'mac', arches: ['arm64'], directory: true });
  for (const args of [[], ['--linux'], ['--win', '--arm64'], ['--mac', '--win'], ['--mac', '--x64', '--arm64'], ['--mac', '--mac']]) {
    assert.throws(() => packageTargets(args));
  }
  const mac = electronConfig({ platform: 'mac', arch: 'arm64', staging: '/stage', electronVersion: '45.5.0', signing: { identity: '-', stable: false } });
  assert.equal(mac.mac.identity, '-');
  assert.equal(mac.mac.hardenedRuntime, false);
  assert.equal(mac.forceCodeSigning, false);
  assert.deepEqual(mac.mac.target, ['dmg']);
  const certificate = electronConfig({ platform: 'mac', arch: 'x64', staging: '/stage', electronVersion: '45.5.0', signing: { stable: true } });
  assert.equal(certificate.mac.identity, undefined, 'let electron-builder find the imported P12 identity');
  assert.equal(certificate.forceCodeSigning, true);
  const win = electronConfig({ platform: 'win', arch: 'x64', staging: '/stage', electronVersion: '45.5.0' });
  assert.deepEqual(win.win.target, ['nsis']);
  assert.equal(win.nsis.oneClick, false);
  assert.equal(win.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(win.nsis.deleteAppDataOnUninstall, false);
  assert.equal(win.extraResources.some(resource => resource.to === 'bridge'), false);
});

test('signing honors explicit identities and does not downgrade invalid certificates', () => {
  const unused = () => { throw new Error('must not auto-discover'); };
  assert.deepEqual(macSigning({}, () => '0 valid identities found'), { identity: '-', stable: false });
  const identity = 'Developer ID Application: Example (ABCDEFGHIJ)';
  assert.deepEqual(macSigning({}, () => `  1) AABBCC "${identity}"\n`), { identity, stable: true });
  assert.deepEqual(macSigning({ CSC_NAME: identity }, unused), { identity, stable: true });
  assert.deepEqual(macSigning({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, unused), { identity: '-', stable: false });
  assert.deepEqual(macSigning({ CSC_NAME: '-' }, unused), { identity: '-', stable: false });
  assert.throws(() => macSigning({ CSC_LINK: '/missing/certificate.p12' }, unused), /不存在/);
  assert.throws(() => macSigning({ CSC_NAME: '-', CSC_LINK: 'https://example.com/certificate.p12' }, unused), /冲突/);
});

test('installed sidecar manifest works without source files or tsx and rejects foreign configuration', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linkdeck-sidecar-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'agy-sidecar.mjs');
  await writeFile(script, '// standalone sidecar version 1');
  const installer = join(dir, 'installer.mjs');
  await build({ entryPoints: ['client/agy/sidecar-config.ts'], bundle: true, platform: 'node', format: 'esm', outfile: installer,
    define: { __CLIENT_BUILD__: 'true', 'process.resourcesPath': JSON.stringify(dir), 'process.versions.electron': '"45.5.0"' } });
  const { installSidecar } = await import(pathToFileURL(installer));
  await installSidecar(dir);
  const file = join(dir, 'sidecars/remote-ssh-sessions/sidecar.json');
  const first = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(first.args, [script]);
  assert.equal(first.env.ELECTRON_RUN_AS_NODE, '1');
  await writeFile(script, '// standalone sidecar version 2');
  await installSidecar(dir);
  const second = JSON.parse(await readFile(file, 'utf8'));
  assert.notEqual(second.env.REMOTE_SSH_SESSIONS_REVISION, first.env.REMOTE_SSH_SESSIONS_REVISION);
  await writeFile(file, JSON.stringify({ ...second, args: ['/custom/sidecar.mjs'] }));
  await assert.rejects(installSidecar(dir), /同名扩展/);
});

test('bundled usage probe is valid JavaScript without reading TS resources at runtime', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linkdeck-usage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const renderer = await transform(await readFile('client/agy/usage-renderer.ts', 'utf8'), { loader: 'ts', target: 'es2022' });
  const source = renderer.code.replace('export async function rendererUsage', 'async function rendererUsage').trim();
  const outfile = join(dir, 'probe.mjs');
  await build({ entryPoints: ['client/agy/usage.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    define: { __AGY_RENDERER_SOURCE__: JSON.stringify(source) } });
  const { rendererUsageExpression } = await import(pathToFileURL(outfile));
  assert.doesNotThrow(() => new Function(`return ${rendererUsageExpression(['profile'], true)}`));
});
