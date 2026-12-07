import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appDebugCandidates, locateAppDebugFile, netstatListeners, windowsAppDebugOwner } from '../client/codex/app-discovery.ts';
import { appExecutable, codexCli, desktopServerPids, inspectSharedService, processTable } from '../client/codex/discovery.ts';
import { appLaunchEnv, createSharedModeController, locateWindowsApp, windowsAppPids } from '../client/codex/restart.ts';
import { samePath } from '../client/codex/control.ts';

const APP = 'C:\\Users\\me\\AppData\\Local\\Programs\\Codex\\Codex.exe';
const CLI = 'C:\\Users\\me\\AppData\\Local\\Programs\\Codex\\resources\\codex.exe';
const netstat = (rows) => ['', 'Active Connections', '', '  Proto  Local Address          Foreign Address        State           PID', ...rows].join('\r\n');

test('Windows executables: the App is Codex.exe / ChatGPT.exe, the bundled or npm CLI never is', () => {
  for (const app of [APP, 'C:\\Program Files\\ChatGPT\\ChatGPT.exe', 'D:\\Apps\\Codex\\Codex.EXE']) assert.equal(appExecutable(app), true, app);
  for (const other of [CLI, 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\Codex.exe', 'C:\\Tools\\codex.exe', 'Codex.exe', 'C:\\Windows\\notepad.exe']) assert.equal(appExecutable(other), false, other);
  assert.equal(codexCli(CLI), true);
  assert.equal(codexCli('C:\\Tools\\CODEX.EXE'), true);
  assert.equal(codexCli(APP), false);
  // macOS names keep their exact, case-sensitive form.
  assert.equal(codexCli('/Applications/Codex.app/Contents/MacOS/Codex'), false);
  assert.equal(appExecutable('/Applications/Codex.app/Contents/MacOS/Codex'), true);
});

test('Windows ownership walks through Electron utility processes to the top-level App', () => {
  const table = [
    `100 4 ${APP}`, `101 100 ${APP}`, `102 101 ${CLI}`, `103 102 ${CLI}`,
    `200 4 C:\\Program Files\\LinkDeck\\LinkDeck.exe`, `201 200 ${CLI}`,
  ].join('\r\n');
  assert.deepEqual(desktopServerPids(table), [102]);
  assert.deepEqual(desktopServerPids(table, [100]), [102]);
  assert.deepEqual(desktopServerPids(table, [999]), []);
  assert.deepEqual(windowsAppPids(table, APP), [100]);
});

test('the Windows process table comes from PowerShell CIM by absolute path, in UTF-8', async () => {
  const calls = [];
  const table = await processTable(async (file, args, timeout) => { calls.push({ file, args, timeout }); return { stdout: `100 4 ${APP}\r\n` }; }, 'win32');
  assert.match(calls[0].file, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.ok(calls[0].args.includes('-NoProfile'));
  assert.match(calls[0].args.at(-1), /UTF8.*Win32_Process/);
  assert.equal(table, `100 4 ${APP}\r\n`);
});

test('netstat listeners are recognised without the localized state column', () => {
  const output = netstat([
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       900',
    '  TCP    127.0.0.1:4999         0.0.0.0:0              侦听           100',
    '  TCP    127.0.0.1:4999         127.0.0.1:50123        ESTABLISHED     100',
    '  TCP    127.0.0.1:50123        127.0.0.1:4999         ESTABLISHED     300',
    '  TCP    [::1]:4999             [::]:0                 LISTENING       100',
    '  UDP    127.0.0.1:4999         *:*                                    700',
  ]);
  assert.deepEqual(netstatListeners(output, 4999), [{ local: '127.0.0.1:4999', pid: 100 }, { local: '[::1]:4999', pid: 100 }]);
  const table = `100 4 ${APP}\r\n300 4 C:\\Tools\\other.exe`;
  assert.equal(windowsAppDebugOwner(output, table, 4999), 100);
  // Ports ending in the same digits are other sockets.
  assert.deepEqual(netstatListeners(netstat(['  TCP    127.0.0.1:14999   0.0.0.0:0   LISTENING   300']), 4999), []);
});

test('Windows debug ownership refuses wildcard, shared or foreign listeners and reports a closed port', () => {
  const table = `100 4 ${APP}\r\n300 4 C:\\Tools\\other.exe\r\n400 4 Codex.exe`;
  const row = (local, pid) => `  TCP    ${local}   0.0.0.0:0   LISTENING   ${pid}`;
  for (const rows of [[row('0.0.0.0:4999', 100)], [row('127.0.0.1:4999', 100), row('[::1]:4999', 300)], [row('127.0.0.1:4999', 300)], [row('127.0.0.1:4999', 400)]]) {
    assert.throws(() => windowsAppDebugOwner(netstat(rows), table, 4999), /拒绝连接/);
  }
  assert.throws(() => windowsAppDebugOwner(netstat([]), table, 4999), error => error.code === 'APP_DEBUG_OFFLINE');
});

test('DevToolsActivePort candidates cover classic and Store installs, with an override', async () => {
  const env = { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  const list = async () => ['Microsoft.WindowsTerminal_8wekyb3d8bbwe', 'OpenAI.Codex_2p2nqsd0c76g0'];
  assert.deepEqual(await appDebugCandidates('win32', env, list), [
    'C:\\Users\\me\\AppData\\Roaming\\Codex\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Roaming\\ChatGPT\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\Codex\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\ChatGPT\\DevToolsActivePort',
  ]);
  assert.deepEqual(await appDebugCandidates('win32', { ...env, CODEX_APP_DATA_DIR: 'D:\\CodexData' }, list), ['D:\\CodexData\\DevToolsActivePort']);
  assert.equal((await appDebugCandidates('darwin', env, list)).length, 1);
});

test('the newest existing DevToolsActivePort wins and a missing one reads as not enabled', async () => {
  const env = { APPDATA: 'C:\\Roaming' };
  const times = { 'C:\\Roaming\\Codex\\DevToolsActivePort': 10, 'C:\\Roaming\\ChatGPT\\DevToolsActivePort': 20 };
  const stat = async file => { if (!(file in times)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return { mtimeMs: times[file] }; };
  assert.equal(await locateAppDebugFile('win32', env, stat), 'C:\\Roaming\\ChatGPT\\DevToolsActivePort');
  await assert.rejects(locateAppDebugFile('win32', { APPDATA: 'C:\\Elsewhere' }, stat), error => error.code === 'ENOENT');
  await assert.rejects(locateAppDebugFile('win32', env, async () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); }), /denied/);
});

test('the App launch environment drops Client secrets and Electron settings but keeps the user environment', () => {
  const env = appLaunchEnv({ Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me', ELECTRON_RUN_AS_NODE: '1', electron_no_attach_console: '1', NODE_OPTIONS: '--inspect',
    REMOTE_SSH_NODE: 'x', CLIENT_TOKEN: 'secret', Web_Token: 'secret', codex_cli_path: 'C:\\evil.exe' }, 'C:\\Users\\me\\.codex');
  assert.deepEqual(env, { Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me', CODEX_APP_SERVER_FORCE_CLI: '1', CODEX_APP_SERVER_WS_URL: '',
    CODEX_APP_SERVER_USE_LOCAL_DAEMON: '0', CODEX_CLI_PATH: '', CODEX_HOME: 'C:\\Users\\me\\.codex' });
});

test('the Windows App is found from CODEX_APP_PATH, the running App, or a per-user install', async () => {
  const files = new Set([APP]);
  const exists = async file => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
  const local = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  assert.equal(await locateWindowsApp('', local, exists), APP);
  const running = 'D:\\Apps\\Codex\\Codex.exe';
  assert.equal(await locateWindowsApp(`10 4 ${running}\r\n11 10 ${running}\r\n12 4 C:\\Program Files\\ChatGPT\\ChatGPT.exe`, local, exists), running);
  await assert.rejects(locateWindowsApp(`10 4 ${running}\r\n12 4 ${APP}`, local, exists), /多个/);
  files.add('E:\\Codex.exe');
  assert.equal(await locateWindowsApp(`10 4 ${running}`, { ...local, CODEX_APP_PATH: 'E:\\Codex.exe' }, exists), 'E:\\Codex.exe');
  await assert.rejects(locateWindowsApp('', { CODEX_APP_PATH: 'Codex.exe' }, exists), /绝对路径/);
  await assert.rejects(locateWindowsApp('', { CODEX_APP_PATH: 'E:\\missing\\Codex.exe' }, exists), /不存在/);
  await assert.rejects(locateWindowsApp('', {}, exists), /CODEX_APP_PATH/);
});

function windowsFixture({ application = APP, exitOnQuit = true } = {}) {
  const calls = [];
  let phase = 'running';
  const table = pid => `${pid} 4 ${application}\r\n${pid + 1} ${pid} ${application}\r\n${pid + 2} ${pid + 1} ${CLI}`;
  const controller = createSharedModeController({
    platform: 'win32', env: { Path: 'C:\\Windows', CLIENT_TOKEN: 'secret' }, locate: async () => application, pause: async () => {},
    probe: async () => { if (phase !== 'opened') throw Object.assign(new Error('missing'), { code: 'APP_DEBUG_OFFLINE' }); return { pid: 200, port: 4999 }; },
    run: async (file, args) => {
      calls.push({ file, args });
      if (/powershell\.exe$/.test(file)) return { stdout: phase === 'running' ? table(100) : phase === 'opened' ? table(200) : '' };
      if (/taskkill\.exe$/.test(file)) { if (exitOnQuit) phase = 'quit'; return { stdout: '' }; }
      assert.fail('Unexpected command: ' + file);
    },
    spawn: (file, args, options) => {
      calls.push({ file, args, options });
      const child = new EventEmitter(); child.unref = () => {};
      queueMicrotask(() => { phase = 'opened'; child.emit('spawn'); });
      return child;
    },
  });
  return { controller, calls };
}

test('Windows App direct mode asks the App to close, then starts it with loopback debugging', async () => {
  const f = windowsFixture();
  assert.equal((await f.controller.read()).status, 'disabled');
  const state = await f.controller.connect();
  assert.equal(state.status, 'enabled');
  assert.match(state.detail, /^Codex 已重启/);
  const kill = f.calls.find(call => /taskkill\.exe$/.test(call.file));
  assert.deepEqual(kill.args, ['/PID', '100']);
  const launch = f.calls.filter(call => call.options);
  assert.equal(launch.length, 1);
  assert.equal(launch[0].file, APP);
  assert.deepEqual(launch[0].args, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']);
  assert.equal(launch[0].options.detached, true);
  assert.equal(launch[0].options.stdio, 'ignore');
  assert.equal(launch[0].options.env.CLIENT_TOKEN, undefined);
  assert.equal(launch[0].options.env.CODEX_APP_SERVER_FORCE_CLI, '1');
});

test('a Windows App that stays in the tray is never started twice', async () => {
  const f = windowsFixture({ exitOnQuit: false });
  await assert.rejects(f.controller.connect(), /未重新启动.*托盘/);
  assert.equal(f.calls.filter(call => call.options).length, 0);
});

test('a Microsoft Store App is refused before it is closed, with manual steps', async () => {
  const f = windowsFixture({ application: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\Codex.exe' });
  assert.match((await f.controller.read()).detail, /Microsoft Store.*CODEX_APP_PATH/);
  await assert.rejects(f.controller.connect(), /未被关闭.*Microsoft Store.*CODEX_APP_PATH.*--remote-debugging-port=0/);
  assert.ok(f.calls.every(call => /powershell\.exe$/.test(call.file)));
});

test('Windows-only rules: path comparison ignores case and the Unix socket check is refused', async () => {
  assert.equal(samePath('C:\\Users\\Me\\proj', 'c:\\users\\me\\PROJ', 'win32'), true);
  assert.equal(samePath('/Users/Me/proj', '/Users/me/proj', 'darwin'), false);
  await assert.rejects(inspectSharedService('unix://', 'C:\\Users\\me\\.codex', { platform: 'win32', run: async () => assert.fail('no tools') }), /App 直连/);
  await assert.rejects(createSharedModeController({ platform: 'linux' }).read(), /macOS 与 Windows/);
});
