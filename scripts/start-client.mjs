import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

// Electron can inherit this variable from developer tools; a GUI launch must unset it.
const env = { ...process.env, REMOTE_SSH_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
if (process.argv.includes('--dev')) env.REMOTE_SSH_DEV_UI = '1';
const child = spawn(electron, [fileURLToPath(new URL('../client', import.meta.url))], { stdio: 'inherit', env });
// Node's watch supervisor must wait until Electron releases its single-instance lock.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error(error.message); process.exit(1); });
child.on('exit', code => process.exit(code ?? 1));
