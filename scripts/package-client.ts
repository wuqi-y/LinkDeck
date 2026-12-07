import { build, Platform, Arch } from 'electron-builder';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { electronConfig, packageTargets } from './electron-config.ts';
import { macSigning } from './macos-signing.ts';
import { preparePython } from './package-python.ts';
import { run } from './package-utils.ts';

const require = createRequire(import.meta.url);
const target = packageTargets(process.argv.slice(2));
if (target.platform === 'mac' && process.platform !== 'darwin') throw new Error('DMG 和 macOS 签名必须在 macOS 上构建');
const root = resolve(import.meta.dirname, '..');
process.chdir(root);
const metadata = JSON.parse(await readFile('package.json', 'utf8'));
const signing = target.platform === 'mac' ? macSigning() : undefined;
console.log(`打包 LinkDeck ${metadata.version}：${target.platform} / ${target.arches.join(', ')}${signing ? ` / ${signing.stable ? 'Developer ID' : 'ad-hoc 自签名'}` : ''}`);
run(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit']);
run(process.execPath, ['--import=tsx', 'scripts/build.ts', '--client']);

for (const arch of target.arches) {
  const staging = resolve('dist/package', `${target.platform}-${arch}`);
  await rm(staging, { recursive: true, force: true });
  const app = join(staging, 'app');
  await mkdir(join(app, 'dist/client'), { recursive: true });
  await mkdir(join(app, 'web'), { recursive: true });
  await cp('dist/client/main.mjs', join(app, 'dist/client/main.mjs'));
  await cp('dist/desktop', join(app, 'dist/desktop'), { recursive: true });
  await cp('web/logo.png', join(app, 'web/logo.png'));
  const dependencies: Record<string, string> = {};
  if (target.platform === 'win') {
    const pty = dirname(require.resolve('node-pty/package.json'));
    dependencies['node-pty'] = JSON.parse(await readFile(join(pty, 'package.json'), 'utf8')).version;
    const destination = join(app, 'node_modules/node-pty');
    await mkdir(destination, { recursive: true });
    for (const file of ['package.json', 'LICENSE', 'lib', `prebuilds/win32-${arch}`]) {
      await cp(join(pty, file), join(destination, file), { recursive: true, filter: file => !/\.(?:map|pdb)$|\.test\.js$/.test(file) });
    }
    // node-addon-api is a declared dependency of node-pty (headers only at runtime).
    const napi = dirname(require.resolve('node-addon-api/package.json'));
    await cp(napi, join(app, 'node_modules/node-addon-api'), { recursive: true });
    for (const file of ['conpty.node', 'conpty_console_list.node', 'pty.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']) {
      const binary = await readFile(join(destination, `prebuilds/win32-${arch}`, file));
      const offset = binary.readUInt32LE(0x3c);
      if (binary.toString('ascii', 0, 2) !== 'MZ' || binary.toString('ascii', offset, offset + 4) !== 'PE\0\0' || binary.readUInt16LE(offset + 4) !== 0x8664) {
        throw new Error(`node-pty 不是 Windows x64 二进制：${file}`);
      }
    }
  } else await preparePython(join(staging, 'bridge'), arch);
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'linkdeck', productName: 'LinkDeck', version: metadata.version,
    description: metadata.description, author: 'LinkDeck', private: true, type: 'module', main: 'dist/client/main.mjs', dependencies }, null, 2) + '\n');
  let config = electronConfig({ platform: target.platform, arch, staging, electronVersion: metadata.devDependencies.electron, signing });
  // Reuse the installed runtime only for the exact platform/CPU; other builds download theirs.
  if ((target.platform === 'mac' ? 'darwin' : 'win32') === process.platform && arch === process.arch) {
    config = { ...config, electronDist: join(dirname(require.resolve('electron/package.json')), 'dist') };
  }
  const platform = target.platform === 'mac' ? Platform.MAC : Platform.WINDOWS;
  // Keep publishing disabled even if the shell has CI or release credentials.
  const artifacts = await build({ projectDir: root, config, publish: 'never',
    targets: platform.createTarget([target.directory ? 'dir' : target.platform === 'mac' ? 'dmg' : 'nsis'], arch === 'x64' ? Arch.x64 : Arch.arm64) });
  for (const artifact of artifacts) console.log(`已生成：${artifact}`);
}
