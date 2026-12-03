import { DatabaseSync } from 'node:sqlite';
import { constants } from 'node:fs';
import { access, lstat, open, readdir, readFile, realpath } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { transcriptRow } from './transcript.mjs';
import { UUID } from '../../shared/agy.mjs';

export const configDir = process.env.AGY_CONFIG_DIR || join(homedir(), '.gemini/config');
export const dataDir = process.env.AGY_DATA_DIR || join(homedir(), '.gemini/antigravity');

export async function projects(dir = configDir) {
  const base = join(dir, 'projects');
  let files;
  try { files = await readdir(base, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const result = [];
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const project = JSON.parse(await readFile(join(base, file.name), 'utf8'));
    if (project.sidecar || !project.id || project.id.length > 160 || !project.name) continue;
    const roots = [];
    for (const resource of project.projectResources?.resources || []) {
      const uri = resource.gitFolder?.folderUri || resource.folderUri;
      if (uri?.startsWith('file://')) roots.push(fileURLToPath(uri));
    }
    result.push({ id: project.id, name: project.name.slice(0, 200), roots });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function conversations(base, projectIds) {
  if (!projectIds.length) return [];
  const file = join(base, 'conversation_summaries.db');
  try { await access(file); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  // A closed WAL database may have no -shm. Immutable mode reads the checkpoint
  // without creating files in the app directory. Live WAL requires its shared index.
  const wal = await lstat(file + '-wal').catch(e => { if (e.code !== 'ENOENT') throw e; });
  const uri = pathToFileURL(file);
  uri.search = wal?.size ? 'mode=ro' : 'mode=ro&immutable=1';
  if (wal?.size) await access(file + '-shm');
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    const params = projectIds.map(() => '?').join(',');
    // Older indexes contain only the conversation identity, title and modification time.
    const columns = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(c => c.name));
    const fields = ['status', 'step_count', 'last_user_input_step_index'].map(key => columns.has(key) ? key : 'NULL');
    return db.prepare('SELECT ' + fields[0] + ' AS runStatus, ' + fields[1] + ' AS stepCount, ' + fields[2] + ' AS lastInput, conversation_id AS id, project_id AS projectId, title, last_modified_time AS modified FROM conversation_summaries WHERE project_id IN (' + params + ') ORDER BY last_modified_time DESC LIMIT 480').all(...projectIds)
      .filter(row => UUID.test(row.id));
  } finally { db.close(); }
}

const PAGE_BYTES = 96 * 1024;
export async function history(base, id, { before, version }) {
  if (!UUID.test(id)) throw new Error('会话 ID 无效');
  const file = resolve(base, 'brain', id, '.system_generated/logs/transcript.jsonl');
  let fd;
  try {
    if (await realpath(file) !== join(await realpath(base), 'brain', id, '.system_generated/logs/transcript.jsonl')) throw new Error('会话记录路径异常');
    fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // A newly created conversation is indexed before its first transcript is written.
    const pending = 'pending:0:0';
    return version === pending ? { unchanged: true } : { messages: [], before: null, end: 0, version: pending };
  }
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) throw new Error('无效的会话记录');
    const revision = [stat.ino, stat.size, stat.mtimeMs].join(':');
    if (!before && version === revision) return { unchanged: true };
    const end = Math.min(before ?? stat.size, stat.size);
    let start = Math.max(0, end - PAGE_BYTES);
    let chunk, offset;
    // Find a complete first record even when tool output spans multiple pages.
    for (;;) {
      const readStart = Math.max(0, start - 1);
      const data = Buffer.alloc(end - readStart);
      const { bytesRead } = await fd.read(data, 0, data.length, readStart);
      chunk = data.subarray(0, bytesRead);
      offset = start === 0 ? 0 : chunk.indexOf(10) + 1;
      if (start === 0 || (offset > 0 && chunk.indexOf(10, offset) >= 0)) {
        start = readStart;
        break;
      }
      if (data.length >= 8 * 1024 * 1024) throw new Error('单条记录超过 8 MiB，请在 Mac 查看');
      start = Math.max(0, start - data.length);
    }
    const next = start + offset || null;
    const messages = [];
    let pos = offset;
    while (pos < chunk.length) {
      const nl = chunk.indexOf(10, pos);
      if (nl < 0) break;
      const line = chunk.toString('utf8', pos, nl);
      if (line.trim()) {
        const message = transcriptRow(JSON.parse(line), start + pos);
        if (message) messages.push(message);
      }
      pos = nl + 1;
    }
    return { messages, before: next, version: revision, end: start + pos };
  } finally { await fd.close(); }
}
