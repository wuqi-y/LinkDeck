import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { UPDATE_APP_ID, UPDATE_BASE_URL, type ReleaseIndex, type ReleaseEntry, type ReleaseFile, type SignedIndex } from '../../shared/updates.ts';

export const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export function compareVersions(left: string, right: string): number {
  if (!stableVersion.test(left) || !stableVersion.test(right)) throw new Error('更新仅支持有效的正式版本号（例如 0.2.1）');
  const a = left.split('.').map(BigInt), b = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
export function releaseFilePath(version: string, file: Pick<ReleaseFile, 'platform' | 'arch' | 'kind'>) {
  compareVersions(version, version);
  const { platform, arch, kind } = file;
  if (platform === 'win32' && arch === 'x64' && (kind === 'exe' || kind === 'feed')) {
    return `releases/${version}/win-x64/${kind === 'feed' ? 'latest.yml' : `LinkDeck-${version}-windows-x64-setup.exe`}`;
  }
  if (platform === 'darwin' && ['arm64', 'x64'].includes(arch) && ['dmg', 'zip'].includes(kind)) {
    return `releases/${version}/mac-${arch}/LinkDeck-${version}-macos-${arch}.${kind}`;
  }
  throw new Error('更新文件的平台、架构或类型无效');
}
export function validateIndex(value: unknown): ReleaseIndex {
  const data = value as ReleaseIndex;
  if (!data || data.schema !== 1 || data.appId !== UPDATE_APP_ID || !Array.isArray(data.releases) || !data.releases.length) throw new Error('更新索引格式或应用标识无效');
  let previous: string | null = null;
  for (const release of data.releases) {
    if (!release || typeof release.version !== 'string') throw new Error('更新版本格式无效');
    compareVersions(release.version, release.version);
    if (previous && compareVersions(previous, release.version) <= 0) throw new Error('版本历史必须按版本降序排列且不能重复');
    previous = release.version;
    if (typeof release.publishedAt !== 'string' || !Number.isFinite(Date.parse(release.publishedAt)) ||
      typeof release.notes !== 'string' || !release.notes.trim() || release.notes.length > 50_000 || typeof release.available !== 'boolean' || !Array.isArray(release.files)) throw new Error('版本说明或发布日期无效');
    const paths = new Set<string>();
    for (const file of release.files) {
      if (!file || file.path !== releaseFilePath(release.version, file) || paths.has(file.path) ||
        !Number.isSafeInteger(file.size) || file.size <= 0 || typeof file.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) throw new Error('更新文件路径、大小或摘要无效');
      paths.add(file.path);
    }
    if (!paths.size) throw new Error('每个版本必须包含至少一个平台的安装包和更新文件');
    // Platforms may ship independently, but each advertised target must be installable and updatable.
    const companion = { dmg: 'zip', zip: 'dmg', exe: 'feed', feed: 'exe' } as const;
    for (const file of release.files) {
      if (!paths.has(releaseFilePath(release.version, { ...file, kind: companion[file.kind] }))) {
        throw new Error('同一平台和架构必须同时包含 DMG / ZIP 或 EXE / 更新元数据');
      }
    }
  }
  if (!data.releases[0].available) throw new Error('当前正式版本的安装包不能被清理');
  return data;
}
export function signIndex(index: ReleaseIndex, privateKey: string): Buffer {
  const payload = JSON.stringify(validateIndex(index));
  const envelope: SignedIndex = { algorithm: 'ed25519', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') };
  const result = Buffer.from(JSON.stringify(envelope));
  if (result.length > MAX_INDEX_BYTES) throw new Error('更新索引超过大小限制');
  return result;
}
export function verifyIndex(bytes: Uint8Array, publicKey: string): ReleaseIndex {
  if (bytes.byteLength > MAX_INDEX_BYTES) throw new Error('更新索引超过大小限制');
  const envelope = JSON.parse(Buffer.from(bytes).toString('utf8')) as SignedIndex;
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519' || envelope?.algorithm !== 'ed25519' || typeof envelope.payload !== 'string' ||
    typeof envelope.signature !== 'string' || !verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.signature, 'base64'))) throw new Error('更新索引签名校验失败');
  return validateIndex(JSON.parse(envelope.payload));
}
export function updateFile(release: ReleaseEntry, platform: string, arch: string) {
  const file = release.files.find(item => item.platform === platform && item.arch === arch && item.kind === (platform === 'darwin' ? 'zip' : 'exe'));
  if (!release.available || !file) throw new Error('此版本没有适用于当前系统架构的更新包');
  return file;
}
export function artifactUrl(file: ReleaseFile) { return new URL(file.path, UPDATE_BASE_URL).href; }
export async function verifyFile(path: string, expected: ReleaseFile) {
  if ((await stat(path)).size !== expected.size) throw new Error('更新文件大小不匹配');
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('base64') !== expected.sha512) throw new Error('更新文件 SHA-512 校验失败');
}
