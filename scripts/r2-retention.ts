import type { ReleaseIndex } from '../shared/updates.ts';

export const STORAGE_LIMIT = 8_000_000_000;
export const VERSION_LIMIT = 10;
export interface StoredObject { key: string; size: number }
/** Protect the current and previous published versions; both limits include the incoming release. */
export function planRetention(index: ReleaseIndex | null, objects: StoredObject[], incomingBytes: number, limit = STORAGE_LIMIT, keep = VERSION_LIMIT, addingVersion = true) {
  if (!Number.isSafeInteger(incomingBytes) || incomingBytes <= 0) throw new Error('待上传大小无效');
  const used = objects.reduce((total, object) => total + object.size, 0);
  const active = index?.releases.filter(release => release.available) ?? [];
  const protectedVersions = new Set(active.slice(0, 2).map(release => release.version));
  const remove: string[] = [], keys: string[] = [];
  let remaining = used, count = active.length + Number(addingVersion);
  for (const release of [...active].reverse()) {
    if (remaining + incomingBytes <= limit && count <= keep) break;
    if (protectedVersions.has(release.version)) continue;
    remove.push(release.version); count--;
    const files = new Set(release.files.map(file => file.path));
    for (const object of objects) if (files.has(object.key)) { keys.push(object.key); remaining -= object.size; }
  }
  if (remaining + incomingBytes > limit || count > keep) throw new Error(`无法同时满足 8 GB / 10 版限制：当前 ${(used / 1e9).toFixed(3)} GB，待上传 ${(incomingBytes / 1e9).toFixed(3)} GB；保留当前及上一版本后仍空间不足。请检查残留文件或减小安装包。`);
  return { used, incomingBytes, remove, keys, afterCleanup: remaining, peak: remaining + incomingBytes, free: limit - remaining - incomingBytes };
}
