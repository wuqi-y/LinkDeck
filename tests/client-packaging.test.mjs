import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, transform } from 'esbuild';
import test from 'node:test';
import { packageTargets, electronConfig } from '../scripts/electron-config.ts';
import { macSigning } from '../scripts/macos-signing.ts';

test('packaging lets the builder provision Electron for native and cross-architecture targets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linkdeck-packaging-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const metadata = await readFile('package.json', 'utf8');
  // Run the real entry point without downloads, builds, signing, or checkout writes.
  // Simulating an x64 Mac also exercises the native-runtime branch on other hosts.
  const stubs = {
    'electron-builder': `
      export const calls = [];
      export async function build(options) { calls.push(options); return []; }
      const target = { createTarget: (targets, arch) => ({ targets, arch }) };
      export const Platform = { MAC: target, WINDOWS: target };
      export const Arch = { x64: 'x64', arm64: 'arm64' };
    `,
    'node:fs/promises': `
      export const writes = [];
      export async function readFile(path) {
        const metadata = ${JSON.stringify(metadata)};
        if (path.endsWith('node-pty/package.json')) return JSON.stringify({ version: JSON.parse(metadata).optionalDependencies['node-pty'] });
        return metadata;
      }
      export async function chmod() {}
      export async function cp() {}
      export async function mkdir() {}
      export async function rm() {}
      export async function writeFile(path, data) { writes.push([path, data]); }
    `,
    './package-python.ts': 'export async function preparePython() {} export function verifyPythonRuntime() {}',
    './package-utils.ts': 'export function run() {} export function capture() { return ""; }',
    './macos-signing.ts': 'export function macSigning() { return { identity: "-", stable: false }; } export function verifyMacSignature() {}',
  };
  const outfile = join(dir, 'packaging.mjs');
  await build({
    stdin: { contents: 'import "./scripts/package-client.ts"; export { calls } from "electron-builder"; export { writes } from "node:fs/promises";', resolveDir: resolve('.') },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: 'function skipChdir() {}' },
    define: {
      'process.argv': JSON.stringify(['node', 'package-client.ts', '--mac']),
      'process.platform': '"darwin"', 'process.arch': '"x64"', 'process.chdir': 'skipChdir',
      'import.meta.url': JSON.stringify(new URL('../scripts/package-client.ts', import.meta.url).href),
      'import.meta.dirname': JSON.stringify(resolve('scripts')),
    },
    plugins: [{ name: 'isolate-packaging-side-effects', setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(stubs, path) ? { path, namespace: 'stub' } : undefined);
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: stubs[path], loader: 'js' }));
    } }],
  });
  const { calls, writes } = await import(pathToFileURL(outfile));
  assert.deepEqual(calls.map(call => call.targets.arch), ['x64', 'arm64']);
  for (const [, data] of writes) {
    const pkg = JSON.parse(data);
    assert.equal(pkg.dependencies['node-pty'], JSON.parse(metadata).optionalDependencies['node-pty']);
    assert.equal('ip2region' in (pkg.dependencies || {}), false, 'desktop installer must not include ip2region');
  }
  for (const { config, publish } of calls) {
    assert.equal(config.electronDist, undefined, 'a clean install need not contain a local Electron dist');
    assert.equal(config.electronVersion, JSON.parse(metadata).devDependencies.electron);
    assert.equal(publish, 'never');
  }
});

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
  assert.deepEqual(mac.mac.target, ['dmg', 'zip']);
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

test('full-package updates disable blockmaps on the installed builder targets', async () => {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const { MacPackager } = builderRequire('app-builder-lib');
  const config = electronConfig({ platform: 'mac', arch: 'x64', staging: '/stage', electronVersion: '45.5.0' });
  const targets = [];
  // Use the dependency's real target factory to detect changes to the ZIP hook contract.
  MacPackager.prototype.createTargets.call({ config }, ['dmg', 'zip'], (_name, create) => targets.push(create('/output')));
  await config.afterPack({ electronPlatformName: 'darwin', targets });
  assert.equal(targets.find(target => target.name === 'dmg').options.writeUpdateInfo, false);
  assert.equal(targets.find(target => target.name === 'zip').isWriteUpdateInfo, false);
  await assert.rejects(config.afterPack({ electronPlatformName: 'darwin', targets: [{ name: 'zip' }] }), /ZIP 接口已变化/);
  const win = electronConfig({ platform: 'win', arch: 'x64', staging: '/stage', electronVersion: '45.5.0' });
  assert.equal(win.nsis.differentialPackage, false);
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
  for (const previous of [
    {
      ...second,
      command: '/Users/dev/.nvm/versions/node/v22.22.1/bin/node',
      args: ['--import', 'file:///Users/dev/remote-ssh/node_modules/tsx/dist/loader.mjs', '/Users/dev/remote-ssh/client/agy/sidecar/main.ts'],
      env: { REMOTE_SSH_SESSIONS_REVISION: 'dev-rev' },
    },
    {
      ...second,
      command: '/old/LinkDeck.app/Contents/MacOS/LinkDeck',
      args: ['/old/LinkDeck.app/Contents/Resources/agy-sidecar.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1', REMOTE_SSH_SESSIONS_REVISION: 'old-pkg-rev' },
    },
  ]) {
    await writeFile(file, JSON.stringify(previous));
    await installSidecar(dir);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), second);
  }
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
