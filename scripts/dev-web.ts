import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import type { DevelopmentFrontend } from '../server/http.ts';

export async function createWebDevelopment(server: Server, publicOrigin: string, dependencies = { createServer }): Promise<DevelopmentFrontend & { close(): Promise<void> }> {
  const webRoot = resolve('web') + '/';
  const workspaceStyle = resolve('frontend/style.css');
  const browserStyle = resolve('frontend/browser/browser.css');
  const vite = await dependencies.createServer({
    appType: 'custom',
    server: {
      middlewareMode: true,
      ws: { server, path: '__hmr' },
      allowedHosts: publicOrigin ? [new URL(publicOrigin).hostname] : [],
    },
    plugins: [{
      name: 'standalone-assets-reload',
      configureServer(server) { server.watcher.add([webRoot, workspaceStyle, browserStyle]); },
      handleHotUpdate({ file, modules, server }) {
        // These route-specific styles and sandbox entries bypass Vite's module
        // graph. Reload them too; imported React/CSS modules use native HMR.
        if (!modules.length && (file.startsWith(webRoot) || file === workspaceStyle || file === browserStyle)) server.ws.send({ type: 'full-reload' });
      },
    }],
  });
  return {
    middleware: vite.middlewares,
    async renderIndex(url) {
      const html = await readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
      return vite.transformIndexHtml('/index.html', html, url);
    },
    acceptsUpgrade(request) {
      const protocol = request.headers['sec-websocket-protocol'];
      return (protocol === 'vite-hmr' || protocol === 'vite-ping') &&
        new URL(request.url || '/', 'http://localhost').pathname === '/workspace/__hmr';
    },
    close: () => vite.close(),
  };
}
