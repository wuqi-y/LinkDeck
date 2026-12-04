import { AGENT_LEASE_OPERATIONS } from '../../shared/agents.ts';
import { createStore } from 'zustand/vanilla';
import { agentCatalog, object, providerId } from '../../shared/agents.ts';
import type { AgentCatalog, AgentOperation } from '../../shared/agents.ts';

export interface Device { id: string; name: string; agents: AgentCatalog[] }
export interface Selection { deviceId: string; provider: string; sessionId: string }
export interface WorkspaceState {
  connection: 'offline' | 'connecting' | 'online';
  authenticated: boolean | null;
  devices: Device[];
  selection: Selection | null;
  attached: boolean;
  owned: boolean;
  busy: boolean;
  error: string;
}
import { createChannel, type ChannelEnvironment } from './channel.ts';
export type { WireSocket } from './channel.ts';
const sameSelection = (a: Selection | null, b: Selection | null) => Boolean(a && b && a.deviceId === b.deviceId && a.provider === b.provider && a.sessionId === b.sessionId);
export const initialState: WorkspaceState = { connection: 'offline', authenticated: null, devices: [], selection: null, attached: false, owned: false, busy: false, error: '' };

/** Transport owns correlation and cleanup; React owns rendering, never the socket. */
export function createWorkspace(env: ChannelEnvironment) {
  const store = createStore<WorkspaceState>(() => ({ ...initialState }));
  const channel = createChannel(env);
  const { send, failPending } = channel;
  let attaching: Selection | null = null;
  channel.store.subscribe((next, previous) => {
    store.setState(next);
    if (next.connection !== previous.connection && next.connection !== 'online') {
      attaching = null; store.setState({ devices: [], attached: false, owned: false, busy: false });
    }
  });
  const selectedItem = () => {
    const { selection, devices } = store.getState();
    return devices.find(d => d.id === selection?.deviceId)?.agents.find(a => a.id === selection?.provider)?.items.find(s => s.id === selection?.sessionId);
  };
  const attach = () => {
    const { selection } = store.getState();
    if (selection && selectedItem() && !sameSelection(attaching, selection)) {
      send({ type: 'attach', ...selection });
      attaching = selection;
    }
  };
  const receive = (input: unknown) => {
    const message = object(input);
    if (message.type === 'catalog') {
      if (!Array.isArray(message.devices)) throw new Error('设备目录无效');
      const devices = message.devices.map(entry => {
        const device = object(entry);
        if (typeof device.id !== 'string' || typeof device.name !== 'string' || !Array.isArray(device.agents)) throw new Error('设备目录无效，请更新 Server');
        const agents = device.agents.map(entry => {
          const agent = object(entry);
          if (typeof agent.name !== 'string' || typeof agent.detail !== 'string') throw new Error('Agent 目录无效');
          return { id: providerId(agent.id), name: agent.name, detail: agent.detail, items: agentCatalog(agent.items) };
        });
        return { id: device.id, name: device.name, agents };
      });
      store.setState({ devices });
      if (!selectedItem()) {
        attaching = null;
        failPending('共享入口已关闭，执行结果未知；请在本机确认');
        store.setState({ attached: false, owned: false, busy: false });
      } else if (!store.getState().attached) attach();
    } else if (message.type === 'attached') {
      if (sameSelection(message as unknown as Selection, store.getState().selection)) { attaching = null; store.setState({ attached: true, error: '' }); }
    } else if (message.type === 'control') {
      if (sameSelection(message as unknown as Selection, store.getState().selection)) store.setState({ owned: message.owned === true, busy: message.busy === true });
    } else if (message.type === 'detached') {
      attaching = null;
      failPending('共享入口已断开，执行结果未知；请在本机确认');
      store.setState({ attached: false, owned: false, busy: false, error: String(message.reason) });
    } else if (message.type === 'error') store.setState({ error: String(message.error) });
  };
  channel.subscribe(receive);
  return {
    store, selectedItem, channel,
    start: channel.start, stop: channel.stop, login: channel.login,
    async logout() { await channel.logout(); store.setState({ ...initialState, authenticated: false }); },
    select(selection: Selection | null) {
      if (sameSelection(selection, store.getState().selection)) return;
      attaching = null;
      failPending('已切换会话，执行结果未知；请在本机确认');
      if (channel.store.getState().connection === 'online') send({ type: 'detach' });
      store.setState({ selection, attached: false, owned: false, busy: false, error: '' });
      if (channel.store.getState().connection === 'online') attach();
    },
    call<T = unknown>(op: AgentOperation, args: Record<string, unknown> = {}): Promise<T> {
      const { attached, selection } = store.getState();
      const item = selectedItem();
      if (!attached || !item || !item.operations.includes(op)) return Promise.reject(new Error('当前会话不支持此操作或尚未连接'));
      try { return channel.call<T>('agent-call', { ...selection, op, args, acquire: AGENT_LEASE_OPERATIONS.includes(op) }, 'agent-result'); }
      catch (error) { return Promise.reject(error); }
    },
    release() { send({ type: 'control', ...store.getState().selection, acquire: false }); },
  };
}
export type Workspace = ReturnType<typeof createWorkspace>;
