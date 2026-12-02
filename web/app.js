import { terminalKey, normalizeInput } from './keyboard.mjs';

const $ = id => document.getElementById(id);
const inputButtons = [...document.querySelectorAll('#special-keys button'), $('send-text'), $('execute')];
let socket = null, retryTimer = null, attempt = 0, loggedIn = false;
let devices = [], selected = null, attached = false, owned = false, busy = false, attaching = false;
let pendingScreen = null, drawing = false, lastCatalog = '';
let followOutput = true;
const pendingInputs = new Map();
try { selected = JSON.parse(sessionStorage.getItem('remote-selection') || 'null'); }
catch (error) { console.warn('无法读取上次选择的会话：', error.message); }

function notice(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
function connectionStatus(text, online = false) {
  $('connection-status').textContent = text;
  $('connection-status').classList.toggle('online', online);
}
function persistSelection() {
  try { sessionStorage.setItem('remote-selection', JSON.stringify(selected)); }
  catch (error) { notice(`无法保存会话选择：${error.message}`); }
}
function updateControls() {
  const online = socket?.readyState === WebSocket.OPEN;
  const allowed = Boolean(online && attached && owned);
  inputButtons.forEach(button => { button.disabled = !allowed; });
  $('composer').disabled = !allowed;
  $('control').disabled = !online || !attached || busy;
  $('control').textContent = owned ? '释放输入' : busy ? '其他页面控制中' : '接管输入';
  $('control').classList.toggle('owned', owned);
  $('control-state').textContent = !attached ? '尚未连接会话' : owned ? '可输入 · 电脑键盘仍可同时操作' : busy ? '只读 · 其他页面正在输入' : '只读 · 点击接管输入开始操作';
  $('composer').placeholder = allowed ? '输入文字或命令…' : '先接管输入，再输入文字或命令…';
}
function send(message) {
  if (socket?.readyState !== WebSocket.OPEN) { notice('连接已断开，请等待重连'); return false; }
  if (socket.bufferedAmount > 64 * 1024) { notice('连接繁忙，消息未发送'); return false; }
  socket.send(JSON.stringify(message));
  return true;
}
function clearAttachment() {
  attached = false;
  attaching = false;
  owned = false;
  busy = false;
  pendingScreen = null;
  updateControls();
}
function selectSession(device, session) {
  selected = { deviceId: device.id, sessionId: session.id };
  persistSelection();
  clearAttachment();
  notice('');
  $('screen').textContent = '';
  $('screen').hidden = true;
  $('empty-screen').hidden = false;
  $('composer').value = '';
  followOutput = true;
  $('session-title').textContent = session.title;
  $('session-location').textContent = `${device.name} / 窗口 ${session.window} / 标签 ${session.tab}`;
  if (window.matchMedia('(max-width: 600px)').matches) $('session-drawer').open = false;
  renderCatalog(true);
  tryAttach();
}
function tryAttach() {
  if (!selected || attached || attaching || socket?.readyState !== WebSocket.OPEN) return;
  const device = devices.find(item => item.id === selected.deviceId && item.status === 'ready');
  const session = device?.sessions.find(item => item.id === selected.sessionId);
  if (!session) return;
  $('session-title').textContent = session.title;
  $('session-location').textContent = `${device.name} / 窗口 ${session.window} / 标签 ${session.tab}`;
  attaching = send({ type: 'attach', ...selected });
}
function renderCatalog(force = false) {
  const signature = JSON.stringify([devices, selected]);
  if (!force && signature === lastCatalog) return;
  lastCatalog = signature;
  const list = $('device-list');
  list.replaceChildren();
  $('device-count').textContent = `${devices.length} 台`;
  if (!devices.length) {
    const empty = document.createElement('p');
    empty.className = 'device-note';
    empty.textContent = '还没有在线设备。请在 Mac 上打开 Client，连接到当前 Server。';
    list.append(empty);
  }
  for (const device of devices) {
    const group = document.createElement('section'), heading = document.createElement('div');
    group.className = 'device';
    heading.className = `device-heading ${device.status !== 'ready' ? 'unavailable' : ''}`;
    heading.textContent = device.name;
    group.append(heading);
    if (!device.sessions.length || device.status !== 'ready') {
      const detail = document.createElement('p');
      detail.className = 'device-note';
      detail.textContent = device.status === 'ready' ? '暂无会话，请在 iTerm2 中打开终端。' : device.detail || '正在连接 iTerm2…';
      group.append(detail);
    }
    for (const session of device.sessions) {
      const button = document.createElement('button'), title = document.createElement('strong'), location = document.createElement('small');
      button.className = 'session-item';
      const active = selected?.deviceId === device.id && selected?.sessionId === session.id;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = device.status !== 'ready';
      title.textContent = session.title;
      location.textContent = `窗口 ${session.window} · 标签 ${session.tab}`;
      button.append(title, location);
      button.addEventListener('click', () => selectSession(device, session));
      group.append(button);
    }
    list.append(group);
  }
}
function drawScreen(screen) {
  if (!attached || selected?.deviceId !== screen.deviceId || selected?.sessionId !== screen.sessionId) return;
  pendingScreen = screen;
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const frame = pendingScreen;
    pendingScreen = null;
    if (!frame || !attached) return;
    // Render terminal contents as text only: shell output cannot inject HTML or scripts.
    $('screen').textContent = frame.lines.join('\n');
    $('screen').hidden = false;
    $('empty-screen').hidden = true;
    if (followOutput) $('terminal').scrollTop = $('terminal').scrollHeight;
    $('screen-meta').textContent = `${frame.cols} × ${frame.rows} · 光标 ${frame.cursor.y + 1}:${frame.cursor.x + 1} · 文字镜像`;
  });
}
function handleMessage(message) {
  switch (message.type) {
    case 'catalog':
      devices = message.devices;
      renderCatalog();
      tryAttach();
      break;
    case 'attached':
      if (message.deviceId !== selected?.deviceId || message.sessionId !== selected?.sessionId) return;
      attached = true;
      attaching = false;
      notice('');
      updateControls();
      break;
    case 'control':
      owned = message.owned;
      busy = message.busy;
      updateControls();
      break;
    case 'screen': drawScreen(message); break;
    case 'detached':
      clearAttachment();
      notice(`${message.reason}。屏幕内容可能已过期。`);
      break;
    case 'input-result':
      if (!pendingInputs.has(message.requestId)) return;
      clearTimeout(pendingInputs.get(message.requestId));
      pendingInputs.delete(message.requestId);
      if (message.error) { notice(message.error); $('input-status').textContent = '输入未确认，请查看终端'; }
      else $('input-status').textContent = pendingInputs.size ? `等待确认 · ${pendingInputs.size}` : '输入已交给 iTerm2';
      break;
    case 'error':
      attaching = false;
      notice(message.error);
      break;
    default: throw new Error('未知的 Server 消息');
  }
}
function connect() {
  if (!loggedIn) return;
  clearTimeout(retryTimer);
  connectionStatus(attempt ? '正在重新连接' : '连接中');
  const url = new URL('/connect/web', window.location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(url);
  socket = current;
  current.addEventListener('open', () => {
    if (socket !== current) return;
    attempt = 0;
    connectionStatus('已连接', true);
    clearAttachment();
  });
  current.addEventListener('message', event => {
    if (socket !== current) return;
    try { handleMessage(JSON.parse(event.data)); }
    catch (error) { notice(`接收数据失败：${error.message}`); current.close(1002, '协议错误'); }
  });
  current.addEventListener('close', async event => {
    if (socket !== current) return;
    clearAttachment();
    connectionStatus('连接已断开');
    if (pendingInputs.size) {
      notice('连接断开，部分输入结果未知。重连后请查看终端；系统不会重复发送。');
      clearPendingInputs();
    } else notice('连接已断开，屏幕可能已过期。正在等待重连。');
    if (!loggedIn) return;
    if (event.code === 4001) { showLogin('登录已过期，请重新输入 Web 访问密钥'); return; }
    if (event.code === 1006) {
      try {
        const response = await fetch('/api/session');
        const session = await response.json();
        if (socket !== current || !loggedIn) return;
        if (!session.authenticated) { showLogin('请重新登录'); return; }
      } catch (error) { connectionStatus(`等待网络恢复：${error.name}`); }
    }
    if (socket === current && loggedIn) retryTimer = setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(attempt++, 4)));
  });
}
function showLogin(error = '') {
  loggedIn = false;
  clearTimeout(retryTimer);
  const old = socket;
  socket = null;
  old?.close();
  clearPendingInputs();
  clearAttachment();
  $('workspace').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = error;
  $('login-error').hidden = !error;
}
function clearPendingInputs() {
  for (const timer of pendingInputs.values()) clearTimeout(timer);
  pendingInputs.clear();
}
function showWorkspace() {
  loggedIn = true;
  $('login').hidden = true;
  $('workspace').hidden = false;
  renderCatalog();
  connect();
}
function input(text) {
  if (!owned || !attached) { notice('请先接管当前会话的输入'); return false; }
  if (!text || new TextEncoder().encode(text).length > 16 * 1024) { notice('每次输入需为 1 字节至 16 KiB'); return false; }
  if (pendingInputs.size >= 32) { notice('请等待前面的输入确认'); return false; }
  const requestId = [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
  if (!send({ type: 'input', requestId, text })) return false;
  const timer = setTimeout(() => {
    pendingInputs.delete(requestId);
    notice('输入确认超时，执行结果未知。请查看终端；系统不会重复发送。');
    $('input-status').textContent = '输入未确认';
  }, 12_000);
  pendingInputs.set(requestId, timer);
  $('input-status').textContent = '正在发送…';
  return true;
}
function sendComposer(execute) {
  const value = normalizeInput($('composer').value);
  if (!value && !execute) return;
  if (input(value + (execute ? '\r' : ''))) $('composer').value = '';
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('login-button').disabled = true;
  try {
    const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: $('web-token').value.trim() }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '登录失败');
    $('web-token').value = '';
    showWorkspace();
  } catch (error) { $('login-error').textContent = error.message; $('login-error').hidden = false; }
  finally { $('login-button').disabled = false; }
});
$('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error('退出失败，请检查网络');
    showLogin();
  } catch (error) { notice(error.message); }
});
$('control').addEventListener('click', () => { send({ type: 'control', acquire: !owned }); });
$('input-form').addEventListener('submit', event => { event.preventDefault(); sendComposer(true); });
$('send-text').addEventListener('click', () => sendComposer(false));
$('composer').addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); sendComposer(true); }
});
for (const button of document.querySelectorAll('#special-keys button')) {
  button.addEventListener('click', () => input(terminalKey({ key: button.dataset.key || button.dataset.ctrl, ctrlKey: Boolean(button.dataset.ctrl) })));
}
$('terminal').addEventListener('keydown', event => {
  if (!owned) return;
  const text = terminalKey(event);
  if (text !== null) { event.preventDefault(); input(text); }
});
$('terminal').addEventListener('scroll', () => {
  const terminal = $('terminal');
  followOutput = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 36;
});
$('terminal').addEventListener('paste', event => {
  if (!owned) return;
  event.preventDefault();
  // Pasting into the screen prepares text for review instead of executing embedded newlines.
  $('composer').value += event.clipboardData.getData('text/plain');
  $('composer').focus();
});
window.addEventListener('pagehide', () => { loggedIn = false; clearTimeout(retryTimer); socket?.close(); });
window.addEventListener('pageshow', event => { if (event.persisted) initialize(); });
window.addEventListener('online', () => { if (loggedIn && socket?.readyState === WebSocket.CLOSED) connect(); });

async function initialize() {
  updateControls();
  try {
    const response = await fetch('/api/session');
    if (!response.ok) throw new Error('无法读取登录状态');
    const session = await response.json();
    if (session.authenticated) showWorkspace(); else showLogin();
  } catch (error) { showLogin(`无法连接 Server：${error.message}`); }
}
initialize();
