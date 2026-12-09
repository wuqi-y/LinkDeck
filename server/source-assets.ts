import { readdir } from 'node:fs/promises';

const sources: [string, [string, string]][] = [
  ['/file-frame', ['file-frame.html', 'text/html; charset=utf-8']],
  ['/file-frame.js', ['file-frame.ts', 'text/javascript; charset=utf-8']],
  ['/pdfjs/pdf.worker.min.mjs', [import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'), 'text/javascript; charset=utf-8']],
  ['/plugin-frame', ['plugin-frame.html', 'text/html; charset=utf-8']],
  ['/plugin-frame.js', ['plugin-frame.ts', 'text/javascript; charset=utf-8']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']], ['/logo.png', ['logo.png', 'image/png']],
  ['/console.css', ['console.css', 'text/css; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/agy.css', ['agy.css', 'text/css; charset=utf-8']], ['/file-viewer.css', ['file-viewer.css', 'text/css; charset=utf-8']],
  ['/workspace.css', ['../frontend/style.css', 'text/css; charset=utf-8']],
  ['/codex.css', ['../frontend/codex/codex.css', 'text/css; charset=utf-8']],
  ['/browser.css', ['../frontend/browser/browser.css', 'text/css; charset=utf-8']],
];

// One whitelist drives both source serving and release packaging. PDF files
// are enumerated from the installed version, never from a request path.
const pdfRoot = new URL('../', import.meta.resolve('pdfjs-dist/build/pdf.min.mjs'));
for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const base = new URL(directory + '/', pdfRoot);
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:bcmap|pfb|ttf|wasm|icc)$/.test(entry.name) && !['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js'].includes(entry.name)) continue;
    sources.push([`/pdfjs/${directory}/${entry.name}`, [new URL(entry.name, base).href,
      entry.name.endsWith('.js') ? 'text/javascript; charset=utf-8' : entry.name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream']]);
  }
}

export const assets = new Map(sources.map(([route, [file, type]]) => [route, [new URL(file, new URL('../web/', import.meta.url)).href, type] as [string, string]]));
