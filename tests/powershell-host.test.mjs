import test from 'node:test';
import assert from 'node:assert/strict';
import { PowerShellHost, findPowerShell, powershellArgs, shellEnv } from '../client/terminal/powershell.ts';
import { validateScreen, validateScrollbackPage, validateSessions } from '../shared/protocol.ts';

function fakePty() {
  const spawned = [];
  const spawnPty = (file, args, options) => {
    const data = new Set(), exit = new Set();
    const pty = {
      file, args, options, written: [], killed: false,
      onData(fn) { data.add(fn); return { dispose: () => data.delete(fn) }; },
      onExit(fn) { exit.add(fn); return { dispose: () => exit.delete(fn) }; },
      write(text) { pty.written.push(text); },
      kill() { pty.killed = true; },
      output(text) { for (const fn of data) fn(text); },
      exit(exitCode) { for (const fn of exit) fn({ exitCode }); },
    };
    spawned.push(pty);
    return pty;
  };
  return { spawned, spawnPty };
}

function setup() {
  const { spawned, spawnPty } = fakePty();
  const messages = [];
  const host = new PowerShellHost({ spawnPty, shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', home: 'C:\\Users\\me', env: { Path: 'C:\\Windows' } });
  host.listen(message => messages.push(message));
  return { host, spawned, messages };
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const screens = messages => messages.filter(m => m.type === 'screen');

test('finds pwsh before Windows PowerShell', () => {
  const env = { PATH: 'C:\\Tools;C:\\Program Files\\PowerShell\\7', SystemRoot: 'C:\\Windows' };
  assert.equal(findPowerShell(env, file => file === 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  assert.equal(findPowerShell(env, () => false), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('shell environment drops Client secrets and Electron switches', () => {
  assert.deepEqual(shellEnv({ Path: 'x', CLIENT_TOKEN: 's', WEB_TOKEN: 's', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', REMOTE_SSH_NODE: 'n', USERPROFILE: 'u' }), { Path: 'x', USERPROFILE: 'u' });
  const args = powershellArgs();
  assert.deepEqual(args.slice(0, 3), ['-NoLogo', '-NoExit', '-EncodedCommand']);
  assert.match(Buffer.from(args[3], 'base64').toString('utf16le'), /\]9;9;/);
});

test('announces status and a valid catalog, then streams validated screens', async () => {
  const { host, spawned, messages } = setup();
  host.announce();
  assert.deepEqual(messages.shift(), { type: 'status', status: 'ready', detail: 'PowerShell 7 已就绪', terminal: 'powershell' });
  assert.deepEqual(messages.shift(), { type: 'sessions', sessions: [] });
  const id = host.create();
  const [pty] = spawned;
  assert.equal(pty.options.cwd, 'C:\\Users\\me');
  assert.equal(pty.options.cols, 120);
  const catalog = messages.pop();
  assert.equal(catalog.type, 'sessions');
  assert.equal(validateSessions(catalog.sessions)[0].id, id);

  host.watch([id]);
  pty.output('\x1b]0;Admin\x07\x1b]9;9;C:\\Work\\app\x07PS C:\\Work\\app> \x1b[1;31mred\x1b[0m \x1b[42m  \x1b[0m');
  await wait(150);
  const frame = screens(messages).at(-1);
  validateScreen(frame);
  assert.equal(frame.lines[0], 'PS C:\\Work\\app> red   ');
  assert.deepEqual(frame.styles, [[0, 16, 19, '#ed777d', '', 1], [0, 20, 22, '', '#92cb97', 0]]);
  assert.deepEqual(frame.history, { first: 0, top: 0, lines: [] });
  assert.equal(host.catalog()[0].cwd, 'C:\\Work\\app');
  assert.equal(host.catalog()[0].title, 'Admin');
  assert.equal(host.catalog()[0].tabTitle, 'PowerShell 1');
  // Terminal queries are answered back to the shell.
  pty.output('\x1b[6n');
  await wait(20);
  assert.ok(pty.written.includes('\x1b[1;23R'), JSON.stringify(pty.written));
  host.dispose();
});

test('history rows keep absolute numbers, deltas carry only new rows, scrollback pages validate', async () => {
  const { host, spawned, messages } = setup();
  const id = host.create();
  const [pty] = spawned;
  host.watch([id]);
  pty.output(Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\r\n'));
  await wait(150);
  let frame = screens(messages).at(-1);
  validateScreen(frame);
  assert.deepEqual(frame.history, { first: 0, top: 30, lines: Array.from({ length: 30 }, (_, i) => `line ${i}`) });
  assert.equal(frame.lines.at(-1), 'line 59');
  messages.length = 0;
  pty.output('\r\nline 60\r\nline 61');
  await wait(150);
  frame = screens(messages).at(-1);
  assert.deepEqual(frame.history, { first: 0, top: 32, lines: ['line 30', 'line 31'] });

  // A second viewer gets the full cached frame on watch.
  messages.length = 0;
  host.watch([id]);
  assert.equal(screens(messages)[0].history.lines.length, 32);

  messages.length = 0;
  host.handle({ type: 'scrollback', requestId: 'r1', sessionId: id, before: 10 });
  const result = messages.pop();
  assert.equal(result.type, 'scrollback-result');
  assert.equal(result.error, null);
  assert.deepEqual(validateScrollbackPage(result.value), { first: 0, top: 10, floor: 0, cols: 120, lines: Array.from({ length: 10 }, (_, i) => `line ${i}`) });

  // Clear-Host removes the scrollback; numbering continues instead of reusing rows.
  messages.length = 0;
  pty.output('\x1b[H\x1b[2J\x1b[3Jfresh');
  await wait(150);
  frame = screens(messages).at(-1);
  validateScreen(frame);
  assert.equal(frame.lines[0], 'fresh');
  assert.ok(frame.history.top >= 32);
  host.dispose();
});

test('input, wheel scroll, create and close through Server commands', async () => {
  const { host, spawned, messages } = setup();
  host.handle({ type: 'terminal-create', requestId: 'c1' });
  const created = messages.find(m => m.type === 'terminal-create-result');
  assert.equal(created.error, null);
  const id = created.value.sessionId;
  const [pty] = spawned;
  host.handle({ type: 'input', requestId: 'i1', sessionId: id, text: 'dir\r' });
  assert.deepEqual(pty.written, ['dir\r']);
  assert.deepEqual(messages.pop(), { type: 'input-result', requestId: 'i1', error: null });

  host.handle({ type: 'scroll', requestId: 's1', sessionId: id, lines: -2 });
  assert.equal(messages.pop().error, '当前程序没有开启鼠标滚动');
  pty.output('\x1b[?1049h\x1b[?1000h');
  await wait(20);
  host.handle({ type: 'scroll', requestId: 's2', sessionId: id, lines: 2, x: 3, y: 4 });
  assert.equal(messages.pop().error, null);
  assert.equal(pty.written.at(-1), '\x1b[<65;3;4M\x1b[<65;3;4M');

  host.watch([id]);
  await wait(150);
  const frame = screens(messages).at(-1);
  assert.equal(frame.alternate, true);
  assert.equal(frame.mouse, true);

  messages.length = 0;
  host.handle({ type: 'terminal-close', requestId: 'x1', sessionId: id });
  assert.equal(pty.killed, true);
  assert.deepEqual(messages.find(m => m.type === 'session-error'), { type: 'session-error', sessionId: id, error: '会话已关闭' });
  assert.deepEqual(messages.find(m => m.type === 'sessions'), { type: 'sessions', sessions: [] });
  assert.deepEqual(messages.at(-1), { type: 'terminal-close-result', requestId: 'x1', error: null });
  host.handle({ type: 'input', requestId: 'i2', sessionId: id, text: 'x' });
  assert.equal(messages.pop().error, '此 PowerShell 会话已关闭');
  host.dispose();
});

test('a shell that exits leaves the catalog', () => {
  const { host, spawned, messages } = setup();
  const id = host.create();
  host.watch([id]);
  messages.length = 0;
  spawned[0].exit(0);
  assert.deepEqual(messages[0], { type: 'session-error', sessionId: id, error: 'PowerShell 已退出（代码 0）' });
  assert.deepEqual(host.catalog(), []);
  host.dispose();
});

test('limits the number of shells', () => {
  const { host } = setup();
  for (let i = 0; i < 16; i++) host.create();
  assert.throws(() => host.create(), /最多同时打开 16 个/);
  host.dispose();
});
