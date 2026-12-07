// A self-contained script keeps TS loader helpers out of the App's JS context.
// Only this fixed adapter is injected; remote input is always serialized data.
const source = String.raw`(key, binding) => {
  if (window.location.protocol !== 'app:' || window.location.hostname !== '-' ||
      typeof window.electronBridge?.sendMessageFromView !== 'function') throw Error('当前窗口不是受支持的 Codex App');
  if (window[key]) throw Error('App 消息桥已存在');
  const methods = new Set(['config/read', 'server/diagnostics', 'model/list',
    'collaborationMode/list', 'mcpServerStatus/list', 'account/rateLimits/read',
    'thread/loaded/list', 'thread/read', 'thread/resume', 'thread/start', 'thread/fork',
    'thread/compact/start', 'thread/archive',
    'thread/metadata/update', 'thread/items/list', 'thread/items/read', 'thread/turns/list',
    'thread/queue/list', 'thread/queue/add', 'thread/queue/delete', 'thread/queue/start',
    'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt']);
  const pending = new Map(), threads = new Set(), approvals = new Map();
  let touched = Date.now(), closed = false;
  const publish = value => window[binding](JSON.stringify(value));
  const dispose = () => {
    if (closed) return;
    closed = true; window.removeEventListener('message', receive); clearInterval(timer);
    pending.clear(); threads.clear(); approvals.clear(); delete window[key];
  };
  const receive = event => {
    if (closed || event.source !== window) return;
    const message = event.data;
    if (!message || message.hostId !== 'local') return;
    if (message.type === 'mcp-response') {
      const response = message.message, entry = pending.get(response?.id);
      if (!entry) return;
      pending.delete(response.id);
      let joinedThreadId = null;
      if (!response.error && ['thread/start', 'thread/fork', 'thread/resume'].includes(entry.method)) {
        const id = response.result?.thread?.id;
        if (typeof id === 'string') { threads.add(id); joinedThreadId = id; }
      }
      if (entry.method === 'config/read' && !response.error) {
        publish({ id: entry.id, result: { layers: response.result?.layers?.map(layer => ({ name: layer.name })) } });
      } else publish({ ...response, id: entry.id });
      if (joinedThreadId) {
        for (const item of approvals.values()) {
          if (item.params?.threadId === joinedThreadId) publish(item.request);
        }
      }
    } else if (message.type === 'mcp-notification') {
      if (message.method === 'serverRequest/resolved') approvals.delete(message.params.requestId);
      if (message.method === 'turn/completed') for (const [id, item] of approvals) {
        if (item.params?.threadId === message.params?.threadId) approvals.delete(id);
      }
      if (!threads.has(message.params?.threadId) || message.method === 'item/reasoning/textDelta') return;
      publish({ method: message.method, params: message.params });
    } else if (message.type === 'mcp-request') {
      const request = message.request;
      const threadId = request?.params?.threadId;
      if (typeof threadId !== 'string') return;
      // Other App tools and unrelated local approvals remain owned by the App.
      if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput'].includes(request.method)) return;
      if (approvals.size >= 64 && !approvals.has(request.id)) {
        const oldest = approvals.keys().next().value;
        if (oldest !== undefined) approvals.delete(oldest);
      }
      approvals.set(request.id, { params: request.params, request });
      if (threads.has(threadId)) publish(request);
    } else if (message.type === 'codex-app-server-fatal-error' || message.type === 'codex-app-server-connection-changed') {
      publish({ bridgeError: 'App 后台连接发生变化，请保存并重连；未确认的操作结果未知' }); dispose();
    }
  };
  const timer = setInterval(() => { if (Date.now() - touched > 15000) dispose(); }, 5000);
  window.addEventListener('message', receive);
  window[key] = {
    dispose,
    heartbeat() { touched = Date.now(); return true; },
    async send(frame) {
      if (closed) throw Error('App 消息桥已关闭，结果未知');
      touched = Date.now();
      if (frame.method) {
        if (!methods.has(frame.method)) throw Error('App 消息桥不允许此方法');
        if (frame.method === 'thread/unsubscribe') {
          // This is the App's connection. Never unsubscribe its live thread.
          threads.delete(frame.params.threadId);
          for (const [id, item] of approvals) if (item.params?.threadId === frame.params.threadId) approvals.delete(id);
          publish({ id: frame.id, result: { status: 'unsubscribed' } }); return;
        }
        const id = key + ':' + frame.id;
        if (pending.size >= 64 || pending.has(id)) throw Error('App 消息桥请求重复或过多');
        pending.set(id, { id: frame.id, method: frame.method });
        try {
          await window.electronBridge.sendMessageFromView({ type: 'mcp-request', hostId: 'local',
            request: { id, method: frame.method, params: frame.params } });
        } catch (error) { pending.delete(id); throw error; }
      } else {
        const entry = approvals.get(frame.id);
        if (!entry) throw Error('审批已过期或不属于此连接');
        await window.electronBridge.sendMessageFromView({ type: 'mcp-response', hostId: 'local',
          response: frame, threadId: entry.params.threadId });
        approvals.delete(frame.id);
      }
    },
  };
  return true;
}`;

export function rendererBridgeExpression(key: string, binding: string) {
  return `(${source})(${JSON.stringify(key)},${JSON.stringify(binding)})`;
}
