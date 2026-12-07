import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { rendererUsageExpression } from '../client/agy/usage.ts';
import { AgyHost } from '../client/agy/host.ts';
import { checkAgyCall } from '../shared/agy.ts';
import { resetLabel, selectModelQuota, usagePanel } from '../frontend/renderers/agy-usage.ts';
import { roundedRectPath } from '../frontend/antigravity/ComposerQuotaBorder.tsx';
import { modelPicker } from '../frontend/renderers/agy-models.ts';
import { menuDom } from './helpers/menu-dom.mjs';

const profile = ['.gemini', 'antigravity'];
const now = Date.parse('2026-12-03T04:00:00Z');
const bucket = (window, fraction) => ({ window, displayName: window, remaining: { case: 'remainingFraction', value: fraction } });

function renderer() {
  const state = { authState: { current: { state: 'signedIn' } }, userStatus: { email: 'private@example.test', userTier: { name: 'Google AI Pro' } },
    modelQuotaApi: { queries: { all: { status: 'fulfilled', originalArgs: { native: true }, fulfilledTimeStamp: now,
      data: { isInitialized: true, groups: [
        { displayName: 'Gemini Models', buckets: [{ ...bucket('weekly', 0.74), resetTime: { seconds: 1796712046n, nanos: 123456789 } }, bucket('5h', 0)] },
        { displayName: 'Claude and GPT models', buckets: [bucket('weekly', 0.66), bucket('5h', 1)] },
      ], secret: 'private' } } } } };
  const store = { getState: () => state, dispatch() { throw new Error('cache reads must not dispatch'); } };
  const source = { '__reactFiber$test': { tag: 10, memoizedProps: { value: { store } },
    return: { tag: 10, memoizedProps: { value: { appDataDirPathSegments: profile } } } } };
  const context = vm.createContext({ navigator: { userAgent: 'Antigravity/2.37.0' }, sshRemote: { kind: 'local' },
    document: { querySelector: () => source }, fetch() { throw new Error('no quota API calls'); },
    profile, refresh: false, state, store });
  return { state, store, context, read: () => vm.runInContext(rendererUsageExpression(context.profile, context.refresh), context) };
}

test('reads native memory cache, preserving zero/full quota and allowing only display fields', async () => {
  const { read } = renderer();
  const value = await read();
  assert.equal(value.groups[0].buckets[1].remaining, 0);
  assert.equal(value.groups[1].buckets[1].remaining, 1);
  assert.equal(value.groups[1].buckets[1].resetAt, null);
  assert.equal(value.groups[0].buckets[0].resetAt, 1796712046123);
  assert.equal(value.updatedAt, now);
  assert.doesNotMatch(JSON.stringify(value), /email|private|originalArgs|requestId/);
});

test('rejects missing/broken cache and never reads remote or mismatched profiles', async () => {
  const { state, context, read } = renderer();
  context.sshRemote.kind = 'ssh'; assert.equal(await read(), null);
  context.sshRemote.kind = 'local'; context.profile = ['.gemini', 'other']; assert.equal(await read(), null);
  context.profile = profile; state.authState.current.state = 'signedOut'; await assert.rejects(read(), /尚未登录/);
  state.authState.current.state = 'signedIn'; state.modelQuotaApi.queries.all.data.readFailed = true;
  await assert.rejects(read(), /更新失败/);
  delete state.modelQuotaApi.queries.all.data.readFailed;
  state.modelQuotaApi.queries.all.data.groups[0].buckets[0].remaining.value = 2;
  await assert.rejects(read(), /比例无效/);
  delete state.modelQuotaApi.queries.all;
  await assert.rejects(read(), /尚未缓存/);
});

test('refresh invokes the existing App action with its original dependencies and detects account changes', async () => {
  const { state, context, read } = renderer();
  context.refresh = true;
  await assert.rejects(read(), /未找到 App 的用量刷新动作/);
  context.afterRefresh = () => { state.modelQuotaApi.queries.all.fulfilledTimeStamp = now + 1000; };
  vm.runInContext(`
    globalThis.nativeRefresh = async function nativeRefresh(args, dispatch) {
      const signature = 'getRunningQueryThunk("getModelQuota") forceRefresh:!0 subscribe:!1';
      if (!signature || args !== state.modelQuotaApi.queries.all.originalArgs || dispatch !== store.dispatch) throw Error('wrong native action dependencies');
      afterRefresh();
    };
  `, context);
  assert.equal((await read()).updatedAt, now + 1000);
  context.afterRefresh = () => { state.userStatus.email = 'another@example.test'; };
  await assert.rejects(read(), /账户已切换/);
});

test('host coalesces refreshes, polls cache without refreshing and permits retry after failure', async () => {
  const host = Object.create(AgyHost.prototype);
  const reads = [];
  let finish;
  const read = async (_base, refresh) => { reads.push(refresh); return new Promise(resolve => { finish = resolve; }); };
  const first = host.readUsage(false, read);
  const second = host.readUsage(true, read);
  finish({ groups: [] }); await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, [false, true]);
  const third = host.readUsage(true, read);
  finish({ groups: [] }); await Promise.all([second, third]);
  const cached = host.readUsage(true, read); assert.deepEqual(reads, [false, true, false]); finish({}); await cached;
  host.usageRefreshAt = 0;
  await assert.rejects(host.readUsage(true, async () => { throw new Error('native failure'); }), /native failure/);
  const retry = host.readUsage(true, read); assert.equal(reads.at(-1), true); finish({}); await retry;
});

test('usage is read-only on shared chats/projects and cannot supply arbitrary commands', () => {
  for (const kind of ['chat', 'project']) assert.equal(checkAgyCall({ kind, writable: false }, 'usage', { refresh: true }), false);
  assert.throws(() => checkAgyCall({ kind: 'plugin', writable: true }, 'usage'), /不支持/);
  assert.throws(() => checkAgyCall({ kind: 'chat' }, 'usage', { refresh: 'script' }), /参数无效/);
});

test('reset countdown never assumes a past window has replenished', () => {
  assert.equal(resetLabel(now + (5 * 24 + 2) * 3600_000, now), '5 天 2 小时后重置');
  assert.equal(resetLabel(now + 137 * 60_000, now), '2 小时 17 分钟后重置');
  assert.equal(resetLabel(now - 1, now), '已到重置时间，等待 App 更新');
  assert.equal(resetLabel(null, now), '暂无重置时间');
});

test('usage remains accessible when chat writing is disabled and restores menu focus', async t => {
  const { anchor, menu, document, key } = menuDom(t);
  const calls = [];
  const label = document.createElement('span'); anchor.append(label);
  const picker = modelPicker(anchor, menu, label, () => {}, () => {}, async refresh => {
    calls.push(refresh); return { updatedAt: now, plan: 'Google AI Pro', groups: [
      { name: 'Gemini Models', buckets: [{ name: 'weekly', window: 'weekly', remaining: 0.74, resetAt: now + 3600_000 }] },
    ] };
  });
  picker.reset(); picker.lock(true, true);
  anchor.click();
  const trigger = menu.querySelector('.usage-trigger'); trigger.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [false, true]);
  assert.match(menu.textContent, /74% 剩余/);
  assert.match(menu.textContent, /Gemini 模型/);
  assert.match(menu.textContent, /Google AI Pro/);
  key(document.activeElement, 'Escape');
  assert.equal(document.activeElement, trigger);
  assert.equal(menu.hidden, false);
  key(document.activeElement, 'Escape'); assert.equal(menu.hidden, true);
  picker.reset();
});

test('closing a usage view discards late data and suppresses the pending refresh', async t => {
  const { menu } = menuDom(t);
  let resolve, calls = 0;
  const panel = usagePanel(menu, () => { calls++; return new Promise(done => { resolve = done; }); });
  const open = panel.open(); panel.close();
  resolve({ updatedAt: now, plan: 'old device', groups: [] }); await open;
  assert.equal(calls, 1);
  assert.doesNotMatch(menu.textContent, /old device/);
});

test('native refresh failures remain visible alongside the cached balance', async t => {
  const { menu } = menuDom(t);
  const panel = usagePanel(menu, async refresh => {
    if (refresh) throw new Error('App 离线');
    return { updatedAt: now, plan: '', groups: [{ name: 'Gemini Models', buckets: [
      { window: '5h', remaining: 0, resetAt: null },
    ] }] };
  });
  t.after(() => panel.close());
  await panel.open();
  assert.match(menu.textContent, /0% 剩余/);
  assert.match(menu.textContent, /用量同步失败：App 离线/);
});

test('selectModelQuota maps model families to quota groups and clamps fractions', () => {
  const usage = {
    updatedAt: now,
    plan: 'Google AI Pro',
    groups: [
      {
        name: 'Gemini Models',
        buckets: [
          { name: 'weekly', window: 'weekly', remaining: 0.7, resetAt: now + 3600_000 },
          { name: '5h', window: '5h', remaining: 0.67, resetAt: now + 1800_000 },
        ],
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          { name: 'weekly', window: 'weekly', remaining: 1.5, resetAt: null },
          { name: '5h', window: '5h', remaining: -0.2, resetAt: null },
        ],
      },
    ],
  };

  assert.deepEqual(selectModelQuota(usage, { id: 'orch-neon', family: 'Orchestrator', variant: 'Neon' }), {
    groupName: 'Gemini 模型',
    weekly: 0.7,
    fiveHour: 0.67,
  });
  assert.deepEqual(selectModelQuota(usage, { id: 'gemini-neon', family: 'Gemini Neon', variant: 'High' }), {
    groupName: 'Gemini 模型',
    weekly: 0.7,
    fiveHour: 0.67,
  });
  assert.deepEqual(selectModelQuota(usage, { id: 'claude-sonnet', family: 'Claude Sonnet 4', variant: '' }), {
    groupName: 'Claude 和 GPT 模型',
    weekly: 1,
    fiveHour: 0,
  });
  assert.deepEqual(selectModelQuota(usage, { id: 'gpt-5', family: 'GPT', variant: 'High' }), {
    groupName: 'Claude 和 GPT 模型',
    weekly: 1,
    fiveHour: 0,
  });
  assert.deepEqual(selectModelQuota(usage, null), {
    groupName: 'Gemini 模型',
    weekly: 0.7,
    fiveHour: 0.67,
  });
  assert.equal(selectModelQuota({ updatedAt: now, plan: '', groups: [] }, null), null);
  assert.equal(selectModelQuota({
    updatedAt: now,
    plan: '',
    groups: [{ name: 'Gemini Models', buckets: [{ name: 'weekly', window: 'weekly', remaining: null, resetAt: null }] }],
  }, null), null);
});

test('roundedRectPath builds an open counter-clockwise SVG path from top-left with clamped radius', () => {
  const normal = roundedRectPath(1, 1, 300, 80, 17);
  assert.equal(normal.startsWith('M 18 1 A 17 17 0 0 0 1 18'), true);
  assert.equal(normal.endsWith('H 18'), true);
  assert.equal(normal.includes('Z'), false);

  const clamped = roundedRectPath(4.75, 4.75, 10, 8, 13.25);
  assert.equal(clamped.startsWith('M 8.75 4.75 A 4 4 0 0 0 4.75 8.75'), true);
  assert.equal(clamped.endsWith('H 8.75'), true);
});
