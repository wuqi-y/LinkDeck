// Architecture probe only: two isolated Chromium renderers, no network listener.
// Original page logic runs exclusively in `source`; `viewer` receives rrweb DOM events.
const { app, BrowserWindow, session, nativeImage } = require('electron');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const [recordPath, replayPath] = process.argv.slice(2);
if (!recordPath || !replayPath) throw new Error('Usage: electron tests/browser-engine/mirror.cjs <record UMD> <replay UMD>');
const recordBundle = readFileSync(recordPath, 'utf8'), replayBundle = readFileSync(replayPath, 'utf8');
const profile = mkdtempSync(join(tmpdir(), 'linkdeck-mirror-proof-'));
app.setPath('userData', profile);
const checks = [], network = [], commands = [], errors = [], events = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, predicate, label) {
  const end = Date.now() + 5000;
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await pause(25); }
  throw new Error('Timed out: ' + label);
}
const page = `<!doctype html><meta charset="utf-8"><style>body{margin:16px;font:16px sans-serif}button,input{display:block;margin:10px;padding:8px}canvas{border:1px solid #333}</style>
<button id="write">Write on source</button><input id="text"><output id="status">ready</output><p id="typed"></p><canvas id="pixels" width="80" height="40"></canvas>
<script>
window.boots=(window.boots||0)+1;window.trusted=[];
window.ready=(async()=>{
localStorage.setItem('native-only','synthetic-secret');sessionStorage.setItem('native-tab','yes');
window.db=await new Promise((resolve,reject)=>{const r=indexedDB.open('native-records',1);r.onupgradeneeded=()=>r.result.createObjectStore('rows');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
document.querySelector('#write').onclick=async e=>{trusted.push(e.isTrusted);const count=Number(localStorage.getItem('count')||0)+1;localStorage.setItem('count',String(count));await new Promise((resolve,reject)=>{const t=db.transaction('rows','readwrite');t.objectStore('rows').put(count,'count');t.oncomplete=resolve;t.onabort=()=>reject(t.error);});await fetch('/write',{method:'POST',body:String(count)});document.querySelector('#status').textContent='saved:'+count;};
document.querySelector('#text').oninput=e=>{trusted.push(e.isTrusted);document.querySelector('#typed').textContent=e.target.value;};
const ctx=document.querySelector('canvas').getContext('2d');ctx.fillStyle='#f00';ctx.fillRect(0,0,80,40);
})();</script>`;
app.whenReady().then(async () => {
  const source = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { session: session.fromPartition('mirror-proof-source'), sandbox: true, backgroundThrottling: false } });
  const viewer = new BrowserWindow({ show: false, width: 800, height: 650, webPreferences: { session: session.fromPartition('mirror-proof-viewer'), sandbox: true, backgroundThrottling: false } });
  const sourceCdp = source.webContents.debugger, viewerCdp = viewer.webContents.debugger;
  sourceCdp.attach('1.3'); viewerCdp.attach('1.3');
  const call = async (method, params = {}) => { commands.push(method); return sourceCdp.sendCommand(method, params); };
  const evaluate = async (cdp, expression) => {
    const r = await cdp.sendCommand('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  sourceCdp.on('message', async (_event, method, p) => {
    try {
      if (method === 'Fetch.requestPaused') {
        const u = new URL(p.request.url); network.push({ side: 'source', path: u.pathname, method: p.request.method });
        if (!['/app','/write'].includes(u.pathname)) throw new Error('Unexpected source resource');
        await sourceCdp.sendCommand('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name:'Content-Type',value:u.pathname==='/app'?'text/html':'text/plain' }], body:Buffer.from(u.pathname==='/app'?page:'ok').toString('base64') });
      }
      if (method === 'Runtime.bindingCalled' && p.name === '__mirrorEvent') {
        const event = JSON.parse(p.payload); events.push(event);
        await evaluate(viewerCdp, `window.replayer.addEvent(${JSON.stringify(event)})`);
      }
    } catch (e) { errors.push(e.message); }
  });
  await sourceCdp.sendCommand('Fetch.enable', { patterns:[{ urlPattern:'*' }] });
  await source.loadURL('https://source.test/app');
  await evaluate(sourceCdp, 'window.ready');
  await viewer.webContents.session.protocol.handle('https', request => {
    const u = new URL(request.url); network.push({ side:'viewer', path:u.pathname, method:request.method });
    if (u.hostname !== 'mirror.test' || u.pathname !== '/view') throw new Error('Mirror attempted original network traffic');
    return new Response('<!doctype html><meta charset="utf-8"><div id="mirror"></div>', { headers:{'content-type':'text/html'} });
  });
  await viewer.loadURL('https://mirror.test/view');
  await evaluate(viewerCdp, replayBundle);
  await evaluate(viewerCdp, `window.replayer=new rrwebReplay.Replayer([],{root:document.querySelector('#mirror'),liveMode:true,useVirtualDom:false,UNSAFE_replayCanvas:false,showWarning:true,mouseTail:false});replayer.startLive();replayer.enableInteract();`);
  await sourceCdp.sendCommand('Runtime.enable');
  await sourceCdp.sendCommand('Runtime.addBinding', { name:'__mirrorEvent' });
  await evaluate(sourceCdp, recordBundle);
  await evaluate(sourceCdp, `window.stopRecord=rrwebRecord.record({emit:e=>__mirrorEvent(JSON.stringify(e)),recordCanvas:false,collectFonts:true,inlineStylesheet:true,maskAllInputs:false,slimDOMOptions:{script:true}});`);
  const mirror = expression => evaluate(viewerCdp, `(function(){const d=replayer.iframe.contentDocument;return ${expression}})()`);
  await until(() => mirror(`d.querySelector('#status')?.textContent`), v=>v==='ready', 'initial DOM'); checks.push('initial DOM and CSS');
  assert.equal(await mirror(`getComputedStyle(d.querySelector('#write')).display`), 'block');
  assert.equal(await mirror(`replayer.iframe.contentWindow.boots`), undefined);
  assert.equal(await mirror(`d.querySelector('#write').onclick`), null);
  assert.equal(await mirror(`replayer.iframe.contentWindow.localStorage.getItem('native-only')`), null);
  assert.equal(await mirror(`replayer.iframe.contentWindow.sessionStorage.getItem('native-tab')`), null);
  assert.deepEqual(await mirror(`replayer.iframe.contentWindow.indexedDB.databases()`), []);
  assert.ok(!JSON.stringify(events).includes('synthetic-secret')); checks.push('no original JS execution or storage copied to viewer');
  // Deliberately do not relay this click. A display-only button must have no business effect.
  await mirror(`d.querySelector('#write').click()`); await pause(100);
  assert.equal(await evaluate(sourceCdp, `localStorage.getItem('count')`), null); checks.push('unrelayed viewer click has no side effect');
  let inputTail = Promise.resolve(), inputCount = 0;
  const relay = async action => {
    // Even this synthetic probe accepts only numeric recorder IDs, never remote code.
    if (!Number.isSafeInteger(action.id) || action.id <= 0) throw new Error('invalid node id');
    const p = await evaluate(sourceCdp, `(function(){const n=rrwebRecord.record.mirror.getNode(${action.id});if(!n?.isConnected)throw new Error('stale node');const r=n.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
    await call('Input.dispatchMouseEvent', { type:'mousePressed',button:'left',buttons:1,clickCount:1,...p });
    await call('Input.dispatchMouseEvent', { type:'mouseReleased',button:'left',buttons:0,clickCount:1,...p });
    inputCount++;
  };
  await viewerCdp.sendCommand('Runtime.enable');
  await viewerCdp.sendCommand('Runtime.addBinding', { name:'__mirrorInput' });
  viewerCdp.on('message', (_e, method, p) => {
    if (method==='Runtime.bindingCalled'&&p.name==='__mirrorInput') {
      const action=JSON.parse(p.payload);inputTail=inputTail.then(()=>relay(action)).catch(e=>errors.push(e.message));
    }
  });
  await evaluate(viewerCdp, `replayer.iframe.contentDocument.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();__mirrorInput(JSON.stringify({id:replayer.getMirror().getId(e.target)}));},true);`);
  await mirror(`d.querySelector('#write').click()`);
  await until(()=>mirror(`d.querySelector('#status')?.textContent`),v=>v==='saved:1','source write reflected to mirror');
  await inputTail;
  assert.equal(inputCount,1); assert.equal(network.filter(r=>r.path==='/write').length,1);
  assert.equal(await evaluate(sourceCdp, 'window.boots'),1);
  assert.equal(await evaluate(sourceCdp, `new Promise((resolve,reject)=>{const r=db.transaction('rows').objectStore('rows').get('count');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);})`),1);
  checks.push('viewer click → CDP trusted source click → one POST and native IndexedDB/localStorage write → DOM update');
  await mirror(`d.querySelector('#text').click()`); await until(()=>Promise.resolve(inputCount),v=>v===2,'source input focus');
  // The transport text primitive is tested separately from OS IME capture.
  await call('Input.insertText',{text:'中文 input'});
  await until(()=>mirror(`d.querySelector('#typed')?.textContent`),v=>v==='中文 input','native text input');
  assert.equal(await mirror(`d.querySelector('#text').value`),'中文 input');
  assert.deepEqual(await evaluate(sourceCdp,'window.trusted'),[true,true]);
  checks.push('CDP text input and source-controlled value (OS IME not covered)');
  // Change source without a viewer command; live mutations must still arrive.
  await evaluate(sourceCdp, `document.querySelector('#status').textContent='source-updated'`);
  await until(()=>mirror(`d.querySelector('#status')?.textContent`),v=>v==='source-updated','source-origin update');
  checks.push('source-origin DOM changes push to viewer');
  const clip=await evaluate(sourceCdp,`(()=>{const r=document.querySelector('canvas').getBoundingClientRect();return{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height,scale:1}})()`);
  const image=await call('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false});
  const size=nativeImage.createFromBuffer(Buffer.from(image.data,'base64')).getSize();
  const dpr=await evaluate(sourceCdp,'devicePixelRatio');assert.deepEqual(size,{width:Math.round(82*dpr),height:Math.round(42*dpr)});
  await evaluate(viewerCdp,`(()=>{const old=replayer.iframe.contentDocument.querySelector('#pixels');const img=new Image();img.id='pixel-layer';img.style.width='82px';img.style.height='42px';img.src='data:image/png;base64,${image.data}';old.replaceWith(img)})()`);
  await until(()=>mirror(`d.querySelector('#pixel-layer').naturalWidth`),v=>v===size.width,'canvas local pixel layer');
  assert.ok(!commands.includes('Page.startScreencast'));
  checks.push('only canvas rectangle captured and displayed; no full-page screenshot');
  const oldId=await mirror(`replayer.getMirror().getId(d.querySelector('#write'))`);
  await evaluate(sourceCdp, `document.querySelector('#write').remove()`);
  await assert.rejects(relay({id:oldId}),/stale node/); checks.push('removed node input rejected');
  await assert.rejects(relay({id:'1);throw Error("injected")'}),/invalid node id/);
  assert.equal(network.filter(r=>r.side==='viewer').length,1);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({pass:true,checks,eventCount:events.length,sourcePostCount:network.filter(r=>r.path==='/write').length,canvasPixels:size,limits:['Chromium→Chromium prototype only','no production auth/tunnel','no Safari acceptance','no source navigation recovery','no CSS/CDN asset proxy','no OOPIF/IME/upload/audio/media-stream validation','canvas is one cropped frame; continuous local stream not validated']},null,2));
  source.destroy(); viewer.destroy();
}).then(()=>app.exit(0),error=>{console.error(error.stack,JSON.stringify({errors,network,commands,eventCount:events.length}));app.exit(1)});
app.on('quit',()=>rmSync(profile,{recursive:true,force:true}));
setTimeout(()=>{console.error('Mirror proof timed out',errors);app.exit(1)},25000).unref();

