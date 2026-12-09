import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { mirrorPage, mirrorCsp } from '../server/mirror-page.ts';

function harness(responses, route, control = '') {
  const { document } = parseHTML(mirrorPage(control));
  const notifications = [], parent = { postMessage: (...args) => notifications.push(args) };
  const runtime = document.querySelector('body > script').textContent;
  const calls = [], events = [], players = [], timers = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    const routed = route?.(url, options);
    if (routed) return routed;
    if (url.includes('/poll?')) {
      const next = responses.shift();
      if (next) return new Response(JSON.stringify(typeof next === 'function' ? await next() : next), { headers: { 'content-type': 'application/json' } });
      return new Promise(() => {});
    }
    if (url.endsWith('/input')) return new Response('{}');
    return new Response(JSON.stringify({ documentId: 'doc', surfaces: [] }));
  };
  class Replayer {
    constructor(_events, config) {
      this.config = config; this.iframe = { style: {}, contentDocument: parseHTML('<html><body></body></html>').document, contentWindow: {} };
      this.nodes = new Map(); this.emitter = { emit() {} }; players.push(this);
    }
    destroy() { this.destroyed = true; }
    disableInteract() {}
    startLive() {}
    addEvent(event) { events.push(event); }
    getMirror() { return { getNode: id => this.nodes.get(id), getId: () => 17 }; }
  }
  const listeners = new Map();
  Object.defineProperty(document.getElementById('mirror'),'clientWidth',{value:1000});
  Object.defineProperty(document.getElementById('clipboard-tools'),'offsetHeight',{value:40});
  const context = vm.createContext({ document, window: {}, parent, innerWidth:1000, innerHeight:600, rrwebReplay: { Replayer }, fetch, URL, TextDecoder, Uint8Array, AbortController, Response, atob,
    performance, clearTimeout: id => { if(timers[id-1]) timers[id-1].cancelled=true; }, setTimeout: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }, addEventListener: (name, fn) => listeners.set(name, fn) });
  vm.runInContext(runtime, context);
  return { document, calls, events, players, listeners, parent, notifications, timer: delay => { const index = timers.findIndex(row => !row.cancelled && row.delay === delay); assert.notEqual(index, -1, 'expected timer '+delay); timers[index].cancelled=true; timers[index].callback(); } };
}
const info = chunk => ({ documentId: 'doc', url: 'https://source.example/app', width: 800, height: 600, chunk });
const chunk = (event, sequence = 1, overrides = {}) => ({ sequence, eventId: 'event', part: 0, total: 1, data: Buffer.from(JSON.stringify(event)).toString('base64'), ...overrides });
const tick = () => new Promise(resolve => setImmediate(resolve));
const snapshot = () => ({ type: 2, timestamp: Date.now(), data: { node: { type: 0, id: 1, childNodes: [] } } });

test('a tall source fits the viewer height even when the full source width fits',async()=>{
  const f=harness([{...info(chunk(snapshot())),width:800,height:1200}]);
  await tick();
  assert.equal(f.document.getElementById('stage').style.transform,'scale('+560/1200+')');
  assert.equal(f.document.getElementById('mirror').style.height,'560px');
});

test('clipboard rejection stays in the toolbar and expires after the last attempt', async () => {
  const h = harness([info(chunk(snapshot()))], url => {
    if (url.endsWith('/input')) return Response.json({status:'clipboard-error',message:'密码框内容不能复制或剪切'});
  });
  await tick();
  const message = h.document.querySelector('#clipboard-tools #clipboard-message');
  for (const button of ['copy-selection', 'cut-selection']) {
    h.document.getElementById(button).click();
    await tick();
    assert.match(message.textContent, /密码框/);
    assert.equal(h.document.getElementById('status').hidden, true);
  }
  h.timer(3000);
  assert.equal(message.textContent, '');
});

test('mirror runtime never seeds storage or enables script execution in replay', () => {
  const html = mirrorPage();
  assert.match(html, /useVirtualDom:false/); assert.match(html, /UNSAFE_replayCanvas:false/);
  assert.doesNotMatch(html, /localStorage|sessionStorage|indexedDB|allow-scripts/);
  assert.match(html, /\/__linkdeck\/replay\.js/);
  const policy = mirrorCsp('https://control.example');
  assert.match(policy, /connect-src 'self'/); assert.match(policy, /media-src 'none'/);
  assert.match(policy, /form-action 'none'/); assert.match(policy, /frame-ancestors https:\/\/control.example/);
});

test('mirror reassembles UTF-8 events and strips executable recorded markup', async () => {
  const event = { type: 2, timestamp: Date.now() - 1, data: { node: { type: 0, id: 1, childNodes: [
    { type: 2, tagName: 'html', id: 2, attributes: {}, childNodes: [
      { type: 2, tagName: 'script', id: 3, attributes: { src: 'https://evil.example/x.js' }, childNodes: [{ type: 3, id: 4, textContent: 'evil()' }] },
      { type: 2, tagName: 'img', id: 5, attributes: { src: '/image.png', onerror: 'evil()', style: 'background:url(https://cdn.example/image.png)' }, childNodes: [] },
      { type: 2, tagName: 'iframe', id: 6, attributes: { src: 'https://evil.example', srcdoc: '<script>evil()</script>' }, childNodes: [] },
      { type: 2, tagName: 'video', id: 7, attributes: { src: '/movie.mp4', autoplay: true }, childNodes: [] },
      { type: 3, id: 8, textContent: '中文内容' },
    ] },
  ] } } };
  const bytes = Buffer.from(JSON.stringify(event)), split = bytes.indexOf(Buffer.from('中文')) + 1;
  const h = harness([info(chunk(event, 1, { part: 0, total: 2, data: bytes.subarray(0, split).toString('base64') })), info(chunk(event, 2, { part: 1, total: 2, data: bytes.subarray(split).toString('base64') }))]);
  await tick(); await tick();
  assert.equal(h.events.length, 1);
  const nodes = h.events[0].data.node.childNodes[0].childNodes;
  assert.equal(nodes[0].tagName, 'noscript'); assert.equal(nodes[0].childNodes.length, 0);
  assert.equal(nodes[1].attributes.onerror, undefined);
  assert.equal(nodes[1].attributes.src, '/__linkdeck/resource?url=https%3A%2F%2Fsource.example%2Fimage.png');
  assert.match(nodes[1].attributes.style, /__linkdeck\/resource/);
  assert.equal(Object.keys(nodes[2].attributes).length, 0); assert.equal(Object.keys(nodes[3].attributes).length, 0);
  assert.equal(nodes[4].textContent, '中文内容');
});

test('batched replay applies consecutive chunks before acknowledging the batch', async () => {
  const h = harness([{...info(), chunks:[chunk(snapshot()), chunk({type:4, data:{width:800,height:600}}, 2)]}]);
  await tick();
  assert.deepEqual(h.events.map(event => event.type), [2,4]);
  const polls = h.calls.filter(row => row.url.includes('/poll?'));
  assert.match(polls[1].url, /after=2&batch=1/);
});

test('missing event chunks fail visibly instead of applying partial DOM', async () => {
  const h = harness([info(chunk({ type: 4 }, 2))]); await tick();
  assert.match(h.document.getElementById('status').textContent, /页面更新不连续.*重新打开/);
  assert.equal(h.events.length, 0);
});

test('composition commits once', async () => {
  const h = harness([info(chunk(snapshot()))]); await tick();
  const input = h.document.getElementById('input');
  input.dispatchEvent(new (input.ownerDocument.defaultView.Event)('compositionstart'));
  const end = new (input.ownerDocument.defaultView.Event)('compositionend'); end.data = '中文'; input.dispatchEvent(end);
  const change = new (input.ownerDocument.defaultView.Event)('input'); change.data = '中文'; input.dispatchEvent(change);
  await tick(); await tick();
  const writes = h.calls.filter(c => c.url.endsWith('/input')).map(c => JSON.parse(c.options.body));
  assert.equal(writes.length, 1); assert.equal(writes[0].action.text, '中文'); assert.equal(writes[0].sequence, 1);
});

test('Windows AltGr characters reach the source once through native text input', async () => {
  const h = harness([info(chunk(snapshot()))]); await tick();
  const input = h.document.getElementById('input'), Event = input.ownerDocument.defaultView.Event;
  for (const type of ['keydown', 'keyup']) {
    const key = Object.assign(new Event(type, { cancelable: true }), {
      key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: name => name === 'AltGraph',
    });
    input.dispatchEvent(key);
    assert.equal(key.defaultPrevented, false);
    if (type === 'keydown') { input.value = '@'; input.dispatchEvent(new Event('input')); }
  }
  await tick();
  const actions = h.calls.filter(c => c.url.endsWith('/input')).map(c => JSON.parse(c.options.body).action);
  assert.deepEqual(actions, [{ op: 'text', text: '@' }]);
});

test('navigation replaces the player but preserves input sequence across documents', async () => {
  let navigate;
  const next = new Promise(resolve => { navigate = resolve; });
  const event = snapshot();
  const h = harness([info(chunk(event)), () => next]); await tick();
  const input = h.document.getElementById('input');
  const type = text => { input.value = text; input.dispatchEvent(new (input.ownerDocument.defaultView.Event)('input')); };
  type('first'); await tick();
  navigate({ ...info(chunk(event)), documentId: 'new-document' }); await tick();
  type('second'); await tick();
  const writes = h.calls.filter(c => c.url.endsWith('/input')).map(c => JSON.parse(c.options.body));
  assert.deepEqual(writes.map(w => [w.documentId, w.sequence]), [['doc', 1], ['new-document', 2]]);
  assert.equal(h.players[0].destroyed, true); assert.equal(h.players.length, 2);
});

test('initial pending dimensions wait for the first valid viewport', async () => {
  const h = harness([{ ...info(), width: 0, height: 0, pending: true }, info(chunk({ type: 4, timestamp: Date.now(), data: { width: 800, height: 600 } }))]);
  await tick();
  assert.equal(h.document.getElementById('status').dataset.error, undefined);
  assert.equal(h.players.length, 0);
  h.timer(50); await tick();
  assert.equal(h.players.length, 1); assert.equal(h.events.length, 1);
});

test('surface discovery pending is a navigation boundary, not a failure', async () => {
  const h = harness([info(chunk({ type: 4, timestamp: Date.now(), data: {} }))], url => url.startsWith('/__linkdeck/surfaces') ? new Response(JSON.stringify({ documentId: 'doc', pending: true })) : undefined);
  await tick(); h.timer(200); await tick();
  assert.equal(h.document.getElementById('status').dataset.error, undefined);
  h.timer(200); await tick();
  assert.equal(h.calls.filter(row => row.url.startsWith('/__linkdeck/surfaces')).length, 2);
});

test('surface navigation conflict waits while a real resource failure remains visible', async () => {
  for (const status of [409, 502]) {
    const h = harness([info(chunk({ type: 4, timestamp: Date.now(), data: {} }))], url => {
      if (url.startsWith('/__linkdeck/surfaces')) return new Response(JSON.stringify({ documentId: 'doc', surfaces: [{ id: 10, x: 0, y: 0, width: 20, height: 20 }] }));
      if (url.startsWith('/__linkdeck/surface?')) return new Response('fixture failure', { status });
    });
    await tick(); h.timer(200); await tick();
    assert.equal(h.document.getElementById('status').dataset.error, status === 502 ? 'true' : undefined);
    if (status === 409) { h.timer(200); await tick(); assert.equal(h.calls.filter(row => row.url.startsWith('/__linkdeck/surfaces')).length, 2); }
    else assert.match(h.document.getElementById('status').textContent, /局部画面读取失败（502）/);
  }
});

test('stale input acknowledgment consumes its sequence without retrying or stopping replay', async () => {
  let navigate;
  const next = new Promise(resolve => { navigate = resolve; });
  const h = harness([info(chunk(snapshot())), () => next], (url, options) => {
    if (!url.endsWith('/input')) return;
    const message = JSON.parse(options.body);
    return new Response(JSON.stringify(message.sequence === 1 ? { status: 'stale-document', documentId: 'new-document', sequence: 1 } : {}));
  });
  await tick();
  const input = h.document.getElementById('input');
  const type = text => { input.value = text; input.dispatchEvent(new (input.ownerDocument.defaultView.Event)('input')); };
  type('obsolete'); await tick();
  assert.equal(h.document.getElementById('status').dataset.error, undefined);
  assert.match(h.document.getElementById('status').textContent, /上一页的操作未执行/);
  type('before snapshot'); await tick();
  assert.equal(h.calls.filter(row => row.url.endsWith('/input')).length, 1);
  navigate({ ...info(chunk(snapshot())), documentId: 'new-document' }); await tick();
  type('new'); await tick();
  const writes = h.calls.filter(row => row.url.endsWith('/input')).map(row => JSON.parse(row.options.body));
  assert.deepEqual(writes.map(row => [row.sequence, row.documentId, row.action.text]), [[1, 'doc', 'obsolete'], [2, 'new-document', 'new']]);
});

test('unknown input outcomes stop subsequent writes instead of replaying them', async () => {
  const h = harness([info(chunk(snapshot()))], url => url.endsWith('/input') ? new Response('CDP timeout', { status: 502 }) : undefined);
  await tick();
  const input = h.document.getElementById('input');
  for (const text of ['unknown', 'queued']) { input.value = text; input.dispatchEvent(new (input.ownerDocument.defaultView.Event)('input')); }
  await tick(); await tick();
  assert.equal(h.calls.filter(row => row.url.endsWith('/input')).length, 1);
  assert.match(h.document.getElementById('status').textContent, /连接失败（502）.*CDP timeout/);
});

test('only navigation from the control parent enters the mirror input queue', async () => {
  const origin = 'https://console.test';
  const h = harness([info(chunk(snapshot()))], url => {
    if (url.endsWith('/history')) return Response.json({ back: true, forward: false });
  }, origin);
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(h.notifications.at(-1))), [{ type: 'linkdeck-toolbar', ready: true, back: true, forward: false }, origin]);
  const command = (source, from, op, url) => h.listeners.get('message')({ source, origin: from, data: { type: 'linkdeck-navigate', op, url } });
  await command(h.parent, 'https://unrelated.test', 'reload');
  await command({}, origin, 'back');
  await command(h.parent, origin, 'create');
  await command(h.parent, origin, 'navigate', 'file:///tmp/page');
  await command(h.parent, origin, 'navigate', 'https://destination.test/');
  const inputs = h.calls.filter(c => c.url.endsWith('/input')).map(c => JSON.parse(c.options.body));
  assert.deepEqual(inputs, [{ documentId: 'doc', sequence: 1, action: { op: 'navigate', url: 'https://destination.test/' } }]);
});
