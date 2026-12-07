import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, realpath, rm, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { UPDATE_APP_ID, type ReleaseFile } from '../../shared/updates.ts';
import { verifyFile } from './manifest.ts';
const execute = promisify(execFile);
const SPACE_MARGIN = 128 * 1024 * 1024;
export async function requireSpace(directory: string, bytes: number) {
  const info = await statfs(directory);
  if (info.bavail * info.bsize < bytes + SPACE_MARGIN) throw new Error('磁盘空间不足，无法安全准备更新及备份');
}
export async function macTarget(executable: string) {
  const target = resolve(executable, '../../..');
  if (basename(target) !== 'LinkDeck.app' || executable !== join(target, 'Contents/MacOS/LinkDeck')) throw new Error('当前应用路径不支持自动替换');
  if (target.includes('/AppTranslocation/') || target.startsWith('/Volumes/')) throw new Error('请先将 LinkDeck 拖入 Applications 并从安装目录启动，再进行更新');
  if (await realpath(target) !== target) throw new Error('不支持通过符号链接替换应用，请从实际安装位置启动');
  try { await access(dirname(target), constants.W_OK); }
  catch (error) { throw new Error('应用目录不可写，请手动覆盖安装或移入当前用户可写的 Applications 目录', { cause: error }); }
  return target;
}
export async function prepareMac(zip: string, file: ReleaseFile, version: string, target: string, cache: string) {
  await verifyFile(zip, file);
  const options = { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 };
  const listing = await execute('/usr/bin/unzip', ['-Z1', zip], options);
  for (const entry of listing.stdout.trim().split('\n')) {
    if (!entry.startsWith('LinkDeck.app/') || entry.includes('\\') || entry.split('/').includes('..')) throw new Error('更新 ZIP 包含不安全或非预期的路径');
  }
  const summary = await execute('/usr/bin/unzip', ['-Z', '-t', zip], options);
  const size = Number(/(\d+) bytes uncompressed/.exec(summary.stdout)?.[1]);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('无法确定更新应用解压大小');
  await requireSpace(cache, size * 2); await requireSpace(dirname(target), size * 2);
  const directory = join(cache, `staged-${randomBytes(16).toString('hex')}`);
  await mkdir(directory, { mode: 0o700 });
  try {
    await execute('/usr/bin/ditto', ['-x', '-k', zip, directory], { ...options, timeout: 180_000 });
    const source = join(directory, 'LinkDeck.app');
    const { stdout } = await execute('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(source, 'Contents/Info.plist')], options);
    const info = JSON.parse(stdout);
    if (info.CFBundleIdentifier !== UPDATE_APP_ID || info.CFBundleShortVersionString !== version || info.CFBundleExecutable !== 'LinkDeck') throw new Error('更新应用标识、版本或可执行文件不匹配');
    await execute('/usr/bin/lipo', [join(source, 'Contents/MacOS/LinkDeck'), '-verify_arch', file.arch === 'x64' ? 'x86_64' : 'arm64'], options);
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', source], options);
    return { source, size };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}
export async function launchMacHelper({ source, target, userData, version, helper, size, spawnImpl = spawn }: {
  source: string; target: string; userData: string; version: string; helper: string; size: number; spawnImpl?: typeof spawn;
}) {
  await macTarget(join(target, 'Contents/MacOS/LinkDeck'));
  await requireSpace(dirname(target), size);
  const token = randomBytes(16).toString('hex');
  const file = join(userData, 'updates', `install-${token}.sh`);
  await copyFile(helper, file);
  return new Promise<void>((resolve, reject) => {
    const child = spawnImpl('/bin/sh', [file, String(process.pid), source, target, userData, token, version], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '', done = false;
    const finish = (error?: Error) => {
      if (done) return; done = true; clearTimeout(timer);
      if (error) { child.kill(); reject(error); }
      else { child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); resolve(); }
    };
    const timer = setTimeout(() => finish(new Error('更新助手准备超时，当前应用未退出')), 180_000);
    child.stdout?.on('data', chunk => { output = (output + String(chunk)).slice(-1024); if (output.includes('READY\n')) finish(); });
    child.stderr?.on('data', chunk => { errors = (errors + String(chunk)).slice(-2000); });
    child.once('error', error => finish(error));
    child.once('exit', code => finish(new Error(`更新助手启动失败（${code}）：${errors}`)));
  });
}
export async function markMacReady(userData: string, version: string, argv = process.argv) {
  const token = argv.find(arg => arg.startsWith('--linkdeck-update-token='))?.split('=')[1];
  if (!token) return;
  if (!/^[a-f0-9]{32}$/.test(token)) throw new Error('更新就绪令牌无效');
  await writeFile(join(userData, 'updates', `ready-${token}`), version, { mode: 0o600 });
}
export async function readInstallFailure(userData: string) {
  try {
    const result = JSON.parse(await readFile(join(userData, 'updates/install-result.json'), 'utf8'));
    if (typeof result.message !== 'string' || !['error', 'installed'].includes(result.status)) throw new Error('更新安装结果格式无效');
    return result.status === 'error' ? result.message as string : null;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
