import { createStore } from 'zustand/vanilla';
import { cached, remember, withFileCache } from '../state/conversation-cache.ts';
import { AGY_PROJECTLESS } from '../../shared/agy.ts';
import { createChannel, type ChannelEnvironment } from '../state/channel.ts';
import { errorMessage } from '../../shared/errors.ts';
import { readPreference, writePreference } from '../ui/preferences.ts';
import type { AttachmentRef } from '../../shared/attachments.ts';
import type { AgentItem, AgentOperation } from '../../shared/agents.ts';
import type { AskQuestionEntry, ConversationPage, ConversationRow, LiveSnapshot, ModelOptions, QueuedMessage } from '../../shared/conversation.ts';
import type { Usage } from '../renderers/types.ts';

export interface AgyItem extends Omit<AgentItem, 'operations'> { deviceId: string; operations?: AgentOperation[] }
export interface AgyDevice { id: string; name: string; agy?: AgyItem[]; chatDetail?: string }
export interface QueueItem extends QueuedMessage { local?: boolean; sent?: boolean }
export interface AgyState {
  devices: AgyDevice[]; deviceId: string; catalog: AgyItem[]; selected: AgyItem | null; target: string;
  attached: boolean; owned: boolean; busy: boolean; browsing: boolean;
  rows: ConversationRow[]; live: LiveSnapshot | null; version: string; end: number; before: number | null;
  historyReady: boolean; loadingOlder: boolean;
  optimistic: { text: string; at: number; afterStep: number; fromOffset: number } | null; queue: QueueItem[]; queueWorking: boolean;
  models: ModelOptions | null; model: string; modelLoading: boolean; modelError: boolean; usage: Usage | null;
  sending: boolean; stopping: boolean; answering: boolean; forking: boolean; nextChat: string; draft: string; error: string; toast: string;
  nav: { deviceId: string; id: string }[]; navIndex: number; revision: number; olderRevision: number;
}
// Compare against the transcript at send time, not the browser clock: the host
// can be out of sync, and consecutive turns may intentionally repeat the text.
function pendingInput(state: AgyState, text: string) {
  let afterStep = -1;
  for (const row of [...state.rows, ...(state.live?.rows || [])]) {
    if (row.index !== undefined) afterStep = Math.max(afterStep, row.index);
  }
  return { text, at: Date.now(), afterStep, fromOffset: state.end };
}

function inputText(text = '') {
  return text.trim().replace(/\r\n?/g, '\n');
}

function isEcho(row: ConversationRow, pending: NonNullable<AgyState['optimistic']>) {
  if (row.role !== '你') return false;
  const newer = row.index !== undefined ? row.index > pending.afterStep : Number(row.offset) >= pending.fromOffset;
  return newer && inputText(row.text) === inputText(pending.text);
}

export function createAntigravity(env?: ChannelEnvironment, entry: { device?: string | null; session?: string | null } = {}) {
  const channel = createChannel(env);
  const store = createStore<AgyState>(() => ({ devices: [], deviceId: '', catalog: [], selected: null, target: '', attached: false, owned: false, busy: false, browsing: true,
    rows: [], live: null, version: '', end: 0, before: null, historyReady: false, loadingOlder: false,
    optimistic: null, queue: [], queueWorking: false, models: null, model: '', modelLoading: false, modelError: false, usage: null,
    sending: false, stopping: false, answering: false, forking: false, nextChat: '', draft: '', error: '', toast: '', nav: [], navIndex: -1, revision: 0, olderRevision: 0 }));
  let generation = 0, reading = false, forceRefresh = false, queueRequest = 0, modelRequest = 0;
  let olderQueued: ((ok: boolean) => void) | undefined;
  let poll: ReturnType<typeof setInterval> | undefined, queueTimer: ReturnType<typeof setInterval> | undefined, usageTimer: ReturnType<typeof setInterval> | undefined, createTimer: ReturnType<typeof setTimeout> | undefined;
  const modelChoices = new Map<string, string>();
  const error = (value: unknown) => store.setState({ error: errorMessage(value) });
  const stopPolling = () => { clearInterval(poll); clearInterval(queueTimer); clearInterval(usageTimer); clearTimeout(createTimer); };
  const clear = () => {
    generation++; reading = forceRefresh = false; stopPolling();
    olderQueued?.(false); olderQueued = undefined;
    channel.failPending('连接或选择已改变，已发出的操作请查看本机结果');
    store.setState({ attached: false, owned: false, busy: false, rows: [], live: null, version: '', end: 0, before: null, historyReady: false, loadingOlder: false,
      optimistic: null, queue: [], queueWorking: false, models: null, model: '', modelLoading: false, modelError: false,
      sending: false, stopping: false, answering: false, forking: false, nextChat: '', draft: '', error: '' });
  };
  const call = withFileCache(<T = unknown>(op: AgentOperation, args: Record<string, unknown> = {}): Promise<T> => {
    const { attached, selected } = store.getState();
    if (!attached || !selected) return Promise.reject(new Error('请先连接共享入口'));
    try { return channel.call<T>('agy-call', { sessionId: selected.id, deviceId: selected.deviceId, op, args, acquire: ['create', 'fork', 'message', 'stop', 'dequeue', 'upload', 'respond'].includes(op) }, 'agy-result'); }
    catch (failure) { return Promise.reject(failure); }
  }, () => ['agy', store.getState().deviceId, store.getState().selected?.id ?? '']);
  const modelKey = () => JSON.stringify([store.getState().deviceId, store.getState().selected?.id]);
  const choose = (item: AgyItem | null, browsing = false, record = true) => {
    const previous = store.getState(); clear();
    let nav = previous.nav, navIndex = previous.navIndex;
    if (record && item && !browsing && (nav[navIndex]?.deviceId !== item.deviceId || nav[navIndex]?.id !== item.id)) {
      nav = [...nav.slice(0, navIndex + 1), { deviceId: item.deviceId, id: item.id }].slice(-40); navIndex = nav.length - 1;
    }
    const sameSession = item && previous.selected?.id === item.id && previous.selected.deviceId === item.deviceId;
    store.setState({ selected: item, browsing: browsing || !item, target: item?.kind === 'project' ? item.id : previous.target,
      draft: sameSession ? previous.draft : '', nav, navIndex });
    if (item?.kind === 'chat') {
      const gen = generation;
      void cached<Pick<AgyState, 'rows' | 'live' | 'before' | 'version' | 'end'>>(['agy', item.deviceId, item.id, 'history']).then(saved => {
        if (saved && generation === gen && !reading && !store.getState().historyReady)
          store.setState({ ...saved, historyReady: true, revision: store.getState().revision + 1 });
      }).catch(error);
    }
    if (channel.store.getState().connection === 'online') {
      try { channel.send(item ? { type: 'attach', provider: 'agy', deviceId: item.deviceId, sessionId: item.id } : { type: 'detach' }); }
      catch (failure) { error(failure); }
    }
  };
  const loadModels = async () => {
    const gen = generation, request = ++modelRequest, { attached, selected } = store.getState();
    const ready = !!(attached && selected?.writable && selected.kind !== 'plugin');
    store.setState({ models: null, model: '', modelLoading: ready, modelError: false });
    if (!ready) return;
    try {
      const data = await call<ModelOptions>('models');
      if (gen !== generation || request !== modelRequest) return;
      if (!Array.isArray(data.models)) throw new Error('本机模型列表无效');
      // New chats start from the last model picked in this browser for the device.
      const saved = selected.kind === 'project' ? readPreference(`agy-model:${selected.deviceId}`) : '';
      const model = [modelChoices.get(modelKey()), saved, data.selected].find(id => data.models.some(m => m.id === id)) || '';
      store.setState({ models: data, model, modelLoading: false });
      if (model) modelChoices.set(modelKey(), model);
    } catch (failure) { if (gen === generation && request === modelRequest) store.setState({ modelLoading: false, modelError: true, error: errorMessage(failure) }); }
  };
  const readUsage = async (refresh = false): Promise<Usage> => {
    const gen = generation;
    const value = await call<Usage>('usage', { refresh });
    if (gen === generation && value && Array.isArray(value.groups)) store.setState({ usage: value });
    return value;
  };
  const syncUsage = async (refresh = false): Promise<void> => {
    const { attached, selected } = store.getState();
    if (!attached || !selected || selected.kind === 'plugin') return;
    await readUsage(refresh).catch(() => {});
  };
  const loadQueue = async () => {
    const state = store.getState();
    if (!state.attached || state.selected?.kind !== 'chat' || (!state.selected.writable && state.selected.projectId === AGY_PROJECTLESS.id) || state.sending || state.queueWorking) return;
    const gen = generation, request = ++queueRequest;
    try {
      const value = await call<QueuedMessage[]>('queue');
      if (!Array.isArray(value)) throw new Error('本机返回的排队状态无效');
      if (gen === generation && request === queueRequest) {
        const accepted = new Set(store.getState().queue.filter(q => q.sent).map(q => q.id));
        store.setState({ queue: value.map(q => ({ ...q, sent: accepted.has(q.id) })) });
      }
    } catch (failure) { if (gen === generation && request === queueRequest) error('排队消息同步失败：' + errorMessage(failure)); }
  };
  const replaced = (version: string) => {
    const previous = store.getState().version;
    if (!previous) return false;
    const [inode, size] = previous.split(':'), [nextInode, nextSize] = version.split(':');
    return inode !== nextInode || Number(nextSize) < Number(size) || (Number(nextSize) === Number(size) && version !== previous);
  };
  const refresh = async (older = false, force = false): Promise<boolean> => {
    const current = store.getState();
    if (!current.attached || current.selected?.kind !== 'chat' || (older && !current.before)) return false;
    if (reading) {
      forceRefresh ||= force;
      if (!older || current.loadingOlder) return false;
      // The sentinel waits for the queued page's actual result if polling is in flight.
      return new Promise<boolean>(resolve => {
        olderQueued = resolve;
        store.setState({ loadingOlder: true });
      });
    }
    const gen = generation; reading = true;
    if (older && !current.loadingOlder) store.setState({ loadingOlder: true });
    try {
      const page = await call<ConversationPage>('history', older ? { before: current.before } : { version: force ? undefined : current.version || undefined });
      if (gen !== generation) return false;
      if (!page.unchanged && (!Array.isArray(page.messages) || typeof page.version !== 'string')) throw new Error('历史记录格式无效');
      if (older) {
        if (!page.version || page.unchanged) throw new Error('历史分页格式无效');
        if (replaced(page.version)) { forceRefresh = true; return false; }
        if (page.end !== current.before || (page.before !== null && (!Number.isSafeInteger(page.before) || Number(page.before) < 1 || Number(page.before) >= current.before!))) {
          throw new Error('历史分页游标无效');
        }
      }
      const reset = !page.unchanged && !older && (replaced(page.version!) || Number(page.before) > current.end);
      const messages = new Map((reset ? [] : current.rows).map(row => [row.offset, row]));
      let before = !page.unchanged && (!current.version || older || reset) ? page.before ?? null : current.before;
      if (!page.unchanged && !older) for (const offset of messages.keys()) if (Number(offset) >= (page.before || 0)) messages.delete(offset);
      for (const row of page.messages || []) messages.set(row.offset, row);
      const live = older ? current.live : page.live || null;
      while (!older && before && ![...messages.values()].some(row => row.role === '你')) {
        const earlier = await call<ConversationPage>('history', { before });
        if (gen !== generation) return false;
        if (replaced(earlier.version!)) { forceRefresh = true; return false; }
        if (earlier.before !== null && Number(earlier.before) >= before) throw new Error('历史游标没有前进');
        before = earlier.before ?? null;
        for (const row of earlier.messages || []) messages.set(row.offset, row);
      }
      const rows = [...messages.values()];
      const pending = store.getState().optimistic;
      const optimistic = pending && !older && [...rows, ...(live?.rows || [])].some(row => isEcho(row, pending)) ? null : pending;
      store.setState({ rows, live, before, optimistic, historyReady: true, version: !older && !page.unchanged ? page.version! : current.version,
        end: !older && !page.unchanged ? page.end! : current.end,
        selected: page.runStatus ? { ...store.getState().selected!, runStatus: page.runStatus } : store.getState().selected,
        revision: store.getState().revision + 1, olderRevision: older ? store.getState().olderRevision + 1 : store.getState().olderRevision,
        ...(page.timingError ? { error: page.timingError } : page.live?.truncated ? { error: '实时记录过大，当前显示最近步骤；较早内容可通过历史记录查看' } : {}) });
      if (!page.unchanged || JSON.stringify(current.live) !== JSON.stringify(live)) {
        const { version, end } = store.getState();
        await remember(['agy', current.selected.deviceId, current.selected.id, 'history'], { rows, live, before, version, end });
      }
      return true;
    } catch (failure) { if (gen === generation) error(failure); return false; }
    finally {
      if (gen === generation) {
        reading = false;
        const queued = olderQueued;
        olderQueued = undefined;
        if (queued && store.getState().before) void refresh(true).then(queued);
        else {
          queued?.(false);
          if (older || queued) store.setState({ loadingOlder: false });
          if (forceRefresh) { forceRefresh = false; void refresh(false, true); }
        }
      }
    }
  };
  const renderCatalog = (devices: AgyDevice[]) => {
    const current = store.getState();
    const device = devices.find(d => d.id === current.deviceId) || devices.find(d => d.id === entry.device) || devices.find(d => d.agy?.length) || devices[0];
    const deviceId = device?.id || '', catalog = (device?.agy || []).map(item => ({ ...item, deviceId }));
    const targets = catalog.filter(item => item.kind === 'project');
    const target = (current.deviceId === deviceId && targets.find(item => item.id === current.target)?.id) || targets[0]?.id || '';
    store.setState({ devices, deviceId, catalog, target });
    if (entry.session) { const item = catalog.find(item => item.id === entry.session); if (item) { entry.session = null; choose(item); return; } }
    const created = catalog.find(item => item.id === current.nextChat);
    if (created?.kind === 'chat' && created.deviceId === current.selected?.deviceId && created.projectId === current.selected?.projectId) { choose(created); return; }
    const selected = catalog.find(item => item.id === current.selected?.id && item.deviceId === current.selected.deviceId);
    if (selected) {
      store.setState({ selected });
      if (selected.writable !== current.selected?.writable) void loadModels();
      if (selected.kind === 'chat' && selected.runStatus !== current.selected?.runStatus) {
        if (selected.runStatus !== 'CASCADE_RUN_STATUS_RUNNING') store.setState({ queue: store.getState().queue.filter(q => !q.local) });
        if (current.selected?.runStatus === 'CASCADE_RUN_STATUS_RUNNING' && selected.runStatus !== 'CASCADE_RUN_STATUS_RUNNING') void syncUsage();
        void loadQueue(); void refresh(false, true);
      }
    } else if (current.selected || targets.length) choose(targets.find(item => item.id === target) || null, true);
  };
  channel.store.subscribe((next, previous) => {
    if (next.connection !== previous.connection && next.connection !== 'online') {
      clear(); store.setState({ devices: [], catalog: [], selected: null, browsing: true, usage: null });
    }
    if (next.error) error(next.error);
  });
  channel.subscribe(message => {
    const { selected, attached } = store.getState();
    if (message.type === 'catalog') {
      if (!Array.isArray(message.devices)) throw new Error('设备目录无效');
      renderCatalog(message.devices);
    } else if (message.type === 'attached' && selected && message.sessionId === selected?.id && message.deviceId === selected.deviceId) {
      store.setState({ attached: true }); void loadModels();
      clearInterval(usageTimer);
      if (selected.kind !== 'plugin') {
        void syncUsage();
        usageTimer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void syncUsage(); }, 60_000);
      }
      if (selected.kind === 'chat') {
        clearInterval(poll); clearInterval(queueTimer); clearTimeout(createTimer); void refresh(); void loadQueue();
        poll = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void refresh(); }, 700);
        queueTimer = setInterval(() => void loadQueue(), 4000);
      }
    } else if (message.type === 'control' && selected && attached && message.sessionId === selected?.id && message.deviceId === selected.deviceId) {
      store.setState({ owned: message.owned === true, busy: message.busy === true });
    } else if (message.type === 'detached') { choose(null, true); error(message.reason); }
    else if (message.type === 'error') error(message.error);
  });
  const openCreated = (id: string, source: AgyState) => {
    store.setState({ nextChat: id });
    if (source.model) modelChoices.set(JSON.stringify([source.deviceId, id]), source.model);
    createTimer = setTimeout(() => { store.setState({ nextChat: '', error: '会话已创建，目录仍在同步，请返回项目列表查看。' }); }, 30000);
    renderCatalog(store.getState().devices);
  };
  const fork = async (stepIndex: number) => {
    const s = store.getState();
    if (!s.attached || s.selected?.kind !== 'chat' || !s.selected.writable || s.busy || s.sending || s.forking || s.nextChat) return;
    const gen = generation;
    store.setState({ forking: true, error: '' });
    try {
      const result = await call<{ id: string }>('fork', { lastTurnId: String(stepIndex) });
      if (gen !== generation) return;
      if (!result?.id || result.id === s.selected.id) throw new Error('未收到分叉会话 ID，请在 Antigravity 中查看结果');
      openCreated(result.id, s);
    } catch (failure) {
      if (gen === generation) error(failure);
    } finally {
      if (gen === generation) store.setState({ forking: false });
    }
  };
  const dropQueue = (id: string) => store.setState({ queue: store.getState().queue.filter(q => q.id !== id) });
  /** Resolves true once the host accepted the message (attachments can then be cleared). */
  const submit = async (now = false, queued: QueueItem | null = null, attachments: AttachmentRef[] = [], acknowledged?: (id: string) => Promise<void>): Promise<boolean> => {
    const s = store.getState();
    if (!s.attached || !s.selected?.writable || s.busy || s.sending || s.forking || s.queueWorking || s.nextChat) return false;
    const text = queued?.text ?? s.draft;
    const files = queued ? [] : attachments;
    if (!text.trim() && !files.length) return false;
    if (!s.model) { error('请先选择可用模型，排队消息仍保留'); return false; }
    const gen = generation, draft = s.selected.kind === 'project'; queueRequest++;
    const delivery = queued ? 'now' : !draft && s.selected.runStatus === 'CASCADE_RUN_STATUS_RUNNING' ? now ? 'now' : 'queue' : undefined;
    store.setState({ sending: true, error: '' });
    try {
      if (queued) {
        const current = await call<QueuedMessage[]>('queue');
        if (gen !== generation) return false;
        if (!Array.isArray(current)) throw new Error('本机返回的排队状态无效');
        if (!current.some(q => q.id === queued.id)) { dropQueue(queued.id); store.setState({ toast: '该排队消息已被处理，已同步队列' }); return false; }
      }
      if (!draft && delivery !== 'queue') store.setState({ optimistic: pendingInput(store.getState(), text) });
      const value = await call<{ id?: string }>(draft ? 'create' : 'message', { text, model: s.model, ...(delivery && { delivery }), ...(files.length && { attachments: files }) });
      const chatId = draft ? value?.id : s.selected.id;
      if (chatId) await acknowledged?.(chatId);
      if (gen !== generation) return true;
      if (chatId && !queued && store.getState().draft === text) store.setState({ draft: '' });
      if (queued) {
        store.setState({ queue: store.getState().queue.map(q => q.id === queued.id ? { ...q, sent: true } : q) });
        try { await call('dequeue', { messageId: queued.id }); if (gen === generation) dropQueue(queued.id); }
        catch (failure) { if (gen === generation) error('消息已发送，但排队副本移除失败，请删除该排队项以避免再次发送：' + errorMessage(failure)); }
        if (gen !== generation) return true;
      }
      if (delivery === 'queue') store.setState({ queue: [...store.getState().queue, { id: '', text, local: true }], toast: '已排队，当前执行结束后发送' });
      else if (delivery) store.setState({ toast: '已打断当前执行并发送' });
      if (draft) {
        if (!value?.id) throw new Error('未收到新会话 ID，请先在电脑上查看');
        openCreated(value.id, s);
      } else await refresh(false, true);
      return true;
    } catch (failure) {
      if (gen === generation) store.setState({ optimistic: null, ...(!queued && !store.getState().draft ? { draft: text } : {}), error: errorMessage(failure) });
      return false;
    } finally { if (gen === generation) { store.setState({ sending: false }); if (delivery === 'queue') void loadQueue(); } }
  };
  return {
    store, channel, call, choose, loadModels, loadQueue, readUsage, syncUsage, refresh, submit, fork,
    dispose() { clear(); channel.stop(); },
    selectModel(model: string) {
      modelChoices.set(modelKey(), model); store.setState({ model });
      const { deviceId } = store.getState();
      if (deviceId) writePreference(`agy-model:${deviceId}`, model);
    },
    selectDevice(deviceId: string) { choose(null); store.setState({ deviceId, usage: null }); renderCatalog(store.getState().devices); },
    back() { const s = store.getState(); choose(s.catalog.find(i => i.kind === 'project' && i.projectId === s.selected?.projectId) || s.catalog.find(i => i.id === s.target) || null, true, false); },
    jump(delta: number) {
      const s = store.getState(), next = s.nav[s.navIndex + delta]; if (!next) return;
      store.setState({ navIndex: s.navIndex + delta, deviceId: next.deviceId }); renderCatalog(s.devices);
      const item = store.getState().catalog.find(i => i.id === next.id); if (item) choose(item, false, false);
    },
    toggleControl() {
      const { attached, selected, owned, busy } = store.getState(); if (!attached || !selected?.writable || busy) return;
      try { channel.send({ type: 'control', deviceId: selected.deviceId, sessionId: selected.id, acquire: !owned }); } catch (failure) { error(failure); }
    },
    async stop() {
      const s = store.getState(); if (!s.attached || !s.selected?.writable || s.busy || s.stopping) return;
      const gen = generation; store.setState({ stopping: true, error: '' });
      try { await call('stop'); if (gen === generation) store.setState({ toast: '已请求停止，等待本机确认' }); }
      catch (failure) { if (gen === generation) error(failure); }
      finally { if (gen === generation) store.setState({ stopping: false }); }
    },
    async answerQuestion(stepIndex: number, responses: AskQuestionEntry[], cancelled = false): Promise<boolean> {
      const s = store.getState(); if (!s.attached || !s.selected?.writable || s.busy || s.answering) return false;
      const gen = generation; store.setState({ answering: true, error: '' });
      try {
        await call('respond', { id: String(stepIndex), stepIndex, responses, ...(cancelled && { cancelled: true }) });
        if (gen !== generation) return true;
        store.setState({ toast: cancelled ? '已跳过提问' : '已提交回答' });
        await refresh(false, true);
        return true;
      } catch (failure) {
        if (gen === generation) error(failure);
        return false;
      } finally {
        if (gen === generation) store.setState({ answering: false });
      }
    },
    async queueAction(message: QueueItem, action: string) {
      const s = store.getState(); if (s.sending || s.queueWorking) return;
      if (!s.attached || s.selected?.kind !== 'chat' || !s.selected.writable || s.busy) { error('当前无法调整排队消息，请检查连接和操作权限'); return; }
      if (message.local || (message.sent && action !== 'delete')) return;
      if (action === 'now') { await submit(true, message); return; }
      if (action === 'edit' && s.draft.trim()) { error('请先发送或清空输入框中的草稿，再编辑排队消息'); return; }
      const gen = generation; queueRequest++; store.setState({ queueWorking: true, error: '' });
      try { await call('dequeue', { messageId: message.id }); if (gen !== generation) return; dropQueue(message.id); if (action === 'edit') store.setState({ draft: message.text }); }
      catch (failure) { if (gen === generation) error(failure); }
      finally { if (gen === generation) store.setState({ queueWorking: false }); }
    },
  };
}
export type Antigravity = ReturnType<typeof createAntigravity>;
