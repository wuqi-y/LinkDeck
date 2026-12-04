import type { QuotaStore, QuotaFiber } from './types.ts';
// Runs inside the existing desktop renderer. Read its Redux cache, never an LS
// client or quota endpoint. A refresh reuses the action used by its Usage panel.
export async function rendererUsage(profile: string[], refresh: boolean) {
  if (!navigator.userAgent.includes('Antigravity/') || (globalThis as typeof globalThis & { sshRemote?: { kind?: string } }).sshRemote?.kind !== 'local') return null;
  const source = document.querySelector('[data-testid="model-selector-trigger"],a[href="/customizations"]')
    || document.querySelector('#root')?.firstElementChild;
  const fiberKey = source && Object.keys(source).find(key => key.startsWith('__reactFiber$'));
  let fiber: QuotaFiber | undefined = source && fiberKey ? (source as unknown as Record<string, QuotaFiber>)[fiberKey] : undefined;
  let store: QuotaStore | undefined, appData: string[] | undefined;
  for (; fiber; fiber = fiber.return) {
    if (fiber.tag !== 10) continue;
    const value = fiber.memoizedProps?.value;
    if (typeof value?.store?.getState === 'function' && typeof value.store.dispatch === 'function') store = value.store;
    if (Array.isArray(value?.appDataDirPathSegments)) appData = value.appDataDirPathSegments;
  }
  if (!store || !appData || JSON.stringify(appData) !== JSON.stringify(profile)) return null;
  const state = () => store!.getState();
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
  if (cached!.data!.groups!.length > 16) throw new Error('本地用量分组过多');
  const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 200) : '';
  const groups = cached!.data!.groups!.map(group => {
    if (!Array.isArray(group.buckets) || group.buckets.length > 16) throw new Error('本地用量限额格式无效');
    return { name: text(group.displayName), buckets: group.buckets.filter(b => !b.disabled).map(bucket => {
      const fraction = bucket.remaining?.case === 'remainingFraction' ? bucket.remaining.value : null;
      if (fraction !== null && (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)) throw new Error('本地用量比例无效');
      const resetAt = bucket.resetTime ? Number(bucket.resetTime.seconds) * 1000 + Math.floor((bucket.resetTime.nanos || 0) / 1e6) : null;
      if (resetAt !== null && (!Number.isSafeInteger(resetAt) || resetAt < 0)) throw new Error('本地用量重置时间无效');
      return { name: text(bucket.displayName), window: text(bucket.window), remaining: fraction, resetAt };
    }) };
  });
  return { plan: text(state().userStatus?.userTier?.name), updatedAt: cached!.fulfilledTimeStamp!, groups };
}

