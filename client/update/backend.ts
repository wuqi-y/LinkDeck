import { basename, dirname, join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import type { NsisUpdater } from 'electron-updater';
import type { ReleaseEntry, ReleaseFile } from '../../shared/updates.ts';
import { artifactUrl, verifyFile } from './manifest.ts';
import { downloadFile } from './network.ts';
import { launchMacHelper, macTarget, prepareMac, requireSpace } from './mac.ts';
import type { UpdateBackend } from './controller.ts';

export function createUpdateBackend({ platform, userData, executable, helper, quit, onError }: {
  platform: string; userData: string; executable: string; helper: string; quit(): void; onError(error: unknown): void;
}): UpdateBackend {
  const cache = join(userData, 'updates/downloads');
  let ready: { release: ReleaseEntry; file: ReleaseFile; path: string } | null = null;
  let windows: NsisUpdater | null = null;
  return {
    async download(release, file, progress) {
      ready = null;
      await mkdir(cache, { recursive: true, mode: 0o700 });
      await requireSpace(cache, file.size);
      if (platform === 'darwin') {
        await macTarget(executable);
        const path = join(cache, basename(file.path));
        await downloadFile(file, path, progress);
        ready = { release, file, path }; return;
      }
      if (platform !== 'win32') throw new Error('当前平台不支持更新');
      const feed = release.files.find(item => item.kind === 'feed');
      if (!feed) throw new Error('缺少 Windows 更新元数据');
      const feedPath = join(cache, `${release.version}-latest.yml`);
      await downloadFile(feed, feedPath, () => {});
      const { NsisUpdater: Updater } = await import('electron-updater');
      if (windows) windows.removeAllListeners();
      windows = new Updater({ provider: 'generic', url: new URL('./', artifactUrl(feed)).href });
      windows.autoDownload = false; windows.autoInstallOnAppQuit = false;
      windows.allowPrerelease = false; windows.allowDowngrade = false;
      windows.disableDifferentialDownload = true; windows.disableWebInstaller = true;
      windows.on('error', onError);
      windows.on('download-progress', info => progress(info.transferred, info.total));
      const result = await windows.checkForUpdates(), info = result?.updateInfo;
      // The library fetches YAML itself. Bind its chosen file back to the signed
      // index before any EXE download, including when an intermediary changes YAML.
      if (!info || info.version !== release.version || info.files.length !== 1 || ('packages' in info && info.packages) ||
        info.files[0].url !== basename(file.path) || info.files[0].sha512 !== file.sha512 || info.files[0].size !== file.size) throw new Error('Windows 更新元数据与签名索引不一致');
      const paths = await windows.downloadUpdate();
      if (paths.length !== 1) throw new Error('Windows 更新下载结果无效');
      ready = { release, file, path: paths[0] };
    },
    async verify() {
      if (!ready) throw new Error('没有已下载的更新包');
      await verifyFile(ready.path, ready.file);
    },
    async install() {
      if (!ready) throw new Error('没有已下载的更新包');
      await verifyFile(ready.path, ready.file);
      if (platform === 'win32') {
        if (!windows) throw new Error('Windows 安装器状态已失效，请重新下载');
        windows.quitAndInstall(true, true); return;
      }
      const target = await macTarget(executable);
      const prepared = await prepareMac(ready.path, ready.file, ready.release.version, target, cache);
      try { await launchMacHelper({ ...prepared, target, userData, version: ready.release.version, helper }); }
      catch (error) { await rm(dirname(prepared.source), { recursive: true, force: true }); throw error; }
      quit();
    },
  };
}
