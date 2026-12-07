import { build as viteBuild } from 'vite';
import { build as bundle } from 'esbuild';
import { buildClient } from './client-build.ts';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadStaticAssets } from '../server/assets.ts';
// Explicit release preparation only. Dev compiles its preload independently;
// normal runtime startup and tests never invoke this release pipeline.
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--client') || args.length > 1) throw new Error('用法: pnpm run build 或 pnpm run build:client');

if (args.includes('--client')) {
  await buildClient();
} else {
  await viteBuild();
  await rm('dist/public', { recursive: true, force: true });
  const files = await loadStaticAssets();
  for (const [route, { body }] of files) {
    const file = join('dist/public', route.slice(1));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, body);
  }
  await writeFile('dist/public/manifest.json', JSON.stringify([...files].map(([route, { type }]) => [route, type])) + '\n');
  await rm('dist/server', { recursive: true, force: true });
  await bundle({ entryPoints: ['server/index.ts'], outfile: 'dist/server/index.mjs', bundle: true,
    platform: 'node', format: 'esm', packages: 'external', target: 'node22',
    define: { __SERVER_BUILD__: 'true' }, minifySyntax: true });
  console.log('部署构建完成：dist/server、dist/workspace、dist/public。');
}
