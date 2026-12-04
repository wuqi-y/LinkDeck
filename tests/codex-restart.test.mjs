import test from 'node:test';
import assert from 'node:assert/strict';
import * as restart from '../client/codex/restart.ts';

const application = '/Applications/ChatGPT.app';
const main = pid => `${pid} 1 ${application}/Contents/MacOS/ChatGPT`;
const service = { pid: 900, socketPath: '/private/tmp/shared.sock' };
const connectedSockets = `p900\nf33\ntunix\nd0xabc\nn/private/tmp/shared.sock\np200\nf14\ntunix\nd0xdef\nn->0xabc\n`;
function fixture(overrides = {}) {
  const calls = [];
  let phase = 'running', exits = 0;
  const options = {
    platform: 'darwin', locate: async () => application, probe: async () => service, pause: async () => {},
    run: async (file, args) => {
      calls.push({ file, args });
      if (file === '/bin/ps') return { stdout: phase === 'running' ? main(100) : phase === 'quitting' && exits++ === 0 ? main(100) : phase === 'opened' ? main(200) : '' };
      if (file === '/usr/bin/osascript') { phase = 'quitting'; return { stdout: '' }; }
      if (file === '/usr/bin/open') { assert.ok(exits >= 2, 'must observe complete exit before relaunch'); phase = 'opened'; return { stdout: '' }; }
      if (file === '/usr/sbin/lsof') return { stdout: connectedSockets };
      throw new Error('Unexpected command: ' + file);
    }, ...overrides,
  };
  assert.equal(typeof restart.createSharedModeController, 'function');
  const controller = restart.createSharedModeController(options);
  return { enable: () => controller.set(true), disable: () => controller.set(false), controller, calls };
}

test('enabling shared mode actually quits and waits before launching with per-process settings', async () => {
  const f = fixture(); const result = await f.enable();
  assert.equal(result.status, 'enabled'); assert.match(result.detail, /已重启.*已验证/);
  const quit = f.calls.find(call => call.file.endsWith('/osascript'));
  assert.equal(quit.args.at(-1), application);
  const launch = f.calls.find(call => call.file.endsWith('/open'));
  assert.deepEqual(launch.args.slice(0, 2), ['-a', application]);
  assert.ok(launch.args.includes('CODEX_APP_SERVER_FORCE_CLI=0'));
  assert.ok(launch.args.includes('CODEX_CLI_PATH='));
  assert.equal(f.calls.filter(call => call.file.endsWith('/open')).length, 1);
});

test('desktop launch selects the explicit Unix WebSocket even when App Tools add config overrides', async () => {
  const f = fixture(); await f.enable();
  const args = f.calls.find(call => call.file.endsWith('/open')).args;
  const env = Object.fromEntries(args.flatMap((arg, i) => arg === '--env' ? [[args[i + 1].split('=')[0], args[i + 1].slice(args[i + 1].indexOf('=') + 1)]] : []));
  // The installed desktop always adds this override. Its legacy daemon branch
  // requires zero overrides, whereas its explicit URL branch is selected first.
  const overrides = ['plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled=true'];
  const selected = env.CODEX_APP_SERVER_WS_URL || (env.CODEX_APP_SERVER_USE_LOCAL_DAEMON === '1' && !overrides.length ? 'daemon' : 'stdio');
  assert.equal(selected, 'ws+unix://localhost/private/tmp/shared.sock:/rpc');
  assert.equal(new URL(selected).hostname, 'localhost', 'the App must not route a Unix connection through its SOCKS proxy');
});

test('verification accepts the desktop app-server helper as the Unix socket owner', async () => {
  let opened = false;
  const helper = `${application}/Contents/Frameworks/Codex Framework.framework/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)`;
  const f = fixture({ run: async (file, args) => {
    if (file === '/bin/ps') return { stdout: opened ? main(200) + `\n201 200 ${helper}\n777 1 ${helper}` : '' };
    if (file === '/usr/bin/open') { opened = true; return { stdout: '' }; }
    if (file === '/usr/sbin/lsof') {
      const selected = args[args.indexOf('-p') + 1].split(',');
      assert.ok(selected.includes('201'), 'include the App-owned transport helper');
      assert.ok(!selected.includes('777'), 'exclude unrelated processes with the same executable');
      return { stdout: connectedSockets.replace('p200', 'p201') };
    }
    assert.fail('unexpected command');
  } });
  assert.match((await f.enable()).detail, /已验证/);
});

test('an unrepresentable Unix socket URL fails preflight without closing the desktop', async () => {
  for (const socketPath of ['/tmp/shared:other.sock', '/tmp/shared#other.sock', '/tmp/shared?other.sock', '/tmp/has space.sock']) {
    const f = fixture({ probe: async () => ({ ...service, socketPath }) });
    await assert.rejects(f.enable(), /重启前检查失败.*socket.*地址/);
    assert.ok(f.calls.every(call => call.file === '/bin/ps'));
  }
});

test('preflight failure never closes ChatGPT', async () => {
  const f = fixture({ probe: async () => { throw new Error('未找到共享服务'); } });
  await assert.rejects(f.enable(), /重启前检查失败.*未找到共享服务/);
  assert.ok(f.calls.every(call => call.file === '/bin/ps'));
});

test('refusing or timing out while quitting never launches a duplicate app instance', async () => {
  for (const refused of [true, false]) {
    const f = fixture({ run: async file => {
      if (file === '/bin/ps') return { stdout: main(100) };
      if (file === '/usr/bin/osascript') { if (refused) throw new Error('用户取消退出'); return { stdout: '' }; }
      assert.fail('must not launch before exit');
    } });
    await assert.rejects(f.enable(), refused ? /未重新启动.*用户取消退出/ : /未重新启动.*退出超时/);
  }
});

test('a restarted app without a real socket connection cannot claim shared-mode success', async () => {
  for (const sockets of ['', connectedSockets.replace('p200', 'p777'), connectedSockets.replace('/private/tmp/shared.sock', '/private/tmp/other.sock')]) {
    let opened = false;
    const f = fixture({ run: async file => {
      if (file === '/bin/ps') return { stdout: opened ? main(200) : '' };
      if (file === '/usr/bin/open') { opened = true; return { stdout: '' }; }
      if (file === '/usr/sbin/lsof') return { stdout: sockets };
      assert.fail('unexpected command');
    } });
    await assert.rejects(f.enable(), /共享模式未验证.*未发现.*共享连接/);
  }
});

test('an independent desktop runtime after restart is an explicit incompatibility', async () => {
  let opened = false;
  const f = fixture({ run: async file => {
    if (file === '/bin/ps') return { stdout: opened ? main(200) + '\n201 200 /Applications/ChatGPT.app/Contents/Resources/codex' : '' };
    if (file === '/usr/bin/open') { opened = true; return { stdout: '' }; }
    assert.fail('independent runtime should be rejected before checking sockets');
  } });
  await assert.rejects(f.enable(), /共享模式未验证.*独立进程/);
});

test('main-process restart guard rejects overlapping invocations and resets after failure', async () => {
  let finish;
  const f = fixture({ probe: () => new Promise((_, reject) => { finish = reject; }) });
  const first = f.enable();
  await assert.rejects(f.enable(), /正在重启/);
  await new Promise(resolve => setImmediate(resolve)); finish(new Error('preflight failed'));
  await assert.rejects(first, /preflight failed/);
  const again = f.enable(); await new Promise(resolve => setImmediate(resolve)); finish(new Error('again'));
  await assert.rejects(again, /again/);
});

test('restart also waits for the previous desktop runtime to exit after its parent disappears', async () => {
  let stage = 0, orphanChecks = 0;
  const f = fixture({ run: async file => {
    if (file === '/bin/ps') {
      if (stage === 0) return { stdout: main(100) + '\n101 100 /Applications/ChatGPT.app/Contents/Resources/codex' };
      if (stage === 1) return { stdout: ++orphanChecks < 3 ? '101 1 /Applications/ChatGPT.app/Contents/Resources/codex' : '' };
      return { stdout: main(200) };
    }
    if (file === '/usr/bin/osascript') { stage = 1; return { stdout: '' }; }
    if (file === '/usr/bin/open') { assert.ok(orphanChecks >= 3, 'old runtime must exit before relaunch'); stage = 2; return { stdout: '' }; }
    if (file === '/usr/sbin/lsof') return { stdout: connectedSockets };
    assert.fail('unexpected command');
  } });
  await f.enable();
});

test('a service changed during restart cannot validate the original shared connection', async () => {
  let probes = 0;
  const f = fixture({ probe: async () => ++probes === 1 ? service : { ...service, pid: 901 } });
  await assert.rejects(f.enable(), /共享模式未验证.*共享服务发生变化/);
});

test('launch errors remain explicit and never trigger a blind relaunch retry', async () => {
  let launches = 0;
  const f = fixture({ run: async file => {
    if (file === '/bin/ps') return { stdout: '' };
    if (file === '/usr/bin/open') { launches++; throw new Error('LaunchServices failed'); }
    assert.fail('unexpected command');
  } });
  await assert.rejects(f.enable(), /重新启动失败.*手动打开.*LaunchServices failed/);
  assert.equal(launches, 1);
});


test('reading shared mode checks the actual App connection without launching or quitting', async () => {
  const f = fixture({ run: async file => {
    if (file === '/bin/ps') return { stdout: main(200) };
    if (file === '/usr/sbin/lsof') return { stdout: connectedSockets };
    assert.fail('status reads must be read-only');
  } });
  assert.equal((await f.controller.read()).status, 'enabled');
});

test('reading shared mode distinguishes independent, stopped and unverified apps', async () => {
  for (const [table, status] of [[main(200) + '\n201 200 /Applications/ChatGPT.app/Contents/Resources/codex', 'disabled'], ['', 'stopped'], [main(200), 'unknown']]) {
    const f = fixture({ run: async file => {
      if (file === '/bin/ps') return { stdout: table };
      if (file === '/usr/sbin/lsof') return { stdout: '' };
      assert.fail('status reads must be read-only');
    } });
    assert.equal((await f.controller.read()).status, status);
  }
});

test('a failed status probe cannot report disabled or enabled', async () => {
  const f = fixture({ probe: async () => { throw new Error('daemon unreachable'); } });
  await assert.rejects(f.controller.read(), /daemon unreachable/);
  assert.ok(f.calls.every(call => call.file === '/bin/ps'));
});

test('disabling shared mode clears sharing flags and verifies the independent runtime even without a daemon', async () => {
  let phase = 'running', checks = 0, launches = 0;
  const f = fixture({ probe: async () => { assert.fail('disabling must not require the daemon'); }, run: async (file, args) => {
    if (file === '/bin/ps') return { stdout: phase === 'running' ? main(100) : phase === 'opened' ? main(200) + (++checks > 1 ? '\n201 200 /Applications/ChatGPT.app/Contents/Resources/codex' : '') : '' };
    if (file === '/usr/bin/osascript') { phase = 'quitting'; return { stdout: '' }; }
    if (file === '/usr/bin/open') {
      assert.equal(phase, 'quitting'); launches++; phase = 'opened';
      assert.ok(args.includes('CODEX_APP_SERVER_WS_URL='));
      assert.ok(args.includes('CODEX_APP_SERVER_USE_LOCAL_DAEMON=0'));
      assert.ok(args.includes('CODEX_APP_SERVER_FORCE_CLI=0'));
      return { stdout: '' };
    }
    assert.fail('must not stop the daemon or manipulate other processes');
  } });
  const result = await f.disable();
  assert.equal(result.status, 'disabled'); assert.match(result.detail, /已关闭/);
  assert.ok(checks >= 3, 'require two observations of the independent runtime');
  assert.equal(launches, 1);
});

test('closing the switch cannot report success merely because the shared socket is absent', async () => {
  let opened = false;
  const f = fixture({ run: async file => {
    if (file === '/bin/ps') return { stdout: opened ? main(200) : '' };
    if (file === '/usr/bin/open') { opened = true; return { stdout: '' }; }
    assert.fail('unexpected command');
  } });
  await assert.rejects(f.disable(), /未验证.*独立进程/);
});

test('shared-mode mutations validate the IPC boolean before accessing the system', async () => {
  const f = fixture({ run: async () => assert.fail('invalid input must not access the system') });
  for (const value of [undefined, null, 'false', 0, {}]) await assert.rejects(f.controller.set(value), /布尔/);
});
