// Two real Chromium renderers, production BrowserSites/ChromeSites, no listening socket.
const { app, BrowserWindow, session } = require('electron');
const { Readable, Writable } = require('node:stream');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
require('../../node_modules/tsx/dist/cjs/index.cjs');
const { BrowserSites } = require('../../server/sites.ts');
const { ChromeSites } = require('../../client/browser/site.ts');
const profile=mkdtempSync(join(tmpdir(),'linkdeck-chain-'));
app.setPath('userData',profile);
class Response extends Writable {
  headers={};parts=[];statusCode=0;headersSent=false;
  setHeader(k,v){this.headers[k.toLowerCase()]=v;}
  writeHead(s,h={}){this.statusCode=s;for(const[k,v]of Object.entries(h))this.setHeader(k,v);this.headersSent=true;return this;}
  flushHeaders(){this.headersSent=true;}
  _write(c,_e,d){this.parts.push(Buffer.from(c));d();}
}
const arena=process.argv.includes('--work-arena');
const origin=arena?'https://arena.example.test':'https://source.test',cdn='https://cdn.test',control='https://console.linkdeck.test';
const rows=[], failures=[], requests=[];let stage='boot';
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ioAAAAASUVORK5CYII=','base64');
const appScript=`${Array.from({length:96},(_,i)=>`import {n as n${i}} from './parts/${i}.js';`).join('\n')}
window.caseResult={sum:${Array.from({length:96},(_,i)=>`n${i}`).join('+')},local:localStorage.getItem('login'),session:sessionStorage.getItem('tab')};
const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('records');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
window.caseResult.idb=await new Promise((resolve,reject)=>{const r=db.transaction('items').objectStore('items').get('a');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});db.close();
const request=new Request('${origin}/echo',{method:'POST',headers:{'Content-Type':'text/plain'},body:'posted-once'});
window.caseResult.post=await (await fetch(request)).text();
window.caseResult.xhr=await new Promise((resolve,reject)=>{const x=new XMLHttpRequest();x.open('POST','${origin}/echo');x.onload=()=>resolve(x.responseText);x.onerror=reject;x.send('xhr-once');});
const image=new Image();image.id='dynamic-image';image.src='${cdn}/pixel.png';document.body.append(image);
await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('dynamic CDN image failed'));});
window.caseResult.css=getComputedStyle(document.querySelector('#styled')).color;
window.caseResult.cors=await(await fetch('https://api.test/allowed')).text();
window.caseResult.worker=await new Promise((resolve,reject)=>{const w=new Worker('/worker.js');w.onmessage=e=>{resolve(e.data);w.terminate();};w.onerror=e=>reject(new Error('worker: '+e.message));});
const registration=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
window.caseResult.serviceWorker=await(await fetch('/sw-cached')).text();
window.caseResult.cache=await(await(await caches.open('fixture')).match('/cache-item')).text();
await registration.unregister();
window.caseResult.frames=await Promise.all(['document','srcdoc','blob'].map(kind=>new Promise((resolve,reject)=>{
 const frame=document.createElement('iframe');frame.sandbox='allow-scripts'+(kind==='document'?' allow-same-origin':'');
 const timer=setTimeout(()=>reject(new Error('nested '+kind+' iframe did not execute')),3000);
 const listener=e=>{if(e.source===frame.contentWindow&&e.data==='frame-'+kind){clearTimeout(timer);removeEventListener('message',listener);frame.remove();resolve(e.data);}};addEventListener('message',listener);
 const html='<script>parent.postMessage("frame-'+kind+'","*")<'+ '/script>';
 if(kind==='document')frame.src='/child';else if(kind==='srcdoc')frame.srcdoc=html;else frame.src=URL.createObjectURL(new Blob([html],{type:'text/html'}));document.body.append(frame);
})));
localStorage.setItem('written','remote');sessionStorage.setItem('written','remote');
const resultNode=document.createElement('output');resultNode.id='result';resultNode.textContent=JSON.stringify(window.caseResult);document.body.append(resultNode);document.querySelector('#root').textContent='READY';`;
function fixture(url,request) {
 const example=/^\/examples\/(form|layers|nested)$/.exec(url.pathname);
 if(example)return ['text/html',readFileSync(join(__dirname,'pages',example[1]+'.html'))];
 if(url.origin===cdn){if(url.pathname.endsWith('.png'))return ['image/png',pixel];return ['text/css',Buffer.from('#styled{color:rgb(1, 2, 3)}')];}
 if(url.pathname==='/source')return ['text/html',Buffer.from(`<!doctype html><link rel="stylesheet" href="${cdn}/style.css"><img src="${cdn}/pixel.png">`)];
 if(url.pathname==='/app')return ['text/html',Buffer.from(`<!doctype html><html><head><link rel="stylesheet" href="${cdn}/style.css"></head><body><p id="styled">style</p><label>Search <input id="search" inputmode="search"></label><button id="ordinary">Menu</button><textarea id="notes"></textarea><section contenteditable="true" id="editable">编辑</section><label for="telephone" id="phone-label">电话</label><input type="tel" id="telephone"><div id="scroller" style="height:70px;overflow:auto"><div style="height:180px"></div><input id="scrolled"></div><button onclick="modal.showModal()" id="show-dialog">打开</button><dialog id="modal"><input id="modal-field"><button id="close-dialog" onclick="modal.close()">关闭</button></dialog><div id="root"></div><script type="module" src="/main.js"></script></body></html>`)];
 if(url.pathname==='/main.js')return ['text/javascript',Buffer.from(appScript)];
 if(url.pathname.startsWith('/parts/'))return ['text/javascript',Buffer.from(`export const n=${Number(url.pathname.split('/').at(-1).split('.')[0])};`)];
 if(url.pathname==='/echo')return ['text/plain',Buffer.from(request.postData||'')];
 if(url.pathname==='/allowed'||url.pathname==='/denied')return ['text/plain',Buffer.from('cors-response')];
 if(url.pathname==='/worker.js')return ['text/javascript',Buffer.from(`importScripts('/worker-dep.js');fetch('${origin}/echo',{method:'POST',body:'worker-body'}).then(r=>r.text()).then(body=>postMessage({body,dependency:self.dependency})).catch(e=>postMessage({error:e.message}));`)];
 if(url.pathname==='/worker-dep.js')return ['text/javascript',Buffer.from('self.dependency=42;')];
 if(url.pathname==='/sw.js')return ['text/javascript',Buffer.from(`self.addEventListener('install',e=>{e.waitUntil(caches.open('fixture').then(c=>c.add('${origin}/cache-item')).then(()=>self.skipWaiting()));});self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(new URL(e.request.url).pathname==='/sw-cached')e.respondWith(Promise.resolve(new Response('from-service-worker')));});`)];
 if(url.pathname==='/cache-item')return ['text/plain',Buffer.from('cached-through-source')];
 if(url.pathname==='/child')return ['text/html',Buffer.from('<!doctype html><script>parent.postMessage("frame-document","*")</script>')];
 throw new Error('Unexpected fixture request '+url.href);
}
app.whenReady().then(async()=>{
 const source=new BrowserWindow({width:arena?1536:800,height:arena?1080:600,show:false,webPreferences:{backgroundThrottling:false,session:session.fromPartition('chain-source'),sandbox:true}}),sd=source.webContents.debugger;sd.attach('1.3');
 let chrome;
 sd.on('message',(_e,method,params)=>chrome?.event({method,params,sessionId:'source'}));
 if(!arena){
 await source.webContents.session.protocol.handle('https',async request=>{
   const url=new URL(request.url);
   const [type,body]=fixture(url,{postData:await request.text()});
   requests.push({url:url.href,method:request.method});
   const headers={'Content-Type':type,'Cache-Control':'public, max-age=3600'};
   if(url.pathname!=='/denied')headers['Access-Control-Allow-Origin']='*';
   return new globalThis.Response(body,{headers});
 });
 stage='source navigation';await source.loadURL(origin+'/source');stage='source seed';
 await source.webContents.executeJavaScript(`(async()=>{localStorage.setItem('login','synthetic');sessionStorage.setItem('tab','native');const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('records',2);r.onupgradeneeded=()=>r.result.createObjectStore('items');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});await new Promise((resolve,reject)=>{const t=db.transaction('items','readwrite');t.objectStore('items').put({text:'seeded'},'a');t.oncomplete=resolve;t.onerror=()=>reject(t.error);});db.close();})()`);
 await source.loadURL(origin+'/app');
 }else await source.loadURL(origin+'/zh/app');
 stage='bridge open';const streams=new Map();let streamId=0;
 const rpc={async call(method,params){
  // Browser-level CDN loader bypasses renderer Fetch interception. Keep this seam
  // a deterministic fixture; real CDN loader checks live in the live-site runner.
  if(!arena&&method==='Network.loadNetworkResource'){assert.equal(params.options.includeCredentials,true);const[type,body]=fixture(new URL(params.url),{});const stream=String(++streamId);streams.set(stream,body);return{resource:{success:true,httpStatusCode:200,headers:{'content-type':type},stream}};}
  if(!arena&&method==='IO.read')return{data:streams.get(params.handle).toString('base64'),base64Encoded:true,eof:true};
  if(!arena&&method==='IO.close'){streams.delete(params.handle);return{};}
if(method==='Target.activateTarget'||method==='Target.detachFromTarget')return{};if(method==='Target.attachToTarget')return{sessionId:'source'};return sd.sendCommand(method,params);}};
 chrome=new ChromeSites(()=>({rpc,epoch:'epoch',tabs:[{id:'tab',url:source.webContents.getURL()}]}));
 let closing;
 const sites=new BrowserSites('https://sites.linkdeck.test',control,()=>{},message=>failures.push(message));sites.tunnel.ready=()=>true;sites.tunnel.call=async(_owner,c)=>{
   const result=chrome.execute(c);if(c.op==='close')closing=result;return result;
 };
 const device={id:'mac',chrome:{epoch:'epoch',tabs:[{id:'tab',url:source.webContents.getURL()}]}},viewer={};const grant=await sites.open(viewer,device,'tab',()=>true),proxy=new URL(grant.url).origin;
 stage='viewer';const win=new BrowserWindow({show:false,width:arena?1296:390,height:arena?820:720,webPreferences:{backgroundThrottling:false,session:session.fromPartition('chain-viewer'),sandbox:true}}),dbg=win.webContents.debugger;await win.loadURL('data:text/html,<title>Bootstrap</title>');dbg.attach('1.3');
 await win.webContents.session.protocol.handle('https',async request=>{
  const u=new URL(request.url),row={path:u.pathname};rows.push(row);
  try {
    if(u.origin===control){const body=`<!doctype html><meta name="viewport" content="width=device-width"><style>*{margin:0;border:0}iframe{display:block;width:100vw;height:100vh}</style><iframe name="site" sandbox="allow-scripts allow-same-origin"></iframe><form action="${grant.url}" method="post" target="site"><input name="token" value="${grant.token}"></form><script>document.querySelector('form').submit()</script>`;return new globalThis.Response(body,{headers:{'Content-Type':'text/html','Referrer-Policy':'strict-origin'}});}
    assert.equal(u.origin,proxy,'external traffic must use source Chrome');
    const headers=Object.fromEntries(request.headers);headers.host=u.host;
    // Electron custom protocols omit the HTTP Cookie transport layer. Model that
    // layer with its real session Cookie store; live-site tests cover native HTTP entry.
    headers.cookie=(await win.webContents.session.cookies.get({url:u.href})).map(c=>c.name+'='+c.value).join('; ');
    const body=Buffer.from(await request.arrayBuffer()),input=Object.assign(Readable.from(body.length?[body]:[]),{url:u.pathname+u.search,method:request.method,headers,socket:{}}),out=new Response();out.on('error',e=>failures.push(e.message));
    await sites.handle(input,out);row.status=out.statusCode;if(row.status>=400)failures.push(Buffer.concat(out.parts).toString());
    if(out.headers['set-cookie']){const pair=out.headers['set-cookie'].split(';')[0],equal=pair.indexOf('=');await win.webContents.session.cookies.set({url:proxy,name:pair.slice(0,equal),value:pair.slice(equal+1),path:'/',secure:true,httpOnly:true,sameSite:'no_restriction'});}
    return new globalThis.Response(Buffer.concat(out.parts),{status:out.statusCode,headers:out.headers});
  } catch(e){failures.push(e.message);return new globalThis.Response(e.message,{status:502});}
 });
 if(!arena)await dbg.sendCommand('Emulation.setDeviceMetricsOverride',{width:390,height:720,deviceScaleFactor:1,mobile:true});
 if(!arena)await dbg.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true});
 const originalWidth=await source.webContents.executeJavaScript('innerWidth');
 void win.loadURL(control+'/browser').catch(e=>failures.push(e.message));
 if(arena){
   await require('./work-arena.cjs')(source,win,proxy);
   await win.loadURL('about:blank');sites.revokeViewer(viewer,'closed');await closing;await chrome.clear();sites.close();win.destroy();source.destroy();return;
 }
 const deadline=Date.now()+25000;let result,context;
 while(Date.now()<deadline){
  const tree=await dbg.sendCommand('Page.getFrameTree');const frame=tree.frameTree.childFrames?.find(f=>f.frame.url.startsWith(proxy+'/__linkdeck/enter'));
  if(frame){const world=await dbg.sendCommand('Page.createIsolatedWorld',{frameId:frame.frame.id,worldName:'chain-check'});context={id:world.executionContextId};
   const r=await dbg.sendCommand('Runtime.evaluate',{contextId:context.id,expression:'(()=>{const doc=document.querySelector(".replayer-wrapper iframe")?.contentDocument;return doc?.querySelector("#root")?.textContent==="READY"?JSON.parse(doc.querySelector("#result").textContent):null})()',returnByValue:true});if(r.result.value){result=r.result.value;break;}}
  await new Promise(r=>setTimeout(r,50));
 }
 assert.ok(result,JSON.stringify({failures,rows:rows.slice(-5),sourceStatus:await source.webContents.executeJavaScript('JSON.stringify(window.caseResult)')}));assert.deepEqual(result,{sum:4560,local:'synthetic',session:'native',idb:{text:'seeded'},post:'posted-once',xhr:'xhr-once',css:'rgb(1, 2, 3)',cors:'cors-response',worker:{body:'worker-body',dependency:42},serviceWorker:'from-service-worker',cache:'cached-through-source',frames:['frame-document','frame-srcdoc','frame-blob']});
 assert.deepEqual(failures,[]);
 const evaluate=async expression=>(await dbg.sendCommand('Runtime.evaluate',{contextId:context.id,expression,awaitPromise:true,returnByValue:true})).result.value;
 stage='mobile layout and trusted touch';
 async function until(check) {
   const deadline=Date.now()+3000;
   while(Date.now()<deadline){if(await check()) return;await new Promise(r=>setTimeout(r,40));}
   assert.fail('Timed out: '+stage);
 }
 await until(async()=>await source.webContents.executeJavaScript('innerWidth')===390);
 async function tap(selector){
   const point=await evaluate(`(()=>{const frame=document.querySelector('.replayer-wrapper iframe');const rect=frame.contentDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();const outer=frame.getBoundingClientRect();const scale=outer.width/frame.offsetWidth;return {x:outer.left+(rect.left+rect.width/2)*scale,y:outer.top+(rect.top+rect.height/2)*scale};})()`);
   await dbg.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
   await dbg.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 }
 await tap('#search');
 await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')==='search');
 assert.equal(await evaluate('document.activeElement.id'),'input');
 await dbg.sendCommand('Input.insertText',{text:'移动输入'});
 await until(async()=>await source.webContents.executeJavaScript('document.querySelector("#search").value')==='移动输入');
 await tap('#ordinary');
 await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')==='ordinary');
 assert.notEqual(await evaluate('document.activeElement.id'),'input','tapping a button should dismiss soft keyboard');
 for(const [target,field] of [['#notes','notes'],['#editable','editable'],['#phone-label','telephone']]){
   stage='touch '+target;
   await tap(target);
   await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')===field);
   assert.equal(await evaluate('document.activeElement.id'),'input');
   await dbg.sendCommand('Input.insertText',{text:'已录入'});
   await until(async()=>await source.webContents.executeJavaScript(`(()=>{const el=document.getElementById(${JSON.stringify(field)});return (el.value||el.textContent).includes('已录入');})()`));
 }
 for(const [width,height] of [[320,568],[844,390],[768,900]]){
   stage='viewport '+width+'x'+height;
   await dbg.sendCommand('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
   await until(async()=>await source.webContents.executeJavaScript('innerWidth')===width);
   await tap('#show-dialog');
   await until(()=>evaluate("document.querySelector('#stage iframe').contentDocument.querySelector('#modal').matches(':modal')"));
   await tap('#modal-field');
   await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')==='modal-field');
   await dbg.sendCommand('Input.insertText',{text:'弹窗'});
   await tap('#close-dialog');
   await until(async()=>await source.webContents.executeJavaScript("!document.querySelector('#modal').open"));
   assert.equal(await source.webContents.executeJavaScript("document.querySelector('#modal-field').value"),'弹窗');
   await source.webContents.executeJavaScript("document.querySelector('#modal-field').value=''");
 }
 stage='scroll container field';
 await source.webContents.executeJavaScript("document.querySelector('#scroller').scrollTop=200");
 await until(()=>evaluate("document.querySelector('#stage iframe').contentDocument.querySelector('#scroller').scrollTop>50"));
 await tap('#scrolled');
 await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')==='scrolled');
 stage='soft keyboard beforeinput';
 await tap('#notes');
 await until(async()=>await source.webContents.executeJavaScript('document.activeElement.id')==='notes');
 await source.webContents.executeJavaScript("const notes=document.querySelector('#notes');notes.setSelectionRange(notes.value.length,notes.value.length)");
 const original=await source.webContents.executeJavaScript("notes.value");
 for(const type of ['deleteContentBackward','insertLineBreak']){
   await evaluate(`document.querySelector('#input').dispatchEvent(new InputEvent('beforeinput',{inputType:${JSON.stringify(type)},bubbles:true,cancelable:true}))`);
 }
 await until(async()=>await source.webContents.executeJavaScript('notes.value')===original.slice(0,-1)+'\n');
 stage='animated panel inserted after startup';
 // Dynamic markup with no dependency on the live site's selectors or framework.
 await source.webContents.executeJavaScript(`(()=>{
   const style=document.createElement('style');
   style.textContent='@keyframes enterPanel{from{transform:translateX(-110%)}to{transform:translateX(0)}}';
   const panel=document.createElement('aside');
   panel.style.cssText='position:fixed;left:0;bottom:0;background:white;padding:12px;animation:enterPanel 150ms both;z-index:100';
   panel.innerHTML='<input aria-label="Draft in panel">';
   document.head.append(style);document.body.append(panel);
 })()`);
 const panelInput='input[aria-label="Draft in panel"]';
 await until(()=>evaluate(`(()=>{const rect=document.querySelector('#stage iframe').contentDocument.querySelector('${panelInput}')?.getBoundingClientRect();return !!rect&&rect.x>=10})()`));
 await tap(panelInput);
 await dbg.sendCommand('Input.insertText',{text:'浮层草稿'});
 await until(()=>source.webContents.executeJavaScript(`document.activeElement.matches('${panelInput}')&&document.activeElement.value==='浮层草稿'`));
 stage='three independent example pages';
 await source.loadURL(origin+'/examples/form');
 const doc="document.querySelector('.replayer-wrapper iframe')?.contentDocument";
 const visible=selector=>until(()=>evaluate(`!!${doc}?.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width`));
 const sourceHas=expression=>until(()=>source.webContents.executeJavaScript(expression));
 async function enter(selector,text){
   await tap(selector);await dbg.sendCommand('Input.insertText',{text});
 }
 await visible('[name=city]');await enter('[name=city]','苏州');await tap('[name=pickup]');await tap('form button');
 await sourceHas("document.querySelector('output').textContent==='苏州 自取'");
 await until(()=>evaluate(`${doc}.querySelector('output').textContent==='苏州 自取'`));
 await tap('a');await visible('#filters');await tap('#filters');await visible('dialog[open] input');
 await until(()=>evaluate(`${doc}.querySelector('dialog').getBoundingClientRect().left>=0`));
 await enter('dialog input','待处理');await tap('dialog button');await sourceHas("document.querySelector('output').textContent==='待处理'");
 await until(()=>evaluate(`!${doc}.querySelector('dialog').open&&${doc}.querySelector('output').textContent==='待处理'`));
 await tap('a');await visible('#component');
 await until(()=>evaluate(`${doc}.querySelector('#city').textContent==='苏州'`));
 async function nestedText(expression,text){
   const point=await evaluate(`(()=>{const frame=document.querySelector('.replayer-wrapper iframe'),page=frame.contentDocument,{target,offset}=(()=>{${expression}})(),r=target.getBoundingClientRect(),o=frame.getBoundingClientRect(),scale=o.width/frame.offsetWidth;return {x:o.x+(r.left+r.width/2+offset.x)*scale,y:o.y+(r.top+r.height/2+offset.y)*scale}})()`);
   await dbg.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
   await dbg.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   await dbg.sendCommand('Input.insertText',{text});
 }
 await until(()=>evaluate(`!!${doc}.querySelector('iframe')?.contentDocument?.querySelector('#summary')`));
 await nestedText("const f=page.querySelector('iframe'),r=f.getBoundingClientRect();return {target:f.contentDocument.querySelector('input'),offset:{x:r.left+f.clientLeft,y:r.top+f.clientTop}}",'摘要');
 await sourceHas("document.querySelector('iframe').contentDocument.querySelector('input').value==='摘要'");
 await nestedText("return {target:page.querySelector('#component').shadowRoot.querySelector('input'),offset:{x:0,y:0}}",'备注');
 await sourceHas("document.querySelector('output').textContent==='备注'");
 assert.equal(await evaluate('localStorage.getItem("written")'), null);
 assert.equal(await source.webContents.executeJavaScript('localStorage.getItem("written")'), 'remote');
 assert.equal(rows.some(row=>/main\.js|parts\/|\/echo/.test(row.path)),false);
 assert.equal(requests.filter(r=>r.method==='POST').length,3,'writes cannot be retried');
 // Match the console's removal of the viewer frame before revoking its session.
 await win.loadURL('about:blank');
 sites.revokeViewer(viewer,'test revoke');await closing;assert.equal(await source.webContents.executeJavaScript('innerWidth'),originalWidth);await chrome.clear();sites.close();win.destroy();source.destroy();
 assert.deepEqual(failures,[]);
 console.log(JSON.stringify({pass:true,cases:['96-module burst','real CDP + tunnel commands','session-cookie transport fixture','storage before module startup','IndexedDB schema and records','POST Request body once','XHR POST once','static CDN CSS','dynamic CDN image','source cross-origin API response','worker fetch + importScripts','service worker install + claim + fetch','Cache.add through source','source-origin isolation','390px source reflow, trusted touches on search, label/tel, textarea and rich text','mobile text insertion and keyboard dismissal','320px, 768px and 844px modal text and dismissal','nested scroller input','mobile beforeinput Backspace and Enter','animated drawer input','three-page form, animated filter, framed and shadow editors','restore original viewport on revoke'],requests:rows.length}));
}).then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1)});
app.on('quit',()=>rmSync(profile,{recursive:true,force:true}));
setTimeout(()=>{console.error('chain timed out',JSON.stringify({stage,failures,rows:rows.slice(-10),requests:requests.slice(-10)}));app.exit(1)},45000).unref();
