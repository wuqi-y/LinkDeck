import type { AgentCaller } from '../renderers/types.ts';

let opening: Promise<IDBDatabase> | undefined;
function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('linkdeck-conversations', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('cache');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cached<T>(key: string[]): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return;
  const db = await database();
  return new Promise((resolve, reject) => {
    const req = db.transaction('cache').objectStore('cache').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function remember(key: string[], value: unknown) {
  if (typeof indexedDB === 'undefined') return;
  return writeCache(store => { store.put(value, key); });
}

export async function writeCache(write: (store: IDBObjectStore) => void) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('cache', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('本地缓存写入中断'));
    try { write(tx.objectStore('cache')); }
    catch (error) { tx.abort(); reject(error); }
  });
}

// Historical files reuse local bytes, including the first chunk after a reload.
// A version supplied by the caller keeps chunks from different revisions apart.
export function withFileCache(call: AgentCaller, scope: () => string[]): AgentCaller {
  return async <T>(op: Parameters<AgentCaller>[0], args: Record<string, unknown> = {}) => {
    if (op !== 'file') return call<T>(op, args);
    const selection = scope();
    const key = [...selection, 'file', String(args.path), String(args.view), String(args.offset ?? 0)];
    const hit = await cached<{ version?: string }>(key);
    if (hit && (!args.version || hit.version === args.version)) return hit as T;
    // The AGY caller follows the selected session, which may change during IDB reads.
    if (JSON.stringify(selection) !== JSON.stringify(scope())) throw new Error('已切换会话，请重新打开文件');
    const result = await call<T>(op, args);
    await remember(key, result);
    return result;
  };
}
