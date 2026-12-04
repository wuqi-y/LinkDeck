import { createStore } from 'zustand/vanilla';
import { createChannel, RequestTimeoutError, type ChannelEnvironment } from '../state/channel.ts';
import type { Scrollback, TerminalSession, TerminalScreen } from '../../shared/terminal.ts';
import { validateInput, validateScreen, validateSessions, requireId, requireString } from '../../shared/protocol.ts';
import { errorMessage } from '../../shared/errors.ts';
import { mergeHistory } from './scrollback.ts';
import { normalizeInput } from './keyboard.ts';

export interface TerminalDevice { id: string; name: string; status: string; detail: string; sessions: TerminalSession[] }
export interface TerminalSelection { deviceId: string; sessionId: string }
export interface TerminalState {
  devices: TerminalDevice[]; selected: TerminalSelection | null; attached: boolean; owned: boolean; busy: boolean;
  frame: (TerminalScreen & { deviceId: string }) | null; history: Scrollback | null; error: string; feedback: string; inputStatus: string;
  draft: string; commands: string[]; historyIndex: number; draftBeforeHistory: string;
}
export function createTerminal(env?: ChannelEnvironment) {
  const channel = createChannel(env);
  const store = createStore<TerminalState>(() => ({ devices: [], selected: null, attached: false, owned: false, busy: false,
    frame: null, history: null, error: '', feedback: '', inputStatus: '', draft: '', commands: [], historyIndex: -1, draftBeforeHistory: '' }));
  let attaching = false, generation = 0, inputCount = 0;
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
  const feedback = (message: string, autoClear = false) => {
    clearTimeout(feedbackTimer);
    store.setState({ feedback: message });
    if (message && autoClear) feedbackTimer = setTimeout(() => store.setState({ feedback: '' }), 2400);
  };
  const reset = () => {
    attaching = false; generation++; inputCount = 0; clearTimeout(feedbackTimer);
    store.setState({ attached: false, owned: false, busy: false, feedback: '', inputStatus: '' });
  };
  const attach = () => {
    const { selected, attached, devices } = store.getState();
    if (!selected || attaching || attached || channel.store.getState().connection !== 'online') return;
    if (!devices.find(d => d.id === selected.deviceId && d.status === 'ready')?.sessions.some(s => s.id === selected.sessionId)) return;
    attaching = true;
    try { channel.send({ type: 'attach', ...selected }); }
    catch (error) { attaching = false; throw error; }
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
          status: String(d.status), detail: String(d.detail || ''), sessions: validateSessions(d.sessions) }));
        store.setState({ devices }); attach(); break;
      }
      case 'attached': if (matches) { attaching = false; store.setState({ attached: true, error: '' }); } break;
      case 'control': if (attached && matches) store.setState({ owned: message.owned === true, busy: message.busy === true }); break;
      case 'screen': if (attached && matches) {
        const frame = { ...validateScreen(message), deviceId: String(message.deviceId) };
        store.setState({ frame, history: mergeHistory(store.getState().history, frame.history) });
      } break;
      case 'detached': reset(); store.setState({ error: `${message.reason}。屏幕内容可能已过期。` }); break;
      case 'error': attaching = false; store.setState({ error: String(message.error) }); break;
      case 'input-result': break;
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
        store.setState({ inputStatus: inputCount ? `等待确认 ${inputCount}` : '输入已交给 iTerm2' });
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
  return {
    store, channel, input, feedback,
    select(selected: TerminalSelection | null) {
      const previous = store.getState().selected;
      if (previous?.deviceId === selected?.deviceId && previous?.sessionId === selected?.sessionId && store.getState().attached) return;
      channel.failPending('已切换会话，执行结果未知；请查看原会话');
      if (channel.store.getState().connection === 'online') channel.send({ type: 'detach' });
      reset(); store.setState({ selected, frame: null, history: null, draft: '', error: '', feedback: '' }); attach();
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
