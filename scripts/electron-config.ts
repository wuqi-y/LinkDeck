import type { Configuration } from 'electron-builder';
import { join, resolve } from 'node:path';
import { verifyMacSignature } from './macos-signing.ts';
import { capture, run } from './package-utils.ts';
import { verifyPythonRuntime } from './package-python.ts';

export type PackagePlatform = 'mac' | 'win';
export type PackageArch = 'x64' | 'arm64';

export function electronConfig({ platform, arch, staging, electronVersion, signing }: {
  platform: PackagePlatform; arch: PackageArch; staging: string; electronVersion: string;
  signing?: { identity?: string; stable: boolean };
}): Configuration {
  return {
    appId: 'com.linkdeck.client', productName: 'LinkDeck', electronVersion,
    directories: { app: join(staging, 'app'), output: resolve('release', `${platform}-${arch}`), buildResources: resolve('electron') },
    files: ['dist/**', 'web/logo.png', 'package.json'],
    asar: true, asarUnpack: ['node_modules/node-pty/**'],
    // Keep an English fallback plus both Chinese locales for native Chromium UI.
    electronLanguages: ['en-US', 'zh-CN', 'zh-TW'],
    compression: 'maximum',
    // Use the staged Node-API prebuild for the target, including when cross-compiling.
    npmRebuild: false,
    // Runtime downloads use the signed R2 index; builds never publish implicitly.
    publish: null,
    extraResources: [{ from: resolve('dist/client/agy-sidecar.mjs'), to: 'agy-sidecar.mjs' },
      ...(platform === 'win' ? [{ from: resolve('dist/client/codex-stdio.mjs'), to: 'codex-stdio.mjs' }] : []),
      { from: resolve('electron/update-public-key.pem'), to: 'updates/public-key.pem' },
      ...(platform === 'win' ? [{ from: resolve('electron/app-update.yml'), to: 'app-update.yml' }] : []),
      ...(platform === 'mac' ? [{ from: resolve('client/update/mac-install.sh'), to: 'updates/mac-install.sh' }] : []),
      ...(platform === 'mac' ? [{ from: join(staging, 'bridge'), to: 'bridge' }] : [])],
    forceCodeSigning: signing?.stable ?? false,
    mac: {
      target: ['dmg', 'zip'], artifactName: '${productName}-${version}-macos-${arch}.${ext}',
      icon: resolve('web/logo.png'), category: 'public.app-category.developer-tools',
      identity: signing ? signing.identity : '-', hardenedRuntime: signing?.stable ?? false,
      gatekeeperAssess: false, notarize: false,
      entitlements: resolve('electron/entitlements.mac.plist'), entitlementsInherit: resolve('electron/entitlements.mac.plist'),
      // Python also ships archives and binary test data. Only its Mach-O
      // interpreter and shared libraries are executable signing targets.
      signIgnore: ['/Contents/Resources/bridge/(?!.*(?:\\.so|\\.dylib|/python3\\.12)$)'],
      extendInfo: {
        NSDesktopFolderUsageDescription: 'LinkDeck 需要访问您选择共享的本机项目和文件。',
        NSDocumentsFolderUsageDescription: 'LinkDeck 需要访问您选择共享的本机项目和文件。',
        NSDownloadsFolderUsageDescription: 'LinkDeck 需要访问您选择共享的下载文件。',
      },
    },
    // R2 publishes complete files with its own signed index; DMG blockmaps are unused.
    dmg: { sign: false, format: 'UDBZ', writeUpdateInfo: false },
    win: { target: ['nsis'], icon: resolve('web/logo.png'), artifactName: '${productName}-${version}-windows-${arch}-setup.${ext}' },
    nsis: { oneClick: false, allowToChangeInstallationDirectory: true, perMachine: false,
      // The updater deliberately uses full downloads; retain compact solid archives.
      differentialPackage: false,
      createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'LinkDeck',
      // An installer must not start a network-connected client as a side effect.
      runAfterFinish: false, deleteAppDataOnUninstall: false },
    afterPack: async context => {
      if (context.electronPlatformName === 'darwin') {
        for (const target of context.targets) {
          if (target.name !== 'zip') continue;
          // electron-builder 26 hardcodes ZIP update info with no config switch.
          // Guard its internal flag so an upgrade cannot silently re-enable blockmaps.
          if (!('isWriteUpdateInfo' in target) || typeof target.isWriteUpdateInfo !== 'boolean') {
            throw new Error('electron-builder ZIP 接口已变化，无法关闭 blockmap；请检查打包配置');
          }
          target.isWriteUpdateInfo = false;
        }
        return;
      }
      if (context.electronPlatformName !== 'win32' || process.platform !== 'win32') return;
      const native = join(context.appOutDir, 'resources/app.asar.unpacked/node_modules/node-pty/prebuilds/win32-x64');
      // Run only Electron's Node mode: validate native loading without a window,
      // terminal session, listener, or changes to the user's profile.
      const source = ['conpty.node', 'conpty_console_list.node', 'pty.node']
        .map(file => `require(${JSON.stringify(join(native, file))});`).join('\n');
      capture(join(context.appOutDir, 'LinkDeck.exe'), ['-e', source], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      console.log('Windows 安装包原生终端模块加载校验通过');
    },
    afterSign: async context => {
      if (context.electronPlatformName !== 'darwin') return;
      const app = join(context.appOutDir, 'LinkDeck.app');
      verifyMacSignature(app, signing?.stable ?? false);
      const python = join(app, 'Contents/Resources/bridge/python/bin/python3.12');
      const native = join(app, `Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-${arch}`);
      const dependencies = [python, join(native, 'pty.node'), join(native, 'spawn-helper')];
      for (const binary of dependencies) run('/usr/bin/codesign', ['--verify', '--strict', binary]);
      for (const binary of [join(app, 'Contents/MacOS/LinkDeck'), ...dependencies]) {
        run('/usr/bin/lipo', [binary, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64']);
      }
      if (arch === process.arch) verifyPythonRuntime(join(app, 'Contents/Resources/bridge'));
    },
  };
}

export function packageTargets(args: string[]): { platform: PackagePlatform; arches: PackageArch[]; directory: boolean } {
  const allowed = new Set(['--mac', '--win', '--x64', '--arm64', '--dir']);
  if (args.some(arg => !allowed.has(arg)) || new Set(args).size !== args.length || Number(args.includes('--mac')) + Number(args.includes('--win')) !== 1
    || (args.includes('--x64') && args.includes('--arm64'))) throw new Error('用法：--mac [--x64|--arm64] 或 --win --x64，可加 --dir');
  const platform = args.includes('--mac') ? 'mac' : 'win';
  if (platform === 'win' && args.includes('--arm64')) throw new Error('Windows 安装器目前只支持 x64');
  const arches: PackageArch[] = args.includes('--arm64') ? ['arm64'] : args.includes('--x64') || platform === 'win' ? ['x64'] : ['x64', 'arm64'];
  return { platform, arches, directory: args.includes('--dir') };
}
