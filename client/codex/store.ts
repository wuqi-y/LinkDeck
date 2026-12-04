import { errorCode } from '../../shared/errors.ts';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstat, access, readdir, readFile } from 'node:fs/promises';
import { join, basename, resolve, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { UUID } from '../../shared/agy.ts';
import { readJsonlPage } from '../storage/jsonl.ts';
import { codexRow } from './transcript.ts';
import { object } from '../../shared/agents.ts';

export const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
export interface CodexProject { id: string; name: string; root: string; appProjectId: string }
export interface CodexThread { id: string; title: string; cwd: string; rollout: string; updatedAt: number; historyMode: 'legacy' | 'paginated' }
const projectId = (root: string) => 'codex.' + createHash('sha256').update(root).digest('hex');
const REQUIRED = ['id', 'cwd', 'title', 'rollout_path', 'updated_at', 'archived'];

async function database(home: string) {
  // This is a versioned local compatibility adapter, not a public Codex schema.
  // Refuse unknown schemas instead of silently reading incomplete or wrong state.
  const file = join(home, 'state_5.sqlite');
  const names = await readdir(home).catch(error => { if (errorCode(error) === 'ENOENT') return []; throw error; });
  if (names.some(name => /^state_\d+\.sqlite$/.test(name) && Number(name.slice(6, -7)) > 5)) throw new Error('当前 Codex 索引版本不受支持，请更新接入适配器');
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Codex 会话索引不是普通文件');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (names.some(name => /^state_\d+\.sqlite$/.test(name))) throw new Error('当前 Codex 索引版本不受支持，请更新接入适配器', { cause: error });
    return null;
  }
  const wal = await lstat(file + '-wal').catch(error => { if (errorCode(error) !== 'ENOENT') throw error; return null; });
  if (wal?.size) await access(file + '-shm');
  const uri = pathToFileURL(file); uri.search = wal?.size ? 'mode=ro' : 'mode=ro&immutable=1';
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (REQUIRED.some(name => !columns.has(name))) throw new Error('当前 Codex 索引格式不受支持，请更新接入适配器');
    return db;
  } catch (error) { db.close(); throw error; }
}

export async function codexProjects(home = codexHome): Promise<CodexProject[]> {
  const db = await database(home);
  if (!db) return [];
  try {
    for (const [table, required] of [['projects', ['id', 'name', 'position']], ['project_roots', ['project_id', 'path', 'position']]] as const) {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      if (required.some(name => !columns.has(name))) throw new Error('当前 Codex App 项目索引格式不受支持，请更新接入适配器');
    }
    // Only App-saved projects are shareable. Session cwd values also include
    // CLI tasks, projectless chats and temporary worktrees, so they are not a catalog.
    const rows = db.prepare(`SELECT p.id, p.name, r.path AS cwd FROM projects p
      JOIN project_roots r ON r.project_id = p.id ORDER BY p.position, r.position, p.id`).all();
    const seen = new Set<string>();
    return rows.flatMap(row => {
      if (typeof row.id !== 'string' || typeof row.cwd !== 'string' || !isAbsolute(row.cwd)) throw new Error('Codex App 项目目录无效');
      if (seen.has(row.cwd)) return [];
      seen.add(row.cwd);
      // Match the database cwd exactly; normalizing here would lose trailing-slash projects.
      const root = row.cwd;
      return [{ id: projectId(root), name: (typeof row.name === 'string' && row.name.trim() || basename(root) || root).slice(0, 200), root, appProjectId: row.id }];
    });
  } finally { db.close(); }
}

export async function codexThreads(home: string, ids: string[]): Promise<CodexThread[]> {
  const projects = (await codexProjects(home)).filter(project => ids.includes(project.id));
  const roots = projects.map(p => p.root);
  if (!roots.length) return [];
  const stateFile = await readFile(join(home, '.codex-global-state.json'), 'utf8').catch(error => {
    if (errorCode(error) === 'ENOENT') return '{}';
    throw error;
  });
  const state = object(JSON.parse(stateFile));
  const projectless = state['projectless-thread-ids'] ?? [];
  if (!Array.isArray(projectless) || projectless.some(id => typeof id !== 'string')) throw new Error('Codex App 无项目会话索引格式无效');
  const assignments = object(state['thread-project-assignments'] ?? {}), legacyProjects = object(state['local-projects'] ?? {});
  const db = await database(home);
  if (!db) return [];
  try {
    const placeholders = roots.map(() => '?').join(',');
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (['source', 'originator', 'project_id'].some(name => !columns.has(name))) throw new Error('当前 Codex App 会话来源索引格式不受支持');
    const mode = columns.has('history_mode') ? 'history_mode' : "'legacy'";
    // Our own threads are visible after reconnect only with a durable App project
    // assignment. Originator or a matching cwd alone cannot authorize CLI chats.
    const rows = db.prepare(`SELECT id, title, cwd, rollout_path, updated_at, originator, project_id, ${mode} AS history_mode FROM threads
      WHERE archived = 0 AND cwd IN (${placeholders}) AND source IN ('vscode', 'exec')
      AND (originator = 'Codex Desktop' OR originator IS NULL OR (originator = 'remote_ssh' AND project_id IS NOT NULL)) ORDER BY updated_at DESC`).all(...roots);
    return rows.flatMap<CodexThread>(row => {
      if (typeof row.id !== 'string' || !UUID.test(row.id) || typeof row.cwd !== 'string' || typeof row.rollout_path !== 'string') return [];
      if (projectless.includes(row.id)) return [];
      const project = projects.find(p => p.root === row.cwd)!;
      if (row.project_id !== null && row.project_id !== project.appProjectId) return [];
      const assignment = assignments[row.id] === undefined ? null : object(assignments[row.id]);
      const legacyProject = assignment && typeof assignment.projectId === 'string' ? legacyProjects[assignment.projectId] : undefined;
      const legacyRoots = legacyProject === undefined ? [] : object(legacyProject).rootPaths;
      const assigned = assignment?.projectKind === 'local' && (assignment.projectId === project.appProjectId || Array.isArray(legacyRoots) && legacyRoots.includes(row.cwd));
      // Older desktop rows lack originator. Require explicit App membership for
      // those rows; a matching cwd alone must not expose CLI/editor conversations.
      if (row.project_id === null && (assignment ? !assigned : row.originator !== 'Codex Desktop')) return [];
      if (row.history_mode !== 'legacy' && row.history_mode !== 'paginated') throw new Error('当前 Codex 历史格式不受支持');
      return [{ id: row.id, title: String(row.title || row.id).slice(0, 256), cwd: row.cwd, rollout: row.rollout_path, updatedAt: Number(row.updated_at) * 1000, historyMode: row.history_mode }];
    }).slice(0, 480);
  } finally { db.close(); }
}

export async function codexHistory(home: string, thread: CodexThread, args: { before?: number; version?: string }) {
  if (!UUID.test(thread.id)) throw new Error('Codex 会话 ID 无效');
  // Archived sessions are deliberately excluded. A DB entry cannot authorize an
  // arbitrary file outside sessions, even if it is manually modified locally.
  const sessions = join(home, 'sessions');
  if (!basename(thread.rollout).endsWith(thread.id + '.jsonl')) throw new Error('会话记录与会话 ID 不匹配');
  return readJsonlPage(sessions, resolve(thread.rollout), args, (value, offset) => codexRow(value, offset, thread.historyMode), metadata => {
    const record = metadata as { type?: string; payload?: { id?: string; cwd?: string } } | null;
    if (record?.type !== 'session_meta' || record.payload?.id !== thread.id || record.payload?.cwd !== thread.cwd) throw new Error('会话记录与授权项目不匹配');
  });
}

export const codexProjectId = projectId;
