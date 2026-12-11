import { createStore } from 'zustand/vanilla';
import { createChannel, RequestTimeoutError, type ChannelEnvironment } from '../state/channel.ts';
import { terminalLabel, type ITerm2Status, type Scrollback, type ScrollbackPage, type TerminalKind, type TerminalSession, type TerminalScreen } from '../../shared/terminal.ts';
import { MAX_SCROLL_STEPS, terminalKind, validateInput, validateITerm2Status, validateScreen, validateScrollbackPage, validateSessions, requireId, requireString } from '../../shared/protocol.ts';
import { errorMessage } from '../../shared/errors.ts';
import { MAX_RETAINED_LINES, mergeHistory, prependHistory } from './scrollback.ts';
import { normalizeInput } from './keyboard.ts';
import { rememberDirectory } from './recent-directories.ts';
import { directoryListing } from '../../shared/terminal-directories.ts';

export interface TerminalDevice {
  id: string; name: string; status: string; detail: string; terminal: TerminalKind; sessions: TerminalSession[];
  iterm2?: ITerm2Status;
  directoryPicker?: boolean;
}
export const terminalName = (device?: TerminalDevice, session?: TerminalSession) => terminalLabel(session?.source ?? device?.terminal);
export interface TerminalSelection { deviceId: string; sessionId: string }
export interface TerminalState {
  devices: TerminalDevice[]; selected: TerminalSelection | null; attached: boolean; owned: boolean; busy: boolean;
  frame: (TerminalScreen & { deviceId: string }) | null; history: Scrollback | null; error: string; feedback: string; inputStatus: string;
  draft: string; commands: string[]; historyIndex: number; draftBeforeHistory: string;
  /** An older scrollback page is on its way. */
  loadingOlder: boolean;
  /** The oldest row the host still keeps, once a page has reported it. */
  historyFloor: number | null;
}
const SCROLL_IN_FLIGHT = 3;
export function createTerminal(env?: ChannelEnvironment) {
  const channel = createChannel(env);
  const store = createStore<TerminalState>(() => ({ devices: [], selected: null, attached: false, owned: false, busy: false,
    frame: null, history: null, error: '', feedback: '', inputStatus: '', draft: '', commands: [], historyIndex: -1, draftBeforeHistory: '',
    loadingOlder: false, historyFloor: null }));
  let attaching = false, generation = 0, inputCount = 0, olderRetryAt = 0;
  // Wheel steps for a full-screen program. A few requests may be in flight so the
  // program keeps moving during a gesture; the rest coalesce until one returns.
  let scrollSteps = 0, scrolling = 0, scrollCell: { x?: number; y?: number } = {};
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
  const feedback = (message: string, autoClear = false) => {
    clearTimeout(feedbackTimer);
    store.setState({ feedback: message });
    if (message && autoClear) feedbackTimer = setTimeout(() => store.setState({ feedback: '' }), 2400);
  };
  const reset = () => {
    attaching = false; generation++; inputCount = 0; scrollSteps = 0; scrolling = 0; clearTimeout(feedbackTimer);
    store.setState({ attached: false, owned: false, busy: false, feedback: '', inputStatus: '', loadingOlder: false });
  };
  const attach = () => {
    const { selected, attached, devices } = store.getState();
    if (!selected || attaching || attached || channel.store.getState().connection !== 'online') return;
    if (!devices.find(d => d.id === selected.deviceId && d.status === 'ready')?.sessions.some(s => s.id === selected.sessionId)) return;
    attaching = true;
    try { channel.send({ type: 'attach', ...selected }); }
    catch (error) { attaching = false; throw error; }
  };
  const updateSessions = (devices: TerminalDevice[]) => {
    const { devices: previous, selected } = store.getState();
    let closed = false;
    for (const device of devices) {
      if (device.status !== 'ready') continue;
      const before = previous.find(d => d.id === device.id);
      if (!before) continue;
      const windows = device.terminal === 'powershell';
      const current = new Map(device.sessions.map(s => [s.id, s]));
      for (const session of before.sessions) {
        const next = current.get(session.id);
        if (next?.cwd && next.cwd !== session.cwd) rememberDirectory(device.id, next.cwd, windows);
        if (next || selected?.deviceId !== device.id || selected.sessionId !== session.id) continue;
        if (session.source === 'iterm2' && device.iterm2?.status !== 'ready') continue;
        if (session.cwd) rememberDirectory(device.id, session.cwd, windows);
        closed = true;
      }
    }
    if (closed) {
      // A disappearing session can precede its close acknowledgement. Keep that request pending.
      reset();
      store.setState({ devices, selected: null, frame: null, history: null, historyFloor: null,
        draft: '', draftBeforeHistory: '', historyIndex: -1, error: '' });
    } else {
      store.setState({ devices }); attach();
    }
  };
  channel.store.subscribe((next, prev) => {
    const unconfirmed = next.connection !== prev.connection && inputCount > 0;
    if (next.connection !== prev.connection) { reset(); if (next.connection === 'online') attach(); }
    if (unconfirmed) store.setState({ error: '连接断开，部分输入结果未知。重连后请查看终端；系统不会重复发送。', inputStatus: '输入未确认' });
    else if (next.error) store.setState({ error: next.error });
  });
  channel.subscribe(message => {
    const { selected, attached } = store.getState();
    const matches = message.deviceId === selected?.deviceId && message.sessionId === selected?.sessionId;
    switch (message.type) {
      case 'catalog': {
        if (!Array.isArray(message.devices)) throw new Error('设备目录无效');
        const devices = message.devices.map(d => ({ id: requireId(d.id), name: requireString(d.name, '设备名', 120),
          status: String(d.status), detail: String(d.detail || ''), terminal: terminalKind(d.terminal), sessions: validateSessions(d.sessions),
          directoryPicker: d.directoryPicker === true, ...(d.iterm2 !== undefined && { iterm2: validateITerm2Status(d.iterm2) }) }));
        updateSessions(devices); break;
      }
      case 'attached': if (matches) { attaching = false; store.setState({ attached: true, error: '' }); } break;
      case 'control': if (attached && matches) store.setState({ owned: message.owned === true, busy: message.busy === true }); break;
      case 'screen': if (attached && matches) {
        const frame = { ...validateScreen(message), deviceId: String(message.deviceId) };
        const previous = store.getState();
        // A new width rewraps every row, so loaded pages and the known floor no longer line up.
        const sameWidth = previous.frame?.cols === frame.cols;
        store.setState({ frame, history: mergeHistory(previous.history, frame.history, sameWidth), ...(!sameWidth && { historyFloor: null }) });
      } break;
      case 'detached': if (selected) { reset(); store.setState({ error: `${message.reason}。屏幕内容可能已过期。` }); } break;
      case 'error': attaching = false; store.setState({ error: String(message.error) }); break;
      case 'input-result': case 'scrollback-result': case 'scroll-result': case 'terminal-create-result': case 'terminal-close-result': case 'terminal-directories-result': break;
      default: throw new Error('未知的 Server 消息');
    }
  });
  const input = (text: string) => {
    const state = store.getState();
    if (!state.owned || !state.attached) { store.setState({ error: '请先接管当前会话的输入' }); return false; }
    try {
      validateInput(text);
      if (inputCount >= 32) throw new Error('请等待前面的输入确认');
      const current = generation;
      const pending = channel.call('input', { text }, 'input-result', 12000, 32);
      inputCount++; store.setState({ inputStatus: '正在发送…' }); feedback('发送中…');
      void pending.then(() => {
        if (generation !== current) return;
        inputCount--;
        const device = state.devices.find(d => d.id === state.selected?.deviceId);
        const session = device?.sessions.find(s => s.id === state.selected?.sessionId);
        store.setState({ inputStatus: inputCount ? `等待确认 ${inputCount}` : `输入已交给 ${terminalName(device, session)}` });
        feedback(inputCount ? `等待确认 ${inputCount}` : '已送达', !inputCount);
      }, error => {
        if (generation !== current) return;
        inputCount--;
        const timeout = error instanceof RequestTimeoutError;
        store.setState({ error: timeout ? '输入确认超时，执行结果未知。请查看终端；系统不会重复发送。' : errorMessage(error),
          inputStatus: timeout ? '输入未确认' : '输入未确认，请查看终端' });
        feedback(timeout ? '确认超时' : '发送失败');
      });
      return true;
    } catch (error) { store.setState({ error: errorMessage(error) }); return false; }
  };
  /** Fetches the rows just above the retained history; the page reports where the host's buffer ends. */
  const loadOlder = () => {
    const { attached, history, frame, loadingOlder, historyFloor } = store.getState();
    if (!attached || !history || !frame || loadingOlder || Date.now() < olderRetryAt) return false;
    if ((historyFloor !== null && history.first <= historyFloor) || history.first <= 0 || history.lines.length >= MAX_RETAINED_LINES) return false;
    const current = generation, cols = frame.cols;
    let pending: Promise<unknown>;
    try { pending = channel.call('scrollback', { before: history.first }, 'scrollback-result', 12000, 32); }
    catch { olderRetryAt = Date.now() + 3000; return false; }
    store.setState({ loadingOlder: true });
    void pending.then(value => {
      if (generation !== current) return;
      const page: ScrollbackPage = validateScrollbackPage(value);
      const state = store.getState();
      const next = state.history && state.frame?.cols === cols && page.cols === cols ? prependHistory(state.history, page) : null;
      store.setState({ loadingOlder: false, ...(next && { history: next, historyFloor: page.floor }) });
    }).catch(error => {
      if (generation !== current) return;
      olderRetryAt = Date.now() + 3000;
      store.setState({ loadingOlder: false, error: `读取更早的终端记录失败：${errorMessage(error)}` });
    });
    return true;
  };
  const flushScroll = () => {
    if (scrolling >= SCROLL_IN_FLIGHT || !scrollSteps) return;
    if (!store.getState().attached) { scrollSteps = 0; return; }
    const lines = Math.max(-MAX_SCROLL_STEPS, Math.min(MAX_SCROLL_STEPS, scrollSteps));
    scrollSteps -= lines;
    const current = generation;
    let pending: Promise<unknown>;
    try { pending = channel.call('scroll', { lines, ...scrollCell }, 'scroll-result', 8000, 32); }
    catch (error) { scrollSteps = 0; store.setState({ error: `滚动失败：${errorMessage(error)}` }); return; }
    scrolling++;
    void pending.then(() => {
      if (generation !== current) return;
      scrolling--; flushScroll();
    }, error => {
      if (generation !== current) return;
      scrolling--; scrollSteps = 0;
      store.setState({ error: `滚动全屏程序失败：${errorMessage(error)}` });
    });
  };
  /** Forwards wheel steps (negative is up) to a full-screen program, as the wheel does in iTerm2. */
  const scroll = (lines: number, cell: { x?: number; y?: number } = {}) => {
    const { attached, frame } = store.getState();
    if (!attached || !frame?.mouse || !Number.isInteger(lines) || !lines) return false;
    // Reversing direction drops steps still queued the other way.
    if (Math.sign(lines) !== Math.sign(scrollSteps)) scrollSteps = 0;
    scrollSteps = Math.max(-50, Math.min(50, scrollSteps + lines));
    scrollCell = cell;
    flushScroll();
    return true;
  };
  let creating = false;
  /** Opens a hosted shell on the selected device. */
  const createSession = async (deviceId: string, cwd?: string, source?: TerminalKind) => {
    if (creating) return null;
    creating = true;
    try {
      const value = await channel.call<{ sessionId?: unknown }>('terminal-create', { deviceId, cwd, source }, 'terminal-create-result', 12000, 32);
      const id = requireId(value?.sessionId, '会话 ID');
      if (cwd) rememberDirectory(deviceId, cwd, source === 'powershell');
      return id;
    } catch (error) {
      store.setState({ error: `新建终端失败：${errorMessage(error)}` });
      return null;
    } finally { creating = false; }
  };
  /** Ends the attached hosted session; needs input control like typing `exit`. */
  const closeSession = async () => {
    const { attached, owned, selected } = store.getState();
    if (!attached || !owned || !selected) { store.setState({ error: '请先接管当前会话的输入' }); return false; }
    try {
      await channel.call('terminal-close', {}, 'terminal-close-result', 12000, 32);
      const { devices } = store.getState();
      if (devices.some(d => d.id === selected.deviceId && d.sessions.some(s => s.id === selected.sessionId))) {
        updateSessions(devices.map(d => d.id === selected.deviceId ? { ...d, sessions: d.sessions.filter(s => s.id !== selected.sessionId) } : d));
      }
      return true;
    } catch (error) {
      store.setState({ error: `关闭会话失败：${errorMessage(error)}` });
      return false;
    }
  };
  return {
    store, channel, input, feedback, loadOlder, scroll, createSession, closeSession,
    async directories(deviceId: string, browse: boolean, cwd?: string) {
      return directoryListing(await channel.call('terminal-directories', { deviceId, browse, cwd }, 'terminal-directories-result', 12000));
    },
    select(selected: TerminalSelection | null) {
      const previous = store.getState().selected;
      if (previous?.deviceId === selected?.deviceId && previous?.sessionId === selected?.sessionId && store.getState().attached) return;
      channel.failPending('已切换会话，执行结果未知；请查看原会话');
      if (channel.store.getState().connection === 'online') channel.send({ type: 'detach' });
      reset(); store.setState({ selected, frame: null, history: null, historyFloor: null, draft: '', error: '', feedback: '' }); attach();
    },
    toggleControl() {
      const { attached, owned, busy } = store.getState();
      if (!attached || busy) return;
      try { channel.send({ type: 'control', acquire: !owned }); } catch (error) { store.setState({ error: errorMessage(error) }); }
    },
    sendComposer(execute: boolean) {
      const { draft, commands } = store.getState();
      const value = normalizeInput(draft);
      if (!value && !execute) return false;
      if (!input(value + (execute ? '\r' : ''))) return false;
      store.setState({ draft: '', historyIndex: -1, draftBeforeHistory: '',
        commands: execute && draft.trim() && commands.at(-1) !== draft ? [...commands, draft].slice(-50) : commands });
      return true;
    },
    navigateHistory(delta: number) {
      const { commands, draft, historyIndex, draftBeforeHistory } = store.getState();
      if (!commands.length || (delta > 0 && historyIndex === -1)) return;
      const index = delta < 0 ? (historyIndex === -1 ? commands.length - 1 : Math.max(0, historyIndex - 1))
        : (historyIndex < commands.length - 1 ? historyIndex + 1 : -1);
      store.setState({ historyIndex: index, draft: index === -1 ? draftBeforeHistory : commands[index],
        draftBeforeHistory: historyIndex === -1 ? draft : draftBeforeHistory });
    },
  };
}
export type Terminal = ReturnType<typeof createTerminal>;
