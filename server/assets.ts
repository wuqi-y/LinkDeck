import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

interface Asset { body: Buffer | string; type: string }

export async function packagedAssets(root: URL): Promise<Map<string, [string, string]>> {
  const manifest: unknown = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  if (!Array.isArray(manifest)) throw new Error('静态资源清单格式无效，请重新构建');
  const result = new Map<string, [string, string]>();
  for (const entry of manifest) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('静态资源条目格式无效');
    const [route, type] = entry;
    // Public paths must remain inside the release directory. In particular,
    // the manifest itself and source maps are never requestable assets.
    if (typeof route !== 'string' || !/^\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(route) ||
      route === '/manifest.json' || route.endsWith('.map') || result.has(route) ||
      typeof type !== 'string' || !type || /[\r\n]/.test(type)) throw new Error('静态资源条目无效');
    result.set(route, [new URL('.' + route, root).href, type]);
  }
  return result;
}

export const assets = typeof __SERVER_BUILD__ !== 'undefined' && __SERVER_BUILD__
  ? await packagedAssets(new URL('../public/', import.meta.url))
  : (await import('./source-assets.ts')).assets;

export async function readAsset([file, type]: [string, string]): Promise<Asset> {
  const body = await readFile(new URL(file));
  return { type, body: file.endsWith('.ts') ? stripTypeScriptTypes(body.toString(), { mode: 'strip' }) : body };
}

export async function loadStaticAssets(): Promise<Map<string, Asset>> {
  return new Map(await Promise.all([...assets].map(async ([route, asset]) => [route, await readAsset(asset)] as const)));
}
