import { createStore } from 'zustand/vanilla';
import type { Choice, ClientState, CodexSharedMode, DesktopApi, Result } from '../../shared/desktop.ts';
import { errorMessage } from '../../shared/errors.ts';
export type ChoiceKind = 'project' | 'plugin' | 'codex';
export interface DesktopState {
  codexWriteEnabled: boolean;
  codexSharedMode: CodexSharedMode | null; codexModeReading: boolean; codexModeTarget: boolean | null; codexModeProgress: string; codexModeError: string; codexReconnectRequired: boolean;
  codexRemoteSaving: boolean; codexRemoteError: string;
  host: ClientState | null; serverUrl: string; name: string; token: string; ready: boolean; connecting: boolean;
  choices: Record<ChoiceKind, Choice[]>; selected: Record<ChoiceKind, string[]>; saved: Record<ChoiceKind, string[]>;
  codexReady: boolean; codexError: string; error: string; toast: string; toastTone: 'info' | 'success'; toastRevision: number;
  sessions: boolean; sessionReady: boolean; sessionSaving: boolean; sessionError: string;
  /** The device password, read from the main process only when shown or copied. */
  password: string | null; passwordVisible: boolean; passwordEditing: boolean; passwordDraft: string;
  identitySaving: boolean; identityError: string;
  /** Browser ID or block entry being changed; one access change at a time. */
  accessSaving: string | null; accessError: string;
}
export function sameSelection(a: string[], b: string[]) { return a.length === b.length && b.every(id => a.includes(id)); }
export function isDirty(state: DesktopState) { return state.codexReconnectRequired || state.codexWriteEnabled !== (state.host?.config.codexWriteEnabled ?? false) || (['project', 'plugin', 'codex'] as const).some(key => !sameSelection(state.selected[key], state.saved[key])); }
function unwrap<T>(result: Result<T>) { if (!result.ok) throw new Error(result.error); return result.value; }
export function createDesktop(api: DesktopApi) {
  const empty = () => ({ project: [], plugin: [], codex: [] });
  const store = createStore<DesktopState>(() => ({ codexWriteEnabled: false, host: null, serverUrl: '', name: '', token: '', ready: false, connecting: false,
    codexSharedMode: null, codexModeReading: false, codexModeTarget: null, codexModeProgress: '', codexModeError: '', codexReconnectRequired: false,
    codexRemoteSaving: false, codexRemoteError: '',
    choices: empty(), selected: empty(), saved: empty(), codexReady: false, codexError: '', error: '', toast: '', toastTone: 'info', toastRevision: 0,
    sessions: false, sessionReady: false, sessionSaving: false, sessionError: '',
    password: null, passwordVisible: false, passwordEditing: false, passwordDraft: '', identitySaving: false, identityError: '',
    accessSaving: null, accessError: '' }));
  let generation = 0, sessionRead = 0, modeRead = 0, unsubscribe: (() => void) | undefined;
  let codexDefaultsPending = false;
  const choiceRevision = { project: 0, plugin: 0, codex: 0 };
  const report = (error: unknown) => store.setState({ error: errorMessage(error) });
  const toast = (message: string, tone: DesktopState['toastTone'] = 'info') => store.setState(s => ({ toast: message, toastTone: tone, toastRevision: s.toastRevision + 1 }));
  const applyHost = (host: ClientState, initialize = false) => store.setState({ host, ...(initialize ? { serverUrl: host.config.serverUrl, name: host.config.name, codexWriteEnabled: host.config.codexWriteEnabled ?? false } : {}) });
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
      if (gen === generation && revision === modeRead) store.setState({ codexSharedMode: { status: 'unknown', detail: '读取 App 直连状态失败：' + errorMessage(error) } });
    } finally {
      if (gen === generation && revision === modeRead) store.setState({ codexModeReading: false });
    }
  };
  const readPassword = async () => {
    const { password } = unwrap(await api.deviceCredentials());
    store.setState({ password });
    return password;
  };
  const changeIdentity = async (action: () => Promise<Result<ClientState>>, done: string) => {
    if (store.getState().identitySaving) return false;
    const gen = generation;
    store.setState({ identitySaving: true, identityError: '' });
    try {
      const host = unwrap(await action());
      if (gen !== generation) return false;
      applyHost(host);
      store.setState({ passwordEditing: false, passwordDraft: '', password: null });
      if (store.getState().passwordVisible) await readPassword();
      toast(done, 'success');
      return true;
    } catch (error) {
      if (gen === generation) store.setState({ identityError: errorMessage(error) });
      return false;
    } finally { if (gen === generation) store.setState({ identitySaving: false }); }
  };
  const changeAccess = async (key: string, action: () => Promise<Result<ClientState>>, done: string) => {
    if (store.getState().accessSaving) return false;
    const gen = generation;
    store.setState({ accessSaving: key, accessError: '' });
    try {
      const host = unwrap(await action());
      if (gen !== generation) return false;
      applyHost(host); toast(done, 'success');
      return true;
    } catch (error) {
      if (gen === generation) store.setState({ accessError: errorMessage(error) });
      return false;
    } finally { if (gen === generation) store.setState({ accessSaving: null }); }
  };
  return {
    api, store, report, toast, readSessions, readCodexSharedMode, readPassword,
    kickWeb(browserId: string, minutes: number) {
      return changeAccess(browserId, () => api.kickWeb(browserId, minutes), minutes ? `已断开，${minutes} 分钟内不能重新连接` : '已断开，对方可重新进入');
    },
    blockWeb(browserId: string, matchFingerprint: boolean) { return changeAccess(browserId, () => api.blockWeb(browserId, matchFingerprint), '已拉黑并断开这个浏览器'); },
    unblockWeb(id: string) { return changeAccess(id, () => api.unblockWeb(id), '已解除，对方可以重新连接'); },
    async togglePassword() {
      const visible = !store.getState().passwordVisible;
      try {
        if (visible) await readPassword(); else store.setState({ password: null });
        store.setState({ passwordVisible: visible, identityError: '' });
      } catch (error) { store.setState({ identityError: '读取访问密码失败：' + errorMessage(error) }); }
    },
    /** null asks the main process for a random password. */
    setPassword(password: string | null) { return changeIdentity(() => api.setDevicePassword(password), password === null ? '已生成新的访问密码，旧密码立即失效' : '访问密码已更新，旧密码立即失效'); },
    regenerateDeviceId() { return changeIdentity(() => api.regenerateDeviceId(), '已生成新的设备 ID 和访问密码'); },
    async start() {
      const gen = ++generation;
      unsubscribe?.(); unsubscribe = api.onState(host => { if (gen === generation) applyHost(host); });
      void readSessions();
      store.setState({ ready: false, codexModeTarget: null, codexModeProgress: '', codexSharedMode: null, codexRemoteSaving: false, codexRemoteError: '' });
      void readCodexSharedMode();
      try {
        const host = unwrap(await api.getState()); if (gen !== generation) return;
        applyHost(host, true);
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
    async connectCodexBackend() {
      const s = store.getState();
      if (!s.ready || s.connecting || s.codexRemoteSaving || s.codexModeTarget !== null || !s.codexSharedMode || s.codexSharedMode.status === 'unknown') return;
      const gen = generation;
      modeRead++;
      store.setState({ codexModeTarget: true, codexModeReading: false, codexModeProgress: '', codexModeError: '' });
      const unsubscribeProgress = api.onCodexSetupProgress?.(detail => {
        if (gen === generation && store.getState().codexModeTarget) store.setState({ codexModeProgress: detail });
      });
      try {
        const result = unwrap(await api.connectCodexBackend());
        if (result.status !== 'enabled') throw new Error('App 直连入口未确认，请刷新后重试');
        if (gen !== generation) return;
        // Verified success only marks a reconnect as needed. Saving project access remains explicit.
        store.setState({ codexSharedMode: result, codexReconnectRequired: true });
      } catch (error) {
        if (gen !== generation) return;
        // Restart can succeed even if its verification times out. Re-read the
        // App instead of optimistically restoring the switch's previous value.
        store.setState({ codexModeTarget: null });
        await readCodexSharedMode();
        if (gen === generation) store.setState({ codexModeError: errorMessage(error) });
      } finally {
        unsubscribeProgress?.();
        if (gen === generation) store.setState({ codexModeTarget: null, codexModeProgress: '' });
      }
    },
    async setCodexRemoteEnabled(enabled: boolean) {
      const s = store.getState();
      if (!s.ready || s.connecting || s.codexRemoteSaving || s.codexModeTarget !== null) return;
      const gen = generation;
      store.setState({ codexRemoteSaving: true, codexRemoteError: '' });
      try {
        const host = unwrap(await api.setCodexRemoteEnabled(enabled));
        if (gen === generation) applyHost(host);
      } catch (error) {
        if (gen !== generation) return;
        store.setState({ codexRemoteError: errorMessage(error) });
        try { const host = unwrap(await api.getState()); if (gen === generation) applyHost(host); }
        catch (readError) { if (gen === generation) store.setState({ codexRemoteError: `${errorMessage(error)}；读取状态失败：${errorMessage(readError)}` }); }
      } finally { if (gen === generation) store.setState({ codexRemoteSaving: false }); }
    },
    select(kind: ChoiceKind, id: string, checked: boolean) { store.setState(s => ({ selected: { ...s.selected, [kind]: checked ? [...new Set([...s.selected[kind], id])] : s.selected[kind].filter(value => value !== id) } })); },
    toggleProjects() { const s = store.getState(); store.setState({ selected: { ...s.selected, project: s.choices.project.every(p => s.selected.project.includes(p.id)) ? [] : s.choices.project.map(p => p.id) } }); },
    async refresh(kind: ChoiceKind) {
      const gen = generation;
      try {
        await Promise.all([refreshChoices(kind), ...(kind === 'codex' ? [readCodexSharedMode()] : [])]);
        if (gen !== generation || (kind === 'codex' && !store.getState().codexReady)) return;
        toast(kind === 'plugin' ? '已刷新本地插件列表' : '已刷新 Codex 项目列表');
      } catch (error) { if (gen === generation) report(error); }
    },
    async connect() {
      const s = store.getState(); if (!s.ready || s.connecting || s.codexRemoteSaving || s.codexModeTarget !== null) return;
      const gen = generation;
      store.setState({ connecting: true, error: '' });
      try {
        const host = unwrap(await api.connect({ serverUrl: s.serverUrl.trim(), name: s.name.trim(), token: s.token.trim(), projectIds: s.selected.project, pluginIds: s.selected.plugin, codexProjectIds: s.selected.codex, codexRemoteEnabled: s.host?.config.codexRemoteEnabled !== false, codexWriteEnabled: s.codexWriteEnabled }));
        if (gen !== generation) return;
        applyHost(host, true); store.setState({ saved: s.selected, token: '', codexReconnectRequired: false }); toast('已发起连接请求', 'success');
      } catch (error) { if (gen === generation) report(error); }
      finally { if (gen === generation) store.setState({ connecting: false }); }
    },
    async action(name: 'disconnect' | 'retry') {
      const gen = generation; store.setState({ error: '' });
      try { const host = unwrap(await api[name]()); if (gen === generation) { applyHost(host); toast(name === 'disconnect' ? '已断开中转服务连接' : `正在重新连接 ${api.platform === 'win32' ? 'PowerShell' : 'iTerm2'}…`); } }
      catch (error) { if (gen === generation) report(error); }
    },
    /** Windows: a new PowerShell session hosted by the Client; the state broadcast lists it. */
    async createTerminal() {
      try { unwrap(await api.createTerminal()); toast('已新建 PowerShell 会话', 'success'); }
      catch (error) { report(error); }
    },
    async closeTerminal(sessionId: string) {
      try { applyHost(unwrap(await api.closeTerminal(sessionId))); toast('已关闭 PowerShell 会话'); }
      catch (error) { report(error); }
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
