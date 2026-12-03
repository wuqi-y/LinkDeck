import { terminalKey, normalizeInput, ctrlSequence, QUICK_SEQUENCES } from './keyboard.mjs';
import { mergeHistory } from './scrollback.mjs';

const $ = id => document.getElementById(id);
const MOBILE_QUERY = '(max-width: 820px)';
const STORAGE_KEYS = {
  theme: 'remote-ssh-theme',
  sidebarCollapsed: 'remote-ssh-sidebar-collapsed',
  enterMode: 'remote-ssh-enter-mode',
  moreKeys: 'remote-ssh-more-keys',
  fontSize: 'remote-ssh-font-size',
};

const specialKeyButtons = [...document.querySelectorAll('#special-keys button')];
const inputButtons = [...specialKeyButtons, $('send-text'), $('execute')];

let socket = null;
let retryTimer = null;
let attempt = 0;
let loggedIn = false;
let devices = [];
let selected = null;
let attached = false;
let owned = false;
let busy = false;
let attaching = false;
let pendingScreen = null;
let displayedHistory = null;
let drawing = false;
let lastCatalog = '';
let followOutput = true;
let stickyCtrl = false;
let visibleSessions = [];
let toastTimer = null;
let feedbackTimer = null;

const pendingInputs = new Map();
const commandHistory = [];
let historyIndex = -1;
let draftBeforeHistory = '';

let enterSubmits = readPref(STORAGE_KEYS.enterMode) === 'enter';
let moreKeysOpen = readPref(STORAGE_KEYS.moreKeys) === '1';
const savedFontSize = Number(readPref(STORAGE_KEYS.fontSize));
let fontSize = clampFontSize(savedFontSize || (isMobile() ? 11.5 : 13.5));
let lastScreenCols = 0;

try {
  selected = JSON.parse(sessionStorage.getItem('remote-selection') || 'null');
} catch (error) {
  console.warn('无法读取上次选择的会话：', error.message);
}

function readPref(key) {
  try { return localStorage.getItem(key); }
  catch { return null; }
}

function writePref(key, value) {
  try { localStorage.setItem(key, value); }
  catch { /* ignore storage errors in private browsing */ }
}

function clampFontSize(value) {
  return Math.min(22, Math.max(8, Math.round(value * 2) / 2));
}

function isMobile() {
  return window.matchMedia(MOBILE_QUERY).matches;
}

function vibrate(ms = 6) {
  if (typeof navigator.vibrate === 'function') navigator.vibrate(ms);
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
  }, 2400);
}

function flashCopied(button) {
  if (!button) return;
  button.classList.remove('btn-copied');
  void button.offsetWidth;
  button.classList.add('btn-copied');
  clearTimeout(button._copyTimer);
  button._copyTimer = setTimeout(() => button.classList.remove('btn-copied'), 1200);
}

function setInputFeedback(message = '', autoClear = false) {
  $('input-feedback').textContent = message;
  clearTimeout(feedbackTimer);
  if (autoClear && message) {
    feedbackTimer = setTimeout(() => { $('input-feedback').textContent = ''; }, 2400);
  }
}

function notice(message = '') {
  $('notice-text').textContent = message;
  $('notice').hidden = !message;
}

function connectionStatus(text, state = 'connecting') {
  const el = $('connection-status');
  el.textContent = text;
  el.className = `status-pill ${state}`;
}

function persistSelection() {
  try { sessionStorage.setItem('remote-selection', JSON.stringify(selected)); }
  catch (error) { notice(`无法保存会话选择：${error.message}`); }
}

function applyTheme(theme) {
  const light = theme === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f7f9fb' : '#0b0e13');
  $('theme-toggle').querySelector('.icon-sun').hidden = light;
  $('theme-toggle').querySelector('.icon-moon').hidden = !light;
  $('theme-toggle').title = light ? '切换到深色模式' : '切换到浅色模式';
}

function applyFontSize(nextSize, persist = true) {
  fontSize = clampFontSize(nextSize);
  document.querySelector('.main-panel').style.setProperty('--term-font-size', `${fontSize}px`);
  $('font-fit').textContent = String(fontSize);
  $('font-dec').disabled = fontSize <= 8;
  $('font-inc').disabled = fontSize >= 22;
  if (persist) writePref(STORAGE_KEYS.fontSize, String(fontSize));
}

function applyEnterMode() {
  $('enter-mode-label').textContent = enterSubmits ? '↵ 直接执行' : 'Ctrl+↵ 执行';
  $('execute-kbd').textContent = enterSubmits ? '↵' : 'Ctrl+↵';
  $('enter-mode').title = enterSubmits ? '当前 Enter 直接执行，Shift+Enter 换行；点击切换' : '当前 Ctrl/⌘+Enter 执行，Enter 换行；点击切换';
}

function setStickyCtrl(active) {
  stickyCtrl = active && owned && attached;
  $('sticky-ctrl').setAttribute('aria-pressed', String(stickyCtrl));
  $('sticky-ctrl-badge').hidden = !stickyCtrl;
}

function setMoreKeys(open) {
  moreKeysOpen = open;
  $('more-keys').hidden = !open;
  $('toggle-more-keys').setAttribute('aria-expanded', String(open));
  $('toggle-more-keys').textContent = open ? '收起' : '更多';
  writePref(STORAGE_KEYS.moreKeys, open ? '1' : '0');
}

function setDrawerOpen(open) {
  const workspace = $('workspace');
  if (isMobile()) {
    workspace.classList.toggle('drawer-open', open);
    $('drawer-backdrop').hidden = !open;
    $('drawer-toggle').setAttribute('aria-expanded', String(open));
    if (open) setTimeout(() => $('session-search').focus(), 60);
  } else {
    const collapsed = !open;
    workspace.classList.toggle('sidebar-collapsed', collapsed);
    $('drawer-toggle').setAttribute('aria-expanded', String(!collapsed));
    writePref(STORAGE_KEYS.sidebarCollapsed, collapsed ? '1' : '0');
  }
}

function syncViewport() {
  const vv = window.visualViewport;
  const height = vv ? vv.height : window.innerHeight;
  const offsetTop = vv ? vv.offsetTop : 0;
  document.documentElement.style.setProperty('--vvh', `${Math.round(height)}px`);
  document.documentElement.style.setProperty('--vvo', `${Math.round(offsetTop)}px`);
}

function resizeComposer() {
  const box = $('composer');
  box.style.height = 'auto';
  const max = Math.max(96, Math.round(window.innerHeight * 0.22));
  const next = Math.min(box.scrollHeight, max);
  box.style.height = `${next}px`;
  box.style.overflowY = box.scrollHeight > max ? 'auto' : 'hidden';
  $('composer-clear').hidden = !box.value.length || box.disabled;
}

function updateHistoryButtons() {
  const allowed = Boolean(socket?.readyState === WebSocket.OPEN && attached && owned);
  $('history-prev').disabled = !allowed || !commandHistory.length || historyIndex === 0;
  $('history-next').disabled = !allowed || historyIndex === -1;
}

function updateScrollBottomButton() {
  const terminal = $('terminal');
  const show = Boolean(!$('grid').hidden && !followOutput && terminal.scrollHeight - terminal.clientHeight > 24);
  $('scroll-bottom').hidden = !show;
}

function updateControls() {
  const online = socket?.readyState === WebSocket.OPEN;
  const allowed = Boolean(online && attached && owned);
  inputButtons.forEach(button => { button.disabled = !allowed; });
  $('special-keys').hidden = !allowed;
  $('readonly-bar').hidden = !online || !attached || owned || busy;
  $('terminal').classList.toggle('interactive', allowed);
  $('composer').disabled = !allowed;
  $('control').disabled = !online || !attached || busy;
  $('control').textContent = owned ? '释放输入' : busy ? '他人控制中' : '接管输入';
  $('control').classList.toggle('owned', owned);
  $('copy-screen').disabled = $('grid').hidden;
  $('mobile-session-trigger').classList.toggle('attached', attached);
  document.querySelector('.terminal-meta').classList.toggle('owned', allowed);
  $('control-state').textContent = !attached ? '尚未连接会话' : owned ? '键盘已接管' : busy ? '只读 · 其他页面正在输入' : '只读模式';
  $('composer').placeholder = allowed
    ? (enterSubmits ? '输入命令，Enter 执行 / Shift+↵ 换行…' : '输入命令，Ctrl+↵ 或 ⌘+↵ 执行…')
    : '接管输入后可编辑命令或发送快捷键';
  if (!allowed) setStickyCtrl(false);
  else setMoreKeys(moreKeysOpen);
  resizeComposer();
  updateHistoryButtons();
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
  updateScrollBottomButton();
}

function selectSession(device, session) {
  if (attached && device.id === selected?.deviceId && session.id === selected?.sessionId) {
    if (isMobile()) setDrawerOpen(false);
    $('terminal').focus();
    return;
  }
  selected = { deviceId: device.id, sessionId: session.id };
  persistSelection();
  clearAttachment();
  notice('');
  displayedHistory = null;
  $('scrollback').textContent = '';
  $('scrollback').hidden = true;
  $('screen').textContent = '';
  $('grid').hidden = true;
  $('screen-meta').textContent = '';
  $('screen-meta').hidden = true;
  $('empty-title').textContent = '正在同步屏幕…';
  $('empty-subtitle').textContent = `${device.name} / ${session.title}`;
  $('browse-sessions').hidden = true;
  $('empty-screen').hidden = false;
  $('composer').value = '';
  followOutput = true;
  if (isMobile()) setDrawerOpen(false);
  renderCatalog(true);
  tryAttach();
}

function tryAttach() {
  if (!selected || attached || attaching || socket?.readyState !== WebSocket.OPEN) return;
  const device = devices.find(item => item.id === selected.deviceId && item.status === 'ready');
  const session = device?.sessions.find(item => item.id === selected.sessionId);
  if (!session) return;
  attaching = send({ type: 'attach', ...selected });
}

function label(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function renderCatalog(force = false) {
  const query = $('session-search').value.trim().toLowerCase();
  $('search-clear').hidden = !query;
  const signature = JSON.stringify([devices, selected, query]);
  if (!force && signature === lastCatalog) return;
  lastCatalog = signature;

  const list = $('device-list');
  list.replaceChildren();
  visibleSessions = [];

  const totalSessions = devices.reduce((sum, device) => sum + device.sessions.length, 0);
  $('device-count').textContent = `${devices.length} 台 / ${totalSessions} 会话`;
  $('drawer-badge').textContent = String(totalSessions);
  $('drawer-badge').hidden = totalSessions === 0;

  let activeMatched = false;

  if (!devices.length) {
    const empty = label('p', 'device-note', '暂无在线设备。请在 Mac 上打开 LinkDeck 客户端并连接到当前服务。');
    list.append(empty);
  }

  for (const device of devices) {
    const group = document.createElement('section');
    group.className = 'device';

    const heading = label('div', `device-heading ${device.status !== 'ready' ? 'unavailable' : ''}`, device.name);
    heading.append(label('span', 'device-session-total', `${device.sessions.length}`));
    group.append(heading);

    if (!device.sessions.length || device.status !== 'ready') {
      const detail = label(
        'p',
        'device-note',
        device.status === 'ready' ? '暂无会话，请在 iTerm2 中打开终端。' : device.detail || '正在连接 iTerm2…',
      );
      group.append(detail);
    }

    let previousWindow;
    let previousTab;
    let pane = 0;
    let windowHeading;
    let tabHeading;
    let matches = 0;

    for (const session of device.sessions) {
      if (previousWindow !== session.window) {
        previousWindow = session.window;
        previousTab = undefined;
        windowHeading = label('h3', 'window-heading', `窗口 ${session.window}`);
      }
      if (previousTab !== session.tab) {
        previousTab = session.tab;
        pane = 0;
        tabHeading = label('h4', 'tab-heading', session.tabTitle || `标签 ${session.tab}`);
        tabHeading.prepend(label('span', 'tab-index', session.tab.padStart(2, '0')));
      }
      pane++;
      const path = session.cwd || '目录未上报';
      const active = selected?.deviceId === device.id && selected?.sessionId === session.id;
      if (active) {
        activeMatched = true;
        $('session-title').textContent = session.title;
        $('session-path').textContent = path;
        $('session-location').textContent = `${device.name} / 窗口 ${session.window} / ${session.tabTitle || `标签 ${session.tab}`} / 分屏 ${pane}`;
        $('mobile-session-label').textContent = session.title;
      }

      if (query && ![device.name, session.tabTitle, session.title, session.cwd].some(value => value?.toLowerCase().includes(query))) {
        continue;
      }

      if (!windowHeading.parentNode) group.append(windowHeading);
      if (!tabHeading.parentNode) group.append(tabHeading);
      matches++;

      const hotkeyIndex = visibleSessions.length + 1;
      if (device.status === 'ready') visibleSessions.push({ device, session });

      const button = document.createElement('button');
      button.type = 'button';
      button.className = active ? 'session-item selected' : 'session-item';
      button.setAttribute('aria-pressed', String(active));
      button.disabled = device.status !== 'ready';
      button.title = `${session.title}\n${path}`;
      button.append(
        label('span', 'pane-index', String(pane)),
        label('strong', '', session.title),
        label('small', 'path', path),
      );
      if (hotkeyIndex <= 9 && device.status === 'ready') {
        button.append(label('kbd', 'kbd session-hotkey', `⌥${hotkeyIndex}`));
      }
      button.addEventListener('click', () => selectSession(device, session));
      group.append(button);
    }

    if (matches || !query) list.append(group);
  }

  if (query && !list.childElementCount) {
    list.append(label('p', 'device-note', '没有匹配的终端会话，请换个关键词试试。'));
  }

  if (!activeMatched && !attached) {
    $('session-title').textContent = '选择终端';
    $('session-path').textContent = '';
    $('session-location').textContent = 'iTerm2';
    $('mobile-session-label').textContent = '选择终端';
    $('empty-title').textContent = totalSessions ? '请选择一个终端会话' : '等待 Mac 设备上线';
    $('empty-subtitle').textContent = totalSessions
      ? '从会话列表中点击任意 iTerm2 分屏即可实时查看屏幕输出。'
      : '请先在 Mac 客户端点击「连接服务」并授权终端。';
    $('browse-sessions').hidden = !totalSessions;
  }
}

function renderLines({ lines, styles }) {
  if (!styles?.length) {
    $('screen').textContent = lines.join('\n');
    return;
  }
  const content = document.createDocumentFragment();
  let index = 0;
  for (const [row, line] of lines.entries()) {
    let offset = 0;
    while (styles[index]?.[0] === row) {
      const [, start, end, fg, bg, flags] = styles[index++];
      content.append(line.slice(offset, start));
      const span = label('span', '', line.slice(start, end));
      span.style.color = fg;
      span.style.backgroundColor = bg;
      if (flags & 1) span.style.fontWeight = 'bold';
      if (flags & 2) span.style.fontStyle = 'italic';
      if (flags & 4) span.style.opacity = '0.65';
      content.append(span);
      offset = end;
    }
    content.append(line.slice(offset) + (row < lines.length - 1 ? '\n' : ''));
  }
  $('screen').replaceChildren(content);
}

function drawScreen(screen) {
  if (!attached || selected?.deviceId !== screen.deviceId || selected?.sessionId !== screen.sessionId) return;
  // Merge before coalescing paints so two frames in one animation tick keep both suffixes.
  const history = mergeHistory(pendingScreen ? pendingScreen.history : displayedHistory, screen.history);
  pendingScreen = { ...screen, history };
  if (drawing) return;
  drawing = true;
  requestAnimationFrame(() => {
    drawing = false;
    const frame = pendingScreen;
    pendingScreen = null;
    if (!frame || !attached) return;
    const terminal = $('terminal');
    const oldScrollTop = terminal.scrollTop;
    const lineShift = displayedHistory && frame.history ? displayedHistory.first - frame.history.first : 0;
    if (frame.history !== displayedHistory) {
      const lines = frame.history?.lines;
      // A final newline gives a trailing empty history row its own line box.
      $('scrollback').textContent = lines?.length ? lines.join('\n') + '\n' : '';
      $('scrollback').hidden = !lines?.length;
      displayedHistory = frame.history;
    }
    // Render terminal contents as text only: shell output cannot inject HTML or scripts.
    renderLines(frame);
    $('grid').style.setProperty('--column', String(frame.cursor.x));
    $('grid').style.setProperty('--row', String(frame.cursor.y));
    $('grid').hidden = false;
    $('empty-screen').hidden = true;
    $('copy-screen').disabled = false;
    if (followOutput) terminal.scrollTop = terminal.scrollHeight;
    else if (lineShift) {
      const lineHeight = parseFloat(getComputedStyle($('grid')).lineHeight);
      terminal.scrollTop = oldScrollTop + lineShift * lineHeight;
    }
    $('screen-meta').textContent = `${frame.cols} × ${frame.rows}`;
    $('screen-meta').hidden = false;
    lastScreenCols = frame.cols;
    updateScrollBottomButton();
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
    case 'control': {
      if (!attached) return;
      const acquired = message.owned && !owned;
      const released = !message.owned && owned;
      owned = message.owned;
      busy = message.busy;
      updateControls();
      if (acquired) {
        toast('已接管终端输入', 'success');
        $('composer').focus();
      } else if (released && !busy) {
        toast('已释放输入控制权');
      }
      break;
    }
    case 'screen':
      drawScreen(message);
      break;
    case 'detached':
      clearAttachment();
      notice(`${message.reason}。屏幕内容可能已过期。`);
      break;
    case 'input-result':
      if (!pendingInputs.has(message.requestId)) return;
      clearTimeout(pendingInputs.get(message.requestId));
      pendingInputs.delete(message.requestId);
      if (message.error) {
        notice(message.error);
        $('input-status').textContent = '输入未确认，请查看终端';
        setInputFeedback('发送失败');
      } else {
        $('input-status').textContent = pendingInputs.size ? `等待确认 ${pendingInputs.size}` : '输入已交给 iTerm2';
        setInputFeedback(pendingInputs.size ? `等待确认 ${pendingInputs.size}` : '已送达', !pendingInputs.size);
      }
      break;
    case 'error':
      attaching = false;
      notice(message.error);
      break;
    default:
      throw new Error('未知的 Server 消息');
  }
}

function connect() {
  if (!loggedIn) return;
  clearTimeout(retryTimer);
  connectionStatus(attempt ? '正在重连' : '连接中', 'connecting');
  const url = new URL('/connect/web', window.location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(url);
  socket = current;
  current.addEventListener('open', () => {
    if (socket !== current) return;
    attempt = 0;
    connectionStatus('已连接', 'online');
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
    connectionStatus('已断开', 'error');
    if (pendingInputs.size) {
      notice('连接断开，部分输入结果未知。重连后请查看终端；系统不会重复发送。');
      clearPendingInputs();
    } else {
      notice('连接已断开，屏幕可能已过期。正在等待重连。');
    }
    if (!loggedIn) return;
    if (event.code === 4001) { showLogin('登录已过期，请重新输入 Web 访问密钥'); return; }
    if (event.code === 1006) {
      try {
        const response = await fetch('/api/session');
        const session = await response.json();
        if (socket !== current || !loggedIn) return;
        if (!session.authenticated) { showLogin('请重新登录'); return; }
      } catch (error) {
        connectionStatus(`等待网络：${error.name}`, 'connecting');
      }
    }
    if (socket === current && loggedIn) {
      retryTimer = setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(attempt++, 4)));
    }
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
  if (new URLSearchParams(location.search).get('next') === 'agy') { location.replace('/agy'); return; }
  loggedIn = true;
  $('login').hidden = true;
  $('workspace').hidden = false;
  if (!isMobile() && readPref(STORAGE_KEYS.sidebarCollapsed) === '1') {
    $('workspace').classList.add('sidebar-collapsed');
  }
  renderCatalog();
  connect();
}

function input(text) {
  if (!owned || !attached) { notice('请先接管当前会话的输入'); return false; }
  if (!text || new TextEncoder().encode(text).length > 16 * 1024) {
    notice('每次输入需为 1 字节至 16 KiB');
    return false;
  }
  if (pendingInputs.size >= 32) { notice('请等待前面的输入确认'); return false; }
  const requestId = [...crypto.getRandomValues(new Uint8Array(16))]
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');
  if (!send({ type: 'input', requestId, text })) return false;
  const timer = setTimeout(() => {
    pendingInputs.delete(requestId);
    notice('输入确认超时，执行结果未知。请查看终端；系统不会重复发送。');
    $('input-status').textContent = '输入未确认';
    setInputFeedback('确认超时');
  }, 12_000);
  pendingInputs.set(requestId, timer);
  $('input-status').textContent = '正在发送…';
  setInputFeedback('发送中…');
  return true;
}

function recordHistory(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return;
  if (commandHistory[commandHistory.length - 1] !== raw) {
    commandHistory.push(raw);
    if (commandHistory.length > 50) commandHistory.shift();
  }
  historyIndex = -1;
  draftBeforeHistory = '';
  updateHistoryButtons();
}

function navigateHistory(direction) {
  if (!commandHistory.length) return;
  const box = $('composer');
  if (direction < 0) {
    if (historyIndex === -1) {
      draftBeforeHistory = box.value;
      historyIndex = commandHistory.length - 1;
    } else if (historyIndex > 0) {
      historyIndex--;
    }
    box.value = commandHistory[historyIndex];
  } else {
    if (historyIndex === -1) return;
    if (historyIndex < commandHistory.length - 1) {
      historyIndex++;
      box.value = commandHistory[historyIndex];
    } else {
      historyIndex = -1;
      box.value = draftBeforeHistory;
    }
  }
  resizeComposer();
  updateHistoryButtons();
  box.focus();
}

function sendComposer(execute) {
  const raw = $('composer').value;
  const value = normalizeInput(raw);
  if (!value && !execute) return;
  if (input(value + (execute ? '\r' : ''))) {
    if (execute && raw) recordHistory(raw);
    $('composer').value = '';
    historyIndex = -1;
    resizeComposer();
    updateHistoryButtons();
    $('composer').focus();
  }
}

function sendToolbarKey(button) {
  vibrate();
  if (button.dataset.seq) {
    const sequence = QUICK_SEQUENCES[button.dataset.seq];
    if (sequence) {
      input(sequence);
      if (button.dataset.seq === 'ctrl-enter') setInputFeedback('已发送 Ctrl+↵', true);
    }
    setStickyCtrl(false);
  } else if (button.dataset.char) {
    const ch = button.dataset.char;
    const seq = stickyCtrl ? ctrlSequence(ch) : ch;
    if (seq) input(seq);
    setStickyCtrl(false);
  } else if (button.dataset.ctrl) {
    const seq = ctrlSequence(button.dataset.ctrl);
    if (seq) input(seq);
    setStickyCtrl(false);
  } else if (button.dataset.key) {
    const keyName = button.dataset.key;
    const seq = stickyCtrl ? (ctrlSequence(keyName) || terminalKey({ key: keyName })) : terminalKey({ key: keyName });
    if (seq) input(seq);
    setStickyCtrl(false);
  }
  if (!window.matchMedia('(pointer: coarse)').matches) $('terminal').focus();
}

function bindRepeatButton(button) {
  let delayTimer = null;
  let intervalTimer = null;
  let repeated = false;

  const stop = () => {
    clearTimeout(delayTimer);
    clearInterval(intervalTimer);
  };

  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || button.disabled) return;
    repeated = false;
    stop();
    delayTimer = setTimeout(() => {
      repeated = true;
      intervalTimer = setInterval(() => {
        if (button.disabled) { stop(); return; }
        sendToolbarKey(button);
      }, 85);
    }, 360);
  });

  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    button.addEventListener(type, stop);
  }

  button.addEventListener('click', event => {
    if (repeated) {
      event.preventDefault();
      event.stopImmediatePropagation();
      repeated = false;
    }
  });
}

function openShortcutsModal(open) {
  $('shortcuts-modal').hidden = !open;
  if (open) $('shortcuts-close').focus();
}

/* Auth & Session Events */
$('toggle-token').addEventListener('click', () => {
  const field = $('web-token');
  const show = field.type === 'password';
  field.type = show ? 'text' : 'password';
  $('toggle-token').setAttribute('aria-pressed', String(show));
  $('toggle-token').setAttribute('aria-label', show ? '隐藏访问密钥' : '显示访问密钥');
  $('toggle-token').querySelector('.icon-eye').hidden = show;
  $('toggle-token').querySelector('.icon-eye-off').hidden = !show;
});

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('login-button');
  button.disabled = true;
  button.textContent = '正在验证…';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: $('web-token').value.trim() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '登录失败');
    $('web-token').value = '';
    showWorkspace();
  } catch (error) {
    const errEl = $('login-error');
    errEl.textContent = error.message;
    errEl.hidden = false;
    errEl.classList.remove('shake');
    void errEl.offsetWidth;
    errEl.classList.add('shake');
  } finally {
    button.disabled = false;
    button.textContent = '登录工作台';
  }
});

$('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error('退出失败，请检查网络');
    showLogin();
  } catch (error) {
    notice(error.message);
  }
});

/* Sidebar, Drawer & Theme */
$('drawer-toggle').addEventListener('click', () => {
  if (isMobile()) setDrawerOpen(!$('workspace').classList.contains('drawer-open'));
  else setDrawerOpen($('workspace').classList.contains('sidebar-collapsed'));
});
$('mobile-session-trigger').addEventListener('click', () => setDrawerOpen(true));
$('drawer-close').addEventListener('click', () => setDrawerOpen(false));
$('drawer-backdrop').addEventListener('click', () => setDrawerOpen(false));
$('browse-sessions').addEventListener('click', () => {
  if (isMobile()) setDrawerOpen(true);
  else {
    setDrawerOpen(true);
    $('session-search').focus();
  }
});

$('session-search').addEventListener('input', () => renderCatalog());
$('search-clear').addEventListener('click', () => {
  $('session-search').value = '';
  renderCatalog();
  $('session-search').focus();
});

$('theme-toggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  const btn = $('theme-toggle');
  btn.classList.remove('theme-spin');
  void btn.offsetWidth;
  btn.classList.add('theme-spin');
  applyTheme(next);
  writePref(STORAGE_KEYS.theme, next);
  toast(next === 'light' ? '已切换为浅色主题' : '已切换为深色主题');
});

/* Terminal Header & Viewport Actions */
const toggleControl = () => {
  if (!attached || busy) return;
  send({ type: 'control', acquire: !owned });
};

$('control').addEventListener('click', toggleControl);
$('quick-takeover').addEventListener('click', toggleControl);
$('notice-dismiss').addEventListener('click', () => notice(''));

$('font-dec').addEventListener('click', () => {
  applyFontSize(fontSize - 0.5);
  toast(`终端字号 ${fontSize}px`);
});
$('font-inc').addEventListener('click', () => {
  applyFontSize(fontSize + 0.5);
  toast(`终端字号 ${fontSize}px`);
});
$('font-fit').addEventListener('click', () => {
  if (!$('grid').hidden && lastScreenCols > 0) {
    const terminal = $('terminal');
    const style = getComputedStyle(terminal);
    const available = terminal.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const rendered = $('screen').getBoundingClientRect().width;
    if (available > 0 && rendered > 0) {
      const fitted = clampFontSize(fontSize * (available / rendered));
      applyFontSize(Math.min(20, fitted));
      toast(`已适配屏宽 (${fontSize}px)`);
      return;
    }
  }
  applyFontSize(isMobile() ? 11.5 : 13.5);
  toast(`已重置字号 (${fontSize}px)`);
});

$('copy-screen').addEventListener('click', async () => {
  const text = $('screen').textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    flashCopied($('copy-screen'));
    toast('已复制当前终端屏幕内容', 'success');
  } catch {
    notice('浏览器禁止剪贴板写入，请手动选中终端文本复制');
  }
});

$('scroll-bottom').addEventListener('click', () => {
  followOutput = true;
  $('terminal').scrollTop = $('terminal').scrollHeight;
  updateScrollBottomButton();
});

$('terminal').addEventListener('scroll', () => {
  const terminal = $('terminal');
  followOutput = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight < 36;
  updateScrollBottomButton();
});

/* Composer & Toolbar */
$('enter-mode').addEventListener('click', () => {
  enterSubmits = !enterSubmits;
  writePref(STORAGE_KEYS.enterMode, enterSubmits ? 'enter' : 'ctrl-enter');
  applyEnterMode();
  updateControls();
  toast(enterSubmits ? '回车键将直接执行命令（Shift+Enter 换行）' : 'Ctrl/⌘+Enter 执行命令（Enter 换行）');
});

$('input-form').addEventListener('submit', event => {
  event.preventDefault();
  sendComposer(true);
});

$('send-text').addEventListener('click', () => sendComposer(false));
$('composer-clear').addEventListener('click', () => {
  $('composer').value = '';
  resizeComposer();
  $('composer').focus();
});

$('history-prev').addEventListener('click', () => navigateHistory(-1));
$('history-next').addEventListener('click', () => navigateHistory(1));

$('composer').addEventListener('input', () => {
  resizeComposer();
});

$('composer').addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if (stickyCtrl && !event.metaKey && !event.altKey) {
    const seq = ctrlSequence(event.key);
    if (seq) {
      event.preventDefault();
      input(seq);
      setStickyCtrl(false);
      return;
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    sendComposer(!event.shiftKey);
    return;
  }
  if (enterSubmits && event.key === 'Enter' && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    sendComposer(true);
    return;
  }
  if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    navigateHistory(event.key === 'ArrowUp' ? -1 : 1);
  }
});

$('sticky-ctrl').addEventListener('click', () => {
  vibrate();
  setStickyCtrl(!stickyCtrl);
});

$('toggle-more-keys').addEventListener('click', () => {
  vibrate();
  setMoreKeys(!moreKeysOpen);
});

for (const button of specialKeyButtons) {
  if (button.id === 'sticky-ctrl' || button.id === 'toggle-more-keys') continue;
  if (button.classList.contains('key-repeat')) bindRepeatButton(button);
  button.addEventListener('click', () => sendToolbarKey(button));
}

$('terminal').addEventListener('keydown', event => {
  if (!owned) return;
  if (stickyCtrl && !event.metaKey && !event.altKey) {
    const seq = ctrlSequence(event.key);
    if (seq) {
      event.preventDefault();
      input(seq);
      setStickyCtrl(false);
      return;
    }
  }
  const text = terminalKey(event);
  if (text !== null) {
    event.preventDefault();
    input(text);
  }
});

$('terminal').addEventListener('paste', event => {
  if (!owned) return;
  event.preventDefault();
  // Pasting into the screen prepares text for review instead of executing embedded newlines.
  $('composer').value += event.clipboardData.getData('text/plain');
  resizeComposer();
  $('composer').focus();
});

/* Shortcuts Modal & Global Shortcuts */
$('shortcuts-open').addEventListener('click', () => openShortcutsModal(true));
$('shortcuts-close').addEventListener('click', () => openShortcutsModal(false));
$('shortcuts-modal').addEventListener('click', event => {
  if (event.target === $('shortcuts-modal')) openShortcutsModal(false);
});

document.addEventListener('keydown', event => {
  if (!loggedIn || event.isComposing || event.keyCode === 229) return;
  const active = document.activeElement;
  const inTerminal = active === $('terminal') && owned;
  const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA';

  if (event.key === 'Escape') {
    if (!$('shortcuts-modal').hidden) { event.preventDefault(); openShortcutsModal(false); return; }
    if (isMobile() && $('workspace').classList.contains('drawer-open')) { event.preventDefault(); setDrawerOpen(false); return; }
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    if (event.ctrlKey && inTerminal) return;
    event.preventDefault();
    setDrawerOpen(true);
    $('session-search').focus();
    $('session-search').select();
    return;
  }

  if ((event.metaKey && event.key === '\\') || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'b')) {
    event.preventDefault();
    if (isMobile()) setDrawerOpen(!$('workspace').classList.contains('drawer-open'));
    else setDrawerOpen($('workspace').classList.contains('sidebar-collapsed'));
    return;
  }

  if ((event.metaKey && event.key.toLowerCase() === 'j') || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'i')) {
    event.preventDefault();
    toggleControl();
    return;
  }

  if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
    const target = visibleSessions[Number(event.key) - 1];
    if (target) {
      event.preventDefault();
      selectSession(target.device, target.session);
    }
    return;
  }

  if (event.key === '?' && !inInput && !inTerminal && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    openShortcutsModal($('shortcuts-modal').hidden);
  }
});

/* Lifecycle & Viewport Sync */
window.addEventListener('pagehide', () => { loggedIn = false; clearTimeout(retryTimer); socket?.close(); });
window.addEventListener('pageshow', event => { if (event.persisted) initialize(); });
window.addEventListener('online', () => { if (loggedIn && socket?.readyState === WebSocket.CLOSED) connect(); });
window.addEventListener('resize', () => {
  syncViewport();
  if (!isMobile()) {
    $('workspace').classList.remove('drawer-open');
    $('drawer-backdrop').hidden = true;
    $('drawer-toggle').setAttribute('aria-expanded', String(!$('workspace').classList.contains('sidebar-collapsed')));
  } else {
    $('drawer-toggle').setAttribute('aria-expanded', String($('workspace').classList.contains('drawer-open')));
  }
});
window.visualViewport?.addEventListener('resize', syncViewport);
window.visualViewport?.addEventListener('scroll', syncViewport);

async function initialize() {
  applyTheme(readPref(STORAGE_KEYS.theme) || 'dark');
  applyFontSize(fontSize, Boolean(savedFontSize));
  applyEnterMode();
  setMoreKeys(moreKeysOpen);
  syncViewport();
  updateControls();
  try {
    const response = await fetch('/api/session');
    if (!response.ok) throw new Error('无法读取登录状态');
    const session = await response.json();
    if (session.authenticated) showWorkspace();
    else showLogin();
  } catch (error) {
    showLogin(`无法连接 Server：${error.message}`);
  }
}

initialize();
