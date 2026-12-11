import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, dirname, join, normalize } from 'node:path';
import { homedir } from 'node:os';
import { directoryKey, directoryPath, type DirectoryListing } from '../../shared/terminal-directories.ts';
import { errorMessage } from '../../shared/errors.ts';
import { codexHome, codexProjects, codexThreads } from '../codex/store.ts';
import { conversations, dataDir, projects } from '../agy/store.ts';

export async function existingDirectory(value: unknown) {
  const path = directoryPath(value);
  if (!isAbsolute(path) || !(await stat(path)).isDirectory()) throw new Error('所选路径不是设备上的文件夹');
  return path;
}

async function codexDirectories() {
  const folders = await codexProjects();
  const threads = await codexThreads(codexHome, folders.map(p => p.id));
  return [...threads.map(t => ({ path: t.cwd, at: t.updatedAt })), ...folders.map(p => ({ path: p.root, at: 0 }))];
}

async function agyDirectories() {
  const folders = await projects();
  const latest = new Map<string, number>();
  for (const row of await conversations(dataDir, folders.map(p => p.id))) {
    latest.set(row.projectId, Math.max(latest.get(row.projectId) || 0, Date.parse(row.modified) || 0));
  }
  return folders.flatMap(p => p.roots.map(path => ({ path, at: latest.get(p.id) || 0 })));
}

export async function terminalDirectories(browse: boolean, path?: unknown): Promise<DirectoryListing> {
  if (browse) {
    const cwd = await existingDirectory(path ?? homedir());
    const entries = await readdir(cwd, { withFileTypes: true });
    const paths = entries.filter(e => e.isDirectory()).map(e => join(cwd, e.name)).sort((a, b) => a.localeCompare(b));
    const parent = dirname(cwd);
    return { cwd, ...(parent !== cwd && { parent }), paths: paths.slice(0, 512),
      ...(paths.length > 512 && { warning: '仅列出前 512 个目录，也可直接输入完整路径。' }) };
  }
  const sources = await Promise.allSettled([codexDirectories(), agyDirectories()]);
  const rows = sources.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  const warnings = sources.flatMap((result, i) => result.status === 'rejected' ? [(i ? 'Antigravity' : 'Codex') + '：' + errorMessage(result.reason)] : []);
  const unique = new Map<string, string>();
  for (const { path } of rows.sort((a, b) => b.at - a.at)) {
    const key = directoryKey(normalize(path), process.platform === 'win32');
    if (!unique.has(key)) unique.set(key, path);
  }
  return { paths: [...unique.values()].slice(0, 512), warning: warnings.join('\n') };
}
