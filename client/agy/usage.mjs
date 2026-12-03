import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import WebSocket from 'ws';

// Runs inside the existing desktop renderer. Read its Redux cache, never an LS
// client or quota endpoint. A refresh reuses the action used by its Usage panel.
export async function rendererUsage(profile, refresh) {
  if (!navigator.userAgent.includes('Antigravity/') || globalThis.sshRemote?.kind !== 'local') return null;
  const source = document.querySelector('[data-testid="model-selector-trigger"],a[href="/customizations"]')
    || document.querySelector('#root')?.firstElementChild;
  let fiber = source?.[Object.keys(source).find(key => key.startsWith('__reactFiber$'))];
  let store, appData;
  for (; fiber; fiber = fiber.return) {
    if (fiber.tag !== 10) continue;
    const value = fiber.memoizedProps?.value;
    if (typeof value?.store?.getState === 'function' && typeof value.store.dispatch === 'function') store = value.store;
    if (Array.isArray(value?.appDataDirPathSegments)) appData = value.appDataDirPathSegments;
  }
  if (!store || !appData || JSON.stringify(appData) !== JSON.stringify(profile)) return null;
  const state = () => store.getState();
  if (state().authState?.current?.state !== 'signedIn') throw new Error('Antigravity 尚未登录');
  const account = state().userStatus?.email;
  const query = () => state().modelQuotaApi?.queries?.all;
  if (refresh) {
    // Minified names change between releases. Identify the native refresh action
    // by its quota-only behavior; never construct a request or expose auth data.
    const actions = Object.values(Object.getOwnPropertyDescriptors(globalThis))
      .filter(d => typeof d.value === 'function').map(d => d.value)
      .filter(fn => {
        const code = Function.prototype.toString.call(fn);
        return code.includes('getRunningQueryThunk("getModelQuota"') && code.includes('forceRefresh:!0')
          && code.includes('subscribe:!1');
      });
    if (actions.length !== 1) throw new Error('未找到 App 的用量刷新动作，请在 Antigravity 中打开「查看用量」');
    const args = query()?.originalArgs;
    if (!args) throw new Error('App 尚未初始化用量刷新，请先在 Antigravity 中打开「查看用量」');
    await actions[0](args, store.dispatch);
  }
  // Switching accounts while a refresh is pending must not report the old balance.
  if (state().authState?.current?.state !== 'signedIn' || state().userStatus?.email !== account) {
    throw new Error('Antigravity 账户已切换，请重新读取用量');
  }
  const cached = query();
  if (cached?.status === 'rejected' || cached?.data?.readFailed) throw new Error('Antigravity 用量更新失败，请在 App 中重试');
  if (!cached?.data?.isInitialized || !Array.isArray(cached.data.groups) || !Number.isFinite(cached.fulfilledTimeStamp)) {
    throw new Error('App 尚未缓存用量，请先在 Antigravity 中打开「查看用量」');
  }
  if (cached.data.groups.length > 16) throw new Error('本地用量分组过多');
  const text = value => typeof value === 'string' ? value.slice(0, 200) : '';
  const groups = cached.data.groups.map(group => {
    if (!Array.isArray(group.buckets) || group.buckets.length > 16) throw new Error('本地用量限额格式无效');
    return { name: text(group.displayName), buckets: group.buckets.filter(b => !b.disabled).map(bucket => {
      const fraction = bucket.remaining?.case === 'remainingFraction' ? bucket.remaining.value : null;
      if (fraction !== null && (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)) throw new Error('本地用量比例无效');
      const resetAt = bucket.resetTime ? Number(bucket.resetTime.seconds) * 1000 + Math.floor((bucket.resetTime.nanos || 0) / 1e6) : null;
      if (resetAt !== null && (!Number.isSafeInteger(resetAt) || resetAt < 0)) throw new Error('本地用量重置时间无效');
      return { name: text(bucket.displayName), window: text(bucket.window), remaining: fraction, resetAt };
    }) };
  });
  return { plan: text(state().userStatus?.userTier?.name), updatedAt: cached.fulfilledTimeStamp, groups };
}

async function connect(file) {
  let source;
  try { source = await readFile(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('未找到 Antigravity 本地调试入口，请保持 App 开启并启用远程调试', { cause: error });
    throw error;
  }
  const [port, path] = source.trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(path)) {
    throw new Error('Antigravity 本地调试入口无效');
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { handshakeTimeout: 3000, maxPayload: 1024 * 1024 });
  let sequence = 0;
  const pending = new Map();
  const fail = error => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
  };
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('Antigravity 窗口连接已关闭')));
  socket.on('message', raw => {
    let message;
    try { message = JSON.parse(raw); }
    catch { fail(new Error('Antigravity 调试响应无效')); socket.terminate(); return; }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return {
    call(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('读取 Antigravity 本地用量超时')); }, 15_000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params, sessionId }), error => {
          if (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      });
    },
    close() { socket.close(); },
  };
}

export async function localUsage(base, refresh = false, userData = process.env.AGY_USER_DATA_DIR || join(homedir(), 'Library/Application Support/Antigravity')) {
  const profile = relative(homedir(), resolve(base)).split('/');
  const client = await connect(join(userData, 'DevToolsActivePort'));
  try {
    const { targetInfos } = await client.call('Target.getTargets');
    for (const target of targetInfos) {
      // Exclude external pages and SSH windows before any cache read or action.
      if (target.type !== 'page' || !/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/.test(target.url)) continue;
      const { sessionId } = await client.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      try {
        const result = await client.call('Runtime.evaluate', {
          expression: `(${rendererUsage.toString()})(${JSON.stringify(profile)},${refresh === true})`,
          returnByValue: true, awaitPromise: true,
        }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '读取本地用量失败');
        if (result.result?.value) return result.result.value;
      } finally { await client.call('Target.detachFromTarget', { sessionId }); }
    }
    throw new Error('没有找到当前数据目录的 Antigravity 本机窗口');
  } finally { client.close(); }
}
