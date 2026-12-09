import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const execute = promisify(execFile);
test('installed main loads from an isolated directory without source or node_modules', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'linkdeck-runtime-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'dist/client'), { recursive: true });
  await cp(new URL('../../dist/client/main.mjs', import.meta.url), join(dir, 'dist/client/main.mjs'));
  // Refuse a second instance before bootstrap: imports and profile setup run,
  // but this smoke test never opens a GUI, port, terminal or agent supervisor.
  const electron = `export const app = { isPackaged: true, getPath: () => ${JSON.stringify(dir)}, setPath() {}, requestSingleInstanceLock: () => false, quit() { console.log('isolated client imports passed'); } };
    export const BrowserWindow = null, dialog = null, ipcMain = null, Menu = null, nativeImage = null, Notification = null, powerMonitor = null, safeStorage = null, shell = null, Tray = null;`;
  await writeFile(join(dir, 'loader.mjs'), `export async function resolve(specifier, context, next) {
    if (specifier === 'electron') return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(electron))}, shortCircuit: true };
    return next(specifier, context);
  }`);
  await writeFile(join(dir, 'run.mjs'), `process.resourcesPath = ${JSON.stringify(dir)}; await import('./dist/client/main.mjs');`);
  const { stdout } = await execute(process.execPath, ['--loader', join(dir, 'loader.mjs'), join(dir, 'run.mjs')], {
    cwd: dir, env: { PATH: process.env.PATH, NODE_ENV: 'production' }, timeout: 60_000,
  });
  assert.match(stdout, /isolated client imports passed/);
});
