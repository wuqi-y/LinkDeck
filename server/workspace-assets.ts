import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Dirent } from 'node:fs';

interface Asset { body: Buffer; type: string }
const types: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2' };

// Enumerate only build outputs. A URL is never resolved against a host directory.
export async function workspaceAssets(root = new URL(typeof __SERVER_BUILD__ !== 'undefined' && __SERVER_BUILD__ ? '../workspace/' : '../dist/workspace/', import.meta.url)): Promise<Map<string, Asset>> {
  const assets = new Map<string, Asset>();
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return assets; throw error; }
  const visit = async (base: URL, prefix: string, entries: Dirent[]) => {
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const file = new URL(entry.name, base);
      const path = join(prefix, entry.name).replaceAll('\\', '/');
      if (entry.isDirectory()) await visit(new URL(entry.name + '/', base), path, await readdir(file, { withFileTypes: true }));
      else if (entry.isFile()) {
        const type = types[entry.name.split('.').at(-1)!];
        if (type) assets.set('/workspace/' + path, { type, body: await readFile(file) });
      }
    }
  };
  await visit(root, '', entries);
  if (!assets.has('/workspace/index.html')) throw new Error('Agent 前端产物不完整，请执行 pnpm run build');
  return assets;
}
