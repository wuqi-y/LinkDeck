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
  const requestMethods = new Set([
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/tool/requestUserInput',
  ]);
  // Explicit notification allowlist for the Utility AppServerManager; private
  // item/reasoning/textDelta is never subscribed or forwarded.
  const notificationMethods = [
    'turn/started', 'turn/completed', 'thread/status/changed',
    'thread/tokenUsage/updated', 'turn/diff/updated', 'thread/settings/updated',
    'serverRequest/resolved', 'item/started', 'item/completed',
    'item/agentMessage/delta', 'item/reasoning/summaryPartAdded',
    'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta',
    'item/plan/delta',
  ];
  const pending = new Map(), threads = new Set(), approvals = new Map(), threadSubs = new Map();
  let touched = Date.now(), closed = false, manager = null;
  const publish = value => window[binding](JSON.stringify(value));
  const rememberApproval = (id, entry) => {
    if (approvals.size >= 64 && !approvals.has(id)) {
      const oldest = approvals.keys().next().value;
      if (oldest !== undefined) approvals.delete(oldest);
    }
    approvals.set(id, entry);
  };
  const dropThreadApprovals = threadId => {
    for (const [id, item] of approvals) {
      if (item.params?.threadId === threadId) approvals.delete(id);
    }
  };
  const disposeKey = Symbol.dispose || Symbol.for('dispose');
  const disposeHandle = handle => {
    if (!handle) return;
    try {
      if (typeof handle[disposeKey] === 'function') handle[disposeKey]();
      else if (typeof handle.unsubscribe === 'function') handle.unsubscribe();
    } catch {}
  };
  const unwatchThread = threadId => {
    const state = threadSubs.get(threadId);
    if (!state) return;
    state.active = false;
    threadSubs.delete(threadId);
    for (const handle of state.handles) disposeHandle(handle);
    state.handles.length = 0;
  };
  const handleNotification = (method, params) => {
    if (method === 'serverRequest/resolved') approvals.delete(params?.requestId);
    if (method === 'turn/completed') dropThreadApprovals(params?.threadId);
    if (!threads.has(params?.threadId) || method === 'item/reasoning/textDelta') return;
    publish({ method, params });
  };
  const syncManagerRequests = (threadId, state, rawRequests) => {
    const active = new Map();
    if (Array.isArray(rawRequests)) {
      for (const request of rawRequests) {
        if (!request || typeof request !== 'object' || request.completed === true) continue;
        if (!requestMethods.has(request.method)) continue;
        if (request.params?.threadId !== threadId) continue;
        if (typeof request.id !== 'string' && typeof request.id !== 'number') continue;
        active.set(request.id, request);
      }
    }
    for (const [id, request] of active) {
      if (state.seen.has(id) || state.rejected.has(id)) continue;
      state.seen.add(id);
      rememberApproval(id, { params: request.params, request, source: 'manager' });
      publish(request);
    }
    for (const id of [...state.seen]) {
      if (active.has(id)) continue;
      state.seen.delete(id);
      if (approvals.get(id)?.source === 'manager') approvals.delete(id);
      publish({ method: 'serverRequest/resolved', params: { threadId, requestId: id } });
    }
    for (const id of [...state.rejected]) {
      if (!active.has(id)) state.rejected.delete(id);
    }
  };
  const watchThread = threadId => {
    if (closed || !manager || threadSubs.has(threadId)) return;
    const state = { active: true, handles: [], seen: new Set(), rejected: new Set() };
    threadSubs.set(threadId, state);
    const track = sub => {
      if (!sub) return;
      state.handles.push(sub);
      Promise.resolve(sub).then(resolved => {
        if (closed || !state.active) { disposeHandle(resolved); return; }
        if (resolved && resolved !== sub) state.handles.push(resolved);
      }, () => {});
    };
    try {
      track(manager.subscribe({
        type: 'thread',
        key: { hostId: 'local', threadId },
        field: 'listState',
        listener: snapshot => {
          if (closed || !state.active || !threads.has(threadId)) return;
          syncManagerRequests(threadId, state, snapshot?.requests);
        },
      }));
      track(manager.subscribe({
        type: 'notification',
        key: { hostId: 'local', threadId },
        methods: notificationMethods,
        listener: notification => {
          if (closed || !state.active || !threads.has(threadId)) return;
          if (!notification || typeof notification.method !== 'string') return;
          handleNotification(notification.method, notification.params);
        },
      }));
    } catch {
      unwatchThread(threadId);
    }
  };
  const dispose = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('message', receive);
    clearInterval(timer);
    for (const threadId of [...threadSubs.keys()]) unwatchThread(threadId);
    const ownedManager = manager;
    manager = null;
    disposeHandle(ownedManager);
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
      if (!response.error && entry.method === 'thread/archive' && typeof entry.threadId === 'string') {
        threads.delete(entry.threadId);
        unwatchThread(entry.threadId);
        dropThreadApprovals(entry.threadId);
      }
      if (entry.method === 'config/read' && !response.error) {
        publish({ id: entry.id, result: { layers: response.result?.layers?.map(layer => ({ name: layer.name })) } });
      } else publish({ ...response, id: entry.id });
      if (joinedThreadId) {
        for (const item of approvals.values()) {
          if (item.params?.threadId === joinedThreadId) publish(item.request);
        }
        watchThread(joinedThreadId);
      }
    } else if (message.type === 'mcp-notification') {
      // Avoid duplicating deltas/items when the Utility manager stream already watches this thread.
      if (threadSubs.has(message.params?.threadId)) return;
      handleNotification(message.method, message.params);
    } else if (message.type === 'mcp-request') {
      const request = message.request;
      const threadId = request?.params?.threadId;
      if (typeof threadId !== 'string') return;
      // Other App tools and unrelated local approvals remain owned by the App.
      if (!requestMethods.has(request.method)) return;
      rememberApproval(request.id, { params: request.params, request, source: 'window' });
      if (threads.has(threadId)) publish(request);
    } else if (message.type === 'codex-app-server-fatal-error' || message.type === 'codex-app-server-connection-changed') {
      publish({ bridgeError: 'App 后台连接发生变化，请保存并重连；未确认的操作结果未知' }); dispose();
    }
  };
  const timer = setInterval(() => { if (Date.now() - touched > 30000) dispose(); }, 5000);
  window.addEventListener('message', receive);
  const api = {
    dispose,
    heartbeat() { touched = Date.now(); return true; },
    attachManager(candidate) {
      touched = Date.now();
      if (closed || manager || !candidate || typeof candidate.dup !== 'function' || typeof candidate.subscribe !== 'function') return false;
      // Hold our own ref-counted stub so disposing this bridge never disposes the App's manager.
      manager = candidate.dup();
      delete api.attachManager;
      if (typeof manager.onRpcBroken === 'function') {
        manager.onRpcBroken(() => {
          if (closed) return;
          publish({ bridgeError: 'App 后台连接发生变化，请保存并重连；未确认的操作结果未知' });
          dispose();
        });
      }
      for (const threadId of threads) watchThread(threadId);
      return true;
    },
    async send(frame) {
      if (closed) throw Error('App 消息桥已关闭，结果未知');
      touched = Date.now();
      if (frame.method) {
        if (!methods.has(frame.method)) throw Error('App 消息桥不允许此方法');
        if (frame.method === 'thread/unsubscribe') {
          // This is the App's connection. Never unsubscribe its live thread.
          threads.delete(frame.params.threadId);
          unwatchThread(frame.params.threadId);
          dropThreadApprovals(frame.params.threadId);
          publish({ id: frame.id, result: { status: 'unsubscribed' } }); return;
        }
        const id = key + ':' + frame.id;
        if (pending.size >= 64 || pending.has(id)) throw Error('App 消息桥请求重复或过多');
        pending.set(id, { id: frame.id, method: frame.method, threadId: frame.params?.threadId });
        try {
          await window.electronBridge.sendMessageFromView({ type: 'mcp-request', hostId: 'local',
            request: { id, method: frame.method, params: frame.params } });
        } catch (error) { pending.delete(id); throw error; }
      } else {
        const entry = approvals.get(frame.id);
        if (!entry) throw Error('审批已过期或不属于此连接');
        if (entry.source === 'manager' && manager) {
          const threadId = entry.params.threadId;
          if ('error' in frame) {
            // Leave the native Desktop prompt open for local handling instead of
            // sending a JSON-RPC error that cancels it, and do not re-emit it.
            const state = threadSubs.get(threadId);
            if (state) { state.seen.delete(frame.id); state.rejected.add(frame.id); }
            approvals.delete(frame.id);
            return;
          }
          const method = entry.request.method;
          if (method === 'item/tool/requestUserInput') {
            await manager.replyWithUserInputResponse(threadId, frame.id, frame.result);
          } else if (method === 'item/commandExecution/requestApproval') {
            await manager.replyWithCommandExecutionApprovalDecision(threadId, frame.id, frame.result?.decision);
          } else if (method === 'item/fileChange/requestApproval') {
            await manager.replyWithFileChangeApprovalDecision(threadId, frame.id, frame.result?.decision);
          } else {
            throw Error('App 消息桥不支持此审批回复');
          }
          approvals.delete(frame.id);
          return;
        }
        await window.electronBridge.sendMessageFromView({ type: 'mcp-response', hostId: 'local',
          response: frame, threadId: entry.params.threadId });
        approvals.delete(frame.id);
      }
    },
  };
  window[key] = api;
  return true;
}`;

// Invoked via CDP Runtime.callFunctionOn(Map.prototype instances) so the local
// AppServerManager stub is bound directly to the bridge closure without being
// exposed globally.
export const attachManagerFunction = String.raw`async function(key) {
  const bridge = window[key];
  if (!bridge || typeof bridge.attachManager !== 'function') return false;
  bridge.heartbeat?.();
  const isStub = value => Boolean(value) && (typeof value === 'object' || typeof value === 'function')
    && typeof value.dup === 'function' && typeof value.onRpcBroken === 'function'
    && String(value) === '[object RpcStub]';
  const candidates = [];
  const seen = new Set();
  const add = candidate => {
    if (!isStub(candidate) || seen.has(candidate)) return;
    seen.add(candidate);
    candidates.push(candidate);
  };
  for (const map of this) {
    try {
      const local = map.get('local');
      if (local && typeof local === 'object') {
        if (local.active === true && local.connection && typeof local.connection.connectedAt === 'number') {
          add(local.connection.client);
        }
        if (local.hostId === 'local' && typeof local.directPortGeneration === 'string') {
          add(local.rpc);
        }
        if (local.status === 'ready' && local.client?.hostId === 'local' && typeof local.client.directPortGeneration === 'string') {
          add(local.client.rpc);
        }
      }
    } catch {}
  }
  const disposeKey = Symbol.dispose || Symbol.for('dispose');
  for (const candidate of candidates) {
    const probe = candidate.dup();
    let verified = false;
    try {
      verified = (await probe.getHostId()) === 'local';
    } catch {
      verified = false;
    } finally {
      try { probe[disposeKey]?.(); } catch {}
    }
    if (verified) {
      bridge.heartbeat?.();
      return bridge.attachManager(candidate) === true;
    }
  }
  bridge.heartbeat?.();
  return false;
}`;

export function rendererBridgeExpression(key: string, binding: string) {
  return `(${source})(${JSON.stringify(key)},${JSON.stringify(binding)})`;
}
