import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig(({ mode, command }) => ({
  root: 'frontend', base: mode === 'desktop' ? './' : '/workspace/',
  plugins: [react(), {
    name: 'desktop-development-csp',
    apply: 'serve',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        if (mode !== 'desktop') return html;
        // Fast Refresh injects a module preamble and CSS. Production keeps the
        // strict file-page policy; only the loopback dev page permits these.
        return html.replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]+/, '$1default-src \'none\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\'; connect-src \'self\' ws://127.0.0.1:*; base-uri \'none\'; form-action \'none\'');
      },
    },
  }],
  // Do not expose the repository root: it contains client credentials/data.
  server: {
    host: '127.0.0.1',
    fs: { allow: ['frontend', 'shared', 'web', 'client/ui', 'node_modules'].map(directory => resolve(directory)) },
  },
  optimizeDeps: {
    entries: [mode === 'desktop' ? 'desktop.html' : 'index.html'],
    // Pre-bundle every browser dependency in the first pass. A dependency found
    // later is bundled separately with its own copy of React, so a refresh hits
    // "Invalid hook call" or 504 "Outdated Optimize Dep" until a restart.
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-router', 'zustand', 'zustand/vanilla', 'markdown-it', 'pdfjs-dist/legacy/build/pdf.mjs'],
  },
  cacheDir: mode === 'desktop' && command === 'serve' ? '../node_modules/.vite-desktop' : '../node_modules/.vite',
  build: {
    outDir: mode === 'desktop' ? '../dist/desktop' : '../dist/workspace', emptyOutDir: true, manifest: true, assetsInlineLimit: 0,
    rollupOptions: { input: mode === 'desktop' ? 'frontend/desktop.html' : 'frontend/index.html' },
  },
}));
