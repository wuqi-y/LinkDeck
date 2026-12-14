interface LocalFile { path: string; root: string }
interface FileArguments { path: string; view?: 'file' | 'diff' | 'preview'; offset?: number; version?: string }
import { errorCode, errorMessage } from '../../shared/errors.ts';
import { constants } from 'node:fs';
import { open, realpath, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep, posix, win32 } from 'node:path';
import { windowsPathKey } from './windows-path.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { validateAgentOperation } from '../../shared/agent-policy.ts';
import { FILE_CHUNK_BYTES, MAX_PREVIEW_BYTES, previewFormat } from '../../shared/file-types.ts';
import type { CodexGitChange, CodexGitSummary } from '../../shared/codex.ts';

// Leave room for JSON escaping inside the 1 MiB WebSocket frame. Never send a
// silently truncated file that could be mistaken for the full source.
export const MAX_FILE_BYTES = 128 * 1024;
const exec = promisify(execFile);

/** Splits a file reference (path, `file://` URL, optional line suffix). Exported for tests with another platform's rules. */
export function fileReference(value: string, platform = process.platform) {
  const windows = platform === 'win32';
  const match = value.match(/(?:#L?(\d+)(?:[-:]L?(\d+))?|:(\d+)(?::\d+)?(?:-(\d+))?)$/);
  const line = match ? Number(match[1] || match[3]) : undefined;
  const endLine = match ? Number(match[2] || match[4] || line) : undefined;
  let path = match ? value.slice(0, match.index) : value;
  // Codex Markdown can use a URL pathname (/E:/...) without the file:// scheme.
  if (windows && /^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  if (path.startsWith('file://')) {
    const url = new URL(path);
    if (url.search || url.hash) throw new Error('文件路径无效');
    path = fileURLToPath(url, { windows });
    // A drive letter (C:\ or C:/) is a path on Windows, not a URL scheme.
  } else if (/^[a-z][a-z\d+.-]*:/i.test(path) && !(windows && /^[a-z]:[\\/]/i.test(path))) throw new Error('文件路径无效');
  if (path.startsWith('~/') || (windows && path.startsWith('~\\'))) path = resolve(homedir(), path.slice(2));
  if (!path || /[\0\r\n]/.test(path)) throw new Error('文件路径无效');
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(endLine) || endLine! < line)) throw new Error('文件行号无效');
  return { path, ...(line && { line, endLine }) };
}

/** Whether `path` sits inside `root`. On Windows `path.relative` treats a leading `/`
 * as absolute, so a junction to `\\server\share` would look like it stayed inside;
 * the prefix check below rejects every path that does not share the root's prefix. */
export function within(root: string, path: string, platform = process.platform) {
  const paths = platform === 'win32' ? win32 : posix;
  if (platform === 'win32') {
    root = windowsPathKey(root);
    path = windowsPathKey(path);
  }
  const base = root.endsWith(paths.sep) ? root : root + paths.sep;
  if (!path.startsWith(base)) return false;
  const rel = paths.relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + paths.sep) && !paths.isAbsolute(rel);
}

async function canonicalPath(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (error) {
    if (errorCode(error) !== 'ENOENT' || dirname(path) === path) throw error;
    // Deleted files still need a checked parent before Git can show their diff.
    return join(await canonicalPath(dirname(path)), basename(path));
  }
}

/** Whether a file found in a shared project is the short path the agent wrote. */
export function shortPathMatch(file: string, path: string, platform = process.platform) {
  // Windows accepts either separator and compares names without case.
  if (platform !== 'win32') return file.endsWith('/' + path);
  return file.toLowerCase().endsWith(('\\' + path.replace(/\//g, '\\')).toLowerCase());
}

async function findShortPath(roots: Iterable<string>, path: string) {
  const matches = [];
  const pending = [...roots];
  let visited = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 20_000) throw new Error('文件名查找范围过大，请使用完整路径');
      const file = join(dir, entry.name);
      if (entry.isDirectory() && !['.git', 'node_modules', '.venv', '.system_generated'].includes(entry.name)) pending.push(file);
      if (entry.isFile() && shortPathMatch(file, path)) matches.push(file);
      if (matches.length > 1) throw new Error('存在多个同名文件，请使用完整路径');
    }
  }
  return matches[0];
}

async function resolveFile(roots: string[], path: string, allowMissing: boolean): Promise<LocalFile> {
  if (!roots.length) throw new Error('共享项目没有本地目录');
  const matches = new Map<string, LocalFile>(), missing = new Map<string, LocalFile>(), canonicalRoots = new Set<string>();
  for (const root of roots) {
    const base = resolve(root), candidate = resolve(base, path);
    let canonicalRoot;
    try { canonicalRoot = await realpath(base); }
    catch (error) { if (errorCode(error) === 'ENOENT') continue; throw error; }
    canonicalRoots.add(canonicalRoot);
    if (!within(base, candidate) && !within(canonicalRoot, candidate)) continue;
    let canonical;
    try { canonical = await realpath(candidate); }
    catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      canonical = await canonicalPath(candidate);
      if (!within(canonicalRoot, canonical)) throw new Error('文件不在共享项目目录内', { cause: error });
      missing.set(canonical, { path: canonical, root: canonicalRoot });
      continue;
    }
    // Both lexical and real paths must remain inside the selected project;
    // symlinks cannot turn a shared source link into an arbitrary host read.
    if (!within(canonicalRoot, canonical)) throw new Error('文件不在共享项目目录内');
    matches.set(canonical, { path: canonical, root: canonicalRoot });
  }
  if (matches.size > 1) throw new Error('多个共享目录中存在同名文件，请使用完整路径');
  if (!matches.size && !isAbsolute(path) && !path.split(/[\\/]/).includes('..')) {
    const found = await findShortPath(canonicalRoots, path.replace(sep === '\\' ? /^\.[\\/]/ : /^\.\//, ''));
    if (found) return { path: found, root: [...canonicalRoots].find(root => within(root, found))! };
  }
  if (!matches.size && allowMissing) {
    if (missing.size === 1) return missing.values().next().value!;
    // Multiple roots have plausible missing paths. Only a real HEAD entry can
    // disambiguate a deleted file; directory order is not evidence of identity.
    for (const file of missing.values()) {
      let repo;
      try { repo = await repository(file); }
      catch (error) { if (errorCode(error) === 'NOT_GIT_REPOSITORY') continue; throw error; }
      const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1]);
      if (head.code === 0 && (await git(repo, ['ls-tree', '--name-only', '-z', 'HEAD', '--', gitPath(repo, file.path)])).output) {
        matches.set(file.path, file);
      }
    }
    if (matches.size > 1) throw new Error('多个共享目录中存在同名文件，请使用完整路径');
  }
  if (!canonicalRoots.size) throw new Error('共享项目目录不存在');
  if (!matches.size) throw new Error(missing.size ? '文件不存在' : '文件不在共享项目目录内');
  return matches.values().next().value!;
}

async function git(root: string, args: string[], accepted: number[] = []) {
  // File review never runs repository diff drivers, text converters, lazy
  // network fetches, or shell interpolation. Inherited Git overrides must not
  // redirect this read to a different working tree or index.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' });
  try {
    const { stdout } = await exec('git', ['--literal-pathspecs', '-C', root, ...args], {
      env, encoding: 'utf8', timeout: 10_000, maxBuffer: MAX_FILE_BYTES,
    });
    return { output: stdout, code: 0 };
  } catch (error) {
    const failure = error as Error & { killed?: boolean; stdout?: string; stderr?: string };
    if (accepted.includes(Number(errorCode(error))) && !('killed' in failure && failure.killed)) return { output: failure.stdout || '', code: Number(errorCode(error)) };
    if (errorCode(error) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('差异超过 128 KiB 查看上限，请在本机查看', { cause: error });
    if (failure.killed) throw new Error('读取本地 Git 差异超时', { cause: error });
    if (errorCode(error) === 'ENOENT') throw new Error('本机未安装 Git，无法查看差异', { cause: error });
    if (failure.stderr?.includes('not a git repository')) {
      const failure = Object.assign(new Error('当前文件不在 Git 仓库中，无法查看差异', { cause: error }), { code: 'NOT_GIT_REPOSITORY' });
      throw failure;
    }
    throw new Error('读取本地 Git 差异失败：' + (failure.stderr?.trim() || errorMessage(error)), { cause: error });
  }
}

async function repository(file: LocalFile) {
  let directory = dirname(file.path);
  for (;;) {
    try { directory = await realpath(directory); break; }
    catch (error) {
      if (errorCode(error) !== 'ENOENT' || directory === file.root) throw error;
      directory = dirname(directory);
    }
  }
  return (await git(directory, ['rev-parse', '--show-toplevel'])).output.trim();
}

/** A repository-relative pathspec; Git always separates with `/`. */
function gitPath(repo: string, file: string) { return relative(repo, file).split(sep).join('/'); }

async function readDiff(file: LocalFile, exists: boolean) {
  const repo = await repository(file);
  const path = gitPath(repo, file.path);
  const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1]);
  const options = ['--no-ext-diff', '--no-textconv', '--no-color'];
  if (head.code === 0) {
    const { output } = await git(repo, ['diff', ...options, 'HEAD', '--', path]);
    if (output) return output;
    const tracked = await git(repo, ['ls-files', '--error-unmatch', '--', path], [1]);
    if (tracked.code === 0) return '';
  }
  if (!exists) throw new Error('文件不存在，Git 中也没有可查看的版本');
  // Untracked files (including an unborn repository) have no HEAD version.
  return (await git(repo, ['diff', ...options, '--no-index', '--', '/dev/null', file.path], [1])).output;
}

async function readText(path: string, binaryDiff = false) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) throw new Error('只能查看普通文件');
    // Binary diffs are Git's change summary; the preview tab requests the bytes.
    if (binaryDiff) return null;
    if (stat.size > MAX_FILE_BYTES) throw new Error('文件超过 128 KiB 查看上限，请在本机查看');
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await fd.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_FILE_BYTES) throw new Error('文件超过 128 KiB 查看上限，请在本机查看');
    const bytes = buffer.subarray(0, size);
    if (bytes.includes(0)) throw new Error('二进制文件不支持代码查看');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('文件不是 UTF-8 文本，无法显示代码'); }
  } finally { await fd.close(); }
}

function fileVersion(path: string, stat: import('node:fs').BigIntStats) {
  return createHash('sha256').update([path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')).digest('hex');
}

export async function readPreview(path: string, args: Pick<FileArguments, 'offset' | 'version'>) {
  const format = previewFormat(path);
  if (!format) throw new Error('此文件格式暂不支持预览，请查看源码或 Diff');
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat({ bigint: true });
    if (!stat.isFile()) throw new Error('只能查看普通文件');
    const size = Number(stat.size), offset = args.offset || 0;
    if (size > MAX_PREVIEW_BYTES) throw new Error('文件超过 20 MiB 预览上限，请在本机查看');
    const version = fileVersion(path, stat);
    // Each chunk rechecks sharing and the file identity. No descriptors, bytes
    // or upload jobs survive a request; closing the viewer stops further reads.
    if (args.version && args.version !== version) throw new Error('文件在读取期间发生变化，请重新打开');
    if (offset > size || (offset === size && size > 0)) throw new Error('文件分块位置无效');
    const bytes = Buffer.alloc(Math.min(FILE_CHUNK_BYTES, size - offset));
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await fd.read(bytes, read, bytes.length - read, offset + read);
      if (!bytesRead) throw new Error('文件在读取期间发生变化，请重新打开');
      read += bytesRead;
    }
    if (fileVersion(path, await fd.stat({ bigint: true })) !== version) throw new Error('文件在读取期间发生变化，请重新打开');
    return { path, view: 'preview', mime: format.mime, size, offset, version, data: bytes.toString('base64') };
  } finally { await fd.close(); }
}

// Temp is a read-only source for explicit paths. Never search it for short
// project names or run Git there. resolveFile checks the real path as well.
function temporaryRoots() {
  if (process.platform === 'darwin') return [tmpdir()];
  if (process.platform !== 'win32') return [];
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const temp = join(local, 'Temp');
  return windowsPathKey(temp) === windowsPathKey(tmpdir()) ? [temp] : [temp, tmpdir()];
}

export async function readLocalFile(roots: string[], args: Record<string, unknown>) {
  validateAgentOperation({ kind: 'chat', writable: false }, 'file', args);
  const input = args as unknown as FileArguments;
  const ref = fileReference(input.path);
  const view = input.view || 'file';
  const readRoots = view !== 'diff' && isAbsolute(ref.path) ? [...roots, ...temporaryRoots()] : roots;
  const file = await resolveFile(readRoots, ref.path, view === 'diff');
  if (view === 'preview') return { ...await readPreview(file.path, input), ...(ref.line && { line: ref.line, endLine: ref.endLine }) };
  let content, exists = true;
  try { content = await readText(file.path, view === 'diff' && previewFormat(file.path)?.text === false); }
  catch (error) {
    if (errorCode(error) !== 'ENOENT' || view !== 'diff') throw error;
    content = null;
    exists = false;
  }
  return { path: file.path, view, content,
    ...(view === 'diff' && { diff: await readDiff(file, exists) }),
    ...(ref.line && { line: ref.line, endLine: ref.endLine }) };
}

export async function readGitSummary(root: string): Promise<CodexGitSummary | null> {
  let canonical: string;
  try { canonical = await realpath(resolve(root)); }
  catch { return null; }
  let repo: string;
  try { repo = (await git(canonical, ['rev-parse', '--show-toplevel'])).output.trim(); }
  catch (error) {
    if (errorCode(error) === 'NOT_GIT_REPOSITORY') return null;
    throw error;
  }
  const branchResult = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], [128]);
  const branch = branchResult.code === 0 && branchResult.output.trim() ? branchResult.output.trim() : 'HEAD';
  const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1]);
  const statusResult = await git(repo, ['status', '--porcelain=v1', '-uall', '--', canonical]);
  const numstat = new Map<string, { additions: number; deletions: number }>();
  if (head.code === 0) {
    const diffResult = await git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', 'HEAD', '--', canonical]);
    for (const line of diffResult.output.split('\n')) {
      const match = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!match) continue;
      numstat.set(match[3], {
        additions: match[1] === '-' ? 0 : Number(match[1]),
        deletions: match[2] === '-' ? 0 : Number(match[2]),
      });
    }
  }
  const files: CodexGitChange[] = [];
  let additions = 0, deletions = 0;
  for (const line of statusResult.output.split('\n')) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim() || 'M';
    let repoPath = line.slice(3).trim();
    const renamed = repoPath.indexOf(' -> ');
    if (renamed >= 0) repoPath = repoPath.slice(renamed + 4);
    if (repoPath.startsWith('"') && repoPath.endsWith('"')) repoPath = repoPath.slice(1, -1);
    const stats = numstat.get(repoPath) || { additions: 0, deletions: 0 };
    const absPath = resolve(repo, repoPath);
    const relPath = within(canonical, absPath) ? relative(canonical, absPath) : repoPath;
    additions += stats.additions;
    deletions += stats.deletions;
    if (files.length < 100) files.push({ path: relPath || repoPath, status, additions: stats.additions, deletions: stats.deletions });
  }
  return { branch, additions, deletions, files };
}
