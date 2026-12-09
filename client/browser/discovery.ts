import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { errorCode } from '../../shared/errors.ts';
import type { ChromeDiscovery } from '../../shared/browser.ts';

const exec = promisify(execFile);
export const CHROME_SETUP_URL = 'chrome://inspect/#remote-debugging';
export function chromeLocations(platform = process.platform, home = os.homedir(), env = process.env) {
  if (platform === 'darwin') return { dataDir: path.join(home, 'Library/Application Support/Google/Chrome'), executables: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')] };
  if (platform === 'win32') {
    const join = path.win32.join;
    const local = env.LOCALAPPDATA || join(home, 'AppData/Local');
    // A 32-bit process can see the x86 directory through ProgramFiles.
    // ProgramW6432 points to the native installation in that case.
    const roots = new Set([env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], local]);
    return {
      dataDir: join(local, 'Google/Chrome/User Data'),
      executables: [...roots].filter((root): root is string => Boolean(root)).map(root => join(root, 'Google/Chrome/Application/chrome.exe')),
    };
  }
  if (platform === 'linux') return { dataDir: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'google-chrome'), executables: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'] };
  throw new Error('当前系统暂不支持 Chrome 接入');
}
export function chromeEndpoint(contents: string) {
  if (contents.length > 512) throw new Error('Chrome 调试信息过大');
  const lines = contents.trim().split(/\r?\n/);
  // Approval mode can advertise /devtools/browser without a GUID. Never accept a host or query from this file.
  if (lines.length !== 2 || !/^\d{1,5}$/.test(lines[0]) || Number(lines[0]) < 1 || Number(lines[0]) > 65535 || !/^\/devtools\/browser(?:\/[\w-]+)?$/.test(lines[1])) throw new Error('Chrome 调试入口格式无效，请在 Chrome 中重新开启远程调试');
  return `ws://127.0.0.1:${Number(lines[0])}${lines[1]}`;
}
function endpointListening(endpoint: string) {
  return new Promise<boolean>((resolve, reject) => {
    // Chrome can leave DevToolsActivePort behind. A TCP-only probe checks liveness without requesting consent.
    const socket = net.createConnection({ host: '127.0.0.1', port: Number(new URL(endpoint).port) });
    let settled = false;
    const finish = (available: boolean, error?: Error) => {
      if (settled) return;
      settled = true; socket.destroy();
      if (error) reject(error); else resolve(available);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish(false, errorCode(error) === 'ECONNREFUSED' ? undefined : error));
    socket.setTimeout(1000, () => finish(false));
  });
}
export async function discoverChrome(locations = chromeLocations()): Promise<ChromeDiscovery> {
  let executable: string | null = null;
  for (const candidate of locations.executables) {
    try { await access(candidate); executable = candidate; break; }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  const result: ChromeDiscovery = { installed: Boolean(executable), executable, dataDir: locations.dataDir, endpoint: null, detail: executable ? '请打开 Chrome，并在远程调试页面开启连接' : '未检测到 Google Chrome 稳定版' };
  const file = path.join(locations.dataDir, 'DevToolsActivePort');
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 512 || (process.getuid && info.uid !== process.getuid())) throw new Error('Chrome 调试信息不属于当前用户或格式无效');
    const endpoint = chromeEndpoint(await readFile(file, 'utf8'));
    if (await endpointListening(endpoint)) {
      result.endpoint = endpoint;
      result.detail = '发现可用的本地调试端口；连接时请在 Chrome 中允许授权';
    } else result.detail = 'Chrome 调试端口未开启或无响应，请在 Chrome 授权设置中开启远程调试';
  } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  return result;
}
export async function openChromeSetup() {
  const found = await discoverChrome();
  if (!found.executable) throw new Error('未检测到 Google Chrome，请先安装稳定版 Chrome 144 或更新版本');
  // Fixed executable arguments only; remote pages cannot launch programs or choose a local path.
  if (process.platform === 'darwin') await exec('/usr/bin/open', ['-a', found.executable.split('/Contents/')[0], CHROME_SETUP_URL], { timeout: 10_000 });
  else {
    const { spawn } = await import('node:child_process');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(found.executable!, [CHROME_SETUP_URL], { detached: true, stdio: 'ignore' });
      child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); });
    });
  }
}
