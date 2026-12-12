import test from 'node:test';
import assert from 'node:assert/strict';
import { createSharedModeController } from '../client/codex/restart.ts';
const application = '/Applications/ChatGPT.app';
const main = pid => `${pid} 1 ${application}/Contents/MacOS/ChatGPT`;
function fixture(overrides = {}) {
  const calls = [];
  let phase = 'running', exits = 0;
  const options = {
    platform: 'darwin', locate: async () => application, prefersShared: async () => false, pause: async () => {}, peer: async () => undefined,
    probe: async () => { if (phase !== 'opened') throw Object.assign(new Error('not enabled'), { code: 'ENOENT' }); return { pid: 200, port: 4999 }; },
    run: async (file, args) => {
      calls.push({ file, args });
      if (file === '/bin/ps') return { stdout: phase === 'running' ? main(100) : phase === 'quitting' && exits++ === 0 ? main(100) : phase === 'opened' ? main(200) : '' };
      if (file === '/usr/bin/osascript') { phase = 'quitting'; return { stdout: '' }; }
      if (file === '/usr/bin/open') { assert.ok(exits >= 2); phase = 'opened'; return { stdout: '' }; }
      assert.fail('Unexpected command: ' + file);
    }, ...overrides,
  };
  return { controller: createSharedModeController(options), calls };
}
test('App direct mode restarts once with loopback debugging and its own runtime', async () => {
  const f = fixture();
  assert.equal((await f.controller.read()).status, 'disabled');
  assert.equal((await f.controller.connect()).status, 'enabled');
  const args = f.calls.find(call => call.file === '/usr/bin/open').args;
  for (const arg of ['CODEX_APP_SERVER_FORCE_CLI=1', 'CODEX_APP_SERVER_WS_URL=', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']) assert.ok(args.includes(arg), arg);
  assert.equal(f.calls.filter(call => call.file === '/usr/bin/open').length, 1);
});
test('an already verified App is reused without restarting', async () => {
  const f = fixture({ probe: async () => ({ pid: 100, port: 4999 }) });
  assert.equal((await f.controller.connect()).status, 'enabled');
  assert.ok(f.calls.every(call => call.file === '/bin/ps'));
});
test('a new desktop with an old debug port is restarted onto the verified backend only once', async () => {
  const service = { pid: 42, socketPath: '/private/tmp/test.sock' };
  const f = fixture({
    prepare: async () => service, probe: async () => ({ pid: 100, port: 4999 }),
    peer: async pids => pids.includes(200) ? { ...service, desktopPid: 200 } : undefined,
  });
  assert.equal((await f.controller.connect(undefined, true)).status, 'enabled');
  assert.equal((await f.controller.connect(undefined, true)).status, 'enabled');
  const launches = f.calls.filter(call => call.file === '/usr/bin/open');
  assert.equal(launches.length, 1);
  assert.ok(launches[0].args.includes('CODEX_APP_SERVER_WS_URL=ws+unix://localhost/private/tmp/test.sock:/rpc'));
  assert.ok(!launches[0].args.includes('--remote-debugging-port=0'));
});
test('shared setup failure leaves the running desktop open', async () => {
  const f = fixture({ prepare: async () => { throw new Error('socket unavailable'); } });
  await assert.rejects(f.controller.connect(undefined, true), /重启前检查失败.*socket unavailable/);
  assert.ok(f.calls.every(call => call.file === '/bin/ps'));
});
test('unsafe debugging endpoints fail preflight without closing the App', async () => {
  const f = fixture({ probe: async () => { throw new Error('调试端口不是 App 回环监听'); } });
  await assert.rejects(f.controller.connect(), /重启前检查失败.*回环监听/);
  assert.ok(f.calls.every(call => call.file === '/bin/ps'));
});
test('cancelled or timed-out quits never launch another App', async () => {
  for (const cancel of [true, false]) {
    const f = fixture({ run: async file => {
      if (file === '/bin/ps') return { stdout: main(100) };
      if (file === '/usr/bin/osascript') { if (cancel) throw new Error('cancelled'); return { stdout: '' }; }
      assert.fail('must not reopen before App exits');
    } });
    await assert.rejects(f.controller.connect(), /未重新启动/);
  }
});
test('restart waits for an orphaned App runtime to exit', async () => {
  let phase = 0, polls = 0;
  const f = fixture({ probe: async () => {
    if (phase < 2) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return { pid: 200, port: 4999 };
  }, run: async file => {
    if (file === '/bin/ps') return { stdout: phase === 0 ? main(100) + `\n101 100 ${application}/Contents/Resources/codex` : phase === 1 ? ++polls < 3 ? `101 1 ${application}/Contents/Resources/codex` : '' : main(200) };
    if (file === '/usr/bin/osascript') { phase = 1; return { stdout: '' }; }
    if (file === '/usr/bin/open') { assert.ok(polls >= 3); phase = 2; return { stdout: '' }; }
    assert.fail('unexpected command');
  } });
  await f.controller.connect();
});
test('failed post-launch verification is explicit and never launches twice', async () => {
  let opened = false;
  const f = fixture({ run: async (file, args) => {
    f.calls.push({ file, args });
    if (file === '/bin/ps') return { stdout: opened ? main(200) : '' };
    if (file === '/usr/bin/open') { opened = true; return { stdout: '' }; }
    assert.fail('unexpected command');
  }, probe: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } });
  await assert.rejects(f.controller.connect(), /直连未验证/);
  assert.equal(f.calls.filter(call => call.file === '/usr/bin/open').length, 1);
});
test('overlapping restarts are rejected and failures release the guard', async () => {
  let finish;
  const f = fixture({ locate: () => new Promise((_, reject) => { finish = reject; }) });
  const first = f.controller.connect();
  await assert.rejects(f.controller.connect(), /正在重启/);
  await new Promise(resolve => setImmediate(resolve)); finish(new Error('locate failed'));
  await assert.rejects(first, /locate failed/);
  assert.equal(f.controller.busy, false);
});
test('status reports missing App, missing debug port, and errors without writes', async () => {
  assert.equal((await fixture({ run: async () => ({ stdout: '' }) }).controller.read()).status, 'stopped');
  assert.equal((await fixture().controller.read()).status, 'disabled');
  await assert.rejects(fixture({ probe: async () => { throw new Error('bad owner'); } }).controller.read(), /bad owner/);
});
