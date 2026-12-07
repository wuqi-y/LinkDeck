import { errorCode, errorMessage } from '../shared/errors.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const SOURCE_FILE_RE = /\.(?:[cm]?[jt]s|tsx|py|json)$/;
const IGNORED_DIRS = new Set(['node_modules', '__pycache__', '.git', '.client-data', '.venv']);
const DEBOUNCE_MS = 200;

/** Ends a child and everything it started. Windows has no SIGTERM, and kill() there
 * ends only the direct child, which would leave its Electron process running. */
function terminate(child: import('node:child_process').ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== 'win32' || !child.pid) { child.kill(signal); return; }
  const taskkill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  taskkill.on('error', () => child.kill(signal));
}

function parseArgs(argv: string[]) {
  const separator = argv.indexOf('--');
  if (separator === -1) throw new Error('用法: node scripts/dev-watch.ts --watch <path> ... -- <nodeArgs...>');
  const watchSpecs = [];
  for (let i = 0; i < separator; i++) {
    if (argv[i] === '--watch' && argv[i + 1]) {
      watchSpecs.push(argv[++i]);
    } else {
      throw new Error(`未知参数: ${argv[i]}`);
    }
  }
  const childArgs = argv.slice(separator + 1);
  if (!watchSpecs.length || !childArgs.length) {
    throw new Error('必须至少指定一个 --watch 路径和子进程启动参数');
  }
  return { watchSpecs, childArgs };
}

function isSourceFile(filePath: string) {
  const base = path.basename(filePath);
  return !base.startsWith('.') && SOURCE_FILE_RE.test(base);
}

async function walkDir(dirPath: string, files: string[]) {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await walkDir(full, files);
    } else if (entry.isFile() && isSourceFile(full)) {
      files.push(full);
    }
  }
}

async function resolveWatchSpecs(cwd: string, specs: string[]) {
  const explicitFiles = new Set<string>();
  const dirRoots: string[] = [];
  const watchDirs = new Set<string>();

  for (const spec of specs) {
    const abs = path.resolve(cwd, spec);
    let info = null;
    try {
      info = await stat(abs);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    if (info?.isDirectory()) {
      dirRoots.push(abs);
      watchDirs.add(abs);
    } else {
      explicitFiles.add(abs);
      watchDirs.add(path.dirname(abs));
    }
  }

  return { explicitFiles, dirRoots, watchDirs };
}

async function collectFiles({ explicitFiles, dirRoots }: Awaited<ReturnType<typeof resolveWatchSpecs>>) {
  const files = new Set(explicitFiles);
  const discovered: string[] = [];
  for (const dir of dirRoots) {
    await walkDir(dir, discovered);
  }
  for (const file of discovered) files.add(file);
  return [...files].sort();
}

async function hashFile(filePath: string) {
  try {
    const content = await readFile(filePath);
    return createHash('sha256').update(content).digest('hex');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

async function snapshot(resolved: Awaited<ReturnType<typeof resolveWatchSpecs>>, previous?: Map<string, string>) {
  const files = await collectFiles(resolved);
  const map = new Map<string, string>();
  let transientMissing = false;

  await Promise.all(files.map(async filePath => {
    const digest = await hashFile(filePath);
    if (digest === null) {
      // Atomic editor saves briefly unlink/rename; retry once if previously tracked.
      if (previous?.has(filePath)) transientMissing = true;
      return;
    }
    map.set(filePath, digest);
  }));

  return { map, transientMissing };
}

function diffSnapshots(cwd: string, previous: Map<string, string>, next: Map<string, string>) {
  const changed = [];
  for (const [file, digest] of next) {
    if (previous.get(file) !== digest) changed.push(path.relative(cwd, file));
  }
  for (const file of previous.keys()) {
    if (!next.has(file)) changed.push(path.relative(cwd, file));
  }
  return changed;
}

async function main() {
  const cwd = process.cwd();
  const { watchSpecs, childArgs } = parseArgs(process.argv.slice(2));
  const resolved = await resolveWatchSpecs(cwd, watchSpecs);

  let currentSnapshot = (await snapshot(resolved)).map;
  let activeChild: import('node:child_process').ChildProcess | null = null;
  let shuttingDown = false;
  let restarting = false;
  let queuedRestart = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const watchers: import('node:fs').FSWatcher[] = [];

  function spawnChild() {
    if (shuttingDown) return;
    activeChild = spawn(process.execPath, childArgs, { cwd, stdio: 'inherit' });
    const child = activeChild;
    child.on('exit', () => {
      if (activeChild === child) activeChild = null;
    });
  }

  function stopChild() {
    const child = activeChild;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) terminate(child, 'SIGKILL');
      }, 5000);
      killTimer.unref();
      child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
      terminate(child, 'SIGTERM');
    });
  }

  async function restartChild(changedFiles: string[]) {
    if (shuttingDown) return;
    if (restarting) {
      queuedRestart = true;
      return;
    }
    restarting = true;
    try {
      const label = changedFiles.slice(0, 3).join(', ') + (changedFiles.length > 3 ? ` 等 ${changedFiles.length} 个文件` : '');
      console.log(`[dev-watch] 检测到内容变更 (${label})，正在重启…`);
      await stopChild();
      if (!shuttingDown) spawnChild();
    } finally {
      restarting = false;
      if (queuedRestart && !shuttingDown) {
        queuedRestart = false;
        await restartChild(['后续保存']);
      }
    }
  }

  async function evaluateChanges() {
    if (shuttingDown) return;
    try {
      const { map, transientMissing } = await snapshot(resolved, currentSnapshot);
      if (transientMissing) {
        debounceTimer = setTimeout(evaluateChanges, 120);
        return;
      }
      const changed = diffSnapshots(cwd, currentSnapshot, map);
      if (changed.length > 0) {
        currentSnapshot = map;
        await restartChild(changed);
      }
    } catch (error) {
      console.error(`[dev-watch] 检查文件变更失败: ${errorMessage(error)}`);
    }
  }

  function scheduleCheck(dirRoot: string, isRecursive: boolean, filename: string | null) {
    if (shuttingDown) return;
    if (filename) {
      const normalized = filename.replaceAll('\\', '/');
      const parts = normalized.split('/');
      if (parts.some(part => part.startsWith('.') || IGNORED_DIRS.has(part))) return;
      const target = path.resolve(dirRoot, filename);
      if (!isRecursive && !resolved.explicitFiles.has(target)) return;
      if (isRecursive && !isSourceFile(target)) {
        // Directory changes (new subdirectory or rename) still pass through so we catch new source files.
        const ext = path.extname(target);
        if (ext && !SOURCE_FILE_RE.test(target)) return;
      }
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(evaluateChanges, DEBOUNCE_MS);
  }

  for (const dir of resolved.dirRoots) {
    const watcher = watch(dir, { recursive: true }, (_event, filename) => {
      scheduleCheck(dir, true, filename);
    });
    watchers.push(watcher);
  }

  const watchedFileDirs = new Set<string>();
  for (const file of resolved.explicitFiles) {
    const parent = path.dirname(file);
    if (resolved.dirRoots.some(root => parent === root || parent.startsWith(root + path.sep))) continue;
    if (watchedFileDirs.has(parent)) continue;
    watchedFileDirs.add(parent);
    const watcher = watch(parent, { recursive: false }, (_event, filename) => {
      scheduleCheck(parent, false, filename);
    });
    watchers.push(watcher);
  }

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(debounceTimer);
    for (const watcher of watchers) watcher.close();
    await stopChild();
    process.exit(0);
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => { shutdown(); });
  }

  spawnChild();
}

main().catch(error => {
  console.error(`[dev-watch] 启动失败: ${errorMessage(error)}`);
  process.exit(1);
});
