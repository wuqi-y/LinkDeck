import { errorCode } from '../../shared/errors.ts';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, access, readdir, readFile, open, realpath } from 'node:fs/promises';
import { join, basename, resolve, isAbsolute, relative, sep, toNamespacedPath } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { UUID } from '../../shared/agy.ts';
import { readJsonlPage, samePath } from '../storage/jsonl.ts';
import { codexRow } from './transcript.ts';
import { object } from '../../shared/agents.ts';
import type { CodexMessage, CodexQuestionAnswer } from '../../shared/codex.ts';
import { CODEX_PROJECTLESS, codexThreadTitle } from '../../shared/codex.ts';
import { codexPathKey, sameCodexPath } from './paths.ts';

export const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
export interface CodexProject { id: string; name: string; root: string; appProjectId: string }
export interface CodexThread { id: string; title: string; projectId: string; cwd: string; rollout: string; updatedAt: number; historyMode: 'legacy' | 'paginated' }
const projectId = (root: string) => 'codex.' + createHash('sha256').update(root).digest('hex');
const REQUIRED = ['id', 'cwd', 'title', 'rollout_path', 'updated_at', 'archived'];

export function codexProjectForCwd(projects: CodexProject[], cwd: string) {
  const exact = projects.find(project => project.root === cwd);
  if (exact || process.platform !== 'win32') return exact;
  // Resolve against all App projects before checking the sharing selection.
  const matches = projects.filter(project => sameCodexPath(project.root, cwd));
  if (matches.length === 1) return matches[0];
}

function threadRootFilter(db: DatabaseSync, roots: string[]) {
  const windows = process.platform === 'win32';
  if (windows) db.function('codex_path_key', { deterministic: true }, cwd => typeof cwd === 'string' ? codexPathKey(cwd) : null);
  const column = windows ? 'codex_path_key(cwd)' : 'cwd';
  return { sql: `${column} IN (${roots.map(() => '?').join(',')})`, args: roots.map(root => codexPathKey(root)) };
}

async function readOnlyDatabase(file: string) {
  const wal = await lstat(file + '-wal').catch(error => { if (errorCode(error) !== 'ENOENT') throw error; return null; });
  if (wal?.size) await access(file + '-shm');
  const uri = pathToFileURL(file); uri.search = wal?.size ? 'mode=ro' : 'mode=ro&immutable=1';
  return new DatabaseSync(uri.href, { readOnly: true });
}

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
  const db = await readOnlyDatabase(file);
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (REQUIRED.some(name => !columns.has(name))) throw new Error('当前 Codex 索引格式不受支持，请更新接入适配器');
    return db;
  } catch (error) { db.close(); throw error; }
}

async function appUserThreads(home: string, roots: string[], includeProjectless: boolean, marked: string[]) {
  const file = join(home, 'sqlite', 'codex.db');
  const threads = new Map<string, { cwd: string; projectId: string | null; user: boolean; unspecified: boolean }>();
  try {
    const directory = await lstat(join(home, 'sqlite'));
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Codex App 会话目录不是普通目录或包含符号链接');
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Codex App 会话目录不是普通文件或包含符号链接');
  } catch (error) {
    // Older App versions do not maintain this catalog; their existing explicit
    // project/originator checks remain the only source of membership.
    if (errorCode(error) === 'ENOENT') return threads;
    throw error;
  }
  const db = await readOnlyDatabase(file);
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(local_thread_catalog)').all().map(row => row.name));
    if (['host_id', 'thread_id', 'cwd', 'source_kind', 'thread_source', 'project_id', 'missing_candidate'].some(name => !columns.has(name))) {
      throw new Error('当前 Codex App 会话目录格式不受支持，请更新接入适配器');
    }
    // The App catalog proves visibility, not which client originally created a
    // chat. Restrict it to local user chats; cwd alone cannot authorize sharing.
    const filter = threadRootFilter(db, roots);
    const rows = db.prepare(`SELECT thread_id, cwd, project_id, source_kind, thread_source, missing_candidate FROM local_thread_catalog
      WHERE host_id = 'local' AND ((source_kind = 'vscode' AND (${filter.sql} OR (? AND project_id IS NULL)))
        OR thread_id IN (SELECT value FROM json_each(?)))`).all(...filter.args, Number(includeProjectless), JSON.stringify(marked));
    for (const row of rows) {
      if (typeof row.thread_id !== 'string' || !UUID.test(row.thread_id) || typeof row.cwd !== 'string'
        || row.project_id !== null && typeof row.project_id !== 'string') throw new Error('Codex App 会话目录记录无效');
      const visible = row.source_kind === 'vscode' && row.missing_candidate === 0;
      threads.set(row.thread_id, { cwd: row.cwd, projectId: row.project_id,
        user: visible && (row.thread_source === 'user' || row.thread_source === 'voice_chat'),
        unspecified: visible && row.thread_source === null });
    }
    return threads;
  } finally { db.close(); }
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
      // Keep App roots as written so existing saved sharing IDs stay valid.
      const root = row.cwd;
      return [{ id: projectId(root), name: (typeof row.name === 'string' && row.name.trim() || basename(root) || root).slice(0, 200), root, appProjectId: row.id }];
    });
  } finally { db.close(); }
}

export async function codexThreads(home: string, ids: string[]): Promise<CodexThread[]> {
  const projects = await codexProjects(home);
  const roots = projects.filter(project => ids.includes(project.id)).map(p => p.root);
  const includeProjectless = ids.includes(CODEX_PROJECTLESS.id);
  if (!roots.length && !includeProjectless) return [];
  const stateFile = await readFile(join(home, '.codex-global-state.json'), 'utf8').catch(error => {
    if (errorCode(error) === 'ENOENT') return '{}';
    throw error;
  });
  const state = object(JSON.parse(stateFile));
  const projectless = state['projectless-thread-ids'] ?? [];
  if (!Array.isArray(projectless) || projectless.some(id => typeof id !== 'string')) throw new Error('Codex App 无项目会话索引格式无效');
  const assignments = object(state['thread-project-assignments'] ?? {}), legacyProjects = object(state['local-projects'] ?? {});
  const marked = new Set(projectless);
  const appThreads = await appUserThreads(home, roots, includeProjectless, includeProjectless ? projectless : []);
  const db = await database(home);
  if (!db) return [];
  try {
    const filter = threadRootFilter(db, roots);
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (['source', 'originator', 'project_id'].some(name => !columns.has(name))) throw new Error('当前 Codex App 会话来源索引格式不受支持');
    const mode = columns.has('history_mode') ? 'history_mode' : "'legacy'";
    // Newer indexes keep the App's own thread name next to the raw first message.
    const name = columns.has('name') ? 'name' : 'NULL';
    const threadSource = columns.has('thread_source') ? 'thread_source' : 'NULL';
    const recency = columns.has('recency_at') ? 'COALESCE(NULLIF(recency_at, 0), updated_at)' : 'updated_at';
    const rows = db.prepare(`SELECT id, ${name} AS name, title, cwd, rollout_path, ${recency} AS sidebar_time, source, originator, project_id,
      ${threadSource} AS thread_source, ${mode} AS history_mode FROM threads
      WHERE archived = 0 AND (${filter.sql} OR (? AND project_id IS NULL AND source = 'vscode')) AND source IN ('vscode', 'exec')
      ORDER BY sidebar_time DESC, id DESC`).all(...filter.args, Number(includeProjectless));
    return rows.flatMap<CodexThread>(row => {
      if (typeof row.id !== 'string' || !UUID.test(row.id) || typeof row.cwd !== 'string' || typeof row.rollout_path !== 'string') return [];
      const project = codexProjectForCwd(projects, row.cwd);
      const assignment = assignments[row.id] === undefined ? null : object(assignments[row.id]);
      const entry = appThreads.get(row.id);
      const userThread = row.thread_source === 'user' || row.thread_source === 'voice_chat';
      // The App groups visible user chats by their saved root even when project_id is null.
      // Only an explicit projectless mark overrides that root.
      const catalogUser = entry?.user || (entry?.unspecified && userThread);
      const unassigned = !assignment && row.project_id === null && row.source === 'vscode'
        && (row.thread_source === null || userThread)
        && (!entry || entry.projectId === null && sameCodexPath(entry.cwd, row.cwd) && (entry.user || entry.unspecified))
        && (marked.has(row.id) || !project && catalogUser);
      let scope: string, cwd: string;
      if (unassigned) {
        if (!includeProjectless) return [];
        scope = CODEX_PROJECTLESS.id;
        cwd = row.cwd;
      } else {
        if (marked.has(row.id) || !project || !ids.includes(project.id) || row.project_id !== null && row.project_id !== project.appProjectId) return [];
        const legacyProject = assignment && typeof assignment.projectId === 'string' ? legacyProjects[assignment.projectId] : undefined;
        const legacyRoots = legacyProject === undefined ? [] : object(legacyProject).rootPaths;
        const assigned = assignment?.projectKind === 'local' && (assignment.projectId === project.appProjectId
          || Array.isArray(legacyRoots) && legacyRoots.some(root => typeof root === 'string' && codexProjectForCwd(projects, root)?.id === project.id));
        const catalog = catalogUser ? entry : undefined;
        if (catalog && (codexProjectForCwd(projects, catalog.cwd)?.id !== project.id || catalog.projectId !== null && catalog.projectId !== project.appProjectId)) return [];
        if (assignment && !assigned) return [];
        const appVisible = row.source === 'vscode' && (catalog !== undefined || row.project_id === project.appProjectId);
        const legacyVisible = (row.originator === 'Codex Desktop' || row.originator === null
          || row.originator === 'remote_ssh' && row.project_id !== null)
          && (row.project_id !== null || assigned || row.originator === 'Codex Desktop');
        // Shared daemons have a process-wide originator. Accept the App's own
        // local user catalog without weakening the legacy membership boundary.
        if (!appVisible && !legacyVisible) return [];
        scope = project.id;
        cwd = project.root;
      }
      if (row.history_mode !== 'legacy' && row.history_mode !== 'paginated') throw new Error('当前 Codex 历史格式不受支持');
      return [{ id: row.id, title: codexThreadTitle(row.name, row.title, row.id), projectId: scope, cwd, rollout: row.rollout_path, updatedAt: Number(row.sidebar_time) * 1000, historyMode: row.history_mode }];
    }).slice(0, 480);
  } finally { db.close(); }
}

export async function codexHistory(home: string, thread: CodexThread, args: { before?: number; version?: string }) {
  if (!UUID.test(thread.id)) throw new Error('Codex 会话 ID 无效');
  // Archived sessions are deliberately excluded. A DB entry cannot authorize an
  // arbitrary file outside sessions, even if it is manually modified locally.
  const sessions = toNamespacedPath(join(home, 'sessions'));
  const file = toNamespacedPath(resolve(thread.rollout));
  if (![thread.id + '.jsonl', thread.id + '.jsonl.zst'].some(suffix => basename(file).endsWith(suffix))) throw new Error('会话记录与会话 ID 不匹配');
  const read = (path: string) => readJsonlPage(sessions, path, args, (value, offset, end) => codexRow(value, offset, thread.historyMode, thread.cwd, end), metadata => {
    const record = metadata as { type?: string; payload?: { id?: string; cwd?: string } } | null;
    if (record?.type !== 'session_meta' || record.payload?.id !== thread.id || typeof record.payload.cwd !== 'string'
      || !sameCodexPath(record.payload.cwd, thread.cwd)) throw new Error('会话记录与授权项目不匹配');
  });
  try { return await read(file); }
  catch (error) {
    if (errorCode(error) !== 'ENOENT' || file.endsWith('.zst')) throw error;
    // Codex can retain the original rollout_path after compressing a closed thread.
    try { return await read(file + '.zst'); }
    catch (compressedError) {
      if (errorCode(compressedError) !== 'ENOENT') throw compressedError;
      throw new Error('本机索引中有此会话，但找不到对应的历史文件', { cause: compressedError });
    }
  }
}

export const CODEX_ROLLOUT_STALE_MS = 2 * 60 * 60 * 1000;
export interface RolloutProbeEntry { sig: string; active: boolean; mtimeMs: number }

const FIRST_PROBE_BYTES = 8 * 1024;
const NEXT_PROBE_BYTES = 256 * 1024;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;
const MAX_CARRY_BYTES = 8 * 1024 * 1024;
const ROLLOUT_MARKERS = ['task_complete', 'turn_aborted', 'task_started', 'turn_completed', 'turn_started', 'shutdown_complete'] as const;
const TERMINAL_EVENTS = new Set(['task_complete', 'turn_aborted', 'turn_completed', 'shutdown_complete']);
const START_EVENTS = new Set(['task_started', 'turn_started']);

function containsMarker(buf: Buffer | string) {
  return ROLLOUT_MARKERS.some(marker => buf.includes(marker));
}

function scanChunkBackward(slice: Buffer): boolean | null {
  let end = slice.length;
  while (end > 0) {
    const nl = slice.lastIndexOf(10, end - 1);
    const start = nl < 0 ? 0 : nl + 1;
    const lineBuf = slice.subarray(start, end);
    end = nl;
    if (!lineBuf.length || !containsMarker(lineBuf)) continue;
    const text = lineBuf.toString('utf8').trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      if (obj.type !== 'event_msg' || !obj.payload || typeof obj.payload !== 'object' || Array.isArray(obj.payload)) continue;
      const pt = (obj.payload as Record<string, unknown>).type;
      if (typeof pt !== 'string') continue;
      if (TERMINAL_EVENTS.has(pt)) return false;
      if (START_EVENTS.has(pt)) return true;
    } catch {
      // Ignore partial or malformed lines in an actively written rollout.
    }
  }
  return null;
}

export async function codexRolloutActive(
  home: string,
  thread: Pick<CodexThread, 'id' | 'rollout'>,
  cache?: Map<string, RolloutProbeEntry>,
  options: { now?: number; staleMs?: number } = {},
): Promise<boolean> {
  try {
    if (!UUID.test(thread.id) || !basename(thread.rollout).endsWith(thread.id + '.jsonl')) return false;
    const file = toNamespacedPath(resolve(thread.rollout));
    const now = options.now ?? Date.now();
    const staleMs = options.staleMs ?? CODEX_ROLLOUT_STALE_MS;
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) return false;
    const sig = `${info.ino}:${info.size}:${info.mtimeMs}`;
    const cached = cache?.get(thread.id);
    if (cached && cached.sig === sig) return cached.active && (now - cached.mtimeMs <= staleMs);
    if (info.size === 0 || now - info.mtimeMs > staleMs) {
      cache?.set(thread.id, { sig, active: false, mtimeMs: info.mtimeMs });
      return false;
    }
    const sessions = toNamespacedPath(join(home, 'sessions'));
    const base = await realpath(sessions);
    const target = await realpath(file);
    const rel = relative(resolve(sessions), file);
    const rootPrefix = base.endsWith(sep) ? base : base + sep;
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)
      || !samePath(target, resolve(base, rel)) || !samePath(target.slice(0, rootPrefix.length), rootPrefix)) {
      return false;
    }
    const fd = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || !samePath(await realpath(file), target)) return false;
      const fdSig = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
      if (stat.size === 0 || now - stat.mtimeMs > staleMs) {
        cache?.set(thread.id, { sig: fdSig, active: false, mtimeMs: stat.mtimeMs });
        return false;
      }
      let pos = stat.size;
      let scanned = 0;
      let carry: Buffer = Buffer.alloc(0);
      let active = false;
      let chunkSize = FIRST_PROBE_BYTES;
      while (pos > 0 && scanned < MAX_SCAN_BYTES) {
        const len = Math.min(chunkSize, pos, MAX_SCAN_BYTES - scanned);
        const readStart = pos - len;
        const raw = Buffer.alloc(len);
        const { bytesRead } = await fd.read(raw, 0, len, readStart);
        if (bytesRead <= 0) break;
        const piece = raw.subarray(0, bytesRead);
        const combined = carry.length ? Buffer.concat([piece, carry]) : piece;
        let slice: Buffer;
        if (readStart > 0) {
          const firstNl = combined.indexOf(10);
          if (firstNl < 0) {
            carry = combined.length > MAX_CARRY_BYTES ? Buffer.alloc(0) : combined;
            pos = readStart;
            scanned += bytesRead;
            chunkSize = NEXT_PROBE_BYTES;
            continue;
          }
          carry = firstNl > MAX_CARRY_BYTES ? Buffer.alloc(0) : combined.subarray(0, firstNl);
          slice = combined.subarray(firstNl + 1);
        } else {
          carry = Buffer.alloc(0);
          slice = combined;
        }
        if (slice.length && containsMarker(slice)) {
          const verdict = scanChunkBackward(slice);
          if (verdict !== null) {
            active = verdict;
            break;
          }
        }
        pos = readStart;
        scanned += bytesRead;
        chunkSize = NEXT_PROBE_BYTES;
      }
      cache?.set(thread.id, { sig: fdSig, active, mtimeMs: stat.mtimeMs });
      return active && (now - stat.mtimeMs <= staleMs);
    } finally {
      await fd.close();
    }
  } catch {
    return false;
  }
}

export interface RolloutUserInputCacheEntry {
  ino: number;
  size: number;
  mtimeMs: number;
  offset: number;
  carry: Buffer;
  calls: Map<string, { turnId: string; callId: string; qa: CodexQuestionAnswer[]; startedAt?: number }>;
  answers: Map<string, { answers: Record<string, string[]>; completedAt?: number }>;
  rows: CodexMessage[];
}

const MAX_USER_INPUT_SCAN_BYTES = 64 * 1024 * 1024;
const USER_INPUT_CHUNK_BYTES = 256 * 1024;
const MAX_USER_INPUT_ITEMS = 100;

function buildRolloutUserInputRows(entry: RolloutUserInputCacheEntry): CodexMessage[] {
  const rows: CodexMessage[] = [];
  for (const call of entry.calls.values()) {
    const answerEntry = entry.answers.get(call.callId);
    const qa = call.qa.map((item, idx) => {
      const vals = item.id && answerEntry?.answers[item.id]
        ? answerEntry.answers[item.id]
        : answerEntry ? Object.values(answerEntry.answers)[idx] : undefined;
      const answer = vals?.filter(Boolean).join('、') || item.answer;
      return answer ? { ...item, answer } : { ...item };
    });
    const completed = Boolean(answerEntry) || qa.some(item => Boolean(item.answer));
    rows.push({
      id: `${call.turnId}:userInput:${call.callId}`,
      role: '提问',
      kind: 'userInput',
      status: completed ? 'completed' : 'inProgress',
      text: qa.map(q => q.question).join('\n').slice(0, 4000),
      qa,
      callId: call.callId,
      turnId: call.turnId,
      ...(call.startedAt !== undefined && { startedAt: call.startedAt }),
      ...(answerEntry?.completedAt !== undefined && { completedAt: answerEntry.completedAt }),
    });
  }
  return rows;
}

function consumeUserInputLine(line: string, entry: RolloutUserInputCacheEntry) {
  // function_call_output encodes `output` as a JSON string, so quotes around `answers` are backslash-escaped on disk.
  if (!line || (!line.includes('request_user_input') && !line.includes('answers'))) return;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return; }
  const row = codexRow(parsed, 0, 'paginated');
  if (!row) return;
  if (row.kind === 'userInput' && row.turnId && row.callId && row.qa?.length) {
    if (entry.calls.size >= MAX_USER_INPUT_ITEMS && !entry.calls.has(row.callId)) {
      const oldest = entry.calls.keys().next().value;
      if (oldest !== undefined) entry.calls.delete(oldest);
    }
    entry.calls.set(row.callId, {
      turnId: row.turnId,
      callId: row.callId,
      qa: row.qa,
      ...(typeof row.at === 'number' && Number.isFinite(row.at) && { startedAt: row.at }),
    });
  } else if (row.kind === 'userInputAnswer' && row.callId && row.answers) {
    entry.answers.set(row.callId, {
      answers: row.answers,
      ...(typeof row.at === 'number' && Number.isFinite(row.at) && { completedAt: row.at }),
    });
  }
}

/**
 * Reads persisted `request_user_input` Q&A rows from a thread's rollout JSONL.
 * `thread/items/list` omits these tool calls, so live `activity()` supplements
 * turns with this incrementally cached reader under the same sessions boundary.
 */
export async function codexRolloutUserInputs(
  home: string,
  thread: Pick<CodexThread, 'id' | 'cwd' | 'rollout' | 'historyMode'>,
  cache?: Map<string, RolloutUserInputCacheEntry>,
): Promise<CodexMessage[]> {
  if (thread.historyMode !== 'paginated') return [];
  try {
    if (!UUID.test(thread.id) || !basename(thread.rollout).endsWith(thread.id + '.jsonl')) return [];
    const file = toNamespacedPath(resolve(thread.rollout));
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size === 0) return [];
    const cached = cache?.get(thread.id);
    if (cached && cached.ino === info.ino && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return cached.rows;
    }
    const sessions = toNamespacedPath(join(home, 'sessions'));
    const base = await realpath(sessions);
    const target = await realpath(file);
    const rel = relative(resolve(sessions), file);
    const rootPrefix = base.endsWith(sep) ? base : base + sep;
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)
      || !samePath(target, resolve(base, rel)) || !samePath(target.slice(0, rootPrefix.length), rootPrefix)) {
      return [];
    }
    const fd = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size === 0 || !samePath(await realpath(file), target)) return [];
      const incremental = Boolean(cached && cached.ino === stat.ino && stat.size >= cached.offset);
      const entry: RolloutUserInputCacheEntry = incremental && cached
        ? { ...cached, size: stat.size, mtimeMs: stat.mtimeMs }
        : { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, offset: 0, carry: Buffer.alloc(0), calls: new Map(), answers: new Map(), rows: [] };
      let pos = entry.offset;
      let checkedMeta = incremental;
      const limit = Math.min(stat.size, pos + MAX_USER_INPUT_SCAN_BYTES);
      while (pos < limit) {
        const len = Math.min(USER_INPUT_CHUNK_BYTES, limit - pos);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fd.read(buf, 0, len, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        const combined = entry.carry.length ? Buffer.concat([entry.carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
        let start = 0;
        for (let nl = combined.indexOf(10, start); nl >= 0; nl = combined.indexOf(10, start)) {
          const line = combined.subarray(start, nl).toString('utf8').trim();
          start = nl + 1;
          if (!checkedMeta) {
            checkedMeta = true;
            if (!line) return [];
            let meta: unknown;
            try { meta = JSON.parse(line); } catch { return []; }
            const record = meta as { type?: string; payload?: { id?: string; cwd?: string } } | null;
            if (record?.type !== 'session_meta' || record.payload?.id !== thread.id
              || typeof record.payload.cwd !== 'string' || !sameCodexPath(record.payload.cwd, thread.cwd)) {
              return [];
            }
            continue;
          }
          consumeUserInputLine(line, entry);
        }
        const rem = combined.subarray(start);
        entry.carry = rem.length > MAX_CARRY_BYTES ? Buffer.alloc(0) : Buffer.from(rem);
      }
      entry.offset = pos;
      entry.rows = buildRolloutUserInputRows(entry);
      cache?.set(thread.id, entry);
      return entry.rows;
    } finally {
      await fd.close();
    }
  } catch {
    return [];
  }
}

export const codexProjectId = projectId;
