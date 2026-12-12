import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import WebSocket from 'ws';
import { openCliProxy } from './cli-proxy.ts';
import { sameCodexPath } from './paths.ts';

// Launched only for the desktop's ordinary app-server invocation. Startup
// OAuth, config inspection and all other CLI commands keep their native stdio.
const [cli, ...args] = process.argv.slice(2);
const home = process.env.CODEX_HOME;
if (!cli || !home) throw new Error('Missing desktop CLI or CODEX_HOME');
const socketPath = join(home, 'linkdeck-ipc', String(process.pid));
const readyFile = socketPath + '.ready';
const cliEnv = { ...process.env };
delete cliEnv.ELECTRON_RUN_AS_NODE;
await rm(readyFile, { force: true });
const backend = spawn(cli, [...args, '--listen', 'unix://' + socketPath], {
  env: cliEnv, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
});
const exited = new Promise<void>((resolve, reject) => {
  backend.once('error', reject);
  backend.once('close', resolve);
});
let ws: WebSocket | undefined;
const session = async () => {
  for (let attempt = 0; ; attempt++) {
    try { await access(socketPath); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || attempt >= 200) throw error; }
    await pause(100);
  }
  ws = await openCliProxy(cli, socketPath, cliEnv);
  const socket = ws;
  await once(socket, 'open');
  let fail!: (error: Error) => void;
  const closed = new Promise<never>((_, reject) => { fail = reject; });
  socket.once('error', fail);
  socket.once('close', () => fail(new Error('Desktop backend connection closed')));
  process.stdout.once('error', fail);
  let initializeId: string | number | undefined, ready = false;
  // Forward frames verbatim. Each client retains its own initialize, request
  // IDs and approval responses. Publish the peer only after desktop startup.
  socket.on('message', data => {
    if (!ready && initializeId !== undefined) {
      try {
        const response = JSON.parse(data.toString());
        if (response.id === initializeId && !response.method && response.result) {
          if (!sameCodexPath(response.result.codexHome, home)) throw new Error('Desktop backend returned another Codex Home');
          ready = true;
          void writeFile(readyFile, String(backend.pid), { flag: 'wx', mode: 0o600 }).catch(fail);
        }
      } catch (error) { fail(error as Error); return; }
    }
    if (!process.stdout.write(Buffer.concat([Buffer.from(data as Buffer), Buffer.from('\n')]))) {
      socket.pause();
      process.stdout.once('drain', () => socket.resume());
    }
  });
  const relay = async () => {
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      if (!line) continue;
      if (!ready && initializeId === undefined) {
        const request = JSON.parse(line);
        if (request.method === 'initialize') initializeId = request.id;
      }
      await new Promise<void>((resolve, reject) => socket.send(line, err => err ? reject(err) : resolve()));
    }
  };
  await Promise.race([relay(), closed]);
};
try {
  await Promise.race([session(), exited.then(() => { throw new Error(`Codex backend exited (${backend.exitCode ?? backend.signalCode})`); })]);
} finally {
  ws?.terminate();
  if (backend.exitCode === null && backend.signalCode === null) backend.kill();
  await exited.finally(() => rm(readyFile, { force: true }));
}
