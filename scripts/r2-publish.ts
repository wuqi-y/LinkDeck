import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { UPDATE_APP_ID, UPDATE_BASE_URL, type ReleaseEntry, type ReleaseFile, type ReleaseIndex } from '../shared/updates.ts';
import { compareVersions, releaseFilePath, signIndex, verifyIndex } from '../client/update/manifest.ts';
import { planRetention, STORAGE_LIMIT, type StoredObject } from './r2-retention.ts';

export interface PublishObject { file: ReleaseFile; data: Buffer }
export interface ReleaseStore {
  list(): Promise<StoredObject[]>;
  getIndex(): Promise<{ data: Buffer; etag: string } | null>;
  put(key: string, data: Buffer, options: { immutable?: boolean; etag?: string; sha512?: string }): Promise<string>;
  verify(key: string, size: number, sha512: string): Promise<void>;
  delete(keys: string[]): Promise<void>;
}
async function filesUnder(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) files.push(...await filesUnder(join(directory, entry.name)));
    else if (entry.isFile()) files.push(join(directory, entry.name));
  }
  return files;
}
export async function prepareRelease({ version, notes, artifacts, target = 'all', now = new Date() }: {
  version: string; notes: string; artifacts: string; target?: string; now?: Date;
}) {
  compareVersions(version, version);
  if (!['all', 'mac-x64', 'mac-arm64', 'win-x64'].includes(target)) throw new Error('发布目标必须为 all、mac-x64、mac-arm64 或 win-x64');
  if (!notes.trim()) throw new Error('发布必须提供人工编写的更新说明');
  const paths = await filesUnder(artifacts), objects: PublishObject[] = [];
  const targets: Pick<ReleaseFile, 'platform' | 'arch' | 'kind'>[] = [
    { platform: 'darwin', arch: 'x64', kind: 'dmg' }, { platform: 'darwin', arch: 'x64', kind: 'zip' },
    { platform: 'darwin', arch: 'arm64', kind: 'dmg' }, { platform: 'darwin', arch: 'arm64', kind: 'zip' },
    { platform: 'win32', arch: 'x64', kind: 'exe' },
  ];
  for (const fileTarget of targets) {
    if (target !== 'all' && target !== `${fileTarget.platform === 'darwin' ? 'mac' : 'win'}-${fileTarget.arch}`) continue;
    const path = releaseFilePath(version, fileTarget), matches = paths.filter(file => basename(file) === basename(path));
    if (matches.length !== 1) throw new Error(`安装包缺失或重复：${basename(path)}（请使用只包含待发布版本的目录）`);
    const data = await readFile(matches[0]);
    if (!data.length) throw new Error(`安装包为空：${basename(path)}`);
    objects.push({ file: { ...fileTarget, path, size: data.length, sha512: createHash('sha512').update(data).digest('base64') }, data });
  }
  const exe = objects.find(object => object.file.kind === 'exe')?.file;
  const publishedAt = now.toISOString();
  if (exe) {
    // JSON is valid YAML. A Windows feed must reference an actual published EXE.
    const data = Buffer.from(JSON.stringify({ version, releaseDate: publishedAt, files: [{ url: basename(exe.path), sha512: exe.sha512, size: exe.size }], path: basename(exe.path), sha512: exe.sha512 }));
    const feed = { platform: 'win32', arch: 'x64', kind: 'feed' } as const;
    objects.push({ file: { ...feed, path: releaseFilePath(version, feed), size: data.length, sha512: createHash('sha512').update(data).digest('base64') }, data });
  }
  const release: ReleaseEntry = { version, publishedAt, notes: notes.trim(), available: true, files: objects.map(object => object.file) };
  return { release, objects };
}
export async function publishR2({ store, release, objects, privateKey, publicKey, dryRun = false, log = console.log, verifyPublic = async (file: ReleaseFile) => {
  const response = await fetch(new URL(file.path, UPDATE_BASE_URL), { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok || Number(response.headers.get('content-length')) !== file.size) throw new Error(`公开下载地址未就绪：${file.path}（HTTP ${response.status}）`);
} }: { store: ReleaseStore; release: ReleaseEntry; objects: PublishObject[]; privateKey: string; publicKey: string; dryRun?: boolean; log?: (message: string) => void; verifyPublic?: (file: ReleaseFile) => Promise<void> }) {
  const empty: ReleaseIndex = { schema: 1, appId: UPDATE_APP_ID, releases: [release] };
  // Prove this private key matches the public key shipped to clients before mutations.
  verifyIndex(signIndex(empty, privateKey), publicKey);
  if (createPublicKey(privateKey).asymmetricKeyType !== 'ed25519') throw new Error('发布私钥必须为 Ed25519');
  for (const { file, data } of objects) {
    if (data.length !== file.size || createHash('sha512').update(data).digest('base64') !== file.sha512 || !release.files.some(item => item.path === file.path && item.sha512 === file.sha512)) throw new Error('待上传产物与发布清单不一致');
  }
  if (objects.length !== release.files.length || new Set(objects.map(object => object.file.path)).size !== objects.length) throw new Error('待上传产物不完整');
  const lock = '.publish-lock.json'; let locked = false;
  try {
    if (!dryRun) { await store.put(lock, Buffer.from(JSON.stringify({ id: randomUUID(), startedAt: new Date().toISOString() })), { immutable: true }); locked = true; }
    const existing = await store.getIndex();
    let index = existing ? verifyIndex(existing.data, publicKey) : null, etag = existing?.etag;
    if (index && compareVersions(release.version, index.releases[0].version) <= 0) throw new Error('已发布的版本不可覆盖，必须增加正式版本号');
    const listed = await store.list();
    // Interrupted cleanup leaves unavailable artifacts on disk. They remain
    // eligible for retry, while unknown objects count toward capacity untouched.
    const stale = index?.releases.filter(item => !item.available).flatMap(item => item.files.map(file => file.path)) ?? [];
    const staleSet = new Set(stale);
    const staleObjects = listed.filter(item => staleSet.has(item.key));
    if (objects.some(object => listed.some(item => item.key === object.file.path))) throw new Error('此版本路径已有残留或已发布文件，不会覆盖；请检查该版本目录');
    const finalIndex = (): ReleaseIndex => ({ schema: 1, appId: UPDATE_APP_ID, releases: [release, ...(index?.releases ?? [])] });
    // Reserve both index writes as well as all new files; never rely on deleting the current version.
    const incoming = objects.reduce((size, object) => size + object.data.length, 0) + signIndex(finalIndex(), privateKey).length * 2 + 4096;
    const plan = planRetention(index, listed.filter(item => !staleSet.has(item.key)), incoming);
    const actualUsed = listed.reduce((total, object) => total + object.size, 0);
    log(`R2 当前已用 ${(actualUsed / 1e9).toFixed(3)} GB，可用 ${((STORAGE_LIMIT - actualUsed) / 1e9).toFixed(3)} GB；待上传含索引预留 ${(incoming / 1e9).toFixed(3)} GB`);
    log(`将清理旧版本：${plan.remove.join(', ') || '无'}；上传峰值 ${(plan.peak / 1e9).toFixed(3)} GB，预计剩余 ${(plan.free / 1e9).toFixed(3)} GB`);
    if (dryRun) return plan;
    if (staleObjects.length) { log(`清理上次未完成的 ${staleObjects.length} 个历史安装包`); await store.delete(staleObjects.map(item => item.key)); }
    if (index && plan.remove.length) {
      index = { ...index, releases: index.releases.map(item => plan.remove.includes(item.version) ? { ...item, available: false } : item) };
      // Mark historical downloads unavailable before deletion; the current version stays active.
      etag = await store.put('index.json', signIndex(index, privateKey), { etag });
      await store.delete(plan.keys);
    }
    for (const { file, data } of objects) {
      const occupied = (await store.list()).reduce((total, object) => total + object.size, 0);
      if (occupied + data.length > STORAGE_LIMIT) throw new Error('上传前复查发现存储超过 8 GB，已停止发布');
      log(`上传 ${file.path}（${(file.size / 1048576).toFixed(1)} MB）`);
      await store.put(file.path, data, { immutable: true, sha512: file.sha512 });
      await store.verify(file.path, file.size, file.sha512);
      await verifyPublic(file);
    }
    const finalData = signIndex(finalIndex(), privateKey);
    // Another writer may have added objects after our initial plan. Recheck the
    // final index too so the last write cannot consume unaccounted capacity.
    const beforeCommit = await store.list();
    const finalUsed = beforeCommit.filter(object => object.key !== 'index.json').reduce((total, object) => total + object.size, 0) + finalData.length;
    if (finalUsed > STORAGE_LIMIT) throw new Error('提交索引前复查发现存储超过 8 GB，当前正式版本未切换');
    await store.put('index.json', finalData, etag ? { etag } : { immutable: true });
    log(`LinkDeck ${release.version} 已发布；仅保留最近 ${finalIndex().releases.filter(item => item.available).length} 个版本的安装包，文字历史保留。`);
    return plan;
  } finally { if (locked) await store.delete([lock]); }
}
