// Real Chromium/CDP regression for the production ChromeMirror client. No server
// is started. Pass --live to also exercise Chrome's browser-level HTTPS loader,
// which intentionally bypasses renderer Fetch interception and Electron protocols.
const { app, BrowserWindow, session, nativeImage } = require('electron');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
require('tsx/cjs');
const { ChromeMirror } = require('../../client/browser/mirror.ts');

const live = process.argv.includes('--live');
const profile = mkdtempSync(join(tmpdir(), 'linkdeck-mirror-client-'));
app.setPath('userData', profile);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const requests = [], calls = [], events = [], failures = [], checks = [], comparisons = [];
const responses = new Map();
let stage = 'boot', source, mirror;
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ioAAAAASUVORK5CYII=', 'base64');
// Synthetic outlines generated for this test; no operating-system font or
// licensed font file is read, and no font generator is needed to run it.
const font = Buffer.from('AAEAAAAKAIAAAwAgT1MvMkUARDcAAAEoAAAAYGNtYXAAdgBcAAABlAAAADxnbHlm1LrUtgAAAdwAAABoaGVhZC/nwzYAAACsAAAANmhoZWEEsgJaAAAA5AAAACRobXR4AlgAAAAAAYgAAAAMbG9jYQA0AFsAAAHQAAAADG1heHAABwAGAAABCAAAACBuYW1lJfnktwAAAkQAAAGScG9zdAAvAEoAAAPYAAAALAABAAAAAQAAtosQvV8PPPUAAQPoAAAAAOc9v80AAAAA5z2/zQBkAAAB9AK8AAAAAwACAAAAAAAAAAEAAAMg/zgAAAJYAAAAyAGQAAEAAAAAAAAAAAAAAAAAAAABAAEAAAAFAAQAAQAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwJYAZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAACAAQwMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAACWAAAAAAAAAAAAAAAAAACAAAAAwAAABQAAwABAAAAFAAEACgAAAAGAAQAAQACACAAQ///AAAAIABB////4f/BAAEAAAAAAAAAAAANAA0AGgAnADQAAQBkAAAB9AK8AAMAADMhESFkAZD+cAK8AAABAGQAAAH0ArwAAwAAMyERIWQBkP5wArwAAAEAZAAAAfQCvAADAAAzIREhZAGQ/nACvAAAAQBkAAAB9AK8AAMAADMhESFkAZD+cAK8AAAAAAwAlgABAAAAAAABABoAAAABAAAAAAACAAcAGgABAAAAAAADABEAIQABAAAAAAAEABoAAAABAAAAAAAFAAsAMgABAAAAAAAGABcAPQADAAEECQABADQAVAADAAEECQACAA4AiAADAAEECQADACIAlgADAAEECQAEADQAVAADAAEECQAFABYAuAADAAEECQAGAC4AzkxpbmtEZWNrIFN5bnRoZXRpYyBGaXh0dXJlUmVndWxhckxpbmtEZWNrRml4dHVyZS0xVmVyc2lvbiAxLjBMaW5rRGVja0ZpeHR1cmUtUmVndWxhcgBMAGkAbgBrAEQAZQBjAGsAIABTAHkAbgB0AGgAZQB0AGkAYwAgAEYAaQB4AHQAdQByAGUAUgBlAGcAdQBsAGEAcgBMAGkAbgBrAEQAZQBjAGsARgBpAHgAdAB1AHIAZQAtADEAVgBlAHIAcwBpAG8AbgAgADEALgAwAEwAaQBuAGsARABlAGMAawBGAGkAeAB0AHUAcgBlAC0AUgBlAGcAdQBsAGEAcgAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQAAAAMAJAAlACY=', 'base64');
const css = '@font-face{font-family:Fixture;src:url(/fixture.ttf)}#font{font-family:Fixture}body{color:rgb(12,34,56)}';
const liveImage = 'https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png';
const liveCss = 'https://fonts.googleapis.com/css2?family=Roboto&display=swap';
const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><style>button,input{display:block;padding:12px;margin:12px}canvas{width:80px;height:40px}</style>
<img id="cached" src="/pixel.png"><span id="font">ABC</span><button id="write">write</button><input id="text"><output id="status">ready</output><input id="upload" type="file" multiple accept=".txt,.bin">
<aside id="controls" style="position:absolute;right:0;top:0;width:180px"><style>#controls input{padding:1px;margin:1px;width:160px}</style>
<select id="select"><option value="a">Alpha</option><option value="b">Beta</option><option value="z">Last</option><option disabled>Disabled</option><optgroup disabled label="Disabled group"><option>Grouped</option></optgroup></select>
<select id="multiple" multiple><option value="a">Alpha</option><option value="b">Beta</option><option value="z">Last</option></select>
<input id="date" type="date" value="2026-12-08"><input id="time" type="time" value="12:30"><input id="month" type="month" value="2026-12"><input id="week" type="week" value="2026-W50"><input id="datetime" type="datetime-local" value="2026-12-08T12:30"><input id="color" type="color" value="#112233">
<input id="readonly" type="date" readonly value="2026-12-08"><fieldset disabled><input id="disabled" type="date" value="2026-12-08"></fieldset></aside>
<canvas id="canvas" width="80" height="40"></canvas><canvas style="display:none"></canvas><div id="closed" style="width:100px;height:40px"></div>
<script>
window.rrwebRecord={sentinel:77};window.boots=(window.boots||0)+1;window.trusted=[];window.controlEvents=[];window.fileEvents=[];
window.ready=(async()=>{
  localStorage.setItem('native-secret','never-copy-me');
  window.db=await new Promise((resolve,reject)=>{const r=indexedDB.open('native',1);r.onupgradeneeded=()=>r.result.createObjectStore('rows');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  document.querySelector('#write').onclick=async e=>{
    trusted.push(e.isTrusted);const count=Number(localStorage.getItem('count')||0)+1;localStorage.setItem('count',count);
    await new Promise((resolve,reject)=>{const t=db.transaction('rows','readwrite');t.objectStore('rows').put(count,'count');t.oncomplete=resolve;t.onabort=()=>reject(t.error)});
    await fetch('/write',{method:'POST',body:String(count)});document.querySelector('#status').textContent='saved:'+count;
  };
  document.querySelector('#text').oninput=e=>{trusted.push(e.isTrusted);document.querySelector('#status').textContent=e.target.value};
  for(const type of ['input','change'])document.querySelector('#controls').addEventListener(type,e=>controlEvents.push({id:e.target.id,type:e.type,trusted:e.isTrusted}));
  for(const type of ['input','change'])document.querySelector('#upload').addEventListener(type,e=>fileEvents.push({type:e.type,trusted:e.isTrusted}));
  document.querySelector('#canvas').getContext('2d').fillRect(0,0,80,40);
  document.querySelector('#closed').attachShadow({mode:'closed'}).innerHTML='<button>closed button</button>';
  const image=new Image();image.id='blob';image.src=URL.createObjectURL(new Blob([Uint8Array.from(atob('${pixel.toString('base64')}'),c=>c.charCodeAt(0))],{type:'image/png'}));document.body.append(image);await image.decode();
  await document.fonts.ready;return true;
})();
</script>`;

function findNode(node, id) {
  if (node.attributes?.id === id) return node.id;
  for (const child of node.childNodes || []) { const found = findNode(child, id); if (found) return found; }
}
function fixture(url) {
  if (url.pathname === '/pixel.png') return ['image/png', pixel];
  if (url.pathname === '/style.css') return ['text/css', Buffer.from(css)];
  if (url.pathname === '/fixture.ttf') return ['font/ttf', font];
  if (url.pathname === '/empty.css') return ['text/css', Buffer.alloc(0)];
  if (url.pathname === '/write') return ['text/plain', Buffer.from('ok')];
  if (url.pathname === '/app' || url.pathname === '/next') return ['text/html', Buffer.from(html)];
  throw new Error('Unexpected fixture request: ' + url.pathname);
}

app.whenReady().then(async () => {
  source = new BrowserWindow({ show: false, width: 800, height: 650, webPreferences: { session: session.fromPartition('mirror-client'), sandbox: true, backgroundThrottling: false } });
  // Network.enable needs a live renderer; enabling it on the unused initial
  // hidden window can stall before its first navigation in Electron.
  await source.loadURL('about:blank');
  const cdp = source.webContents.debugger; cdp.attach('1.3');
  cdp.on('message', async (_event, method, params) => {
    mirror?.event({ method, params, sessionId: 'source' });
    if (method === 'Network.responseReceived') responses.set(params.response.url, { requestId: params.requestId, type: params.type, mimeType: params.response.mimeType });
    if (method !== 'Fetch.requestPaused') return;
    try {
      const url = new URL(params.request.url); requests.push({ url: url.href, method: params.request.method, stage });
      const [type, body] = fixture(url);
      await cdp.sendCommand('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: type }, { name: 'Cache-Control', value: 'public,max-age=3600' }], body: body.toString('base64') });
    } catch (error) { failures.push(error.message); await cdp.sendCommand('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }); }
  });
  await cdp.sendCommand('Network.enable');
  await cdp.sendCommand('Fetch.enable', { patterns: [{ urlPattern: 'https://source.test/*' }, { urlPattern: 'https://other.test/*' }] });
  await source.loadURL('https://source.test/app');
  const evaluate = async expression => {
    const result = await cdp.sendCommand('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await evaluate('window.ready');
  stage = 'observed response bodies';
  const beforeCached = requests.length;
  for (const [path, expected] of [['/pixel.png', pixel], ['/style.css', Buffer.from(css)], ['/fixture.ttf', font]]) {
    const observed = responses.get('https://source.test' + path); assert.ok(observed?.requestId);
    const body = await cdp.sendCommand('Network.getResponseBody', { requestId: observed.requestId });
    assert.deepEqual(Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8'), expected);
  }
  assert.equal(requests.length, beforeCached);
  checks.push('Native response-body reads preserve image, CSS and font bytes without another HTTP request');

  if (live) {
    stage = 'loading public assets before mirror attach';
    await evaluate(`(async()=>{
      const image=new Image();image.id='live-image';image.style.display='none';image.src=${JSON.stringify(liveImage)};document.body.append(image);await image.decode();
      const link=document.createElement('link');link.rel='stylesheet';link.href=${JSON.stringify(liveCss)};document.head.append(link);await new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=()=>reject(new Error('Live stylesheet failed'))});
      await document.fonts.load('16px Roboto','ABC');return true;
    })()`);
  }

  const rpc = { async call(method, params) {
    calls.push({ method, params });
    if (method === 'Target.activateTarget' || method === 'Target.detachFromTarget') return {};
    if (method === 'Target.attachToTarget') return { sessionId: 'source' };
    return cdp.sendCommand(method, params);
  } };
  mirror = new ChromeMirror(() => ({ rpc, epoch: 'epoch', tabs: [{ id: 'tab', url: source.webContents.getURL() }] }));
  stage = 'mirror open';
  const opened = await mirror.execute({ op: 'open', siteId: 'site', tabId: 'tab', epoch: 'epoch' });
  let documentId = opened.documentId, after = 0, inputSequence = 0, resourceSequence = 0;
  const assemblies = new Map();
  async function drain() {
    for (let i = 0; i < 2000; i++) {
      const result = await mirror.execute({ op: 'poll', siteId: 'site', documentId, after });
      if (result.documentId !== documentId) { documentId = result.documentId; after = 0; assemblies.clear(); }
      if (result.pending) return;
      const chunk = result.chunk; assert.equal(chunk.sequence, after + 1); after = chunk.sequence;
      const parts = assemblies.get(chunk.eventId) || []; parts.push(Buffer.from(chunk.data, 'base64')); assemblies.set(chunk.eventId, parts);
      if (chunk.part === chunk.total - 1) { events.push(JSON.parse(Buffer.concat(parts))); assemblies.delete(chunk.eventId); }
    }
    throw new Error('Mirror poll did not drain');
  }
  async function resource(url) {
    const id = 'resource' + (++resourceSequence);
    let result = await mirror.execute({ op: 'resource-open', siteId: 'site', id, url });
    const end = Date.now() + 15000;
    while (result.pending && Date.now() < end) { await pause(10); result = await mirror.execute({ op: 'resource-headers', siteId: 'site', id }); }
    assert.equal(result.status, 200, 'Resource headers never completed');
    const chunks = [];
    for (let n = 0; n < 2000; n++) {
      const part = await mirror.execute({ op: 'resource-read', siteId: 'site', id });
      assert.equal(typeof part.data, 'string'); chunks.push(Buffer.from(part.data, 'base64'));
      if (part.done) return { headers: result.headers, bytes: Buffer.concat(chunks) };
    }
    throw new Error('Resource stream did not finish');
  }
  await drain(); assert.ok(events.some(event => event.type === 2));
  assert.ok(!JSON.stringify(events).includes('never-copy-me'));
  assert.equal(await evaluate('rrwebRecord.sentinel'), 77); assert.equal(await evaluate('boots'), 1);
  checks.push('Production recorder keeps the application global intact and exports no source storage');

  stage = 'dynamic native display resources';
  await evaluate(`(async()=>{
    const image=new Image();image.id='dynamic-image';image.src='/pixel.png?dynamic';document.body.append(image);await image.decode();
    for(const path of ['/style.css?dynamic','/empty.css?dynamic']) {const link=document.createElement('link');link.rel='stylesheet';link.href=path;document.head.append(link);await new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=()=>reject(new Error(path))});}
    const face=new FontFace('DynamicFixture','url(/fixture.ttf?dynamic)');document.fonts.add(face);await face.load();return true;
  })()`);
  const beforeResources = requests.length, beforeCalls = calls.length;
  for (const [path, expected] of [['/pixel.png?dynamic', pixel], ['/style.css?dynamic', Buffer.from(css)], ['/fixture.ttf?dynamic', font], ['/empty.css?dynamic', Buffer.alloc(0)]]) {
    assert.deepEqual((await resource('https://source.test' + path)).bytes, expected);
  }
  assert.deepEqual((await resource(await evaluate('document.querySelector("#blob").src'))).bytes, pixel);
  assert.equal(requests.length, beforeResources);
  assert.equal(calls.slice(beforeCalls).filter(call => call.method === 'Network.getResponseBody').length, 4);
  assert.equal(calls.some(call => call.method === 'Page.getResourceContent'), false);
  checks.push('Production resource API reads observed image, CSS, font, empty CSS and displayed blob without another HTTP request');

  if (live) {
    stage = 'native loader for assets loaded before attachment';
    const before = requests.length;
    const urls = [liveImage, liveCss, ...[...responses].filter(([url, result]) => url.startsWith('https://fonts.gstatic.com/') && result.type === 'Font').map(([url]) => url)];
    assert.ok(urls.length >= 3, 'Live font did not load');
    for (const url of urls) {
      const result = await resource(url); assert.ok(result.bytes.length > 0);
      comparisons.push({ method: 'production loader', origin: new URL(url).origin, mime: result.headers['content-type'], bytes: result.bytes.length });
    }
    assert.equal(requests.length, before, 'Native loader must not reload /app or any business endpoint');
    const loads = calls.filter(call => call.method === 'Network.loadNetworkResource'); assert.ok(loads.length >= urls.length);
    assert.ok(loads.every(call => call.params.options.disableCache === false && call.params.options.includeCredentials === true));
    checks.push('Native loader retrieves only the exact earlier image, CSS and font URLs without another /app request');

    stage = 'native empty-body stream semantics';
    const frameId = (await cdp.sendCommand('Page.getFrameTree')).frameTree.frame.id;
    for (const [url, status] of [['https://httpbin.org/status/204', 204], ['https://httpbin.org/bytes/0', 200]]) {
      const { resource: result } = await cdp.sendCommand('Network.loadNetworkResource', { frameId, url, options: { disableCache: false, includeCredentials: true } });
      assert.equal(result.success, true); assert.equal(result.httpStatusCode, status); assert.ok(result.stream);
      try { const part = await cdp.sendCommand('IO.read', { handle: result.stream, size: 24 * 1024 }); assert.equal(part.data, ''); assert.equal(part.eof, true); }
      finally { await cdp.sendCommand('IO.close', { handle: result.stream }); }
      comparisons.push({ method: 'native empty body', status, stream: true, bytes: 0 });
    }
    checks.push('Native HTTP 200/204 empty bodies still return streams whose first read explicitly reports EOF');
  }

  stage = 'trusted business input';
  const initial = events.find(event => event.type === 2);
  const button = findNode(initial.data.node, 'write'), text = findNode(initial.data.node, 'text'); assert.ok(button && text);
  const input = (action, nodeId) => mirror.execute({ op: 'input', siteId: 'site', documentId, sequence: ++inputSequence, action,
    ...(nodeId ? { nodeId, offsetX: 0.5, offsetY: 0.5 } : {}) });
  const mouse = kind => ({ op: 'mouse', kind, x: 0, y: 0, button: 'left', buttons: kind === 'mousePressed' ? 1 : 0, modifiers: 0, clickCount: 1, deltaX: 0, deltaY: 0 });
  // Force the recorded button out of the source viewport while the viewer still has its node.
  await evaluate("document.body.style.minHeight='300vh';window.scrollTo(0,innerHeight);document.querySelector('#write').getBoundingClientRect().bottom");
  const skippedWheel = await input({...mouse('mouseWheel'), button:'none', clickCount:0, deltaY:50}, button);
  assert.equal(skippedWheel.status, 'stale-target');
  await evaluate("window.scrollTo(0,0);document.body.style.minHeight=''");
  await input(mouse('mousePressed'), button); await input(mouse('mouseReleased'), button);
  for (let n = 0; n < 100 && await evaluate('document.querySelector("#status").textContent') !== 'saved:1'; n++) await pause(20);
  assert.equal(await evaluate('localStorage.getItem("count")'), '1');
  assert.equal(await evaluate('new Promise(resolve=>{const request=db.transaction("rows").objectStore("rows").get("count");request.onsuccess=()=>resolve(request.result)})'), 1);
  await assert.rejects(mirror.execute({ op: 'input', siteId: 'site', documentId, sequence: inputSequence, action: mouse('mouseReleased'), nodeId: button, offsetX: 0.5, offsetY: 0.5 }), /重复|序号/);
  await input(mouse('mousePressed'), text); await input(mouse('mouseReleased'), text); await input({ op: 'text', text: '中文输入' });
  assert.equal(await evaluate('document.querySelector("#text").value'), '中文输入');
  await pause(50); await drain(); assert.ok(JSON.stringify(events).includes('中文输入'));
  checks.push('Trusted source click writes localStorage and IndexedDB once; duplicate input is rejected and Chinese text appears in DOM events');

  stage = 'native keyboard and form controls';
  const controlResults = [], modifier = process.platform === 'darwin' ? { key: 'Meta', code: 'MetaLeft', modifiers: 4, keyCode: 91 } : { key: 'Control', code: 'ControlLeft', modifiers: 2, keyCode: 17 };
  const key = (kind, key, code, keyCode, modifiers = 0) => input({ op: 'key', kind, key, code, keyCode, modifiers });
  async function press(name, code, keyCode, modifiers = 0) { await key('keyDown', name, code, keyCode, modifiers); await key('keyUp', name, code, keyCode, modifiers); }
  async function selectAll() {
    await input({ op: 'key', kind: 'keyDown', ...modifier }); await press('a', 'KeyA', 65, modifier.modifiers);
    await input({ op: 'key', kind: 'keyUp', ...modifier, modifiers: 0 });
  }
  await selectAll(); await input({ op: 'text', text: 'replacement' });
  const replacement = await evaluate('document.querySelector("#text").value');
  controlResults.push({ case: 'native select-all shortcut then replacement text', pass: replacement === 'replacement', actual: replacement });
  await press('End', 'End', 35); await input({ op: 'text', text: '!' });
  const ended = await evaluate('document.querySelector("#text").value');
  controlResults.push({ case: 'End places insertion at the end of the input', pass: ended.endsWith('!'), actual: ended });
  // OS picker menus cannot be replayed as DOM. These narrowly scoped actions
  // update the original controls and run their original listeners exactly once.
  const select = findNode(initial.data.node, 'select');
  await input({ op: 'form', kind: 'select', nodeId: select, indices: [2] });
  const selected = await evaluate('document.querySelector("#select").value');
  controlResults.push({ case: 'source select accepts the mirrored picker selection', pass: selected === 'z', actual: selected });
  await input({ op: 'form', kind: 'select', nodeId: select, indices: [2] });
  const multiple = findNode(initial.data.node, 'multiple');
  await input({ op: 'form', kind: 'select', nodeId: multiple, indices: [0, 2] });
  assert.deepEqual(await evaluate('Array.from(document.querySelector("#multiple").selectedOptions,option=>option.value)'), ['a', 'z']);
  const pickerValues = { date: '2027-01-02', time: '23:15', month: '2027-01', week: '2027-W02', datetime: '2027-01-02T23:15', color: '#aabbcc' };
  for (const [id, value] of Object.entries(pickerValues)) {
    const nodeId = findNode(initial.data.node, id); assert.ok(nodeId);
    await input({ op: 'form', kind: 'input', nodeId, value });
    await input({ op: 'form', kind: 'input', nodeId, value });
    const actual = await evaluate(`document.getElementById(${JSON.stringify(id)}).value`);
    controlResults.push({ case: id + ' source picker value and same-value idempotence', pass: actual === value, actual });
  }
  const sourceControlEvents = await evaluate('controlEvents');
  for (const id of ['select', 'multiple', ...Object.keys(pickerValues)]) {
    assert.deepEqual(sourceControlEvents.filter(event => event.id === id), [{ id, type: 'input', trusted: false }, { id, type: 'change', trusted: false }]);
  }
  for (const indices of [[3], [4], [999], []]) await assert.rejects(input({ op: 'form', kind: 'select', nodeId: select, indices }), /源选项/);
  for (const id of ['readonly', 'disabled']) await assert.rejects(input({ op: 'form', kind: 'input', nodeId: findNode(initial.data.node, id), value: '2027-01-02' }), /不可编辑/);
  await assert.rejects(input({ op: 'form', kind: 'input', nodeId: findNode(initial.data.node, 'date'), value: '2027-99-99' }), /不接受此值/);
  await assert.rejects(input({ op: 'form', kind: 'input', nodeId: text, value: 'forbidden' }), /不是支持/);
  assert.deepEqual(await evaluate('controlEvents'), sourceControlEvents);
  checks.push('Native picker updates support single/multiple select and six input types; same values are idempotent and disabled/readonly/invalid edits fail explicitly');
  comparisons.push(...controlResults);
  for (const result of controlResults) if (!result.pass) failures.push(result.case + ': ' + JSON.stringify(result.actual));

  stage = 'native chooser and uploaded FileList';
  const uploadNode = findNode(initial.data.node, 'upload'); assert.ok(uploadNode);
  async function openChooser() {
    await input(mouse('mousePressed'), uploadNode); await input(mouse('mouseReleased'), uploadNode);
    for (let n = 0; n < 100; n++) {
      const result = await mirror.execute({ op: 'poll', siteId: 'site', documentId, after });
      if (result.fileChooser?.accept === '.txt,.bin') return result.fileChooser;
      await pause(10);
    }
    throw new Error('Native file chooser never reached production poll');
  }
  const chooser = await openChooser(); assert.equal(chooser.multiple, true); assert.equal(chooser.documentId, documentId);
  const fileCommand = (op, values = {}, target = chooser) => mirror.execute({ op, siteId: 'site', documentId: target.documentId, chooserId: target.chooserId, ...values });
  const uploadedText = '真实上传中文内容', uploadedBytes = Buffer.from(uploadedText), lastModified = 1234567890000;
  const begun = await fileCommand('file-begin', { files: [{ name: '测 试.txt', size: uploadedBytes.length, type: 'text/plain', lastModified }, { name: 'empty.txt', size: 0, type: 'text/plain', lastModified }] });
  const first = { uploadId: begun.uploadId, index: 0, sequence: 1, offset: 0, data: uploadedBytes.subarray(0, 7).toString('base64') };
  await fileCommand('file-chunk', first);
  await assert.rejects(fileCommand('file-chunk', first), /序号/);
  await fileCommand('file-chunk', { ...first, sequence: 2, offset: 7, data: uploadedBytes.subarray(7).toString('base64') });
  assert.equal((await fileCommand('file-commit', { uploadId: begun.uploadId })).status, 'selected');
  await assert.rejects(fileCommand('file-commit', { uploadId: begun.uploadId }), /失效|完成/);
  assert.deepEqual(await evaluate('Promise.all(Array.from(document.querySelector("#upload").files,async file=>({name:file.name,size:file.size,type:file.type,lastModified:file.lastModified,text:await file.text()})))'), [
    { name: '测 试.txt', size: uploadedBytes.length, type: 'text/plain', lastModified, text: uploadedText },
    { name: 'empty.txt', size: 0, type: 'text/plain', lastModified, text: '' },
  ]);
  assert.deepEqual(await evaluate('fileEvents'), [{ type: 'input', trusted: true }, { type: 'change', trusted: true }]);
  const sets = calls.filter(call => call.method === 'DOM.setFileInputFiles'); assert.equal(sets.length, 1);
  const uploadedPaths = sets[0].params.files; assert.ok(uploadedPaths.every(path => existsSync(path)));
  const cancelled = await openChooser(); await fileCommand('file-cancel', {}, cancelled);
  assert.deepEqual(await evaluate('Array.from(document.querySelector("#upload").files,file=>file.name)'), ['测 试.txt', 'empty.txt']);
  assert.equal(calls.filter(call => call.method === 'DOM.setFileInputFiles').length, 1);
  checks.push('Native chooser reaches production poll; chunked Chinese and empty files become one trusted FileList update; duplicate commit fails and cancel preserves the prior selection');

  stage = 'local pixel surfaces';
  const surfaces = await mirror.execute({ op: 'surfaces', siteId: 'site', documentId });
  assert.equal(surfaces.surfaces.length, 2); assert.ok(surfaces.surfaces.some(surface => surface.kind === 'closed-shadow'));
  for (const surface of surfaces.surfaces) {
    const frame = await mirror.execute({ op: 'surface', siteId: 'site', documentId, nodeId: surface.id });
    assert.ok(frame.data.length < 180 * 1024);
    const size = nativeImage.createFromBuffer(Buffer.from(frame.data, 'base64')).getSize(); assert.ok(size.width <= 640 && size.height <= 512);
  }
  assert.equal(calls.some(call => call.method === 'Page.startScreencast'), false);
  assert.ok(calls.filter(call => call.method === 'Page.captureScreenshot').every(call => call.params.clip));
  checks.push('Only visible canvas and closed-shadow rectangles are captured; hidden surfaces and full-page capture are absent');

  stage = 'cross-origin navigation';
  const previous = documentId; await source.loadURL('https://other.test/next'); await evaluate('window.ready');
  const stale = await mirror.execute({ op: 'input', siteId: 'site', documentId: previous, sequence: ++inputSequence, action: { op: 'text', text: 'stale' } });
  assert.equal(stale.status, 'stale-document');
  const beforeNavigation = events.length;
  for (let n = 0; n < 100; n++) { await drain(); if (documentId !== previous && events.slice(beforeNavigation).some(event => event.type === 2)) break; await pause(20); }
  assert.notEqual(documentId, previous); assert.ok(events.slice(beforeNavigation).some(event => event.type === 2));
  for (let n = 0; n < 100 && uploadedPaths.some(path => existsSync(path)); n++) await pause(10);
  assert.ok(uploadedPaths.every(path => !existsSync(path)), 'Navigation must remove the completed upload temporary files');
  const writes = requests.filter(request => request.method === 'POST'); assert.equal(writes.length, 1); assert.ok(writes[0].url.endsWith('/write'));
  assert.equal(requests.filter(request => new URL(request.url).pathname === '/app').length, 1);
  checks.push('Cross-origin navigation gets a new snapshot, acknowledges stale input as unexecuted, and the entire run has one business POST');
  await mirror.clear(); assert.deepEqual(failures, []); source.destroy();
  console.log(JSON.stringify({ pass: true, live, checks, comparisons, events: events.length, businessPosts: writes.length }, null, 2));
}).then(() => app.exit(0), async error => {
  let cleanupError;
  try { await mirror?.clear(); } catch (cleanup) { cleanupError = cleanup.stack; }
  source?.destroy();
  console.error(JSON.stringify({ pass: false, stage, error: error.stack, cleanupError, failures, comparisons, requests, recentCalls: calls.slice(-12).map(call => call.method) }, null, 2));
  app.exit(1);
});
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));
setTimeout(() => { console.error(JSON.stringify({ pass: false, stage, error: 'Mirror client engine test timed out' })); app.exit(1); }, live ? 90000 : 30000).unref();
