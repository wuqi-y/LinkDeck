import { createStore } from 'zustand/vanilla';
import type { Choice, ClientState, CodexSharedMode, DesktopApi, Result } from '../../shared/desktop.ts';
import { errorMessage } from '../../shared/errors.ts';
export type ChoiceKind = 'project' | 'plugin' | 'codex';
export interface DesktopState {
  codexWriteEnabled: boolean; codexEndpoint: string; codexEndpointDetecting: boolean; codexEndpointDetail: string;
  codexSharedMode: CodexSharedMode | null; codexModeReading: boolean; codexModeTarget: boolean | null; codexModeError: string; codexReconnectRequired: boolean;
  host: ClientState | null; serverUrl: string; name: string; token: string; ready: boolean; connecting: boolean;
  choices: Record<ChoiceKind, Choice[]>; selected: Record<ChoiceKind, string[]>; saved: Record<ChoiceKind, string[]>;
  codexReady: boolean; codexError: string; error: string; toast: string; toastTone: 'info' | 'success'; toastRevision: number;
  sessions: boolean; sessionReady: boolean; sessionSaving: boolean; sessionError: string;
}
export function sameSelection(a: string[], b: string[]) { return a.length === b.length && b.every(id => a.includes(id)); }
export function isDirty(state: DesktopState) { return state.codexReconnectRequired || state.codexWriteEnabled !== (state.host?.config.codexWriteEnabled ?? false) || state.codexEndpoint !== (state.host?.config.codexEndpoint ?? '') || (['project', 'plugin', 'codex'] as const).some(key => !sameSelection(state.selected[key], state.saved[key])); }
function unwrap<T>(result: Result<T>) { if (!result.ok) throw new Error(result.error); return result.value; }
export function createDesktop(api: DesktopApi) {
  const empty = () => ({ project: [], plugin: [], codex: [] });
  const store = createStore<DesktopState>(() => ({ codexWriteEnabled: false, codexEndpoint: '', codexEndpointDetecting: false, codexEndpointDetail: '', host: null, serverUrl: '', name: '', token: '', ready: false, connecting: false,
    codexSharedMode: null, codexModeReading: false, codexModeTarget: null, codexModeError: '', codexReconnectRequired: false,
    choices: empty(), selected: empty(), saved: empty(), codexReady: false, codexError: '', error: '', toast: '', toastTone: 'info', toastRevision: 0,
    sessions: false, sessionReady: false, sessionSaving: false, sessionError: '' }));
  let generation = 0, sessionRead = 0, endpointRead = 0, modeRead = 0, unsubscribe: (() => void) | undefined;
  let codexDefaultsPending = false;
  const choiceRevision = { project: 0, plugin: 0, codex: 0 };
  const report = (error: unknown) => store.setState({ error: errorMessage(error) });
  const toast = (message: string, tone: DesktopState['toastTone'] = 'info') => store.setState(s => ({ toast: message, toastTone: tone, toastRevision: s.toastRevision + 1 }));
  const applyHost = (host: ClientState, initialize = false) => store.setState({ host, ...(initialize ? { serverUrl: host.config.serverUrl, name: host.config.name, codexWriteEnabled: host.config.codexWriteEnabled ?? false, codexEndpoint: host.config.codexEndpoint ?? '' } : {}) });
  const readCodexEndpoint = async () => {
    if (store.getState().codexModeTarget !== null || store.getState().codexEndpoint.trim()) return;
    const gen = generation, revision = ++endpointRead;
    store.setState({ codexEndpointDetecting: true, codexEndpointDetail: '' });
    try {
      const result = unwrap(await api.codexEndpoint());
      // A late discovery must not replace an address the user has edited.
      if (gen !== generation || revision !== endpointRead || store.getState().codexEndpoint.trim()) return;
      store.setState({ codexEndpoint: result.endpoint, codexEndpointDetail: result.detail });
    } catch (error) {
      if (gen === generation && revision === endpointRead) store.setState({ codexEndpointDetail: '自动检测 Codex 地址失败：' + errorMessage(error) });
    } finally {
      if (gen === generation && revision === endpointRead) store.setState({ codexEndpointDetecting: false });
    }
  };
  const refreshChoices = async (kind: ChoiceKind, selection = store.getState().selected[kind], firstRun = kind === 'codex' && codexDefaultsPending) => {
    const gen = generation, revision = ++choiceRevision[kind];
    try {
      const choices = unwrap(await (kind === 'project' ? api.projects() : kind === 'plugin' ? api.plugins() : api.codexProjects()));
      if (gen !== generation || revision !== choiceRevision[kind]) return;
      const selected = choices.filter(choice => firstRun || selection.includes(choice.id)).map(choice => choice.id);
      if (kind === 'codex') codexDefaultsPending = false;
      store.setState(s => ({ choices: { ...s.choices, [kind]: choices }, selected: { ...s.selected, [kind]: selected }, ...(kind === 'codex' ? { codexReady: true, codexError: '' } : {}) }));
    } catch (error) {
      if (gen !== generation || revision !== choiceRevision[kind]) return;
      // Failed discovery cannot revoke previously saved Codex authorization.
      if (kind === 'codex') store.setState({ codexReady: false, codexError: '读取 Codex 项目失败：' + errorMessage(error) });
      else throw error;
    }
  };
  const readSessions = async () => {
    if (store.getState().sessionSaving) return;
    const gen = generation, revision = ++sessionRead;
    try { const sessions = unwrap(await api.sessionsEnabled()); if (gen === generation && revision === sessionRead) store.setState({ sessions, sessionReady: true, sessionError: '' }); }
    catch (error) { if (gen === generation && revision === sessionRead) store.setState({ sessionReady: false, sessionError: '读取会话设置失败：' + errorMessage(error) }); }
  };
  const readCodexSharedMode = async () => {
    if (store.getState().codexModeTarget !== null) return;
    const gen = generation, revision = ++modeRead;
    store.setState({ codexModeReading: true, codexModeError: '' });
    try {
      const state = unwrap(await api.codexSharedMode());
      if (gen === generation && revision === modeRead) store.setState({ codexSharedMode: state });
    } catch (error) {
      if (gen === generation && revision === modeRead) store.setState({ codexSharedMode: { status: 'unknown', detail: '读取共享模式失败：' + errorMessage(error) } });
    } finally {
      if (gen === generation && revision === modeRead) store.setState({ codexModeReading: false });
    }
  };
  return {
    store, report, toast, readSessions, readCodexSharedMode,
    async start() {
      const gen = ++generation;
      unsubscribe?.(); unsubscribe = api.onState(host => { if (gen === generation) applyHost(host); });
      void readSessions();
      store.setState({ ready: false, codexModeTarget: null, codexSharedMode: null });
      void readCodexSharedMode();
      try {
        const host = unwrap(await api.getState()); if (gen !== generation) return;
        applyHost(host, true);
        void readCodexEndpoint();
        codexDefaultsPending = host.config.codexProjectIds == null;
        const selected = { project: host.config.projectIds || [], plugin: host.config.pluginIds || [], codex: host.config.codexProjectIds || [] };
        store.setState({ selected, saved: selected });
        await Promise.all([refreshChoices('project', selected.project, host.config.projectIds === null), refreshChoices('plugin', selected.plugin, host.config.pluginIds === null), refreshChoices('codex', selected.codex, host.config.codexProjectIds == null)]);
        if (gen !== generation) return;
        const current = store.getState();
        store.setState({ ready: true, saved: { ...selected, project: host.config.projectIds ?? current.selected.project, plugin: host.config.pluginIds ?? current.selected.plugin } });
      } catch (error) { if (gen === generation) report('读取 Agent 共享选项失败：' + errorMessage(error)); }
    },
    stop() { generation++; sessionRead++; unsubscribe?.(); unsubscribe = undefined; },
    async setCodexSharedMode(enabled: boolean) {
      const s = store.getState();
      if (!s.ready || s.connecting || s.codexModeTarget !== null || !s.codexSharedMode || s.codexSharedMode.status === 'unknown') return;
      const gen = generation, revision = ++endpointRead;
      modeRead++;
      store.setState({ codexModeTarget: enabled, codexModeReading: false, codexModeError: '', codexEndpointDetecting: false, codexEndpointDetail: '' });
      try {
        const result = unwrap(await api.setCodexSharedMode(enabled));
        if (result.status !== (enabled ? 'enabled' : 'disabled')) throw new Error('共享模式切换后的状态未确认，请刷新后重试');
        if (gen !== generation || revision !== endpointRead) return;
        // Only verified success changes the draft. Saving project access remains explicit.
        store.setState({ codexWriteEnabled: enabled, ...(enabled ? { codexEndpoint: 'unix://' } : {}), codexSharedMode: result, codexReconnectRequired: true });
      } catch (error) {
        if (gen !== generation) return;
        // Restart can succeed even if its verification times out. Re-read the
        // App instead of optimistically restoring the switch's previous value.
        store.setState({ codexModeTarget: null });
        await readCodexSharedMode();
        if (gen === generation) store.setState({ codexModeError: errorMessage(error) });
      } finally {
        if (gen === generation) store.setState({ codexModeTarget: null });
      }
    },
    setCodexEndpoint(value: string) { endpointRead++; store.setState({ codexEndpoint: value, codexEndpointDetecting: false, codexEndpointDetail: '' }); },
    select(kind: ChoiceKind, id: string, checked: boolean) { store.setState(s => ({ selected: { ...s.selected, [kind]: checked ? [...new Set([...s.selected[kind], id])] : s.selected[kind].filter(value => value !== id) } })); },
    toggleProjects() { const s = store.getState(); store.setState({ selected: { ...s.selected, project: s.choices.project.every(p => s.selected.project.includes(p.id)) ? [] : s.choices.project.map(p => p.id) } }); },
    async refresh(kind: ChoiceKind) {
      const gen = generation;
      try {
        await Promise.all([refreshChoices(kind), ...(kind === 'codex' ? [readCodexEndpoint(), readCodexSharedMode()] : [])]);
        if (gen !== generation || (kind === 'codex' && !store.getState().codexReady)) return;
        toast(kind === 'plugin' ? '已刷新本地插件列表' : '已刷新 Codex 项目列表');
      } catch (error) { if (gen === generation) report(error); }
    },
    async connect() {
      const s = store.getState(); if (!s.ready || s.connecting || s.codexModeTarget !== null) return;
      const gen = generation;
      store.setState({ connecting: true, error: '' });
      try {
        const host = unwrap(await api.connect({ serverUrl: s.serverUrl.trim(), name: s.name.trim(), token: s.token.trim(), projectIds: s.selected.project, pluginIds: s.selected.plugin, codexProjectIds: s.selected.codex, codexWriteEnabled: s.codexWriteEnabled, codexEndpoint: s.codexEndpoint }));
        if (gen !== generation) return;
        applyHost(host, true); store.setState({ saved: s.selected, token: '', codexReconnectRequired: false }); toast('已发起连接请求', 'success');
      } catch (error) { if (gen === generation) report(error); }
      finally { if (gen === generation) store.setState({ connecting: false }); }
    },
    async action(name: 'disconnect' | 'retry') {
      const gen = generation; store.setState({ error: '' });
      try { const host = unwrap(await api[name]()); if (gen === generation) { applyHost(host); toast(name === 'disconnect' ? '已断开中转服务连接' : '正在重新连接 iTerm2…'); } }
      catch (error) { if (gen === generation) report(error); }
    },
    async setSessions(sessions: boolean) {
      if (!store.getState().sessionReady || store.getState().sessionSaving) return;
      const gen = generation; sessionRead++; store.setState({ sessionSaving: true, sessions, sessionError: '' });
      try { const value = unwrap(await api.setSessionsEnabled(sessions)); if (gen === generation) store.setState({ sessions: value, sessionReady: true }); }
      catch (error) {
        if (gen !== generation) return;
        store.setState({ sessionSaving: false }); await readSessions();
        if (gen === generation) store.setState({ sessionError: '保存会话设置失败：' + errorMessage(error) });
      } finally { if (gen === generation) store.setState({ sessionSaving: false }); }
    },
  };
}
export type Desktop = ReturnType<typeof createDesktop>;
