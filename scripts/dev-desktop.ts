import { createServer } from 'vite';
import { build } from 'esbuild';
import { preloadOptions } from './preload.ts';

export async function createDesktopDevelopment(dependencies = { createServer, build }) {
  // Compile only the sandbox preload before Electron starts. React is served
  // from source, even on a fresh checkout with no release artifacts.
  await dependencies.build(preloadOptions('dist/dev/preload.cjs'));
  const vite = await dependencies.createServer({ mode: 'desktop', base: '/', server: { host: '127.0.0.1', port: 0 } });
  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('桌面开发服务未就绪');
    return { pageUrl: `http://127.0.0.1:${address.port}/desktop.html`, close: () => vite.close() };
  } catch (error) {
    await vite.close();
    throw error;
  }
}
