import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode } from '../../shared/errors.ts';
import { appExecutable, parseProcessTable, runCommand, type Run } from './discovery.ts';
import { windowsBundledCli } from './cli-proxy.ts';

declare const __CLIENT_BUILD__: boolean | undefined;
const packaged = typeof __CLIENT_BUILD__ !== 'undefined' && __CLIENT_BUILD__;
const adapterName = 'LinkDeck-Codex-stdio.exe';
const same = (a: string, b: string) => win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
const csharp = (s: string) => '@"' + s.replaceAll('"', '""') + '"';

// CreateProcess receives a Windows command line. Preserve every original CLI
// argument, including empty strings, quotes and paths ending in a backslash.
export function windowsArgument(s: string) {
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

function launcher(cli: string) {
  const worker = packaged ? [join(process.resourcesPath, 'codex-stdio.mjs')]
    : ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./stdio-worker.ts', import.meta.url))];
  const prefix = [...worker, cli].map(windowsArgument).join(' ') + ' ';
  // The desktop expects a native CLI executable, including for one-shot auth
  // commands. Those go directly to the bundled CLI and retain its stdin/stdout.
  return [
    'using System;', 'using System.Diagnostics;', 'using System.IO;', 'using System.Linq;', 'using System.Threading.Tasks;',
    'class Launcher {',
    'static async Task Copy(Stream input, Stream output) {',
    '  byte[] buffer = new byte[8192]; int n;',
    '  while ((n = await input.ReadAsync(buffer, 0, buffer.Length)) > 0) {',
    '    await output.WriteAsync(buffer, 0, n); await output.FlushAsync();',
    '  }',
    '}',
    'static int Main(string[] args) {',
    'var excluded = new[] {"--version","-V","--help","-h","--print-startup-config","--startup-sign-out","--startup-oauth","--listen","--stdio","daemon","proxy","generate-ts","generate-json-schema"};',
    'bool serve = args.Contains("app-server") && args.Contains("--analytics-default-enabled") && !args.Any(a => excluded.Contains(a) || a.StartsWith("--listen="));',
    'string original = Environment.CommandLine.TrimStart();',
    'int end = original[0] == \'"\' ? original.IndexOf(\'"\', 1) + 1 : original.IndexOfAny(new[] {\' \', \'\\t\'});',
    'string tail = end > 0 ? original.Substring(end).TrimStart() : "";',
    'var start = new ProcessStartInfo(serve ? ' + csharp(process.execPath) + ' : ' + csharp(cli) + ', (serve ? ' + csharp(prefix) + ' : "") + tail);',
    'start.UseShellExecute = false;',
    'if (serve) start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";',
    // Explicit pipes also work when the desktop starts a hidden console process.
    'start.RedirectStandardInput = start.RedirectStandardOutput = start.RedirectStandardError = true;',
    'using (var child = Process.Start(start)) {',
    '  var output = Task.Run(() => Copy(child.StandardOutput.BaseStream, Console.OpenStandardOutput()));',
    '  var errors = Task.Run(() => Copy(child.StandardError.BaseStream, Console.OpenStandardError()));',
    '  Task.Run(async () => { using (var input = child.StandardInput.BaseStream) await Copy(Console.OpenStandardInput(), input); });',
    '  child.WaitForExit(); Task.WaitAll(output, errors); return child.ExitCode;',
    '}',
    '} }',
  ].join('\n');
}

function adapterPath(source: string, local: string) {
  const hash = createHash('sha256').update(source).digest('hex');
  return join(local, 'LinkDeck', 'codex-stdio', hash, adapterName);
}

export async function prepareWindowsStdio(application: string, home: string, env: NodeJS.ProcessEnv, run: Run = runCommand) {
  if (!env.LOCALAPPDATA || !env.SystemRoot) throw new Error('Windows 本机用户目录不可用');
  const cli = await windowsBundledCli(application);
  if (Buffer.byteLength(join(home, 'linkdeck-ipc', '4294967295')) >= 108) throw new Error('Codex Home 路径超过 Windows 本机 socket 长度限制');
  // Check the actual CLI before closing a working desktop.
  await run(cli, ['app-server', 'proxy', '--help']);
  const source = launcher(cli), target = adapterPath(source, env.LOCALAPPDATA);
  try { await access(target); return target; } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  const parent = win32.dirname(target);
  await mkdir(parent, { recursive: true });
  const tmp = await mkdtemp(join(parent, 'build-'));
  try {
    const file = join(tmp, 'Launcher.cs'), exe = join(tmp, adapterName);
    await writeFile(file, '\uFEFF' + source);
    const compiler = join(env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    await run(compiler, ['/nologo', '/target:exe', '/out:' + exe, file], 30_000);
    try { await rename(exe, target); }
    catch (error) { if (!['EPERM', 'EEXIST'].includes(errorCode(error) || '')) throw error; await access(target); }
    return target;
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

/** Reconstruct the live desktop -> launcher -> worker -> CLI relationship.
 * A socket left on disk by an exited desktop is never a writable peer. */
export async function windowsStdioPeer(home: string, table: string, pids?: number[]) {
  const processes = parseProcessTable(table), peers = [];
  for (const [workerPid, worker] of processes) {
    if (!same(worker.command, process.execPath)) continue;
    const shim = processes.get(worker.parent), app = shim && processes.get(shim.parent);
    if (!shim || !app || !appExecutable(app.command) || win32.basename(shim.command) !== adapterName) continue;
    let desktopPid = shim.parent, ancestor = app;
    const seen = new Set([desktopPid]);
    while (processes.get(ancestor.parent)?.command === app.command) {
      if (seen.has(ancestor.parent)) throw new Error('Windows 桌面进程关系异常');
      desktopPid = ancestor.parent;
      seen.add(desktopPid);
      ancestor = processes.get(desktopPid)!;
    }
    if (pids && !pids.includes(desktopPid)) continue;
    const cli = await windowsBundledCli(app.command);
    if (!process.env.LOCALAPPDATA || !same(shim.command, adapterPath(launcher(cli), process.env.LOCALAPPDATA))) continue;
    const socketPath = join(home, 'linkdeck-ipc', String(workerPid));
    let marker;
    try { marker = await readFile(socketPath + '.ready', 'utf8'); }
    catch (error) { if (errorCode(error) === 'ENOENT') continue; throw error; }
    const pid = Number(marker), server = processes.get(pid);
    if (server?.parent === workerPid && same(server.command, cli)) peers.push({ pid, socketPath, desktopPid, cli, started: server.started });
  }
  return selectWindowsDesktopPeer(peers);
}

export function selectWindowsDesktopPeer<T extends { desktopPid: number; started?: string; pid: number }>(peers: T[]): T | undefined {
  if (peers.some(peer => peer.desktopPid !== peers[0].desktopPid)) throw new Error('多个 Codex 桌面实例同时连接，请先关闭多余实例');
  // OWL can initialize sibling servers for one desktop. Keep the oldest verified
  // server across process-table reorderings and the arrival of newer siblings.
  return peers.sort((a, b) => (a.started ?? '~').localeCompare(b.started ?? '~', 'en') || a.pid - b.pid)[0];
}
