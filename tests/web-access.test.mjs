import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { reactDom } from './helpers/react-dom.mjs';
import { createVerifier } from '../shared/device-crypto.ts';
import { blockRules, describeBrowser, formatBrowserId, validateBlockEntries, validateBlockRules, validateBrowser } from '../shared/web-access.ts';
import { browserId, fingerprintTraits, hash64, BROWSER_ID_KEY } from '../frontend/state/browser.ts';
import { remoteWebs } from '../client/connection.ts';
import { savedConfig } from '../client/config.ts';
import { Relay } from '../server/relay.ts';
import { AttemptGuard } from '../server/auth.ts';
import { DeviceRegistry } from '../server/registry.ts';

const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1', platform: 'iPhone', language: 'zh-CN', timezone: 'Asia/Shanghai', screen: '390×844 @3x', cores: 6, memory: null, touch: true };
const mac = { ...iphone, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', platform: 'MacIntel', screen: '1512×982 @2x', cores: 10, memory: 8, touch: false };
const browser = (n, info = iphone, fingerprint = String(n).padStart(16, 'f')) => ({ id: String(n).padStart(32, 'a'), fingerprint, info });

test('browser identities are validated and described for the device owner', () => {
  const parsed = validateBrowser({ ...browser(1), info: { ...iphone, userAgent: 'x'.repeat(900), extra: 'dropped' } });
  assert.equal(parsed.info.userAgent.length, 400, 'free text is cut, not rejected');
  assert.equal('extra' in parsed.info, false);
  assert.throws(() => validateBrowser({ id: 'short', fingerprint: 'f'.repeat(16) }), /浏览器标识/);
  assert.throws(() => validateBrowser({ id: 'a'.repeat(32), fingerprint: 'nothex!!nothex!!' }), /指纹/);
  assert.throws(() => validateBrowser(undefined), /浏览器标识/);
  assert.deepEqual(describeBrowser(iphone), { browser: 'Safari 17', os: 'iPhone', kind: '手机' });
  assert.deepEqual(describeBrowser(mac), { browser: 'Chrome 126', os: 'macOS', kind: '电脑' });
  assert.deepEqual(describeBrowser({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0', platform: 'Win32', touch: false }), { browser: 'Edge 126', os: 'Windows', kind: '电脑' });
  assert.equal(formatBrowserId('3fa291c077be' + '0'.repeat(20)), '3FA2-91C0-77BE');
  assert.throws(() => validateBlockRules([{ browserId: 'a'.repeat(32), fingerprint: null, expiresIn: -1 }]), /期限/);
  assert.throws(() => validateBlockRules(new Array(201).fill({ browserId: 'a'.repeat(32), fingerprint: null, expiresIn: null })), /黑名单/);
  const entries = validateBlockEntries([
    { id: 'one', browserId: 'a'.repeat(32), fingerprint: null, label: 'Safari', ip: '1.2.3.4', ipLocation: '中国 广东省 深圳市 · 电信', createdAt: 1, until: null },
    { id: 'two', browserId: 'b'.repeat(32), fingerprint: 'f'.repeat(16), label: 'Chrome', ip: '', createdAt: 1, until: 5_000 },
    { id: 'old', browserId: 'c'.repeat(32), fingerprint: null, label: '', ip: '', createdAt: 1, until: 900 },
  ]);
  assert.equal(entries[0].ipLocation, '中国 广东省 深圳市 · 电信');
  assert.equal('ipLocation' in entries[1], false);
  assert.deepEqual(blockRules(entries, 1_000), [
    { browserId: 'a'.repeat(32), fingerprint: null, expiresIn: null },
    { browserId: 'b'.repeat(32), fingerprint: 'f'.repeat(16), expiresIn: 4_000 },
  ], 'expired lockouts are not sent');
  assert.equal(savedConfig({ webBlocklist: entries }).webBlocklist.length, 3);
  assert.throws(() => savedConfig({ webBlocklist: [{ id: 'x' }] }), /黑名单/);
});

test('each browser keeps one random ID across reloads and falls back when storage is denied', () => {
  const data = new Map(), storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  const first = browserId([storage]);
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(browserId([storage]), first, 'a reload keeps the ID');
  assert.equal(data.get(BROWSER_ID_KEY), first);
  assert.notEqual(browserId([]), browserId([]), 'without storage every page gets a fresh ID');
  const denied = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.match(browserId([denied, storage]), /^[0-9a-f]{32}$/);
  const ids = new Set(Array.from({ length: 2000 }, () => browserId([])));
  assert.equal(ids.size, 2000);
  assert.equal(hash64('same traits'), hash64('same traits'));
  assert.notEqual(hash64('traits a'), hash64('traits b'));
  assert.match(hash64(''), /^[0-9a-f]{16}$/);
});

test('the fingerprint stays the same in a private window and after a browser update', () => {
  const source = (over = {}) => ({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', platform: 'MacIntel', language: 'zh-CN', timezone: 'Asia/Shanghai', screen: { width: 1792, height: 1120, colorDepth: 24 }, cores: 8, memory: 32, touchPoints: 0, brave: false, webgl: 'Google Inc. (Intel)|ANGLE (Intel, ANGLE Metal Renderer: Intel(R) UHD Graphics 630, Unspecified Version)', canvas: 'same-render', ...over });
  const traits = input => JSON.stringify(fingerprintTraits(input));
  assert.equal(traits(source()), traits(source({ userAgent: source().userAgent.replace('158.0.0.0', '160.0.0.0') })), 'a version bump does not change it');
  assert.equal(traits(source()), traits(source({ screen: { width: 1120, height: 1792, colorDepth: 24 } })), 'turning the device does not change it');
  assert.notEqual(traits(source()), traits(source({ canvas: 'other-render' })), 'a different machine renders the canvas differently');
  const safari = source({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15', canvas: '' });
  assert.equal(traits(safari), traits({ ...safari, screen: { width: 1200, height: 900, colorDepth: 24 }, cores: 4 }), 'Safari private windows replace the screen size and cap CPU cores');
  const firefox = source({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0', canvas: '' });
  assert.equal(traits(firefox), traits({ ...firefox, cores: 4 }), 'Firefox private windows round the core count');
  const brave = source({ brave: true });
  assert.equal(traits(brave), traits({ ...brave, webgl: 'randomized', cores: 2, canvas: 'nope' }), 'Brave randomizes hardware values per session');
});


const raw = message => JSON.stringify(message);
class Socket {
  readyState = 1; bufferedAmount = 0; messages = [];
  send(data) { this.messages.push(JSON.parse(data)); }
  close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
  last(type) { return this.messages.filter(m => m.type === type).at(-1); }
  results(deviceId) { return this.messages.filter(m => m.type === 'auth-result' && m.deviceId === deviceId).map(m => m.status); }
  catalog() { return this.last('catalog').devices.map(d => d.id); }
}
const id = '111111111', password = 'mac-password';
async function fixture(t, { blocklist = [], guard, locateIp } = {}) {
  const relay = new Relay({ registry: new DeviceRegistry(), ...(guard && { guard }), ...(locateIp && { locateIp }) });
  t.after(() => relay.close());
  const verifier = await createVerifier(password);
  const online = (rules = blocklist) => {
    const host = new Socket();
    const device = relay.addDevice(host, { deviceId: id, name: 'Mac', secret: 's'.repeat(43), verifier, blocklist: rules });
    relay.handleDevice(device, raw({ type: 'status', status: 'ready' }));
    relay.handleDevice(device, raw({ type: 'sessions', sessions: [{ id: 'pane', title: 'zsh', tabTitle: 'build', window: '1', tab: '1' }] }));
    return { host, device };
  };
  const page = (identity, { ip = '203.0.113.9', probe = false } = {}) => {
    const socket = new Socket(), viewer = relay.addViewer(socket, ip);
    const enter = (pw = password) => relay.handleViewer(viewer, raw({ type: 'auth', devices: [{ deviceId: id, password: pw }], browser: identity, ...(probe && { probe: true }) }));
    return { socket, viewer, enter };
  };
  return { relay, online, page, ...online() };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

test('the device owner sees each browser using the device, its pages and what they view', async t => {
  const f = await fixture(t, { locateIp: ip => ip === '198.51.100.4' ? '中国 广东省 深圳市 · 电信' : '' });
  const phone = f.page(browser(1)), tab2 = f.page(browser(1)), laptop = f.page(browser(2, mac), { ip: '198.51.100.4' });
  const list = f.page(browser(3), { probe: true });
  await phone.enter(); await tab2.enter(); await laptop.enter(); await list.enter();
  assert.deepEqual(list.socket.results(id), ['ok'], 'the device list learns the password is right');
  assert.deepEqual(list.socket.catalog(), [], 'but gets no catalog');
  let webs = f.host.last('webs').webs;
  assert.deepEqual(webs.map(w => [w.browserId, w.connections, w.ip, w.ipLocation ?? '']), [
    [browser(1).id, 2, '203.0.113.9', ''],
    [browser(2).id, 1, '198.51.100.4', '中国 广东省 深圳市 · 电信'],
  ]);
  assert.equal('ipLocation' in webs[0], false, 'empty locations are omitted');
  assert.deepEqual(webs[1].info, mac);
  await f.relay.handleViewer(phone.viewer, raw({ type: 'attach', deviceId: id, sessionId: 'pane' }));
  webs = f.host.last('webs').webs;
  assert.deepEqual(webs[0].sessions, [{ provider: 'terminal', sessionId: 'pane', title: 'build' }]);
  const reports = f.host.messages.filter(m => m.type === 'webs').length;
  f.relay.handleViewer(list.viewer, raw({ type: 'list' }));
  assert.equal(f.host.messages.filter(m => m.type === 'webs').length, reports, 'unchanged lists are not sent again');
  f.relay.removeViewer(laptop.viewer);
  assert.deepEqual(f.host.last('webs').webs.map(w => w.browserId), [browser(1).id]);
  assert.deepEqual(remoteWebs(f.host.last('webs').webs), f.host.last('webs').webs, 'the Client accepts what the Server sends');
  assert.throws(() => remoteWebs([{ browserId: 'bad' }]), /远程 Web 会话|浏览器标识/);
});

test('a kick disconnects every tab of that browser, and with 0 minutes it may enter again at once', async t => {
  const f = await fixture(t);
  const phone = f.page(browser(1)), tab2 = f.page(browser(1)), other = f.page(browser(2, mac));
  await phone.enter(); await tab2.enter(); await other.enter();
  await f.relay.handleViewer(phone.viewer, raw({ type: 'attach', deviceId: id, sessionId: 'pane' }));
  f.relay.handleDevice(f.device, raw({ type: 'kick', browserId: browser(1).id }));
  for (const p of [phone, tab2]) {
    assert.equal(p.socket.last('auth-result').status, 'kicked');
    assert.match(p.socket.last('auth-result').reason, /断开/);
    assert.deepEqual(p.socket.catalog(), []);
  }
  assert.equal(phone.socket.last('detached').reason, '设备所有者已断开此浏览器的连接，可重新进入');
  assert.deepEqual(other.socket.results(id), ['ok'], 'other browsers are untouched');
  assert.deepEqual(f.host.last('webs').webs.map(w => w.browserId), [browser(2).id]);
  // The kicked page must prove the password again; a device reconnect does not bring it back by itself.
  assert.equal(phone.viewer.credentials.has(id), false);
  await phone.enter();
  assert.equal(phone.socket.last('auth-result').status, 'ok');
  assert.deepEqual(phone.socket.catalog(), [id]);
});

test('blocks refuse the right password, survive device reconnects and expire on time', async t => {
  const f = await fixture(t, { guard: new AttemptGuard({ failures: 2 }) });
  const phone = f.page(browser(1)), list = f.page(browser(1), { probe: true }), twin = f.page(browser(9, iphone, String(1).padStart(16, 'f')));
  await phone.enter(); await list.enter(); await twin.enter();
  // A lockout after a kick matches the fingerprint too, so a private window opened during it stays out.
  f.relay.handleDevice(f.device, raw({ type: 'blocklist', entries: [{ browserId: browser(1).id, fingerprint: browser(1).fingerprint, expiresIn: 120 }] }));
  assert.equal(phone.socket.last('auth-result').status, 'blocked');
  assert.match(phone.socket.last('auth-result').reason, /约 1 分钟后可重新连接/);
  assert.equal(list.socket.last('auth-result').status, 'blocked', 'the device list shows it too');
  assert.equal(twin.socket.last('auth-result').status, 'blocked', 'a private window of the same browser shares the fingerprint');
  for (let i = 0; i < 3; i++) await phone.enter();
  assert.equal(phone.socket.last('auth-result').status, 'blocked');
  assert.equal(f.relay.guard.blocked('203.0.113.9', id), false, 'refusals by the owner are not counted as guesses');
  await settle();
  await phone.enter();
  assert.equal(phone.socket.last('auth-result').status, 'ok', 'the lockout ended');

  // A permanent block that also matches the fingerprint catches a cleared browser and its twin.
  f.relay.handleDevice(f.device, raw({ type: 'blocklist', entries: [{ browserId: browser(1).id, fingerprint: browser(1).fingerprint, expiresIn: null }] }));
  assert.match(phone.socket.last('auth-result').reason, /禁止/);
  assert.equal(twin.socket.last('auth-result').status, 'blocked');
  const cleared = f.page(browser(5, iphone, browser(1).fingerprint));
  await cleared.enter();
  assert.equal(cleared.socket.last('auth-result').status, 'blocked');

  // The Client sends its list with hello, so no window opens when the device returns.
  f.relay.removeDevice(f.device);
  const fresh = f.page(browser(1));
  await fresh.enter();
  assert.equal(fresh.socket.last('auth-result').status, 'offline');
  f.online([{ browserId: browser(1).id, fingerprint: null, expiresIn: null }]);
  await settle();
  assert.deepEqual(fresh.socket.results(id), ['offline', 'blocked']);
  assert.deepEqual(fresh.socket.catalog(), []);
  // Unblocking lets it in again with the password.
  f.relay.handleDevice(f.relay.devices.get(id), raw({ type: 'blocklist', entries: [] }));
  await fresh.enter();
  assert.equal(fresh.socket.last('auth-result').status, 'ok');
  assert.throws(() => f.relay.handleDevice(f.relay.devices.get(id), raw({ type: 'kick', browserId: 'nope' })), /浏览器标识/);
});

test('the Client page lists remote browsers and drives disconnect, block and unblock', async t => {
  const dom = await reactDom(t);
  const { DesktopPage } = await import('../frontend/desktop/DesktopPage.tsx');
  const { createDesktop } = await import('../frontend/desktop/store.ts');
  const now = Date.now();
  const web = (n, info, ipLocation) => ({ browserId: browser(n).id, fingerprint: browser(n).fingerprint, info, ip: `203.0.113.${n}`, ...(ipLocation ? { ipLocation } : {}), connections: n, since: now - 5 * 60_000, sessions: n === 1 ? [{ provider: 'terminal', sessionId: 'pane', title: 'build' }] : [] });
  let host = { deviceId: '111111111', relay: 'online', bridge: 'ready', detail: '', agents: {}, sessions: [], pluginReports: [], webs: [web(1, iphone, '中国 广东省 深圳市 · 电信'), web(2, mac)], blocklist: [],
    config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', tokenConfigured: true, projectIds: [], pluginIds: [], codexProjectIds: [] } };
  const calls = [];
  const ok = value => Promise.resolve({ ok: true, value });
  const client = createDesktop({ getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([]), codexSharedMode: () => ok({ status: 'disabled', detail: '' }), sessionsEnabled: () => ok(false), onState: () => () => {},
    kickWeb: (browserId, minutes) => { calls.push(['kick', browserId, minutes]); return ok(host); },
    blockWeb: (browserId, matchFingerprint) => {
      calls.push(['block', browserId, matchFingerprint]);
      host = { ...host, webs: host.webs.filter(w => w.browserId !== browserId), blocklist: [{ id: 'entry', browserId, fingerprint: matchFingerprint ? 'f'.repeat(16) : null, label: 'Chrome 126 · macOS · 电脑', ip: '203.0.113.2', ipLocation: '局域网', createdAt: now, until: null }] };
      return ok(host);
    },
    unblockWeb: entryId => { calls.push(['unblock', entryId]); host = { ...host, blocklist: [] }; return ok(host); },
  });
  await dom.render(createElement(MemoryRouter, { initialEntries: ['/access'] }, createElement(DesktopPage, { client })));
  const $ = selector => dom.document.querySelector(selector);
  assert.equal($('#panel-access').hidden, false);
  assert.equal($('#access-tab-count').textContent, '2');
  const rows = () => [...dom.document.querySelectorAll('#access-webs .web-row')];
  assert.match(rows()[0].textContent, /Safari 17 · iPhone/);
  assert.match(rows()[0].textContent, /203\.0\.113\.1/);
  assert.match(rows()[0].textContent, /中国 广东省 深圳市 · 电信/);
  assert.match(rows()[0].textContent, /终端「build」/);
  assert.match(rows()[0].textContent, /5 分钟/);
  assert.match(rows()[1].textContent, /Chrome 126 · macOS/);
  assert.match(rows()[1].textContent, /2 个标签页/);
  assert.match(rows()[1].textContent, /≥8 GB 内存/);

  // Disconnect with a lockout of 15 minutes.
  await dom.act(async () => rows()[0].querySelector('.web-row-actions button').click());
  const minutes = rows()[0].querySelector('.web-action input[type=number]');
  assert.equal(minutes.value, '0', 'defaults to 0 minutes');
  await dom.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(minutes, '15');
    minutes.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await dom.act(async () => { rows()[0].querySelector('.web-action').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  assert.deepEqual(calls.at(-1), ['kick', browser(1).id, 15]);
  assert.equal(rows()[0].querySelector('.web-action'), null, 'the confirm step closes');

  // Block. Fingerprint matching is on by default, so a private window is caught too.
  await dom.act(async () => rows()[1].querySelectorAll('.web-row-actions button')[1].click());
  assert.match(rows()[1].querySelector('.web-action').textContent, /无痕窗口/);
  assert.equal(rows()[1].querySelector('.web-action input[type=checkbox]').checked, true);
  await dom.act(async () => { rows()[1].querySelector('.web-action').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  assert.deepEqual(calls.at(-1), ['block', browser(2).id, true]);
  assert.equal(rows().length, 1);
  assert.equal($('#access-block-count').textContent, '1');
  assert.match($('#access-blocklist').textContent, /已拉黑/);
  assert.match($('#access-blocklist').textContent, /含浏览器指纹/);
  assert.match($('#access-blocklist').textContent, /203\.0\.113\.2 \(局域网\)/);

  await dom.act(async () => $('#access-blocklist .web-row-actions button').click());
  assert.deepEqual(calls.at(-1), ['unblock', 'entry']);
  assert.match($('#access-blocklist').textContent, /黑名单为空/);
  await dom.act(async () => dom.root.render(null));
});
