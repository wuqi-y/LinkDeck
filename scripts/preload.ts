import type { BuildOptions } from 'esbuild';

// The sandboxed Electron renderer needs CommonJS; dev and release share the
// same compilation contract, but write to separate output directories.
export function preloadOptions(outfile: string): BuildOptions {
  return { entryPoints: ['client/preload.ts'], outfile, bundle: true,
    platform: 'node', format: 'cjs', external: ['electron'], target: 'node22' };
}
