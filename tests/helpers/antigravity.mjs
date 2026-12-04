import { createAntigravity } from '../../frontend/antigravity/store.ts';
import { Socket, environment, tick } from './transport.mjs';
export const queued = { id: 'queued-1', text: '213' };
export async function agyPage(t, handler = async op => op === 'queue' ? [queued] : {}) {
  const socket = new Socket();
  socket.handler = (op, args, message) => op === 'history' ? { unchanged: true } : handler(op, args, message);
  const client = createAntigravity(environment(socket));
  client.channel.start(); await tick(); socket.onopen();
  // Establish the store state without triggering periodic background polling.
  // The request path still crosses the real channel and reply correlation.
  client.store.setState({ attached: true, selected: { id: 'chat-a', deviceId: 'mac', project: 'project', projectId: 'project', title: 'Chat', kind: 'chat', writable: true, runStatus: 'CASCADE_RUN_STATUS_RUNNING' }, model: 'model-a', queue: [queued] });
  t.after(() => client.dispose());
  const sent = () => socket.messages.filter(m => m.type === 'agy-call' && m.op !== 'history');
  return { client, socket, sent, state: () => client.store.getState(), act: (message = queued, action = 'now') => client.queueAction(message, action) };
}
