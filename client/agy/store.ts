import type { ConversationSummary } from './types.ts';
import type { ConversationPage } from '../../shared/conversation.ts';
import { errorCode } from '../../shared/errors.ts';
import { DatabaseSync } from 'node:sqlite';
import { access, lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readJsonlPage, samePath } from '../storage/jsonl.ts';
import { readPreview } from '../files/read.ts';
import { transcriptRow } from './transcript.ts';
import { AGY_IMAGE_NAME, AGY_IMAGE_PREFIX, AGY_PROJECTLESS, UUID } from '../../shared/agy.ts';
import { configDir } from './paths.ts';
export { configDir, dataDir } from './paths.ts';

export async function projects(dir = configDir) {
  const base = join(dir, 'projects');
  let files;
  try { files = await readdir(base, { withFileTypes: true }); }
  catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
  const result = [];
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const project = JSON.parse(await readFile(join(base, file.name), 'utf8'));
    if (project.sidecar || !project.id || project.id === AGY_PROJECTLESS.id || project.id.length > 160 || !project.name) continue;
    const roots = [];
    for (const resource of project.projectResources?.resources || []) {
      const uri = resource.gitFolder?.folderUri || resource.folderUri;
      if (uri?.startsWith('file://')) roots.push(fileURLToPath(uri));
    }
    result.push({ id: project.id, name: project.name.slice(0, 200), roots });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function agySharingChoices(dir = configDir) {
  return [...(await projects(dir)).map(({ id, name }) => ({ id, name })), AGY_PROJECTLESS];
}

export async function conversations(base: string, projectIds: string[]): Promise<ConversationSummary[]> {
  if (!projectIds.length) return [];
  const file = join(base, 'conversation_summaries.db');
  try { await access(file); }
  catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
  // A closed WAL database may have no -shm. Immutable mode reads the checkpoint
  // without creating files in the app directory. Live WAL requires its shared index.
  const wal = await lstat(file + '-wal').catch(e => { if (errorCode(e) !== 'ENOENT') throw e; });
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
      .filter(row => typeof row.id === 'string' && UUID.test(row.id)) as unknown as ConversationSummary[];
  } finally { db.close(); }
}

export async function history(base: string, id: string, { before, version }: { before?: number; version?: string }): Promise<ConversationPage> {
  if (!UUID.test(id)) throw new Error('会话 ID 无效');
  const file = resolve(base, 'brain', id, '.system_generated/logs/transcript.jsonl');
  try {
    const page = await readJsonlPage(base, file, { before, version }, (row, offset) => transcriptRow(row, offset, id));
    // Preserve the original Antigravity response shape for existing clients.
    return page.unchanged ? { unchanged: true } : page;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    // A newly created conversation is indexed before its first transcript exists.
    const pending = 'pending:0:0';
    return version === pending ? { unchanged: true } : { messages: [], before: null, end: 0, version: pending };
  }
}

export async function readHistoryImage(base: string, id: string, reference: string, args: { offset?: number; version?: string }) {
  const name = reference.slice(AGY_IMAGE_PREFIX.length);
  if (!UUID.test(id) || !reference.startsWith(AGY_IMAGE_PREFIX) || !AGY_IMAGE_NAME.test(name)) throw new Error('会话图片引用无效');
  // A web request can only name a generated image inside the selected chat.
  // Compare the canonical target so junctions and symlinks cannot widen that scope.
  const path = join(await realpath(base), 'brain', id, '.user_uploaded', name);
  try {
    const target = await realpath(path);
    if (!samePath(path, target)) throw new Error('会话图片路径异常');
    const image = await readPreview(target, args);
    if (!image.size) throw new Error('本机会话图片内容为空');
    return { ...image, path: reference };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw new Error('本机会话图片文件已不存在', { cause: error });
    throw error;
  }
}
