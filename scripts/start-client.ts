import { errorMessage } from '../shared/errors.ts';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import type { ChildProcess } from 'node:child_process';

/** Ends the child and everything it started. Windows has no SIGTERM, and kill() there
 * ends only the direct child, which would leave Electron running. */
function terminate(child: ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== 'win32' || !child.pid) { child.kill(signal); return; }
  const taskkill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  taskkill.on('error', () => child.kill(signal));
}

// Electron can inherit this variable from developer tools; a GUI launch must unset it.
const env: NodeJS.ProcessEnv = { ...process.env, REMOTE_SSH_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
delete env.REMOTE_SSH_DEV_UI;
delete env.REMOTE_SSH_DEV_URL;
let child: ChildProcess | undefined;
let stopping = false;
let development: Awaited<ReturnType<typeof import('./dev-desktop.ts')['createDesktopDevelopment']>> | undefined;
// Register before preparation: Ctrl+C during compilation must not leave a dev
// server or launch a late Electron child after the supervisor has stopped.
for (const signal of (['SIGTERM', 'SIGINT'] as const)) process.on(signal, () => { stopping = true; if (child) terminate(child, signal); });

async function main() {
  try {
    if (process.argv.includes('--dev')) {
      development = await (await import('./dev-desktop.ts')).createDesktopDevelopment();
      env.REMOTE_SSH_DEV_UI = '1';
      env.REMOTE_SSH_DEV_URL = development.pageUrl;
    }
    if (stopping) return;
    const code = await new Promise<number>((resolve, reject) => {
      child = spawn(electron as unknown as string, [fileURLToPath(new URL('../client', import.meta.url))], { stdio: 'inherit', env });
      child.once('error', reject);
      // Wait for Electron to release its single-instance lock before restarting.
      child.once('exit', code => resolve(stopping ? 0 : code ?? 1));
    });
    process.exitCode = code;
  } finally { await development?.close(); }
}
main().catch(error => { console.error(errorMessage(error)); process.exitCode = 1; });
