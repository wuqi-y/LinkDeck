import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

const sidecarId = 'remote-ssh-sessions';
const script = fileURLToPath(new URL('./sidecar/main.mjs', import.meta.url));
const revisionKey = 'REMOTE_SSH_SESSIONS_REVISION';

async function sidecarRevision() {
  const files = ['./sidecar/main.mjs', './sidecar/message.mjs', './sidecar/queue.mjs', './sidecar/ipc.mjs',
    './trajectory.mjs', './transcript.mjs', '../../shared/agy.mjs', '../../shared/protocol.mjs'];
  const sources = await Promise.all(files.map(file => readFile(new URL(file, import.meta.url))));
  const hash = createHash('sha256');
  for (const source of sources) hash.update(source).update('\0');
  return hash.digest('hex');
}

async function contents(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(name + ' 应为 JSON 对象');
  return value;
}

async function settings(dir) {
  const file = join(dir, 'config.json');
  const source = await contents(file);
  let config = {};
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

export async function sessionsEnabled(dir) {
  return (await settings(dir)).enabled;
}

async function replaceJson(file, previous, value) {
  // Follow an existing configuration symlink; publish complete documents on the same filesystem.
  const target = previous === null ? file : await realpath(file);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (previous === null) await link(temporary, target);
    else {
      if (await contents(target) !== previous) throw new Error('Antigravity 配置已被修改，请重试');
      await rename(temporary, target);
    }
  } finally { await rm(temporary, { force: true }); }
}

export async function installSidecar(dir) {
  const file = join(dir, 'sidecars', sidecarId, 'sidecar.json');
  const manifest = {
    display_name: 'Remote SSH Sessions', description: '从手机新建或继续本机项目会话',
    command: process.execPath, args: [script], restart_policy: 'always',
    // Antigravity watches the manifest, while source edits alone leave the old
    // process alive. A content revision lets its supervisor reload enabled code.
    env: { [revisionKey]: await sidecarRevision() },
  };
  // A direct Electron launch must run this entry as Node, without opening another Client window.
  if (process.versions.electron) {
    if (process.env.REMOTE_SSH_NODE) manifest.command = process.env.REMOTE_SSH_NODE;
    else manifest.env.ELECTRON_RUN_AS_NODE = '1';
  }
  const source = await contents(file);
  if (source !== null) {
    const existing = object(JSON.parse(source), 'sidecar.json');
    if (isDeepStrictEqual(existing, manifest)) return;
    const previous = { ...existing };
    if (previous.env) {
      previous.env = { ...object(previous.env, 'sidecar.json env') };
      delete previous.env[revisionKey];
      if (!Object.keys(previous.env).length) delete previous.env;
    }
    // Only upgrade manifests previously written by this installer for this checkout.
    const known = { ...manifest, command: existing.command };
    delete known.env;
    const legacy = { ...known, description: '将手机输入投递给本机已有会话', restart_policy: 'on-failure' };
    if (![known, legacy, { ...known, env: { ELECTRON_RUN_AS_NODE: '1' } }].some(value => isDeepStrictEqual(value, previous))) {
      throw new Error('同名扩展配置已存在，请检查：' + file);
    }
  }
  await replaceJson(file, source, manifest);
}

export async function setSessionsEnabled(dir, enabled) {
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
