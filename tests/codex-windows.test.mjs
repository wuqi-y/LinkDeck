import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appDebugCandidates, locateAppDebugFile, netstatListeners, windowsAppDebugOwner } from '../client/codex/app-discovery.ts';
import { appExecutable, codexCli, desktopServerPids, inspectSharedService, processTable } from '../client/codex/discovery.ts';
import { appLaunchEnv, createSharedModeController, locateWindowsApp, windowsAppPids } from '../client/codex/restart.ts';
import { samePath } from '../client/codex/control.ts';
import { selectWindowsDesktopPeer } from '../client/codex/windows-stdio.ts';

test('sibling servers reuse one stable peer while independent desktops remain ambiguous', () => {
  const first = { desktopPid: 10, pid: 40, started: '20261212083000000000' };
  const second = { desktopPid: 10, pid: 30, started: '20261212083100000000' };
  assert.equal(selectWindowsDesktopPeer([]), undefined);
  for (const peers of [[first], [first, second], [second, first]]) assert.equal(selectWindowsDesktopPeer(peers), first);
  assert.throws(() => selectWindowsDesktopPeer([first, { ...second, desktopPid: 20 }]), /多个 Codex 桌面实例/);
});

const LOCAL = 'C:\\Users\\me\\AppData\\Local';
const APP = LOCAL + '\\Programs\\Codex\\Codex.exe';
const CLI = LOCAL + '\\Programs\\Codex\\resources\\codex.exe';
const STORE_APP = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe';
const STORE_PACKAGE = { executable: STORE_APP, family: 'OpenAI.Codex_2p2nqsd0c76g0', alias: 'chatgpt-desktop.exe' };
const STORE_ALIAS = LOCAL + '\\Microsoft\\WindowsApps\\' + STORE_PACKAGE.family + '\\' + STORE_PACKAGE.alias;
const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
const netstat = (rows) => ['', 'Active Connections', '', '  Proto  Local Address          Foreign Address        State           PID', ...rows].join('\r\n');

test('Windows executables: the App is Codex.exe / ChatGPT.exe, the bundled or npm CLI never is', () => {
  for (const app of [APP, STORE_APP.toLowerCase(), 'C:\\Program Files\\ChatGPT\\ChatGPT.exe', 'D:\\Apps\\Codex\\Codex.EXE']) assert.equal(appExecutable(app), true, app);
  for (const other of [CLI, LOCAL + '\\OpenAI\\Codex\\bin\\version\\Codex.exe', 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\Codex.exe', 'C:\\Tools\\codex.exe', 'Codex.exe', 'C:\\Windows\\notepad.exe']) assert.equal(appExecutable(other), false, other);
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

test('a Store App restart only targets the selected install, even when another App has the same executable name', () => {
  const table = '100 4 ' + STORE_APP + '\r\n101 100 ' + STORE_APP + '\r\n200 4 C:\\Program Files\\ChatGPT\\ChatGPT.exe';
  assert.deepEqual(windowsAppPids(table, STORE_APP), [100]);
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
    'C:\\Users\\me\\AppData\\Roaming\\Codex\\web\\Codex\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Roaming\\Codex\\web\\chatgpt-desktop\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\Codex\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\ChatGPT\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\Codex\\web\\Codex\\DevToolsActivePort',
    'C:\\Users\\me\\AppData\\Local\\Packages\\OpenAI.Codex_2p2nqsd0c76g0\\LocalCache\\Roaming\\Codex\\web\\chatgpt-desktop\\DevToolsActivePort',
  ]);
  assert.deepEqual(await appDebugCandidates('win32', { ...env, CODEX_APP_DATA_DIR: 'D:\\CodexData' }, list), ['D:\\CodexData\\DevToolsActivePort']);
  assert.equal((await appDebugCandidates('darwin', env, list)).length, 1);
});

test('the newest existing DevToolsActivePort wins and a missing one reads as not enabled', async () => {
  const env = { APPDATA: 'C:\\Roaming' };
  const chromiumFile = 'C:\\Roaming\\Codex\\web\\chatgpt-desktop\\DevToolsActivePort';
  const times = { 'C:\\Roaming\\Codex\\DevToolsActivePort': 10, [chromiumFile]: 20 };
  const stat = async file => { if (!(file in times)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return { mtimeMs: times[file] }; };
  assert.equal(await locateAppDebugFile('win32', env, stat), chromiumFile);
  await assert.rejects(locateAppDebugFile('win32', { APPDATA: 'C:\\Elsewhere' }, stat), error => error.code === 'ENOENT');
  await assert.rejects(locateAppDebugFile('win32', env, async () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); }), /denied/);
});

test('the App launch environment drops Client secrets and Electron settings but keeps the user environment', () => {
  const env = appLaunchEnv({ Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me', ELECTRON_RUN_AS_NODE: '1', electron_no_attach_console: '1', NODE_OPTIONS: '--inspect',
    REMOTE_SSH_NODE: 'x', CLIENT_TOKEN: 'secret', Web_Token: 'secret', codex_cli_path: 'C:\\evil.exe' }, 'C:\\Users\\me\\.codex');
  assert.deepEqual(env, { Path: 'C:\\Windows', USERPROFILE: 'C:\\Users\\me', CODEX_APP_SERVER_FORCE_CLI: '1', CODEX_APP_SERVER_WS_URL: '',
    CODEX_APP_SERVER_USE_LOCAL_DAEMON: '0', CODEX_CLI_PATH: '', CODEX_HOME: 'C:\\Users\\me\\.codex' });
});

test('Windows detects the running App or a classic install and ignores the old path override', async () => {
  const options = {
    env: { LOCALAPPDATA: LOCAL, CODEX_APP_PATH: 'E:\\other\\Codex.exe' },
    exists: async file => { if (file !== APP) throw missing(); },
    run: async () => assert.fail('should not query packages when an App was found'),
  };
  assert.equal(await locateWindowsApp('', options), APP);
  const running = 'D:\\Apps\\Codex\\Codex.exe';
  assert.equal(await locateWindowsApp(`10 4 ${running}\r\n11 10 ${running}\r\n12 4 C:\\Program Files\\ChatGPT\\ChatGPT.exe`, options), running);
  assert.equal(await locateWindowsApp(`12 4 C:\\Program Files\\ChatGPT\\ChatGPT.exe\r\n13 4 ${STORE_APP}`, options), STORE_APP);
  await assert.rejects(locateWindowsApp(`10 4 ${running}\r\n12 4 ${APP}`, options), /多个/);
});

test('Windows reads the current user’s registered Store installation even when the App is closed', async () => {
  const options = {
    env: {},
    run: async (file, args) => {
      assert.match(file, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
      assert.match(args.at(-1), /Get-AppxPackage .*[\s\S]*Get-AppxPackageManifest/);
      return { stdout: JSON.stringify([STORE_PACKAGE]) };
    },
  };
  const cli = LOCAL + '\\OpenAI\\Codex\\bin\\version\\codex.exe';
  assert.equal(await locateWindowsApp(`10 4 ${cli}`, options), STORE_APP);
  await assert.rejects(locateWindowsApp('', { env: {}, run: async () => ({ stdout: '[]' }) }), /未找到 Codex App/);
  await assert.rejects(locateWindowsApp('', { env: {}, run: async () => { throw new Error('AppX query failed'); } }), /AppX query failed/);
});

function windowsFixture({ application = APP, exitOnQuit = true, forceError = false, installedAlias = true, running = true, restartDuringClose = false, launchExitCode = 0, shared = false } = {}) {
  const calls = [];
  let phase = running ? 'running' : 'quit';
  const table = (pid, started) => [
    `${pid} 4 ${application}\t${started}`,
    `${pid + 1} ${pid} ${application}\t${started}`,
    `${pid + 2} ${pid + 1} ${CLI}\t${started}`,
    `900 4 ${CLI}\t${started}`,
  ].join('\r\n');
  const controller = createSharedModeController({
    platform: 'win32', env: { Path: 'C:\\Windows', LOCALAPPDATA: LOCAL, CLIENT_TOKEN: 'secret' },
    pause: async () => {},
    prefersShared: async () => shared,
    windowsPrepare: async () => LOCAL + '\\LinkDeck\\test-adapter.exe',
    windowsPeer: async () => shared && phase === 'opened' ? { pid: 202, desktopPid: 200 } : undefined,
    exists: async file => { if (!installedAlias || file !== STORE_ALIAS) throw missing(); },
    probe: async () => { if (phase !== 'opened') throw Object.assign(new Error('missing'), { code: 'APP_DEBUG_OFFLINE' }); return { pid: 200, port: 4999 }; },
    run: async (file, args) => {
      calls.push({ file, args });
      if (/powershell\.exe$/.test(file)) {
        const command = args.at(-1);
        if (command.includes('Get-AppxPackageManifest')) return { stdout: JSON.stringify([STORE_PACKAGE]) };
        const encoded = command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)?.[1];
        if (encoded) {
          const request = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
          calls.at(-1).stop = request;
          if (request.force && forceError) throw new Error('Access denied');
          if (request.force || exitOnQuit) phase = 'quit';
          else if (restartDuringClose) phase = 'replaced';
          return { stdout: '' };
        }
        if (phase === 'running') return { stdout: table(100, '20261207212000123456') };
        if (phase === 'replaced') return { stdout: table(100, '20261207212010123456') };
        return { stdout: phase === 'opened' ? table(200, '20261207212005123456') : '' };
      }
      assert.fail('Unexpected command: ' + file);
    },
    spawn: (file, args, options) => {
      const script = args.includes('-EncodedCommand') ? Buffer.from(args.at(-1), 'base64').toString('utf16le') : '';
      const encoded = script.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)?.[1];
      const request = encoded ? JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) : null;
      calls.push({ file, args, options, script, request });
      const child = new EventEmitter(); child.unref = () => {};
      queueMicrotask(() => { phase = 'opened'; child.emit('spawn'); });
      setImmediate(() => child.emit('exit', launchExitCode, null));
      return child;
    },
  });
  return { controller, calls };
}

test('Windows shared mode keeps the MSIX identity and waits for the desktop handshake', async () => {
  const f = windowsFixture({ application: STORE_APP, shared: true });
  assert.equal((await f.controller.read()).sharedBackend, true);
  assert.equal((await f.controller.connect()).sharedBackend, true);
  assert.equal((await f.controller.connect()).status, 'enabled');
  const launches = f.calls.filter(call => call.options);
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].request, { file: STORE_ALIAS, args: '' });
  assert.equal(launches[0].options.env.CODEX_CLI_PATH, LOCAL + '\\LinkDeck\\test-adapter.exe');
  assert.equal(launches[0].options.env.CLIENT_TOKEN, undefined);
});

test('Windows shared restart refuses a debug-only desktop after launch', async () => {
  const f = windowsFixture();
  await assert.rejects(f.controller.connect(undefined, true), /桌面尚未连接指定的共享后台/);
});

test('Windows App direct mode asks the App to close, then starts it with loopback debugging', async () => {
  const f = windowsFixture();
  assert.equal((await f.controller.read()).status, 'disabled');
  const state = await f.controller.connect();
  assert.equal(state.status, 'enabled');
  assert.match(state.detail, /^Codex 已重启/);
  assert.deepEqual(f.calls.flatMap(call => call.stop ? [call.stop] : []), [
    { force: false, targets: [{ pid: 100, command: APP, started: '20261207212000123456' }] },
  ]);
  const launch = f.calls.filter(call => call.options);
  assert.equal(launch.length, 1);
  assert.match(launch[0].file, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.deepEqual(launch[0].request, { file: APP, args: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0' });
  assert.match(launch[0].script, /UseShellExecute = \$false/);
  assert.equal(launch[0].options.windowsHide, true);
  assert.equal(launch[0].options.env.CLIENT_TOKEN, undefined);
  assert.equal(launch[0].options.env.CODEX_APP_SERVER_FORCE_CLI, '1');
});

test('Windows does not report App direct mode ready when its one-shot launcher fails', async () => {
  const f = windowsFixture({ running: false, launchExitCode: 1 });
  await assert.rejects(f.controller.connect(), /重新启动失败.*1/);
  assert.equal(f.calls.filter(call => call.options).length, 1);
  assert.equal(f.controller.busy, false);
});

test('Windows terminates the original tray App and its own runtime before restarting once', async () => {
  const f = windowsFixture({ application: STORE_APP, exitOnQuit: false });
  const progress = [];
  const state = await f.controller.connect(detail => progress.push(detail));
  assert.equal(state.status, 'enabled');
  assert.match(progress[1], /正在关闭 Codex/);
  assert.match(progress[2], /正在强制退出 Codex/);
  assert.match(progress[3], /正在启动 Codex/);
  assert.match(progress[4], /正在验证 Codex 的本机调试入口/);
  const forced = f.calls.findIndex(call => call.stop?.force);
  assert.deepEqual(f.calls[forced].stop.targets.map(target => target.pid), [100, 101, 102]);
  assert.ok(f.calls.findIndex(call => call.options) > forced);
  assert.equal(f.calls.filter(call => call.options).length, 1);
});

test('Windows leaves a replacement process alone and does not launch over it', async () => {
  const f = windowsFixture({ exitOnQuit: false, restartDuringClose: true });
  await assert.rejects(f.controller.connect(), /未重新启动.*退出超时/);
  assert.equal(f.calls.some(call => call.options || call.stop?.force), false);
  assert.equal(f.controller.busy, false);
});

test('Windows exposes a force-exit failure and never starts another App', async () => {
  const f = windowsFixture({ exitOnQuit: false, forceError: true });
  await assert.rejects(f.controller.connect(), /未重新启动.*Windows 无法结束 Codex 进程/);
  assert.equal(f.calls.some(call => call.options), false);
});

test('a Microsoft Store App starts or restarts through its alias with loopback debugging', async () => {
  for (const running of [false, true]) {
    const f = windowsFixture({ application: STORE_APP, running });
    assert.equal((await f.controller.read()).status, running ? 'disabled' : 'stopped');
    const state = await f.controller.connect();
    assert.equal(state.status, 'enabled');
    assert.match(state.detail, running ? /^Codex 已重启/ : /^Codex 已启动/);
    assert.equal(f.calls.filter(call => call.stop).length, running ? 1 : 0);
    const launch = f.calls.find(call => call.options);
    assert.deepEqual(launch.request, { file: STORE_ALIAS, args: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0' });
  }
});

test('a Microsoft Store App stays open if its package-scoped alias is missing', async () => {
  const f = windowsFixture({ application: STORE_APP, installedAlias: false });
  await assert.rejects(f.controller.connect(), /未被关闭.*Microsoft Store.*应用执行别名/);
  assert.equal(f.calls.some(call => call.stop || call.options), false);
});

test('Windows-only rules: path comparison ignores case and the Unix socket check is refused', async () => {
  assert.equal(samePath('C:\\Users\\Me\\proj', 'c:\\users\\me\\PROJ', 'win32'), true);
  assert.equal(samePath('/Users/Me/proj', '/Users/me/proj', 'darwin'), false);
  await assert.rejects(inspectSharedService('unix://', 'C:\\Users\\me\\.codex', { platform: 'win32', run: async () => assert.fail('no tools') }), /App 直连/);
  await assert.rejects(createSharedModeController({ platform: 'linux' }).read(), /macOS 与 Windows/);
});
