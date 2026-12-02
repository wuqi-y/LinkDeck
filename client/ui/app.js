const api = window.remoteClient;
const $ = id => document.getElementById(id);
const statusNames = { offline: '未连接', connecting: '连接中', online: '已连接', ready: '已连接', error: '连接失败' };

function report(message) { $('error').textContent = message; $('error').hidden = !message; }
function render(state, initialize = false) {
  if (initialize) {
    $('server-url').value = state.config.serverUrl;
    $('device-name').value = state.config.name;
    $('client-token').placeholder = state.config.tokenConfigured ? '密钥已配置，留空继续使用' : '填写 .env 中的 CLIENT_TOKEN';
  }
  for (const [key, label] of [['relay', 'Server'], ['bridge', 'iTerm2']]) {
    const element = $(`${key}-status`), value = state[key];
    element.textContent = `${label} ${statusNames[value] || value}`;
    element.className = `pill ${['online', 'ready'].includes(value) ? 'online' : value}`;
  }
  $('detail').textContent = state.detail;
  $('disconnect').disabled = state.relay === 'offline' && !state.reconnecting;
  $('retry').disabled = state.relay !== 'online';
  $('connect').textContent = state.relay === 'online' ? '保存并重新连接' : '连接 Server';
  $('session-count').textContent = state.sessions.length;
  const list = $('session-list');
  list.replaceChildren();
  if (!state.sessions.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = state.bridge === 'ready' ? 'iTerm2 暂无会话，请打开一个终端窗口。' : '连接后，会自动发现 iTerm2 的窗口、标签页与分屏。';
    list.append(empty);
  }
  for (const session of state.sessions) {
    const row = document.createElement('div'), title = document.createElement('span'), location = document.createElement('small');
    row.className = 'session';
    title.textContent = session.title;
    location.textContent = `窗口 ${session.window} · 标签 ${session.tab}`;
    row.append(title, location);
    list.append(row);
  }
}
async function call(action, initialize = false) {
  report('');
  try {
    const result = await action();
    if (!result.ok) throw new Error(result.error);
    render(result.value, initialize);
    return true;
  } catch (error) { report(error.message); return false; }
}
$('connect-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('connect').disabled = true;
  const ok = await call(() => api.connect({ serverUrl: $('server-url').value.trim(), name: $('device-name').value.trim(), token: $('client-token').value.trim() }), true);
  if (ok) $('client-token').value = '';
  $('connect').disabled = false;
});
$('disconnect').addEventListener('click', () => call(() => api.disconnect()));
$('retry').addEventListener('click', () => call(() => api.retry()));
api.onState(state => render(state));
call(() => api.getState(), true);
