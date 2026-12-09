import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { BrowserSites } from '../server/sites.ts';
import { Relay } from '../server/relay.ts';
import { createHandler } from '../server/http.ts';

class Response extends Writable {
  headers = {}; parts = []; statusCode = 0; headersSent = false;
  setHeader(key, value) { this.headers[key.toLowerCase()] = value; }
  writeHead(status, headers = {}) { this.statusCode = status; for (const [k, v] of Object.entries(headers)) this.setHeader(k, v); this.headersSent = true; return this; }
  flushHeaders() { this.headersSent = true; }
  _write(chunk, _encoding, done) { this.parts.push(Buffer.from(chunk)); done(); }
  text() { return Buffer.concat(this.parts).toString(); }
}
const request = (host, path, method = 'GET', body = '', headers = {}) => Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { url: path, method, headers: { host, ...headers }, socket: {} });
async function fixture(t, { proxy = 'https://apps.test', control = 'https://remote.test' } = {}) {
  const invalidated = [], commands = [], sites = new BrowserSites(proxy, control, (...args) => invalidated.push(args));
  t.after(() => sites.close());
  const device = { id: 'mac', chrome: { epoch: 'epoch', status: 'ready', tabs: [{ id: 'tab', url: 'http://localhost:5173/app', supported: true }] } }, viewer = {};
  sites.tunnel.ready = () => true;
  sites.tunnel.call = async (_owner, command) => {
    commands.push(command);
    if (command.op === 'open') return {mode:'mirror',origin:'http://localhost:5173',path:'/app',documentId:'document'};
    if (command.op === 'poll') return {documentId:'document',url:'http://localhost:5173/app',width:800,height:600,pending:true};
    return {};
  };
  const grant = await sites.open(viewer, device, 'tab', () => true), host = new URL(grant.url).host;
  const enter = new Response();
  await sites.handle(request(host, '/__linkdeck/enter', 'POST', 'token=' + grant.token, { origin: control }), enter);
  const cookie = enter.headers['set-cookie'].split(';')[0];
  return { sites, device, viewer, grant, host, enter, cookie, commands, invalidated };
}
test('native HTTP entry is origin bound, one-use, and protected by a host-only HttpOnly credential', async t => {
  const f = await fixture(t);
  assert.equal(f.enter.statusCode, 200); assert.match(f.enter.text(), /replay\.js/);
  assert.match(f.enter.headers['set-cookie'], /__Host-linkdeck-site=.*HttpOnly; Path=\/; Secure; SameSite=None; Partitioned/);
  assert.doesNotMatch(f.enter.headers['set-cookie'], /Domain=/);
  const replay = new Response();
  await f.sites.handle(request(f.host, '/__linkdeck/enter', 'POST', 'token=' + f.grant.token, { origin: 'https://remote.test' }), replay);
  assert.equal(replay.statusCode, 502); assert.match(replay.text(), /过期/);
  assert.throws(() => f.sites.authorize(request(f.host, '/')), /授权/);
  assert.throws(() => f.sites.authorize(request(f.host, '/', 'GET', '', { cookie: f.cookie, origin: 'https://evil.test' })), /来源/);
  assert.throws(() => f.sites.authorize(request(f.host, '/', 'GET', '', { cookie: f.cookie, 'sec-fetch-site': 'same-site' })), /本会话/);
  assert.equal(f.sites.authorize(request(f.host, '/__linkdeck/poll', 'GET', '', { cookie: f.cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' })).device, f.device);
  assert.throws(() => f.sites.authorize(request(f.host, '/__linkdeck/poll', 'GET', '', { cookie: f.cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' })), /本会话/);
});
test('local Safari configuration exchanges a host-only Lax cookie and keeps proxy authorization isolated', async t => {
  const control = 'http://console.linkdeck.test:8787', proxy = 'http://sites.linkdeck.test:8787';
  const f = await fixture(t, { control, proxy });
  assert.equal(f.enter.statusCode, 200);
  assert.match(f.enter.headers['set-cookie'], /^linkdeck-site=[a-f0-9]{64}; HttpOnly; Path=\/; SameSite=Lax$/);
  const page = new Response();
  await f.sites.handle(request(f.host, '/__linkdeck/poll', 'GET', '', { cookie: f.cookie, 'sec-fetch-site': 'same-origin' }), page);
  assert.equal(page.statusCode, 200); assert.equal(JSON.parse(page.text()).documentId, 'document');
  assert.throws(() => f.sites.authorize(request(f.host, '/api', 'POST', '', { cookie: f.cookie, origin: control })), /来源/);
  assert.throws(() => f.sites.authorize(request('other.sites.linkdeck.test:8787', '/app', 'GET', '', { cookie: f.cookie })), /不存在/);
});
test('Safari on the old localhost proxy reports the incompatible domain instead of recommending cookie settings', async t => {
  const f = await fixture(t, { control: 'http://remote.linkdeck.localhost:8787', proxy: 'http://apps.linkdeck.localhost:8787' });
  const page = new Response();
  await f.sites.handle(request(f.host, '/__linkdeck/poll', 'GET', '', { 'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15' }), page);
  assert.equal(page.statusCode, 502);
  assert.match(page.text(), /Safari.*localhost.*linkdeck\.test/);
  assert.doesNotMatch(page.text(), /需要允许此站点 Cookie/);
});
test('entry lifetime starts after Chrome setup completes and still expires after issuance', async t => {
  const f = await fixture(t), original = f.sites.tunnel.call;
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  f.sites.tunnel.call = async (...args) => {
    const result = await original(...args);
    if (args[1].op === 'open') t.mock.timers.setTime(Date.now() + 25_000);
    return result;
  };
  const grant = await f.sites.open(f.viewer, f.device, 'tab', () => true);
  t.mock.timers.setTime(Date.now() + 10_000);
  const enter = new Response();
  await f.sites.handle(request(new URL(grant.url).host, '/__linkdeck/enter', 'POST', 'token=' + grant.token, { origin: 'https://remote.test' }), enter);
  assert.equal(enter.statusCode, 200, enter.text());
  const expired = await f.sites.open(f.viewer, f.device, 'tab', () => true);
  t.mock.timers.setTime(Date.now() + 30_001);
  const denied = new Response();
  await f.sites.handle(request(new URL(expired.url).host, '/__linkdeck/enter', 'POST', 'token=' + expired.token, { origin: 'https://remote.test' }), denied);
  assert.equal(denied.statusCode, 502); assert.match(denied.text(), /过期/);
});
test('site Hosts route ahead of control assets and control CSP permits only the configured proxy family', async t => {
  const f = await fixture(t);
  const handle = createHandler({ files: new Map([['/workspace/index.html', { type: 'text/html', body: 'CONTROL' }]]), publicOrigin: 'https://remote.test', sites: f.sites });
  const control = new Response(); await handle(request('remote.test', '/'), control);
  assert.equal(control.text(), 'CONTROL'); assert.match(control.headers['content-security-policy'], /frame-src 'self' https:\/\/\*\.apps.test/);
  const anonymous = new Response(); await handle(request('unknown.apps.test', '/'), anonymous);
  assert.equal(anonymous.statusCode, 502); assert.doesNotMatch(anonymous.text(), /CONTROL/);
  const content = new Response(); await handle(request(f.host, '/__linkdeck/poll', 'GET', '', { cookie: f.cookie }), content);
  assert.equal(JSON.parse(content.text()).documentId, 'document'); assert.equal(content.headers['x-frame-options'], undefined);
});
test('control and native documents preserve POST Origin without exposing paths in Referer', async t => {
  const f = await fixture(t);
  const files = new Map([['/workspace/index.html', { type: 'text/html', body: 'CONTROL' }]]);
  // Every SPA entry can reach /browser without loading a new document.
  for (const frontend of [undefined, { renderIndex: async () => 'DEV' }]) {
    const handle = createHandler({ files, frontend, publicOrigin: 'https://remote.test', sites: f.sites });
    for (const path of ['/', '/browser', '/codex', '/workspace/index.html']) {
      const control = new Response(); await handle(request('remote.test', path), control);
      assert.equal(control.headers['referrer-policy'], 'strict-origin');
    }
  }
  assert.equal(f.enter.headers['referrer-policy'], 'strict-origin');
  const content = new Response();
  await f.sites.handle(request(f.host, '/__linkdeck/poll', 'GET', '', { cookie: f.cookie }), content);
  assert.equal(content.headers['referrer-policy'], 'strict-origin');
  // Retain strict authorization: accepting Origin:null would also admit opaque attacker frames.
  for (const origin of ['null', 'https://evil.test', undefined]) {
    const denied = new Response();
    await f.sites.handle(request(f.host, '/__linkdeck/enter', 'POST', 'token=' + f.grant.token, { origin }), denied);
    assert.equal(denied.statusCode, 502); assert.match(denied.text(), /入口.*来源|入口授权/);
  }
  const isolated = new Response();
  await createHandler({ files })(request('remote.test', '/'), isolated);
  assert.equal(isolated.headers['referrer-policy'], 'no-referrer');
});
test('navigating the source to a Chrome internal page revokes just the site without breaking the Client', async t => {
  const f = await fixture(t);
  f.device.chrome.tabs[0].url = 'about:blank';
  assert.doesNotThrow(() => f.sites.catalog(f.device));
  assert.equal(f.invalidated.length, 1);
  assert.throws(() => f.sites.authorize(request(f.host, '/', 'GET', '', { cookie: f.cookie })), /关闭/);
});
test('native opens require device authorization; revocation and late opens cannot leave access behind', async t => {
  const relay = new Relay({ siteOrigin: 'https://apps.test', publicOrigin: 'https://remote.test' }); t.after(() => relay.close());
  const socket = () => ({ readyState: 1, bufferedAmount: 0, messages: [], send(raw) { this.messages.push(JSON.parse(raw)); }, close() {} });
  const device = relay.addDevice(socket(), { deviceId: 'mac', name: 'Mac', verifier: { salt: 'A'.repeat(22), hash: 'A'.repeat(43) } });
  relay.handleDevice(device, JSON.stringify({ type: 'browser-catalog', chrome: { epoch: 'epoch', status: 'ready', detail: '', tabs: [{ id: 'tab', title: '', url: 'http://localhost:5173/' }] } }));
  const viewer = relay.addViewer(socket());
  const open = () => relay.handleViewer(viewer, JSON.stringify({ type: 'browser-site-open', deviceId: 'mac', epoch: 'epoch', tabId: 'tab', requestId: 'r1' }));
  await assert.rejects(open(), /授权/);
  viewer.authorized.add('mac');
  let resolve, closes = 0;
  relay.sites.tunnel.ready = () => true;
  relay.sites.tunnel.call = async (_owner, command) => {
    if (command.op === 'close') { closes++; return {}; }
    return new Promise(done => { resolve = done; });
  };
  const pending = open();
  relay.revoke(viewer, 'mac', 'password changed');
  resolve({ origin: 'http://localhost:5173', path: '/', mode:'mirror',documentId:'document' });
  await assert.rejects(pending, /撤销/); assert.equal(closes, 1);
  assert.equal(viewer.socket.messages.some(m => m.type === 'browser-site-result'), false);
  assert.equal(device.browserWatches.size, 0);
});
