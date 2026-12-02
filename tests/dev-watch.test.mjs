import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));

for (const [command, entry, source] of [
  ['dev:server', 'server/index.mjs', 'server/http.mjs'],
  ['dev:client', 'scripts/start-client.mjs', 'client/main.cjs'],
]) {
  test(`${command} ignores metadata, hidden, cache, and runtime writes, and coalesces genuine edits`, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'remote-watch-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const files = ['.env', entry, source, 'client/preload.cjs', 'client/connection.mjs',
      'client/bridge/iterm_bridge.py', 'client/ui/app.js', 'shared/protocol.mjs', '.client-data/config.json'];
    for (const file of files) {
      await mkdir(join(cwd, dirname(file)), { recursive: true });
      await writeFile(join(cwd, file), '');
    }
    await mkdir(join(cwd, 'scripts'), { recursive: true });
    await copyFile(new URL('../scripts/dev-env.mjs', import.meta.url), join(cwd, 'scripts/dev-env.mjs'));
    await copyFile(new URL('../scripts/dev-watch.mjs', import.meta.url), join(cwd, 'scripts/dev-watch.mjs'));
    await writeFile(join(cwd, '.env'), 'DEV_WATCH_FIXTURE=loaded');
    // Exercise the actual CLI supervisor without opening Electron or listening on a port.
    await writeFile(join(cwd, entry), "console.log('child-' + process.env.DEV_WATCH_FIXTURE); setInterval(() => {}, 1000);");

    const [, ...args] = scripts[command].split(' ');
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    t.after(async () => { child.kill('SIGTERM'); await closed; });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    const starts = () => output.split('child-loaded').length - 1;
    async function awaitStarts(count) {
      for (let i = 0; i < 100 && starts() < count; i++) await delay(50);
      assert.equal(starts(), count, output);
    }

    await awaitStarts(1);

    // Non-source, runtime, cache, hidden, and metadata-only operations must NOT trigger restarts.
    await writeFile(join(cwd, '.client-data/config.json'), '{}');
    await writeFile(join(cwd, dirname(source), '.DS_Store'), 'finder');
    await writeFile(join(cwd, dirname(source), '.temp.swp'), 'vim');
    await writeFile(join(cwd, 'client/ui/app.js'), '// ui-only change');
    await mkdir(join(cwd, 'client/bridge/__pycache__'), { recursive: true });
    await writeFile(join(cwd, 'client/bridge/__pycache__/iterm_bridge.cpython-312.pyc'), 'pyc');
    const now = new Date();
    await utimes(join(cwd, source), now, now);
    await chmod(join(cwd, source), 0o644);
    await delay(750);
    assert.equal(starts(), 1, output);

    // Genuine content edit restarts once.
    await writeFile(join(cwd, source), '// edited');
    await awaitStarts(2);

    // Rapid consecutive content edits coalesce into one restart.
    await writeFile(join(cwd, source), '// edit 2');
    await delay(30);
    await writeFile(join(cwd, source), '// edit 3');
    await awaitStarts(3);
    await delay(500);
    assert.equal(starts(), 3, output);
  });
}
