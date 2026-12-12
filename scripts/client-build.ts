import { build as viteBuild } from 'vite';
import { build, transform } from 'esbuild';
import { readFile, rm } from 'node:fs/promises';
import { preloadOptions } from './preload.ts';
import { updateBaseUrl } from '../shared/updates.ts';

/** Bundle the installed client independently of the checkout and its TS loader. */
export async function buildClient() {
  const feed = process.env.LINKDECK_UPDATE_URL ? updateBaseUrl().href : '';
  console.log(feed ? '已配置客户端更新源。' : '未配置 LINKDECK_UPDATE_URL，客户端默认关闭更新，继续打包。');
  await viteBuild({ mode: 'desktop' });
  await build(preloadOptions('dist/desktop/preload.cjs'));
  await rm('dist/client', { recursive: true, force: true });
  const renderer = await transform(await readFile('client/agy/usage-renderer.ts', 'utf8'), { loader: 'ts', target: 'es2022' });
  // Packaged clients do not ship node_modules. Embed the same pinned recorder
  // used in development rather than relying on a checkout-relative asset path.
  const browserRecorder = await readFile(new URL('../umd/record.min.js', import.meta.resolve('@rrweb/record')), 'utf8');
  await build({
    entryPoints: { main: 'client/main.ts', 'agy-sidecar': 'client/agy/sidecar/main.ts', 'codex-stdio': 'client/codex/stdio-worker.ts' },
    outdir: 'dist/client', outExtension: { '.js': '.mjs' }, bundle: true,
    platform: 'node', format: 'esm', target: 'node22',
    external: ['electron', 'node-pty'],
    // CJS dependencies still require Node builtins inside the ESM bundle.
    banner: { js: "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);" },
    define: {
      __CLIENT_BUILD__: 'true',
      // Only the public feed is embedded. Publisher credentials stay in the build environment.
      __PACKAGED_UPDATE_URL__: JSON.stringify(feed),
      __BROWSER_RECORDER_SOURCE__: JSON.stringify(browserRecorder),
      __AGY_RENDERER_SOURCE__: JSON.stringify(renderer.code.replace('export async function rendererUsage', 'async function rendererUsage').trim()),
    },
  });
}
