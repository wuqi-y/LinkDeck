import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { BrowserPanel } from '../frontend/desktop/BrowserPanel.tsx';
import { BrowserPage } from '../frontend/browser/BrowserPage.tsx';
import { DesktopPage } from '../frontend/desktop/DesktopPage.tsx';
import { createDesktop } from '../frontend/desktop/store.ts';
import { createBrowserWorkspace } from '../frontend/browser/store.ts';
import { Socket, environment, tick } from './helpers/transport.mjs';
import { reactDom } from './helpers/react-dom.mjs';

const chrome = { status: 'ready', epoch: 'epoch', detail: 'ready', tabs: [{ id: 'tab1', title: 'Local', url: 'http://localhost:3000' }, { id: 'tab2', title: 'Other', url: 'https://example.test' }] };
async function fixture(t) {
  const socket = new Socket(), model = createBrowserWorkspace(environment(socket));
  t.after(() => model.stop()); model.start(); await tick(); socket.onopen();
  socket.receive({ type: 'auth-result', deviceId: 'mac', status: 'ok' });
  socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', chrome }] });
  const grant = id => ({ siteId: id, url: `https://${id}.apps.test/__linkdeck/enter`, token: 'a'.repeat(64), origin: 'http://localhost:3000' });
  const reply = (request, id = 'first') => socket.receive({ type: 'browser-site-result', requestId: request.requestId, value: grant(id) });
  return { socket, model, reply, grant };
}
test('native browser selects an authenticated site without requesting screenshots or input control', async t => {
  const f = await fixture(t), opening = f.model.select('tab1'), request = f.socket.messages.at(-1);
  assert.equal(request.type, 'browser-site-open'); assert.equal(request.epoch, 'epoch');
  f.reply(request); await opening;
  assert.equal(f.model.store.getState().site.siteId, 'first');
  assert.equal(f.socket.messages.some(m => ['attach', 'browser-call', 'browser-media', 'control'].includes(m.type)), false);
  f.socket.onclose({ code: 1006 });
  assert.equal(f.model.store.getState().site, null);
  assert.equal(f.model.store.getState().selected, null);
});
test('late native grants and old revocations cannot replace a newer site', async t => {
  const f = await fixture(t), first = f.model.select('tab1'), old = f.socket.messages.at(-1);
  const second = f.model.select('tab2'), next = f.socket.messages.at(-1);
  f.reply(old, 'old'); await first;
  assert.equal(f.model.store.getState().site, null);
  f.reply(next, 'new'); await second;
  f.socket.receive({ type: 'browser-site-closed', siteId: 'old', reason: 'old closed' });
  assert.equal(f.model.store.getState().site.siteId, 'new');
  f.socket.receive({ type: 'browser-site-closed', siteId: 'new', reason: 'permission revoked' });
  assert.equal(f.model.store.getState().site, null); assert.match(f.model.store.getState().error, /revoked/);
});
test('native opening failures remain visible and cancel the unused grant', async t => {
  const f = await fixture(t), pending = f.model.select('tab1'), call = f.socket.messages.at(-1);
  f.socket.receive({ type: 'browser-site-result', requestId: call.requestId, error: 'BROWSER_PROXY_ORIGIN 未配置' });
  await pending;
  assert.equal(f.model.store.getState().chrome.status, 'ready');
  assert.match(f.model.store.getState().error, /BROWSER_PROXY_ORIGIN/);
  assert.equal(f.socket.messages.at(-1).type, 'browser-site-close');
});
test('native page posts a single-use entry into a sandboxed iframe and removes it on revocation', async t => {
  const dom = await reactDom(t), f = await fixture(t), submissions = [];
  dom.window.HTMLElement.prototype.submit = function () { submissions.push({ action: this.getAttribute('action'), token: this.querySelector('[name="token"]').value }); };
  await dom.render(createElement(MemoryRouter, null, createElement(BrowserPage, { workspace: f.model })));
  await dom.act(async () => {
    const pending = f.model.select('tab1'); f.reply(f.socket.messages.at(-1)); await pending;
  });
  const iframe = dom.document.querySelector('iframe');
  assert.ok(iframe);
  assert.equal(iframe.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
  assert.equal(iframe.getAttribute('referrerPolicy'), 'no-referrer');
  assert.equal(submissions.length, 1); assert.equal(submissions[0].action.includes(submissions[0].token), false);
  assert.equal(dom.document.querySelector('.br-surface img'), null);
  await dom.act(async () => f.socket.receive({ type: 'browser-site-closed', siteId: 'first', reason: 'closed' }));
  assert.equal(dom.document.querySelector('iframe'), null);
});
test('desktop Chrome panel only connects after a click and keeps consent failures visible', async t => {
  const dom = await reactDom(t), calls = [];
  const api = {
    chromeDiscovery: async () => ({ ok: true, value: { installed: true, detail: 'local Chrome found' } }),
    connectChrome: async () => { calls.push('connect'); return { ok: false, error: 'Chrome 授权被取消' }; },
    openChromeSetup: async () => { calls.push('setup'); return { ok: true }; },
    disconnectChrome: async () => { calls.push('disconnect'); return { ok: true }; },
  };
  await dom.render(createElement(BrowserPanel, { api, host: { relay: 'online', chrome: { status: 'disconnected', detail: '请在本机连接', epoch: null, tabs: [] } } }));
  assert.equal(calls.length, 0);
  assert.equal(dom.document.querySelector('button.primary').textContent, '一键开启');
  await dom.click('button.primary'); assert.deepEqual(calls, ['connect']);
  assert.match(dom.document.querySelector('[role="alert"]').textContent, /授权被取消/);
  await dom.render(createElement(BrowserPanel, { api, host: { relay: 'online', chrome: { status: 'connecting', detail: '等待授权', epoch: null, tabs: [] } } }));
  assert.match(dom.document.querySelector('button.btn-danger-subtle').textContent, /取消连接/);
  await dom.click('button.btn-danger-subtle'); assert.deepEqual(calls, ['connect', 'disconnect']);
});

test('one-click setup can be cancelled before the first host update and ignores the old result', async t => {
  const dom = await reactDom(t);
  let finish, cancelled = 0;
  const api = {
    chromeDiscovery: async () => ({ ok: true, value: { installed: true, detail: 'Chrome found' } }),
    connectChrome: () => new Promise(resolve => { finish = resolve; }),
    disconnectChrome: async () => { cancelled++; return { ok: true }; },
  };
  await dom.render(createElement(BrowserPanel, { api, host: { relay: 'online' } }));
  await dom.click('button.primary');
  assert.match(dom.document.querySelector('[role="status"]').textContent, /正在开启/);
  assert.match(dom.document.querySelector('button.btn-danger-subtle').textContent, /取消连接/);
  await dom.click('button.btn-danger-subtle');
  await dom.act(async () => finish({ ok: false, error: '旧连接已取消' }));
  assert.equal(cancelled, 1);
  assert.equal(dom.document.querySelector('button.primary').textContent, '一键开启');
  assert.equal(dom.document.querySelector('[role="alert"]'), null);
});

test('the retired desktop browser route shows the overview without a Chrome shortcut', async t => {
  const dom = await reactDom(t), ok = value => Promise.resolve({ ok: true, value });
  const client = createDesktop({
    getState: () => ok({ relay: 'online', bridge: 'offline', agents: {}, sessions: [], pluginReports: [], chrome,
      config: { name: 'Mac', serverUrl: 'https://relay.test', projectIds: [], pluginIds: [], codexProjectIds: [] } }),
    projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([]), sessionsEnabled: () => ok(false),
    codexSharedMode: () => ok({ status: 'stopped', detail: '' }), onState: () => () => {},
  });
  await dom.render(createElement(MemoryRouter, { initialEntries: ['/browser'] }, createElement(DesktopPage, { client })));
  assert.equal(dom.document.querySelector('#panel-overview').hidden, false);
  assert.equal(dom.document.querySelector('#tab-browser, #panel-browser, #jump-browser'), null);
});

test('new tabs attach exactly once with either catalog/creation response order', async t => {
  for (const catalogFirst of [false, true]) {
    const { model, socket } = await fixture(t), url = 'https://new.test/';
    const create = model.create(url), request = socket.messages.at(-1);
    assert.deepEqual(request.action, { op: 'create', url });
    const catalog = () => socket.receive({ type: 'catalog', devices: [{ id: 'mac', chrome: {
      ...chrome, tabs: [...chrome.tabs, { id: 'created', title: 'New', url }],
    } }] });
    if (catalogFirst) catalog();
    socket.receive({ type: 'browser-result', requestId: request.requestId, value: { targetId: 'created' } });
    await create;
    if (!catalogFirst) catalog();
    assert.equal(model.store.getState().selected, 'created');
    assert.equal(model.store.getState().creating, false);
    catalog();
    assert.equal(socket.messages.filter(m => m.type === 'browser-site-open').length, 1);
    model.closeTab('created');
    assert.deepEqual(model.store.getState().opened, []);
    assert.equal(socket.messages.at(-1).type, 'browser-site-close');
    assert.equal(socket.messages.some(m => m.action?.op === 'close'), false);
  }
});

test('workspace navigation targets only the current mirror and ignores stale readiness', async t => {
  const dom = await reactDom(t), f = await fixture(t), posts = [];
  dom.window.HTMLElement.prototype.submit = () => {};
  await dom.render(createElement(MemoryRouter, null, createElement(BrowserPage, { workspace: f.model })));
  const select = async (id, grant) => dom.act(async () => {
    const pending = f.model.select(id); f.reply(f.socket.messages.at(-1), grant); await pending;
  });
  const ready = (source, origin) => dom.act(async () => {
    const event = new dom.window.Event('message');
    Object.assign(event, { source, origin, data: { type: 'linkdeck-toolbar', ready: true, back: true, forward: false } });
    dom.window.dispatchEvent(event);
  });
  const attachWindow = () => {
    const source = { postMessage: (...args) => posts.push(args) };
    Object.defineProperty(dom.document.querySelector('iframe'), 'contentWindow', { value: source });
    return source;
  };
  await select('tab1', 'first');
  const first = attachWindow();
  await ready(first, 'https://first.apps.test');
  await dom.click('[aria-label="后退"]');
  assert.equal(posts[0][0].op, 'back'); assert.equal(posts[0][1], 'https://first.apps.test');
  await select('tab2', 'second');
  const second = attachWindow();
  await ready(first, 'https://first.apps.test');
  await ready(second, 'https://unrelated.test');
  assert.equal(dom.document.querySelector('[aria-label="后退"]').disabled, true);
  await ready(second, 'https://second.apps.test');
  assert.equal(dom.document.querySelector('[aria-label="前进"]').disabled, true);
  await dom.click('[aria-label="刷新网页"]');
  assert.equal(posts[1][0].op, 'reload'); assert.equal(posts[1][1], 'https://second.apps.test');
});
