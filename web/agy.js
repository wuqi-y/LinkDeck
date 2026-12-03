import { mergeLiveRows, renderTimeline } from './agy-timeline.mjs';
import { fileViewer } from './agy-file-viewer.mjs';
import { modelPicker } from './agy-models.mjs';
import { customSelect } from './agy-select.mjs';
import { queueCard } from './agy-queue.mjs';
import { projectTree } from './agy-tree.mjs';
import { mountPanel } from './plugin-panel.mjs';
const $ = id => document.getElementById(id);
const shell = document.querySelector('.shell');
const workspace = document.querySelector('.workspace');
let socket, selected, attached = false, owned = false, sending = false;
let devices = [], deviceId = '', browsing = true, nextChat, createTimer;
let catalog = new Map(), requestSeq = 0, generation = 0, poll, retry, busy = false;
let historyVersion = '', previousEnd = 0, before = null, reading = false, forceRefresh = false;
let liveSnapshot = null;
let panel, unmount, panelGeneration = 0;
let modelRequest = 0;
let optimistic = null, toastTimer, scrollRaf = 0;
let stopping = false, altHeld = false, queueTimer, queueWorking = false, queueRequest = 0;
const queue = queueCard($('queue'), $('queue-list'), $('queue-count'), $('queue-toggle'), (message, action) => queueAction(message, action));
const navHistory = [];
let navIndex = -1;
const pending = new Map();
const messages = new Map();
const filePreview = fileViewer($('file-viewer'), call, showToast);
const modelChoices = new Map();
const wide = matchMedia('(min-width: 1100px)');
const desktop = matchMedia('(min-width: 800px)');
let overviewOpen = wide.matches;
let overviewPinned = wide.matches;
let sidebarOpen = true;
try { sidebarOpen = localStorage.getItem('remote-ssh-agy-sidebar') !== 'collapsed'; } catch { sidebarOpen = true; }

function syncSidebar() {
  shell.dataset.sidebar = sidebarOpen ? 'open' : 'collapsed';
  $('sidebar-toggle').setAttribute('aria-expanded', String(sidebarOpen));
}
syncSidebar();

function showToast(text) {
  const toast = $('toast');
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 1800);
}

const devicePicker = customSelect($('device'), $('device-menu'), id => {
  choose(null);
  deviceId = id;
  renderCatalog(devices);
});
const targetPicker = customSelect($('target'), $('target-menu'), id => choose(catalog.get(id), true));
const picker = modelPicker($('model'), $('model-menu'), $('model-label'), loadModels, value => {
  modelChoices.set(modelKey(), value);
  controls();
}, refresh => call('usage', { refresh }));
function modelKey() { return JSON.stringify([deviceId, selected?.id]); }
async function loadModels() {
  const gen = generation, request = ++modelRequest;
  const ready = attached && selected?.writable && selected.kind !== 'plugin';
  picker.reset(ready);
  controls();
  if (!ready) return;
  try {
    const data = await call('models');
    if (gen !== generation || request !== modelRequest) return;
    picker.update(data, modelChoices.get(modelKey()));
    if (picker.value) modelChoices.set(modelKey(), picker.value);
  } catch (err) {
    if (gen !== generation || request !== modelRequest) return;
    picker.unavailable(); error(err.message);
  }
  controls();
}

function overview() {
  const chat = selected?.kind === 'chat';
  const shown = chat && overviewOpen;
  $('overview').hidden = !shown;
  $('overview-backdrop').hidden = !shown || desktop.matches;
  $('progress-toggle').hidden = !chat;
  $('progress-toggle').setAttribute('aria-expanded', String(shown));
  workspace.dataset.overviewPinned = String(Boolean(shown && overviewPinned));
  $('pin-overview').setAttribute('aria-pressed', String(overviewPinned));
}
wide.addEventListener('change', () => {
  overviewOpen = wide.matches;
  overviewPinned = wide.matches;
  overview();
});
desktop.addEventListener('change', overview);
$('progress-toggle').onclick = () => { overviewOpen = !overviewOpen; overview(); };
$('close-overview').onclick = () => { overviewOpen = false; overview(); $('progress-toggle').focus(); };
$('overview-backdrop').onclick = () => { overviewOpen = false; overview(); };
$('pin-overview').onclick = () => { overviewPinned = !overviewPinned; overview(); };

function updateNavButtons() {
  $('nav-back').disabled = navIndex <= 0;
  $('nav-forward').disabled = navIndex < 0 || navIndex >= navHistory.length - 1;
}
function recordNav(item) {
  if (!item) return;
  const current = navHistory[navIndex];
  if (current && current.deviceId === item.deviceId && current.id === item.id) return;
  navHistory.splice(navIndex + 1);
  navHistory.push({ deviceId: item.deviceId, id: item.id });
  if (navHistory.length > 40) navHistory.shift();
  navIndex = navHistory.length - 1;
  updateNavButtons();
}
function jumpNav(delta) {
  const next = navHistory[navIndex + delta];
  if (!next) return;
  navIndex += delta;
  updateNavButtons();
  if (next.deviceId !== deviceId && devices.some(d => d.id === next.deviceId)) {
    deviceId = next.deviceId;
    renderCatalog(devices);
  }
  const target = catalog.get(next.id);
  if (target) choose(target, false, { record: false });
}
$('nav-back').onclick = () => jumpNav(-1);
$('nav-forward').onclick = () => jumpNav(1);

function syncScrollUi() {
  const list = $('messages');
  const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
  $('scroll-bottom').hidden = selected?.kind !== 'chat' || distance < 120;
  const rail = $('turn-rail');
  if (rail.hidden) return;
  const turns = [...$('timeline').children];
  const anchor = list.scrollTop + Math.min(160, list.clientHeight * 0.35);
  let activeKey = turns[0]?.dataset.turnKey;
  for (const node of turns) {
    if (node.offsetTop <= anchor) activeKey = node.dataset.turnKey;
    else break;
  }
  for (const dot of rail.children) {
    dot.classList.toggle('active', dot.dataset.turnKey === activeKey);
  }
}
$('messages').addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; syncScrollUi(); });
}, { passive: true });
$('scroll-bottom').onclick = () => {
  const list = $('messages');
  list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
};

function drawMessages() {
  const plugins = [...catalog.values()].filter(item => item.kind === 'plugin');
  renderTimeline(
    $('timeline'),
    $('progress'),
    mergeLiveRows([...messages.values()], liveSnapshot),
    selected?.runStatus,
    error,
    {
      optimistic,
      plugins,
      turnRail: $('turn-rail'),
      onSelectPlugin: plugin => choose(plugin),
      onToast: showToast,
      onOpenFile: reference => filePreview.open(reference),
    },
  );
  syncScrollUi();
}
const drawTree = projectTree($('tree'), item => choose(item));
function error(text = '') { $('error').textContent = text; }
function send(value) {
  if (socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 65536) throw new Error('连接不可用，请稍后重试');
  socket.send(JSON.stringify(value));
}
function controls() {
  const plugin = selected?.kind === 'plugin', draft = selected?.kind === 'project';
  // The host reports the turn itself; a just-sent message also counts until the catalog catches up.
  const running = selected?.kind === 'chat' && (selected.runStatus === 'CASCADE_RUN_STATUS_RUNNING' || sending || Boolean(optimistic));
  $('control').hidden = !plugin && !owned;
  $('control').disabled = !attached || busy || !selected?.writable;
  $('control').textContent = owned ? '释放操作' : busy ? '其他页面正在操作' : '打开面板';
  $('compose').hidden = plugin;
  $('compose').classList.toggle('is-running', running);
  $('run-pill').hidden = !running;
  $('new-chat').disabled = !targetPicker.length;
  $('destination').hidden = !draft;
  $('model-picker').hidden = !selected || plugin;
  // Follow-ups stay writable while a turn runs: Enter queues, Alt+Enter interrupts.
  $('prompt').placeholder = draft ? '输入消息，开始新会话…' : running ? '输入消息…  Enter 排队 · Alt+Enter 立即发送' : '输入消息…';
  $('prompt').disabled = !attached || !selected?.writable || busy || sending || queueWorking || Boolean(nextChat);
  queue.lock($('prompt').disabled);
  picker.lock($('prompt').disabled, attached && ['chat', 'project'].includes(selected?.kind));
  $('send').disabled = $('prompt').disabled || !picker.value || !$('prompt').value.trim();
  // The red square is the desktop stop button; it needs no text, so it stays usable mid-send.
  $('stop').hidden = !running || !selected?.writable || busy;
  $('stop').disabled = !attached || stopping;
  // The bolt is the touch equivalent of Alt+Enter; a keyboard shows the hint instead.
  $('send-now').hidden = !running || desktop.matches;
  $('send-now').disabled = $('send').disabled;
  const sendNow = running && altHeld;
  $('send').title = running ? (sendNow ? '立即发送：打断当前执行' : '排队：当前执行结束后发送') : '发送消息';
  $('send').setAttribute('aria-label', $('send').title);
  $('run-label').textContent = sendNow ? '立即发送' : '执行中';
  $('model').setAttribute('aria-label', '选择模型，' + $('model-label').textContent);
  if (plugin) return;
  let status = '';
  if (selected && !selected.writable) status = currentDevice()?.chatDetail || '在 Mac Client 的「连接配置」中打开「允许手机新建和续聊」';
  else if (busy) status = '另一页面正在操作此会话';
  else if (sending) status = draft ? '正在创建会话…' : '正在发送…';
  else if (nextChat) status = '会话已创建，正在同步…';
  $('status').textContent = status;
}
function clearView() {
  generation++;
  filePreview.close();
  clearInterval(poll);
  clearInterval(queueTimer);
  clearTimeout(createTimer);
  nextChat = null;
  optimistic = null;
  for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('连接或选择已改变，已发出的操作请查看本机结果')); }
  pending.clear();
  attached = owned = busy = reading = sending = forceRefresh = queueWorking = false;
  liveSnapshot = null;
  historyVersion = '';
  before = null;
  previousEnd = 0;
  closePanel();
  messages.clear();
  queue.clear();
  picker.reset();
  $('timeline').replaceChildren();
  $('progress').replaceChildren();
  $('progress').dataset.sig = '';
  $('turn-rail').hidden = true;
  $('turn-rail').replaceChildren();
  $('scroll-bottom').hidden = true;
  $('older').hidden = true;
  $('prompt').value = '';
  $('prompt').style.height = '';
  $('status').textContent = '';
}
function currentDevice() { return devices.find(device => device.id === deviceId); }

function choose(item, showList = false, { record = true } = {}) {
  clearView();
  error();
  selected = item;
  browsing = showList || !item;
  shell.dataset.view = browsing ? 'browse' : 'active';
  $('project').textContent = item?.project || '';
  $('title').textContent = item?.title || '新建会话';
  $('chat').hidden = item?.kind !== 'chat';
  if (record && item && !showList) recordNav(item);
  overview(); showTree();
  controls();
  if (!item) {
    if (socket?.readyState === WebSocket.OPEN) send({ type: 'detach' });
    return;
  }
  if (item.kind === 'project') targetPicker.value = item.id;
  send({ type: 'attach', provider: 'agy', deviceId, sessionId: item.id });
}

function showTree() {
  const device = currentDevice();
  const query = $('search').value;
  $('search-clear').hidden = !query;
  const found = drawTree([...catalog.values()], query, selected?.id);
  $('empty').hidden = found;
  $('empty').textContent = !device ? '等待 Mac Client 连接…' : query ? '没有匹配的项目或会话' :
    device.chatDetail || '这台设备尚未上报共享项目或插件';
}

function renderCatalog(nextDevices) {
  devices = nextDevices;
  const device = currentDevice() || devices.find(d => d.agy?.length) || devices[0];
  const previousDevice = deviceId;
  deviceId = device?.id || '';
  devicePicker.setOptions(devices.length ? devices.map(d => ({ value: d.id, label: d.name })) : [{ value: '', label: '无在线设备' }], deviceId);
  $('dot').classList.toggle('online', Boolean(device));
  $('device').title = device ? device.name + ' · 设备在线' : '没有在线的 Mac';
  catalog = new Map((device?.agy || []).map(item => [item.id, { ...item, deviceId }]));
  const targets = [...catalog.values()].filter(item => item.kind === 'project');
  const previousTarget = targetPicker.value;
  targetPicker.setOptions(targets.map(item => ({ value: item.id, label: item.project })), previousDevice === deviceId ? previousTarget : undefined);
  showTree();
  // Attach only after the host advertises the returned ID in the same shared project.
  const created = catalog.get(nextChat);
  if (created?.kind === 'chat' && created.deviceId === selected?.deviceId && created.projectId === selected.projectId) {
    choose(created);
  } else if (selected?.deviceId === deviceId && catalog.has(selected.id)) {
    const previous = selected;
    selected = catalog.get(selected.id);
    if (selected.writable !== previous.writable) {
      void loadModels();
    }
    if (selected.kind === 'chat' && previous.runStatus !== selected.runStatus) {
      // The turn ended, so Antigravity has taken the queued follow-ups.
      if (selected.runStatus !== 'CASCADE_RUN_STATUS_RUNNING') queue.dropLocal();
      void loadQueue();
      drawMessages();
      void refresh(false, true);
    }
    $('title').textContent = selected.title;
    controls();
  } else if (selected || targets.length) choose(catalog.get(targetPicker.value), true);
  else controls();
}
function call(op, args = {}) {
  if (!attached) return Promise.reject(new Error('请先连接共享入口'));
  const requestId = 'agy-' + ++requestSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('等待本机结果超时，请先查看原会话')); }, 195_000);
    pending.set(requestId, { resolve, reject, timer });
    try { send({ type: 'agy-call', sessionId: selected.id, deviceId: selected.deviceId, requestId, op, args, acquire: ['create', 'message', 'stop', 'dequeue'].includes(op) }); }
    catch (err) { clearTimeout(timer); pending.delete(requestId); reject(err); }
  });
}
async function loadQueue() {
  if (!attached || selected?.kind !== 'chat' || sending || queueWorking) return;
  const gen = generation, request = ++queueRequest;
  try {
    const value = await call('queue');
    if (!Array.isArray(value)) throw new Error('本机返回的排队状态无效');
    if (gen === generation && request === queueRequest) queue.show(value);
  } catch (err) {
    if (gen === generation && request === queueRequest) error('排队消息同步失败：' + err.message);
  }
}
async function queueAction(message, action) {
  if (sending || queueWorking) return;
  if (!attached || selected?.kind !== 'chat' || !selected.writable || busy) {
    error('当前无法调整排队消息，请检查连接和操作权限');
    return;
  }
  if (action === 'now') { await submitPrompt(true, message); return; }
  if (action === 'edit' && $('prompt').value.trim()) {
    error('请先发送或清空输入框中的草稿，再编辑排队消息');
    return;
  }
  const gen = generation;
  queueRequest++;
  queueWorking = true; controls(); error();
  try {
    await call('dequeue', { messageId: message.id });
    if (gen !== generation) return;
    queue.drop(message.id);
    if (action === 'edit') { $('prompt').value = message.text; sizePrompt(); $('prompt').focus(); }
  } catch (err) { if (gen === generation) error(err.message); }
  finally { if (gen === generation) { queueWorking = false; controls(); } }
}
function replacedLog(version) {
  if (!historyVersion) return false;
  const [inode, size] = historyVersion.split(':');
  const [newInode, newSize] = version.split(':');
  return inode !== newInode || Number(newSize) < Number(size) ||
    (Number(newSize) === Number(size) && version !== historyVersion);
}
async function refresh(older = false, force = false) {
  if (!attached || selected?.kind !== 'chat' || (older && !before)) return;
  if (reading) { forceRefresh ||= force; return; }
  const gen = generation;
  reading = true;
  try {
    const page = await call('history', older ? { before } : { version: force ? undefined : historyVersion || undefined });
    if (gen !== generation) return;
    // Never merge an older page from a replaced log into the displayed history.
    if (older && replacedLog(page.version)) { forceRefresh = true; return; }
    const list = $('messages');
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    const height = list.scrollHeight;
    let firstPage = !historyVersion;
    // A replaced/truncated log or a gap after sleep requires a new paging cursor.
    if (!page.unchanged && !older && (replacedLog(page.version) || page.before > previousEnd)) {
      messages.clear(); historyVersion = '';
      liveSnapshot = null;
      firstPage = true;
    }
    if (!page.unchanged && (!historyVersion || older)) before = page.before;
    if (!page.unchanged && !older) {
      historyVersion = page.version;
      previousEnd = page.end;
      for (const offset of messages.keys()) {
        if (offset >= (page.before || 0)) messages.delete(offset);
      }
    }
    for (const row of page.messages || []) messages.set(row.offset, row);
    if (!older) {
      // A stale live overlay must not hide a newer completed transcript after
      // the runtime disconnects. Its failure is reported below.
      liveSnapshot = page.live || null;
      if (page.runStatus) selected.runStatus = page.runStatus;
    }
    // The latest turn can span several byte pages of raw tool output. Load its
    // user boundary so the sidebar count and file summary cover the whole turn.
    while (!older && before && ![...messages.values()].some(row => row.role === '你')) {
      const earlier = await call('history', { before });
      if (gen !== generation) return;
      if (replacedLog(earlier.version)) { forceRefresh = true; return; }
      before = earlier.before;
      for (const row of earlier.messages) messages.set(row.offset, row);
    }
    if (optimistic && [...messages.values(), ...(liveSnapshot?.rows || [])].some(r => r.role === '你' && r.text.trim() === optimistic.text.trim() && (!r.at || r.at >= optimistic.at - 5000))) {
      optimistic = null;
    }
    if (page.timingError) error(page.timingError);
    if (page.live?.truncated) error('实时记录过大，当前显示最近步骤；较早内容可通过历史记录查看');
    drawMessages();
    controls();
    $('older').hidden = !before;
    if (older) list.scrollTop += list.scrollHeight - height;
    else if (atEnd || firstPage) list.scrollTop = list.scrollHeight;
    syncScrollUi();
  } catch (err) { if (gen === generation) error(err.message); }
  finally {
    if (gen === generation) {
      reading = false;
      if (forceRefresh) { forceRefresh = false; void refresh(false, true); }
    }
  }
}
function closePanel() {
  panelGeneration++;
  unmount?.();
  unmount = panel = null;
  $('entry-form').hidden = true;
}

function openPanel(args) {
  if (!panel || !owned) return;
  $('entry-form').hidden = true;
  $('status').textContent = '';
  unmount = mountPanel($('plugin'), panel, args, call, error);
}

async function showPlugin() {
  const gen = ++panelGeneration;
  $('status').textContent = '正在读取本机插件页面…';
  try {
    const page = await call('panel');
    if (gen !== panelGeneration) return;
    while (page.html.length < page.length) {
      const chunk = await call('panel', { offset: page.html.length, version: page.version });
      if (gen !== panelGeneration) return;
      if (!chunk.html) throw new Error('插件页面分片为空');
      page.html += chunk.html;
    }
    panel = page;
    if (panel.tool.inputSchema.required?.length) {
      $('status').textContent = '填写插件声明的必填参数后打开';
      $('entry-schema').textContent = JSON.stringify(panel.tool.inputSchema, null, 2);
      $('entry-args').value = '{}';
      $('entry-form').hidden = false;
    } else openPanel({});
  } catch (err) {
    if (gen === panelGeneration) { $('status').textContent = ''; error(err.message); }
  }
}

$('entry-form').onsubmit = event => {
  event.preventDefault();
  try {
    const args = JSON.parse($('entry-args').value);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('请填写 JSON 对象');
    error();
    openPanel(args);
  } catch (err) { error(err.message); }
};
function handle(msg) {
  if (msg.type === 'catalog') renderCatalog(msg.devices);
  else if (msg.type === 'attached' && msg.sessionId === selected?.id && msg.deviceId === selected.deviceId) {
    attached = true;
    void loadModels(); controls();
    if (selected.kind === 'chat') {
      void refresh();
      void loadQueue();
      // Live trajectory text advances independently of the persisted file version.
      // refresh serializes requests, so slow hosts never accumulate overlapping polls.
      poll = setInterval(() => { if (!document.hidden) void refresh(); }, 700);
      queueTimer = setInterval(() => { if (!sending) void loadQueue(); }, 4000);
    }
    else if (selected.kind === 'plugin') $('status').textContent = '打开本机插件面板后可操作';
  } else if (msg.type === 'control') {
    if (!attached || (msg.sessionId && (msg.sessionId !== selected?.id || msg.deviceId !== deviceId))) return;
    const changed = owned !== msg.owned;
    owned = msg.owned; busy = msg.busy; controls();
    if (changed && attached && selected?.kind === 'plugin') {
      if (owned) { error(); void showPlugin(); }
      else { closePanel(); $('status').textContent = '打开本机插件面板后可操作'; }
    }
  }
  else if (msg.type === 'detached') { choose(null, true); error(msg.reason); }
  else if (msg.type === 'error') error(msg.error);
  else if (msg.type === 'agy-result') {
    const req = pending.get(msg.requestId);
    if (!req) return;
    pending.delete(msg.requestId); clearTimeout(req.timer);
    if (msg.error) req.reject(new Error(msg.error)); else req.resolve(msg.value);
  }
}
async function connect() {
  try {
    const res = await fetch('/api/session');
    if (!(await res.json()).authenticated) { location.replace('/?next=agy'); return; }
    const url = new URL('/connect/web', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url);
    socket.onopen = () => error();
    socket.onmessage = event => { try { handle(JSON.parse(event.data)); } catch (err) { error(err.message); } };
    socket.onclose = () => {
      choose(null); renderCatalog([]);
      error('连接已断开，已发送的操作请查看本机结果。');
      retry = setTimeout(connect, 2500);
    };
  } catch (err) { error(err.message); retry = setTimeout(connect, 2500); }
}
$('back').onclick = () => {
  const target = [...catalog.values()].find(item => item.kind === 'project' && item.projectId === selected?.projectId);
  choose(target || catalog.get(targetPicker.value), true, { record: false });
};
$('refresh').onclick = () => {
  if (socket?.readyState === WebSocket.OPEN) send({ type: 'list' });
  void loadModels();
  if (attached && selected?.kind === 'chat') void refresh(false, true);
};
$('sidebar-toggle').onclick = () => {
  if (!desktop.matches) {
    if (browsing && selected) {
      browsing = false;
      shell.dataset.view = 'active';
    } else $('back').click();
    return;
  }
  sidebarOpen = !sidebarOpen;
  syncSidebar();
  try { localStorage.setItem('remote-ssh-agy-sidebar', sidebarOpen ? 'open' : 'collapsed'); } catch { /* ignore */ }
};
function toggleSearch(forceOpen) {
  const fromChat = !desktop.matches && !browsing;
  if (fromChat) $('back').click();
  if (desktop.matches && !sidebarOpen) {
    sidebarOpen = true;
    syncSidebar();
  }
  const wrap = $('search-wrap');
  const open = forceOpen !== undefined ? forceOpen : wrap.hidden;
  wrap.hidden = !open;
  $('search-toggle').setAttribute('aria-expanded', String(open));
  if (!open) {
    $('search').value = '';
    showTree();
  } else {
    $('search').focus();
    $('search').select();
  }
}
$('search-toggle').onclick = () => toggleSearch();
$('search-clear').onclick = () => {
  $('search').value = '';
  showTree();
  $('search').focus();
};
$('search').oninput = showTree;
$('new-chat').onclick = () => {
  const target = [...catalog.values()].find(item => item.kind === 'project' && item.projectId === selected?.projectId);
  choose(target || catalog.get(targetPicker.value));
  $('prompt').focus();
};
function sizePrompt() {
  const prompt = $('prompt');
  prompt.style.height = 'auto';
  prompt.style.height = prompt.scrollHeight + 'px';
}
$('prompt').oninput = () => { sizePrompt(); controls(); };
window.addEventListener('resize', sizePrompt);
$('prompt').onkeydown = event => {
  if (event.key === 'Alt') { altHeld = true; controls(); }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && (desktop.matches || event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    submitPrompt(event.altKey);
  }
};
$('prompt').onkeyup = event => { if (event.key === 'Alt') { altHeld = false; controls(); } };
window.addEventListener('blur', () => { if (altHeld) { altHeld = false; controls(); } });

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === '\\') {
    event.preventDefault();
    $('sidebar-toggle').click();
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    toggleSearch(true);
  } else if (event.key === 'Escape') {
    if (!$('overview').hidden && !desktop.matches) {
      overviewOpen = false;
      overview();
    } else if (document.activeElement === $('search') && $('search').value) {
      $('search').value = '';
      showTree();
    }
  }
});

function theme(value) {
  const light = value === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]').content = light ? '#f0f1f5' : '#20222a';
  $('theme-icon').setAttribute('href', light ? '#i-moon' : '#i-sun');
  $('theme-toggle').title = light ? '切换为深色' : '切换为浅色';
  window.dispatchEvent(new Event('agy-theme'));
}
try { theme(localStorage.getItem('remote-ssh-theme')); }
catch { theme('dark'); }
$('theme-toggle').onclick = () => {
  const btn = $('theme-toggle');
  btn.classList.remove('theme-spin');
  void btn.offsetWidth;
  btn.classList.add('theme-spin');
  theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  try { localStorage.setItem('remote-ssh-theme', document.documentElement.dataset.theme); }
  catch { error('主题已切换；此浏览器无法保存偏好'); }
};
$('older').onclick = () => refresh(true);
$('control').onclick = () => { try { send({ type: 'control', deviceId: selected.deviceId, sessionId: selected.id, acquire: !owned }); } catch (err) { error(err.message); } };
$('stop').onclick = async () => {
  if ($('stop').disabled) return;
  const gen = generation;
  stopping = true; error(); controls();
  try {
    await call('stop');
    if (gen === generation) showToast('已请求停止，等待本机确认');
  } catch (err) { if (gen === generation) error(err.message); }
  finally { if (gen === generation) { stopping = false; controls(); } }
};
async function submitPrompt(now, queued = null) {
  // Queue actions carry their own text. The empty composer's disabled button
  // must never decide whether an already queued message can be delivered.
  if (!attached || !selected?.writable || busy || sending || queueWorking || nextChat) return;
  const gen = generation, text = queued?.text ?? $('prompt').value;
  if (!text.trim()) return;
  if (!picker.value) { error('请先选择可用模型，排队消息仍保留'); return; }
  // Discard snapshots requested before this mutation so they cannot bring back
  // a removed item or erase a newly queued local acknowledgement.
  queueRequest++;
  const draft = selected.kind === 'project';
  // A turn already in flight keeps the composer open: queue behind it, or interrupt it.
  const delivery = queued ? 'now' : !draft && selected.runStatus === 'CASCADE_RUN_STATUS_RUNNING' ? (now ? 'now' : 'queue') : undefined;
  sending = true; error();
  controls();
  try {
    if (queued) {
      const currentQueue = await call('queue');
      if (gen !== generation) return;
      if (!Array.isArray(currentQueue)) throw new Error('本机返回的排队状态无效');
      // Like the official beforeSend hook, skip a message already consumed by
      // the agent while this tab was waiting for its next queue snapshot.
      if (!currentQueue.some(message => message.id === queued.id)) {
        queue.drop(queued.id);
        showToast('该排队消息已被处理，已同步队列');
        return;
      }
    }
    // A queued follow-up belongs on the queue card until it is actually sent.
    if (!draft && delivery !== 'queue') {
      optimistic = { text, at: Date.now() };
      drawMessages();
      $('messages').scrollTop = $('messages').scrollHeight;
    }
    if (!queued) {
      $('prompt').value = '';
      $('prompt').style.height = '';
    }
    const args = { text, model: picker.value, ...(delivery && { delivery }) };
    const value = await call(draft ? 'create' : 'message', args);
    if (gen !== generation) return;
    if (queued) {
      // Official Send Now submits first, then deletes the old queued copy only
      // after acceptance. A failed send leaves the original message retryable.
      queue.markSent(queued.id);
      try {
        await call('dequeue', { messageId: queued.id });
        if (gen === generation) queue.drop(queued.id);
      } catch (err) {
        if (gen === generation) error('消息已发送，但排队副本移除失败，请删除该排队项以避免再次发送：' + err.message);
      }
      if (gen !== generation) return;
    }
    if (delivery === 'queue') { queue.add(text); showToast('已排队，当前执行结束后发送'); }
    else if (delivery) showToast('已打断当前执行并发送');
    if (draft) {
      if (!value?.id) throw new Error('未收到新会话 ID，请先在 Mac 查看');
      nextChat = value.id;
      modelChoices.set(JSON.stringify([deviceId, nextChat]), args.model);
      createTimer = setTimeout(() => {
        nextChat = null;
        error('Mac 已创建会话，目录仍在同步，请返回项目列表查看。');
        controls();
      }, 30_000);
      renderCatalog(devices);
    } else await refresh(false, true);
  } catch (err) {
    if (gen === generation) {
      if (!draft) {
        optimistic = null;
        if (!queued && !$('prompt').value) { $('prompt').value = text; sizePrompt(); }
        drawMessages();
      }
      error(err.message);
    }
  }
  finally {
    if (gen === generation) {
      sending = false; controls();
      if (delivery === 'queue') void loadQueue();
    }
  }
}
$('compose').onsubmit = event => { event.preventDefault(); void submitPrompt(false); };
$('send-now').onclick = () => submitPrompt(true);
window.addEventListener('pagehide', () => { clearTimeout(retry); if (socket) { socket.onclose = null; socket.close(); } });
connect();
