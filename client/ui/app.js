const api = window.remoteClient;
const $ = id => document.getElementById(id);
const THEME_KEY = 'remote-ssh-client-theme';
const statusNames = { offline: '未连接', connecting: '连接中', online: '已连接', ready: '已连接', error: '连接失败' };

let latestState = null;
let toastTimer = null;

function readTheme() {
  try { return localStorage.getItem(THEME_KEY) || 'dark'; }
  catch { return 'dark'; }
}

function applyTheme(theme) {
  const light = theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  $('theme-toggle').querySelector('.icon-sun').hidden = light;
  $('theme-toggle').querySelector('.icon-moon').hidden = !light;
  $('theme-toggle').title = light ? '切换到深色模式' : '切换到浅色模式';
}

function toast(message, tone = 'info') {
  const region = $('toast-region');
  region.replaceChildren();
  if (!message) return;
  const item = document.createElement('div');
  item.className = `toast ${tone}`;
  item.textContent = message;
  region.append(item);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { item.remove(); }, 2200);
}

function report(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
}

function pillClass(value) {
  if (value === 'online' || value === 'ready') return 'online';
  if (value === 'connecting' || value === 'error') return value;
  return '';
}

function updatePipeline(state) {
  const bridgeClass = pillClass(state.bridge);
  const relayClass = pillClass(state.relay);
  $('node-iterm').className = `pipe-node ${bridgeClass}`;
  $('node-relay').className = `pipe-node ${relayClass}`;
  $('link-left').classList.toggle('active', state.bridge === 'ready');
  $('link-right').classList.toggle('active', state.relay === 'online');

  const overall = $('overall-pill');
  if (state.relay === 'online' && state.bridge === 'ready') {
    overall.textContent = '转发就绪';
    overall.className = 'status-pill online';
  } else if (state.relay === 'connecting' || state.bridge === 'connecting' || state.reconnecting) {
    overall.textContent = '正在连接';
    overall.className = 'status-pill connecting';
  } else if (state.bridge === 'error') {
    overall.textContent = 'iTerm2 异常';
    overall.className = 'status-pill error';
  } else {
    overall.textContent = '等待连接';
    overall.className = 'status-pill';
  }
}

function createCopyIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '9');
  rect.setAttribute('width', '13');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
  svg.append(rect, path);
  return svg;
}

function renderSessions(state) {
  const query = $('session-filter').value.trim().toLowerCase();
  $('filter-clear').hidden = !query;
  const list = $('session-list');
  list.replaceChildren();

  const filtered = query
    ? state.sessions.filter(item => [item.tabTitle, item.title, item.cwd, `窗口 ${item.window}`, `标签 ${item.tab}`].some(v => v?.toLowerCase().includes(query)))
    : state.sessions;

  $('session-count').textContent = query ? `${filtered.length}/${state.sessions.length}` : String(state.sessions.length);

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-panel';
    const heading = document.createElement('h3');
    const copy = document.createElement('p');
    if (query) {
      heading.textContent = '没有匹配的会话';
      copy.textContent = '请调整筛选关键词或点击右侧清除按钮查看全部会话。';
    } else if (state.bridge === 'ready') {
      heading.textContent = 'iTerm2 暂无打开的会话';
      copy.textContent = '请在 iTerm2 中新建一个终端标签页，列表会在 2 秒内自动刷新。';
    } else {
      heading.textContent = '尚未发现终端会话';
      copy.textContent = '点击左侧「连接 Server」并允许 iTerm2 授权后，将自动列出窗口、标签与分屏。';
    }
    empty.append(heading, copy);
    list.append(empty);
    return;
  }

  const groups = new Map();
  for (const session of filtered) {
    const key = `${session.window}::${session.tab}`;
    if (!groups.has(key)) groups.set(key, { window: session.window, tab: session.tab, tabTitle: session.tabTitle, items: [] });
    groups.get(key).items.push(session);
  }

  for (const group of groups.values()) {
    const card = document.createElement('section');
    card.className = 'tab-group';

    const header = document.createElement('div');
    header.className = 'tab-group-header';
    const title = document.createElement('h3');
    title.className = 'tab-group-title';
    title.textContent = group.tabTitle || '未命名标签';
    const loc = document.createElement('span');
    loc.className = 'tab-group-loc';
    loc.textContent = `窗口 ${group.window} / 标签 ${group.tab}`;
    header.append(title, loc);
    card.append(header);

    group.items.forEach((session, idx) => {
      const row = document.createElement('div');
      row.className = 'session-row';

      const number = document.createElement('span');
      number.className = 'pane-badge';
      number.textContent = String(idx + 1);

      const sessionTitle = document.createElement('strong');
      sessionTitle.textContent = session.title;

      const path = document.createElement('small');
      path.textContent = session.cwd || '目录未上报';
      path.title = session.cwd || '';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-icon btn-ghost copy-path-btn';
      copyBtn.ariaLabel = '复制工作目录路径';
      copyBtn.title = session.cwd ? `复制路径：${session.cwd}` : '无目录可复制';
      copyBtn.disabled = !session.cwd;
      copyBtn.append(createCopyIcon());
      copyBtn.addEventListener('click', async () => {
        if (!session.cwd) return;
        try {
          await navigator.clipboard.writeText(session.cwd);
          toast('已复制会话工作目录', 'success');
        } catch {
          report('无法写入剪贴板');
        }
      });

      row.append(number, sessionTitle, path, copyBtn);
      card.append(row);
    });

    list.append(card);
  }
}

function render(state, initialize = false) {
  latestState = state;
  if (initialize) {
    $('server-url').value = state.config.serverUrl;
    $('device-name').value = state.config.name;
    $('client-token').placeholder = state.config.tokenConfigured ? '密钥已配置，留空继续使用' : '填写 .env 中的 CLIENT_TOKEN';
  }
  $('token-saved-badge').hidden = !state.config?.tokenConfigured;

  for (const [key, label] of [['relay', 'Server'], ['bridge', 'iTerm2']]) {
    const element = $(`${key}-status`);
    const value = state[key];
    element.textContent = `${label} ${statusNames[value] || value}`;
    element.className = `status-pill ${pillClass(value)}`;
  }

  $('agy-detail').textContent = state.agyDetail || '';
  updatePipeline(state);
  $('detail').textContent = state.detail;
  $('disconnect').disabled = state.relay === 'offline' && !state.reconnecting;
  $('retry').disabled = state.relay !== 'online';
  $('connect-label').textContent = state.relay === 'online' ? '保存并重新连接' : '连接 Server';
  renderSessions(state);
}

async function call(action, initialize = false) {
  report('');
  try {
    const result = await action();
    if (!result.ok) throw new Error(result.error);
    render(result.value, initialize);
    return true;
  } catch (error) {
    report(error.message);
    return false;
  }
}

async function submitConnect() {
  if ($('connect').disabled) return;
  $('connect').disabled = true;
  const ok = await call(
    () => api.connect({
      serverUrl: $('server-url').value.trim(),
      name: $('device-name').value.trim(),
      projectIds: [...$('agy-projects').querySelectorAll('input:checked')].map(input => input.value),
      pluginIds: [...$('agy-plugins').querySelectorAll('input:checked')].map(input => input.value),
      token: $('client-token').value.trim(),
    }),
    true,
  );
  if (ok) {
    $('client-token').value = '';
    toast('已发起连接请求', 'success');
  }
  $('connect').disabled = false;
}

$('connect-form').addEventListener('submit', event => {
  event.preventDefault();
  submitConnect();
});

$('disconnect').addEventListener('click', async () => {
  if (await call(() => api.disconnect())) toast('已断开 Server 连接');
});

$('retry').addEventListener('click', async () => {
  if (await call(() => api.retry())) toast('正在重新连接 iTerm2…');
});

$('copy-url').addEventListener('click', async () => {
  const url = $('server-url').value.trim();
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    toast('已复制 Server 地址，可在手机浏览器打开', 'success');
  } catch {
    report('无法写入剪贴板');
  }
});

$('toggle-token').addEventListener('click', () => {
  const field = $('client-token');
  const show = field.type === 'password';
  field.type = show ? 'text' : 'password';
  $('toggle-token').setAttribute('aria-pressed', String(show));
  $('toggle-token').setAttribute('aria-label', show ? '隐藏 Client 密钥' : '显示 Client 密钥');
  $('toggle-token').querySelector('.icon-eye').hidden = show;
  $('toggle-token').querySelector('.icon-eye-off').hidden = !show;
});

$('session-filter').addEventListener('input', () => {
  if (latestState) renderSessions(latestState);
});

$('filter-clear').addEventListener('click', () => {
  $('session-filter').value = '';
  if (latestState) renderSessions(latestState);
  $('session-filter').focus();
});

$('theme-toggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); }
  catch { /* ignore storage errors */ }
  toast(next === 'light' ? '已切换为浅色主题' : '已切换为深色主题');
});

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    submitConnect();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('session-filter').focus();
    $('session-filter').select();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'r') {
    if (!$('retry').disabled) {
      event.preventDefault();
      $('retry').click();
    }
    return;
  }
  if (event.key === 'Escape' && document.activeElement === $('session-filter') && $('session-filter').value) {
    event.preventDefault();
    $('filter-clear').click();
  }
});

applyTheme(readTheme());
api.onState(state => render(state));
async function loadChoices(container, list, saved, emptyText) {
  const result = await list();
  if (!result.ok) throw new Error(result.error);
  const labels = result.value.map(({ id, name }) => {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = saved === null || saved.includes(id);
    label.append(input, document.createTextNode(' ' + name));
    return label;
  });
  container.replaceChildren(...labels);
  if (!labels.length) container.textContent = emptyText;
}

const pluginChoices = $('agy-plugins');
$('plugin-sharing').addEventListener('toggle', async () => {
  if (!$('plugin-sharing').open || !latestState) return;
  const saved = pluginChoices.childElementCount
    ? [...pluginChoices.querySelectorAll('input:checked')].map(input => input.value)
    : latestState.config.pluginIds;
  try { await loadChoices(pluginChoices, api.plugins, saved, '未发现声明 MCP 服务的本地插件'); }
  catch (err) { report(err.message); }
});
// The sidecar preference belongs to Antigravity. Read it again when returning from that app.
const sessionWrite = $('session-write');
const sessionNote = $('session-write-note');
let savingSessions = false;
let sessionRead = 0;

function showSessionSetting(enabled) {
  sessionWrite.checked = enabled;
  sessionNote.classList.remove('error');
  sessionNote.textContent = enabled ? '已允许。Antigravity 扩展就绪后，手机即可发送消息。' : '已关闭。手机可查看已共享项目的会话历史。';
  sessionWrite.disabled = false;
}

async function readSessionSetting() {
  if (savingSessions) return;
  const revision = ++sessionRead;
  try {
    const result = await api.sessionsEnabled();
    if (revision !== sessionRead) return;
    if (!result.ok) throw new Error(result.error);
    showSessionSetting(result.value);
  } catch (error) {
    if (revision !== sessionRead) return;
    sessionWrite.disabled = true;
    sessionNote.classList.add('error');
    sessionNote.textContent = '读取会话设置失败：' + error.message;
  }
}

sessionWrite.addEventListener('change', async () => {
  const enabled = sessionWrite.checked;
  ++sessionRead;
  savingSessions = sessionWrite.disabled = true;
  sessionNote.textContent = '正在保存…';
  try {
    const result = await api.setSessionsEnabled(enabled);
    if (!result.ok) throw new Error(result.error);
    showSessionSetting(result.value);
  } catch (error) {
    savingSessions = false;
    await readSessionSetting();
    sessionNote.classList.add('error');
    sessionNote.textContent = '保存会话设置失败：' + error.message;
  } finally { savingSessions = false; }
});

window.addEventListener('focus', readSessionSetting);
void readSessionSetting();

async function initialize() {
  $('connect').disabled = true;
  try {
    if (!await call(() => api.getState(), true)) return;
    const { projectIds, pluginIds } = latestState.config;
    await Promise.all([
      loadChoices($('agy-projects'), api.projects, projectIds, '未发现本地 Antigravity 项目'),
      loadChoices($('agy-plugins'), api.plugins, pluginIds, '未发现声明 MCP 服务的本地插件'),
    ]);
    $('connect').disabled = false;
  } catch (error) { report('读取 Antigravity 共享选项失败：' + error.message); }
}
initialize();
