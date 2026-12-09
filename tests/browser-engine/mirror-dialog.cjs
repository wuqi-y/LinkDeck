const {spawn}=require('node:child_process'),{mkdtempSync,rmSync}=require('node:fs'),{tmpdir}=require('node:os'),{join}=require('node:path');
require('tsx/cjs');
const assert=require('node:assert/strict');
const {ChromeMirror}=require('../../client/browser/mirror.ts');
const profile=mkdtempSync(join(tmpdir(),'linkdeck-chrome-boundary-')),pending=new Map(),events=[],results=[],requests=[];
const chrome=spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--remote-debugging-pipe','--no-first-run','--no-default-browser-check','--disable-background-networking','--user-data-dir='+profile],{stdio:['ignore','ignore','pipe','pipe','pipe']});
let counter=0,buffer='',mirror,sourceSession,onDialog,documentId,sequence=0,after=0,tabId;const pause=ms=>new Promise(r=>setTimeout(r,ms));
chrome.stderr.resume();
const rpc={call(method,params={},sessionId){const id=++counter;return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'))},5000);pending.set(id,{resolve,reject,timeout});chrome.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0')})}};
const html=`<!doctype html><button id="alert">Alert</button><button id="confirm">Confirm</button><button id="prompt">Prompt</button><button id="popup">Popup</button><a id="download" download="synthetic.txt">Download</a><output id="result">initial</output><script>
for(const type of ['alert','confirm','prompt'])document.getElementById(type).onclick=()=>document.getElementById('result').textContent=String(window[type]('synthetic-'+type));
document.getElementById('popup').onclick=()=>{const w=window.open('about:blank','_blank');w.document.write('<h1>synthetic popup</h1>');};document.getElementById('download').href=URL.createObjectURL(new Blob(['synthetic-download'],{type:'text/plain'}));</script>`;
chrome.stdio[4].on('data',chunk=>{buffer+=chunk.toString();for(let end;(end=buffer.indexOf('\0'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(message.id){const p=pending.get(message.id);if(!p)continue;pending.delete(message.id);clearTimeout(p.timeout);if(message.error)p.reject(Error(JSON.stringify(message.error)));else p.resolve(message.result);continue;}mirror?.event(message);if(['Page.javascriptDialogOpening','Page.javascriptDialogClosed','Page.windowOpen','Page.downloadWillBegin','Browser.downloadWillBegin','Browser.downloadProgress','Target.targetCreated'].includes(message.method)){events.push(message);if(message.method==='Page.javascriptDialogOpening')onDialog?.(message.params);}if(message.method==='Fetch.requestPaused'){requests.push(message.params.request.url);void rpc.call('Fetch.fulfillRequest',{requestId:message.params.requestId,responseCode:200,responseHeaders:[{name:'content-type',value:'text/html'}],body:Buffer.from(html).toString('base64')},message.sessionId).catch(e=>results.push({fulfillError:e.message}));}}});
const evaluate=async expression=>(await rpc.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sourceSession)).result.value;
function find(node,id){if(node.attributes?.id===id)return node.id;for(const child of node.childNodes||[]){const v=find(child,id);if(v)return v;}}
(async()=>{
await rpc.call('Browser.getVersion');await rpc.call('Browser.setDownloadBehavior',{behavior:'deny',eventsEnabled:true});await rpc.call('Target.setDiscoverTargets',{discover:true});
({targetId:tabId}=await rpc.call('Target.createTarget',{url:'about:blank'}));({sessionId:sourceSession}=await rpc.call('Target.attachToTarget',{targetId:tabId,flatten:true}));
await rpc.call('Page.enable',{},sourceSession);await rpc.call('Fetch.enable',{patterns:[{urlPattern:'https://boundary.test/*'}]},sourceSession);await rpc.call('Page.navigate',{url:'https://boundary.test/app'},sourceSession);
for(let i=0;i<100&&!await evaluate('document.readyState==="complete"&&!!document.getElementById("alert")');i++)await pause(10);
// Production owns a separate flattened attachment, just as it does against the
// user's browser. The probe attachment is only a fixture and modal observer.
const wrap={async call(method,params,sessionId){const result=await rpc.call(method,params,sessionId);if(method==='Target.attachToTarget')sourceSession=result.sessionId;return result;}};
mirror=new ChromeMirror(()=>({rpc:wrap,epoch:'epoch',tabs:[{id:tabId,url:'https://boundary.test/app'}]}));const opened=await mirror.execute({op:'open',siteId:'site',tabId,epoch:'epoch'});documentId=opened.documentId;
let snapshot;const assemblies=new Map();for(let i=0;i<100;i++){const p=await mirror.execute({op:'poll',siteId:'site',documentId,after});if(p.pending)break;const c=p.chunk;after=c.sequence;const parts=assemblies.get(c.eventId)||[];parts.push(Buffer.from(c.data,'base64'));assemblies.set(c.eventId,parts);if(c.part===c.total-1){const e=JSON.parse(Buffer.concat(parts));if(e.type===2)snapshot=e;}}
const mouse=kind=>({op:'mouse',kind,x:0,y:0,button:'left',buttons:kind==='mousePressed'?1:0,modifiers:0,clickCount:1,deltaX:0,deltaY:0});async function click(id){for(const kind of ['mousePressed','mouseReleased'])await mirror.execute({op:'input',siteId:'site',documentId,sequence:++sequence,action:mouse(kind),nodeId:find(snapshot.data.node,id),offsetX:.5,offsetY:.5});}
for(const [type,accept,expected] of [['alert',true,'undefined'],['confirm',false,'false'],['prompt',true,'测试']]){
  const opened=new Promise(resolve=>onDialog=resolve);
  const clicking=click(type);await opened;
  const info=await mirror.execute({op:'poll',siteId:'site',documentId,after});
  assert.equal(info.dialog.type,type);assert.equal(info.dialog.message,'synthetic-'+type);
  const command={op:'dialog-answer',siteId:'site',documentId,dialogId:info.dialog.id,accept,...(type==='prompt'?{promptText:expected}:{})};
  await mirror.execute(command);await clicking;
  await assert.rejects(mirror.execute(command),/失效/);
  assert.equal(await evaluate('document.getElementById("result").textContent'),expected);
  results.push(type);
}
const waiting=new Promise(resolve=>onDialog=resolve);
const clicking=click('confirm');await waiting;await clicking;
await mirror.clear();
({sessionId:sourceSession}=await rpc.call('Target.attachToTarget',{targetId:tabId,flatten:true}));
assert.equal(await evaluate('document.getElementById("result").textContent'),'false');
results.push('revoke pending confirmation');console.log(JSON.stringify({passed:results}));
})().catch(e=>{console.error(e.stack);console.log(JSON.stringify({results,events,requests},null,2));process.exitCode=1}).finally(async()=>{try{await rpc.call('Browser.close')}catch(error){if(chrome.exitCode===null)console.error(error.message);}chrome.kill();await pause(100);rmSync(profile,{recursive:true,force:true});});
