const api = window.remoteClient;
const $ = id => document.getElementById(id);
const THEME_KEY = 'remote-ssh-client-theme';
const statusNames = { offline: '未连接', connecting: '连接中', online: '已连接', ready: '已连接', error: '连接失败' };

let latestState = null;
let toastTimer = null;
let lastSessionSignature = '';
let savedProjectIds = [];
let savedPluginIds = [];
let projectCountTotal = 0;
let pluginCountTotal = 0;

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
  clearTimeout(toastTimer);
  if (!message) return;
  const item = document.createElement('div');
  item.className = `toast ${tone}`;
  item.textContent = message;
  region.append(item);
  toastTimer = setTimeout(() => {
    item.classList.add('leaving');
    setTimeout(() => { item.remove(); }, 180);
  }, 2200);
}

function report(message) {
  const box = $('error');
  box.textContent = message;
  box.hidden = !message;
  if (message) {
    box.classList.remove('shake');
    void box.offsetWidth;
    box.classList.add('shake');
  }
}

function flashCopied(button) {
  if (!button) return;
  button.classList.remove('btn-copied');
  void button.offsetWidth;
  button.classList.add('btn-copied');
  clearTimeout(button._copyTimer);
  button._copyTimer = setTimeout(() => button.classList.remove('btn-copied'), 1200);
}

function pillClass(value) {
  if (value === 'online' || value === 'ready') return 'online';
  if (value === 'connecting' || value === 'error') return value;
  return '';
}

function setActiveTab(tab) {
  for (const button of document.querySelectorAll('.channel-tab')) {
    const selected = button.dataset.tab === tab;
    button.setAttribute('aria-selected', String(selected));
    const panel = $(`panel-${button.dataset.tab}`);
    if (panel) panel.hidden = !selected;
  }
}

function selectedIds(containerId) {
  return [...$(containerId).querySelectorAll('input:checked')].map(input => input.value);
}

function sameSelection(a, b) {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every(item => setA.has(item));
}

function updateDirtyState() {
  const dirty = !sameSelection(selectedIds('agy-projects'), savedProjectIds)
    || !sameSelection(selectedIds('agy-plugins'), savedPluginIds);
  $('agent-dirty-bar').hidden = !dirty;
}

function pluginPresentation(report, selected, shared, online) {
  if (!online) return { status: 'pending', title: selected ? '待连接检测' : '未勾选',
    detail: selected ? '连接服务后检测面板能力' : '勾选并连接后检测面板能力' };
  if (selected !== shared) return { status: 'pending', title: selected ? '待保存检测' : '待取消共享',
    detail: selected ? '保存并重连后检测面板能力' : '保存并重连后停止共享；当前连接仍保留原选择' };
  if (!shared) return { status: 'pending', title: '未勾选', detail: '勾选并保存后检测面板能力' };
  if (!report) return { status: 'pending', title: '检测中', detail: '正在通过当前共享连接发现面板' };
  const titles = {
    ready: `可共享 ${report.panelCount} 个面板`, partial: `可共享 ${report.panelCount} 个面板 · 部分检测失败`,
    unsupported: '无可共享面板', error: '检测失败', unavailable: '插件不可用',
  };
  return { status: report.status, title: titles[report.status], detail: report.detail };
}

function updatePluginCapabilities(state) {
  const online = state?.relay === 'online';
  const shared = new Set(state?.config?.pluginIds || []);
  const reports = new Map((state?.pluginReports || []).map(report => [report.id, report]));
  for (const input of $('agy-plugins').querySelectorAll('input')) {
    const row = input.closest('label');
    const result = pluginPresentation(reports.get(input.value), input.checked, shared.has(input.value), online);
    row.dataset.capability = result.status;
    row.querySelector('.plugin-choice-status').textContent = result.title;
    const note = row.querySelector('.plugin-choice-detail');
    note.textContent = result.detail;
    note.hidden = !result.detail;
  }
  // Count the saved connection, even when the user has an unsaved checkbox edit.
  const active = online ? [...reports.values()].filter(report => shared.has(report.id)) : [];
  const panelCount = active.reduce((sum, report) => sum + report.panelCount, 0);
  const failed = active.filter(report => report.status === 'error' || report.status === 'partial').length;
  const pending = online ? shared.size - active.length : 0;
  const summary = online ? [`当前可共享 ${panelCount} 个面板`,
    ...(pending ? [`${pending} 个插件检测中`] : []), ...(failed ? [`${failed} 个插件检测失败`] : [])].join(' · ')
    : '连接后检测面板能力';
  $('plugins-capability-summary').textContent = summary;
  return panelCount;
}

function updateAgentOverview(state) {
  const projectsSelected = selectedIds('agy-projects').length;
  const pluginsSelected = selectedIds('agy-plugins').length;
  const writeEnabled = $('session-write').checked;
  $('projects-count').textContent = projectCountTotal ? `${projectsSelected}/${projectCountTotal}` : '0';
  $('plugins-count').textContent = `已勾选 ${pluginsSelected}/${pluginCountTotal}`;
  const pluginPanels = updatePluginCapabilities(state);
  $('agent-tab-count').textContent = String(projectsSelected + pluginsSelected);

  const hasShared = projectsSelected + pluginsSelected > 0;
  const nodeAgent = $('node-agent');
  if (state?.relay === 'online' && hasShared) {
    nodeAgent.className = 'pipe-node pipe-source agent';
  } else if (state?.relay === 'connecting' && hasShared) {
    nodeAgent.className = 'pipe-node pipe-source connecting';
  } else {
    nodeAgent.className = 'pipe-node pipe-source';
  }

  const agentPill = $('overview-agent-pill');
  if (state?.relay === 'online' && hasShared && writeEnabled) {
    agentPill.textContent = '读写就绪';
    agentPill.className = 'status-pill agent';
  } else if (state?.relay === 'online' && hasShared) {
    agentPill.textContent = '仅查看';
    agentPill.className = 'status-pill online';
  } else if (hasShared) {
    agentPill.textContent = '待连接';
    agentPill.className = 'status-pill';
  } else {
    agentPill.textContent = '未共享';
    agentPill.className = 'status-pill';
  }

  $('overview-agent-meta').textContent = `已勾选 ${projectsSelected} 个项目 · ${pluginsSelected} 个插件；`
    + (state?.relay === 'online' ? `当前可共享 ${pluginPanels} 个插件面板` : '面板能力待连接检测');
  $('overview-agent-detail').textContent = state?.agyDetail
    || (hasShared ? '连接服务后，移动端可查看所选项目与插件面板。' : '暂未勾选项目或插件，可在「Agent」标签页中配置。');

  const writePill = $('overview-write-pill');
  writePill.textContent = writeEnabled ? '手机可新建和续聊' : '手机仅查看历史';
  writePill.className = writeEnabled ? 'status-pill agent' : 'status-pill';

  const toggleAllBtn = $('toggle-all-projects');
  if (toggleAllBtn) {
    const inputs = [...$('agy-projects').querySelectorAll('input')];
    toggleAllBtn.disabled = inputs.length === 0;
    const allChecked = inputs.length > 0 && inputs.every(input => input.checked);
    toggleAllBtn.textContent = allChecked ? '清空' : '全选';
  }
}

function updatePipeline(state) {
  const bridgeClass = pillClass(state.bridge);
  const relayClass = pillClass(state.relay);
  $('node-iterm').className = `pipe-node pipe-source ${bridgeClass}`;
  $('node-relay').className = `pipe-node ${relayClass}`;

  const hasAgentChannel = selectedIds('agy-projects').length + selectedIds('agy-plugins').length > 0;
  const leftReady = state.bridge === 'ready' || (state.relay === 'online' && hasAgentChannel);
  $('link-left').classList.toggle('active', leftReady);
  $('link-right').classList.toggle('active', state.relay === 'online');

  const overall = $('overall-pill');
  if (state.relay === 'online' && state.bridge === 'ready') {
    overall.textContent = '桥接在线';
    overall.className = 'status-pill online';
  } else if (state.relay === 'online' && hasAgentChannel) {
    overall.textContent = 'Agent 在线';
    overall.className = 'status-pill agent';
  } else if (state.relay === 'connecting' || state.bridge === 'connecting' || state.reconnecting) {
    overall.textContent = '正在连接';
    overall.className = 'status-pill connecting';
  } else if (state.bridge === 'error') {
    overall.textContent = '终端异常';
    overall.className = 'status-pill error';
  } else {
    overall.textContent = '等待连接';
    overall.className = 'status-pill';
  }
}

function updateTerminalOverview(state) {
  const termPill = $('overview-term-pill');
  termPill.textContent = statusNames[state.bridge] || state.bridge;
  termPill.className = `status-pill ${pillClass(state.bridge)}`;

  const count = state.sessions.length;
  $('overview-term-meta').textContent = count
    ? `已发现 ${count} 个活跃会话分屏`
    : state.bridge === 'ready' ? 'iTerm2 暂无打开的会话' : '等待发现终端会话';

  const preview = $('overview-term-preview');
  preview.replaceChildren();
  if (!count) {
    const empty = document.createElement('span');
    empty.className = 'preview-empty';
    empty.textContent = state.bridge === 'ready'
      ? '在 iTerm2 新建标签页后会自动同步到此处。'
      : '连接服务并授权 iTerm2 后，此处展示活跃标签页摘要。';
    preview.append(empty);
    return;
  }

  for (const session of state.sessions.slice(0, 3)) {
    const row = document.createElement('div');
    row.className = 'preview-item';
    const title = document.createElement('strong');
    title.textContent = session.tabTitle || session.title;
    const loc = document.createElement('span');
    loc.textContent = `W${session.window}·T${session.tab}`;
    row.append(title, loc);
    preview.append(row);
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

function renderSessions(state, force = false) {
  const query = $('session-filter').value.trim().toLowerCase();
  $('filter-clear').hidden = !query;

  const filtered = query
    ? state.sessions.filter(item => [item.tabTitle, item.title, item.cwd, `窗口 ${item.window}`, `标签 ${item.tab}`].some(v => v?.toLowerCase().includes(query)))
    : state.sessions;

  $('session-count').textContent = query ? `${filtered.length}/${state.sessions.length}` : String(state.sessions.length);
  $('terminal-filter-summary').textContent = state.sessions.length
    ? (query ? `匹配 ${filtered.length} / ${state.sessions.length} 个会话` : `共 ${state.sessions.length} 个本地会话`)
    : (state.bridge === 'ready' ? '暂无活跃会话' : '等待终端同步');

  const signature = JSON.stringify([state.bridge, query, filtered]);
  if (!force && signature === lastSessionSignature) return;
  lastSessionSignature = signature;

  const list = $('session-list');
  list.replaceChildren();

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-panel';
    const heading = document.createElement('h3');
    const copy = document.createElement('p');
    if (query) {
      heading.textContent = '没有匹配的会话';
      copy.textContent = '请调整筛选关键词或点击清除按钮查看全部会话。';
    } else if (state.bridge === 'ready') {
      heading.textContent = 'iTerm2 暂无打开的会话';
      copy.textContent = '请在 iTerm2 中新建一个终端标签页，列表会在 2 秒内自动刷新。';
    } else {
      heading.textContent = '尚未发现终端会话';
      copy.textContent = '点击左侧「连接服务」并允许 iTerm2 授权后，将自动列出窗口、标签与分屏。';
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
          flashCopied(copyBtn);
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
    savedProjectIds = state.config.projectIds ?? savedProjectIds;
    savedPluginIds = state.config.pluginIds ?? savedPluginIds;
  }
  $('overview-url').textContent = $('server-url').value.trim() || state.config.serverUrl;
  $('token-saved-badge').hidden = !state.config?.tokenConfigured;

  for (const [key, label] of [['relay', '服务'], ['bridge', '终端']]) {
    const element = $(`${key}-status`);
    const value = state[key];
    element.textContent = `${label} ${statusNames[value] || value}`;
    element.className = `status-pill ${pillClass(value)}`;
  }

  $('agy-detail').textContent = state.agyDetail || '';
  updatePipeline(state);
  updateAgentOverview(state);
  updateTerminalOverview(state);
  $('detail').textContent = state.detail;
  $('disconnect').disabled = state.relay === 'offline' && !state.reconnecting;
  $('retry').disabled = state.relay !== 'online';
  $('connect-label').textContent = state.relay === 'online' ? '保存并重连' : '连接服务';
  renderSessions(state);
  updateDirtyState();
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
  const projectIds = selectedIds('agy-projects');
  const pluginIds = selectedIds('agy-plugins');
  const ok = await call(
    () => api.connect({
      serverUrl: $('server-url').value.trim(),
      name: $('device-name').value.trim(),
      projectIds,
      pluginIds,
      token: $('client-token').value.trim(),
    }),
    true,
  );
  if (ok) {
    savedProjectIds = projectIds;
    savedPluginIds = pluginIds;
    updateDirtyState();
    $('client-token').value = '';
    toast('已发起连接请求', 'success');
  }
  $('connect').disabled = false;
}

$('connect-form').addEventListener('submit', event => {
  event.preventDefault();
  submitConnect();
});

$('apply-agent-changes').addEventListener('click', () => {
  submitConnect();
});

$('disconnect').addEventListener('click', async () => {
  if (await call(() => api.disconnect())) toast('已断开中转服务连接');
});

$('retry').addEventListener('click', async () => {
  if (await call(() => api.retry())) toast('正在重新连接 iTerm2…');
});

async function copyServerUrl(trigger) {
  const url = $('server-url').value.trim();
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    flashCopied(trigger);
    toast('已复制服务地址，可在手机浏览器打开', 'success');
  } catch {
    report('无法写入剪贴板');
  }
}

$('copy-url').addEventListener('click', () => copyServerUrl($('copy-url')));
$('overview-copy-url').addEventListener('click', () => copyServerUrl($('overview-copy-url')));
$('server-url').addEventListener('input', () => {
  $('overview-url').textContent = $('server-url').value.trim() || latestState?.config?.serverUrl || '';
});

$('toggle-token').addEventListener('click', () => {
  const field = $('client-token');
  const show = field.type === 'password';
  field.type = show ? 'text' : 'password';
  $('toggle-token').setAttribute('aria-pressed', String(show));
  $('toggle-token').setAttribute('aria-label', show ? '隐藏客户端密钥' : '显示客户端密钥');
  $('toggle-token').querySelector('.icon-eye').hidden = show;
  $('toggle-token').querySelector('.icon-eye-off').hidden = !show;
});

for (const button of document.querySelectorAll('.channel-tab')) {
  button.addEventListener('click', () => setActiveTab(button.dataset.tab));
}
$('jump-agent').addEventListener('click', () => setActiveTab('agent'));
$('jump-terminal').addEventListener('click', () => setActiveTab('terminal'));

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
  const btn = $('theme-toggle');
  btn.classList.remove('theme-spin');
  void btn.offsetWidth;
  btn.classList.add('theme-spin');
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
    setActiveTab('terminal');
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
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    input.checked = saved === null || saved.includes(id);
    input.addEventListener('change', () => {
      updateAgentOverview(latestState);
      updatePipeline(latestState || { relay: 'offline', bridge: 'offline', sessions: [] });
      updateDirtyState();
    });
    const text = document.createElement('span');
    text.className = 'choice-label-text';
    text.textContent = name;
    label.title = name;
    if (container.id === 'agy-plugins') {
      const content = document.createElement('span');
      content.className = 'plugin-choice-content';
      const status = document.createElement('span');
      status.className = 'plugin-choice-status';
      const detail = document.createElement('span');
      detail.className = 'plugin-choice-detail';
      detail.id = 'plugin-detail-' + id;
      input.setAttribute('aria-describedby', detail.id);
      content.append(text, status, detail);
      label.append(input, content);
    } else label.append(input, text);
    return label;
  });
  container.replaceChildren(...labels);
  if (!labels.length) container.textContent = emptyText;
  return result.value.length;
}

$('toggle-all-projects').addEventListener('click', () => {
  const inputs = [...$('agy-projects').querySelectorAll('input')];
  if (!inputs.length) return;
  const check = !inputs.every(input => input.checked);
  for (const input of inputs) input.checked = check;
  updateAgentOverview(latestState);
  if (latestState) updatePipeline(latestState);
  updateDirtyState();
});

$('refresh-plugins').addEventListener('click', async () => {
  if (!latestState) return;
  const current = $('agy-plugins').childElementCount
    ? selectedIds('agy-plugins')
    : latestState.config.pluginIds;
  try {
    pluginCountTotal = await loadChoices($('agy-plugins'), api.plugins, current, '未发现声明 MCP 服务的本地插件');
    updateAgentOverview(latestState);
    updateDirtyState();
    toast('已刷新本地插件列表');
  } catch (err) {
    report(err.message);
  }
});

// The sidecar preference belongs to Antigravity. Read it again when returning from that app.
const sessionWrite = $('session-write');
const sessionNote = $('session-write-note');
let savingSessions = false;
let sessionRead = 0;

function showSessionSetting(enabled) {
  sessionWrite.checked = enabled;
  sessionNote.classList.remove('error');
  sessionNote.textContent = enabled ? '已开启。Antigravity 扩展就绪后，手机端可新建和续聊。' : '已关闭。手机端仅可查看已共享项目的历史对话。';
  sessionWrite.disabled = false;
  updateAgentOverview(latestState);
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
    const [pCount, plCount] = await Promise.all([
      loadChoices($('agy-projects'), api.projects, projectIds, '未发现本地 Antigravity 项目'),
      loadChoices($('agy-plugins'), api.plugins, pluginIds, '未发现声明 MCP 服务的本地插件'),
    ]);
    projectCountTotal = pCount;
    pluginCountTotal = plCount;
    savedProjectIds = projectIds ?? selectedIds('agy-projects');
    savedPluginIds = pluginIds ?? selectedIds('agy-plugins');
    updateAgentOverview(latestState);
    updatePipeline(latestState);
    updateDirtyState();
    $('connect').disabled = false;
  } catch (error) { report('读取 Antigravity 共享选项失败：' + error.message); }
}
initialize();
