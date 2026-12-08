interface SidecarSettings { sidecars?: Record<string, { enabled?: boolean; [key: string]: unknown }>; [key: string]: unknown }
import { errorCode } from '../../shared/errors.ts';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

const sidecarId = 'remote-ssh-sessions';
declare const __CLIENT_BUILD__: boolean | undefined;
const packaged = typeof __CLIENT_BUILD__ !== 'undefined' && __CLIENT_BUILD__;
// The external supervisor needs a real JS file, outside app.asar, with no TS loader.
const script = packaged ? join(process.resourcesPath, 'agy-sidecar.mjs') : fileURLToPath(new URL('./sidecar/main.ts', import.meta.url));
const revisionKey = 'REMOTE_SSH_SESSIONS_REVISION';

async function sidecarRevision() {
  const files = ['./sidecar/main.ts', './sidecar/message.ts', './sidecar/models.ts', './sidecar/queue.ts', './sidecar/ipc.ts', './sidecar/media.ts',
    './trajectory.ts', './transcript.ts', '../../shared/agy.ts', '../../shared/agent-policy.ts', '../../shared/attachments.ts', '../../shared/file-types.ts', '../../shared/protocol.ts', '../../shared/errors.ts', './types.ts'];
  const sources = packaged ? [await readFile(script)] : await Promise.all(files.map(file => readFile(new URL(file, import.meta.url))));
  const hash = createHash('sha256');
  for (const source of sources) hash.update(source).update('\0');
  return hash.digest('hex');
}

async function contents(file: string) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(name + ' 应为 JSON 对象');
  return value as Record<string, unknown>;
}

async function settings(dir: string) {
  const file = join(dir, 'config.json');
  const source = await contents(file);
  let config: SidecarSettings = {};
  if (source !== null) {
    try { config = JSON.parse(source); }
    catch { throw new Error('Antigravity 的 config.json 不是有效的 JSON，请检查配置文件'); }
  }
  object(config, 'config.json');
  if (config.sidecars !== undefined) object(config.sidecars, 'sidecars');
  const entry = config.sidecars?.[sidecarId];
  if (entry !== undefined) {
    object(entry, sidecarId);
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') throw new Error(sidecarId + ' 的 enabled 应为布尔值');
  }
  return { file, source, config, enabled: entry?.enabled === true };
}

export async function sessionsEnabled(dir: string) {
  return (await settings(dir)).enabled;
}

/** Windows refuses to replace a file another process (Antigravity's watcher, an antivirus scan) has open; that clears within moments. */
export async function replaceFile(source: string, target: string, platform = process.platform, move = rename, attempts = 5) {
  for (let attempt = 1; ; attempt++) {
    try { return await move(source, target); }
    catch (error) {
      if (platform !== 'win32' || attempt >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(errorCode(error) || '')) throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * attempt));
    }
  }
}

async function replaceJson(file: string, previous: string | null, value: unknown) {
  // Follow an existing configuration symlink; publish complete documents on the same filesystem.
  const target = previous === null ? file : await realpath(file);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (previous === null) await link(temporary, target);
    else {
      if (await contents(target) !== previous) throw new Error('Antigravity 配置已被修改，请重试');
      await replaceFile(temporary, target);
    }
  } finally { await rm(temporary, { force: true }); }
}

const managedDescriptions = new Set(['从手机新建或继续本机项目会话', '将手机输入投递给本机已有会话']);
const managedRestartPolicies = new Set(['always', 'on-failure']);
const allowedManifestKeys = new Set(['display_name', 'description', 'command', 'args', 'restart_policy', 'env']);

function normalizePath(value: string) {
  return value.replaceAll('\\', '/');
}

function isManagedArgs(args: unknown, expectedArgs: string[]) {
  if (!Array.isArray(args) || !args.every(item => typeof item === 'string')) return false;
  if (isDeepStrictEqual(args, expectedArgs)) return true;
  if (args.length === 1) {
    const entry = normalizePath(args[0]);
    return entry === normalizePath(script.replace(/\.ts$/, '.mjs'))
      || /(?:^|\/)agy-sidecar\.mjs$/i.test(entry)
      || /(?:^|\/)client\/agy\/sidecar\/main\.mjs$/i.test(entry);
  }
  if (args.length === 3 && args[0] === '--import') {
    const loader = normalizePath(args[1]);
    const entry = normalizePath(args[2]);
    return /(?:^|\/)tsx(?:\/|$)/i.test(loader) && /(?:^|\/)client\/agy\/sidecar\/main\.ts$/i.test(entry);
  }
  return false;
}

function isManagedManifest(existing: Record<string, unknown>, manifest: { display_name: string; args: string[] }) {
  for (const key of Object.keys(existing)) {
    if (!allowedManifestKeys.has(key)) return false;
  }
  if (existing.display_name !== manifest.display_name) return false;
  if (typeof existing.description !== 'string' || !managedDescriptions.has(existing.description)) return false;
  if (typeof existing.restart_policy !== 'string' || !managedRestartPolicies.has(existing.restart_policy)) return false;
  if (typeof existing.command !== 'string' || !existing.command) return false;
  if (!isManagedArgs(existing.args, manifest.args)) return false;
  if (existing.env !== undefined) {
    const env = { ...object(existing.env, 'sidecar.json env') };
    delete env[revisionKey];
    const keys = Object.keys(env);
    if (keys.length > 1 || (keys.length === 1 && env.ELECTRON_RUN_AS_NODE !== '1')) return false;
  }
  return true;
}

export async function installSidecar(dir: string) {
  const file = join(dir, 'sidecars', sidecarId, 'sidecar.json');
  const manifest: { display_name: string; description: string; command: string; args: string[]; restart_policy: string; env?: Record<string, string> } = {
    display_name: 'Remote SSH Sessions', description: '从手机新建或继续本机项目会话',
    command: process.execPath, args: packaged ? [script] : ['--import', import.meta.resolve('tsx'), script], restart_policy: 'always',
    // Antigravity watches the manifest, while source edits alone leave the old
    // process alive. A content revision lets its supervisor reload enabled code.
    env: { [revisionKey]: await sidecarRevision() },
  };
  // A direct Electron launch must run this entry as Node, without opening another Client window.
  if (process.versions.electron) {
    if (!packaged && process.env.REMOTE_SSH_NODE) manifest.command = process.env.REMOTE_SSH_NODE;
    else manifest.env!.ELECTRON_RUN_AS_NODE = '1';
  }
  const source = await contents(file);
  if (source !== null) {
    const existing = object(JSON.parse(source), 'sidecar.json');
    if (isDeepStrictEqual(existing, manifest)) return;
    // Allow upgrades across local dev checkouts and packaged/relocated LinkDeck builds.
    if (!isManagedManifest(existing, manifest)) {
      throw new Error('同名扩展配置已存在，请检查：' + file);
    }
  }
  await replaceJson(file, source, manifest);
}

export async function setSessionsEnabled(dir: string, enabled: unknown) {
  if (typeof enabled !== 'boolean') throw new Error('会话开关必须是布尔值');
  if (enabled) {
    await settings(dir); // Validate before installing into a possibly misconfigured profile.
    await installSidecar(dir);
  }
  // Read after installation so changes made by Antigravity during discovery are preserved.
  const current = await settings(dir);
  if (current.enabled !== enabled) {
    current.config.sidecars ??= {};
    current.config.sidecars[sidecarId] ??= {};
    current.config.sidecars[sidecarId].enabled = enabled;
    await replaceJson(current.file, current.source, current.config);
  }
  return enabled;
}
