import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {mirrorPage,mirrorCsp} from '../../server/mirror-page.ts';
const require=createRequire(import.meta.url),exec=promisify(execFile);
const record=await readFile(join(dirname(require.resolve('@rrweb/record')),'record.umd.min.cjs'),'utf8');
const replay=await readFile(join(dirname(require.resolve('@rrweb/replay')),'replay.umd.min.cjs'),'utf8');
const source=String.raw`<!doctype html><html><head><style>#hover{width:200px;height:40px}#hover .menu{display:none}#hover:hover .menu{display:block}</style></head><body><button id="button" style="width:200px;height:80px" onclick="window.siteCodeRan=true">save</button><input id="field" value="source"><select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select><select id="multiple" multiple><option selected>A</option><option>B</option><option>C</option></select><input id="date" type="date" value="2026-12-08"><div id="content">before</div><div id="hover">hover target<span class="menu">hover menu</span></div><iframe id="same-frame" style="border:12px solid red;width:240px;height:140px" srcdoc="<button id=inside style=width:200px;height:80px>inside</button>"></iframe><iframe id="cross-frame" sandbox="" srcdoc="<p>opaque frame</p>" style="width:240px;height:140px"></iframe><script>${record}</script><script>
(async()=>{const events=[];const stop=rrwebRecord.record({emit:event=>events.push(event),recordAfter:'DOMContentLoaded',recordCanvas:false,sampling:{mousemove:50,mousemoveCallback:50}});await new Promise(r=>setTimeout(r,100));document.getElementById('content').textContent='after中文';const h=document.getElementById('hover'),r=h.getBoundingClientRect();h.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.left+10,clientY:r.top+10}));await new Promise(r=>setTimeout(r,150));stop();__testReport({pass:true,events})})()</script></body></html>`;
const bootstrap=String.raw`<script>${replay}</script><script>
window.addEventListener('error',e=>__testReport({pass:false,error:e.message}));window.addEventListener('unhandledrejection',e=>__testReport({pass:false,error:String(e.reason?.stack||e.reason)}));
const fixture=__PREVIOUS_RESULT__, writes=[],fileWrites=[];let rejectFileChunk=false,clipboardResult={text:'source 中文',selectionId:'selection-1',canCut:true};const events=fixture.events;let index=0,seq=0,resumePoll;const bytes=[];
function append(event,eventId){const all=new TextEncoder().encode(JSON.stringify(event));for(let start=0,part=0;start<all.length;start+=211,part++){const chunk=all.subarray(start,start+211);let binary='';for(const byte of chunk)binary+=String.fromCharCode(byte);bytes.push({sequence:++seq,eventId,part,total:Math.ceil(all.length/211),data:btoa(binary)})}}
for(const [eventId,event] of events.entries())append(event,eventId);
const pollResponse=()=>new Response(JSON.stringify({documentId:'doc',url:'https://source.example/app',width:1000,height:800,chunk:bytes[index++]}),{headers:{'content-type':'application/json'}});
const inject=event=>{append(event,events.length+1);if(resumePoll){const pending=resumePoll;resumePoll=null;pending(pollResponse())}};
const chooseFile=id=>{const resolve=resumePoll;resumePoll=null;resolve(new Response(JSON.stringify({documentId:'doc',url:'https://source.example/app',width:1000,height:800,pending:true,fileChooser:{documentId:'doc',chooserId:id,multiple:true,accept:'text/plain'}})))};
window.fetch=async(url,options={})=>{if(url.startsWith('/__linkdeck/poll')){if(index>=bytes.length)return new Promise(resolve=>{resumePoll=resolve});return pollResponse()}if(url.startsWith('/__linkdeck/surfaces'))return new Response(JSON.stringify({documentId:'doc',surfaces:[]}));if(url==='/__linkdeck/files'){const body=JSON.parse(options.body);fileWrites.push(body);if(rejectFileChunk&&body.op==='file-chunk')return new Response('fixture chunk failed',{status:502});return new Response(JSON.stringify(body.op==='file-begin'?{uploadId:'upload-'+body.chooserId}:{}))}if(url==='/__linkdeck/input'){const body=JSON.parse(options.body);writes.push(body);return new Response(JSON.stringify(body.action.op==='clipboard'?(body.action.kind==='read'?clipboardResult:{changed:true}):{}))}throw new Error('unexpected network '+url)};
setTimeout(async()=>{
window.testStage='start';const checks=window.testChecks=[],check=(name,pass,detail)=>checks.push({name,pass,detail});const iframe=document.querySelector('#stage iframe'),doc=iframe?.contentDocument;check('mirror DOM incremental',doc?.querySelector('#content')?.textContent==='after中文');check('no source script on mirror',!iframe?.contentWindow.siteCodeRan);check('sandbox excludes scripts',iframe?.getAttribute('sandbox')==='allow-same-origin');check('source mousemove drives pure CSS hover menu',!!doc?.querySelector('#hover .menu')&&getComputedStyle(doc.querySelector('#hover .menu')).display==='block');
// Map source CSS pixels into the viewer after it reserves space for its toolbar.
const viewerPoint=(x,y)=>{
  const frame=iframe.getBoundingClientRect(), scale=frame.width/iframe.offsetWidth;
  return {clientX:frame.left+x*scale,clientY:frame.top+y*scale};
};
if(!doc?.querySelector('#button')){__testReport({pass:false,checks,status:document.querySelector('#status')?.textContent,body:document.body.innerHTML.slice(0,1000),iframe:doc?.documentElement?.outerHTML,events:events.map(e=>({type:e.type,source:e.data?.source,timestamp:e.timestamp}))});return;}const button=doc.querySelector('#button');const rect=button.getBoundingClientRect();for(const type of ['pointerdown','pointerup'])document.querySelector('#interaction').dispatchEvent(new PointerEvent(type,{bubbles:true,...viewerPoint(rect.left+rect.width/2,rect.top+rect.height/2),button:0,buttons:type==='pointerdown'?1:0}));
const input=document.querySelector('#input'),overlay=document.querySelector('#interaction');
const findNode=(node,id)=>node.attributes?.id===id?node:(node.childNodes||[]).map(child=>findNode(child,id)).find(Boolean);const field=events.filter(e=>e.type===2).map(e=>findNode(e.data.node,'field')).find(Boolean);input.focus();inject({type:3,timestamp:Date.now()-10,data:{source:2,type:5,id:field.id,x:0,y:0}});await new Promise(r=>setTimeout(r,100));check('source focus cannot steal trusted IME textarea',document.activeElement===input);

input.dispatchEvent(new CompositionEvent('compositionstart'));input.value='中文';input.dispatchEvent(new InputEvent('input',{data:'中文',inputType:'insertCompositionText',isComposing:true}));input.dispatchEvent(new CompositionEvent('compositionend',{data:'中文'}));input.dispatchEvent(new InputEvent('input',{data:'中文',inputType:'insertText'}));
await new Promise(r=>setTimeout(r,100));
check('composition committed once',writes.filter(x=>x.action.op==='text').length===1&&writes.find(x=>x.action.op==='text')?.action.text==='中文');
for(const type of ['keydown','keyup'])input.dispatchEvent(new KeyboardEvent(type,{key:'a',code:'KeyA',bubbles:true,cancelable:true}));
input.value='a';input.dispatchEvent(new InputEvent('input',{data:'a',inputType:'insertText'}));
for(const type of ['keydown','keyup'])input.dispatchEvent(new KeyboardEvent(type,{key:'Backspace',code:'Backspace',keyCode:8,bubbles:true,cancelable:true}));
input.dispatchEvent(new InputEvent('input',{inputType:'deleteContentBackward'}));
const pasteKey=new KeyboardEvent('keydown',{key:'v',code:'KeyV',metaKey:true,bubbles:true,cancelable:true});input.dispatchEvent(pasteKey);
input.value='paste ✓';input.dispatchEvent(new InputEvent('input',{data:'paste ✓',inputType:'insertFromPaste'}));
input.dispatchEvent(new KeyboardEvent('keyup',{key:'v',code:'KeyV',metaKey:true,bubbles:true,cancelable:true}));
for(const [deltaMode,deltaY] of [[0,120],[1,3],[2,1]]){overlay.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,...viewerPoint(rect.left+2,rect.top+2),deltaMode,deltaY}));await new Promise(r=>setTimeout(r,0));}
await new Promise(r=>setTimeout(r,100));
check('mouse writes ordered',writes[0]?.action.kind==='mousePressed'&&writes[1]?.action.kind==='mouseReleased');
check('node id is forwarded',writes[0]?.nodeId>0&&writes[0]?.offsetX>=0&&writes[0]?.offsetX<=1);
check('English input once',writes.filter(x=>x.action.op==='text'&&x.action.text==='a').length===1&&!writes.some(x=>x.action.op==='key'&&x.action.key==='a'));
check('Backspace once',writes.filter(x=>x.action.op==='key'&&x.action.key==='Backspace').map(x=>x.action.kind).join(',')==='keyDown,keyUp');
check('paste stays local then sends text once',!pasteKey.defaultPrevented&&writes.filter(x=>x.action.op==='text'&&x.action.text==='paste ✓').length===1&&!writes.some(x=>x.action.op==='key'&&x.action.key==='v'));
check('wheel pixel line page units forwarded',JSON.stringify(writes.filter(x=>x.action.kind==='mouseWheel').map(x=>x.action.deltaY))===JSON.stringify([120,48,800]));
const beforeWheelBurst=writes.length;
for(const deltaY of [...Array(30).fill(4),-10])overlay.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,...viewerPoint(rect.left+2,rect.top+2),deltaY}));
await new Promise(r=>setTimeout(r,50));
check('wheel burst preserves distance and a reversal in two ordered writes',writes.slice(beforeWheelBurst).filter(x=>x.action.kind==='mouseWheel').map(x=>x.action.deltaY).join(',')==='120,-10');
const beforeMiss=writes.length;overlay.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:2000,clientY:2000,button:0}));await new Promise(r=>setTimeout(r,30));check('unmapped pointer cannot send invalid input',writes.length===beforeMiss);
document.querySelector('#mirror').style.width='400px';window.dispatchEvent(new Event('resize'));
const stageRect=document.querySelector('#stage').getBoundingClientRect();overlay.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:stageRect.left+(rect.left+rect.width/2)*0.4,clientY:stageRect.top+(rect.top+rect.height/2)*0.4,button:0}));
await new Promise(r=>setTimeout(r,50));const scaled=writes.at(-1);check('scaled viewport keeps source target',scaled.nodeId===writes[0].nodeId&&Math.abs(scaled.offsetX-0.5)<0.02&&Math.abs(scaled.offsetY-0.5)<0.02);
document.querySelector('#mirror').style.width='1000px';window.dispatchEvent(new Event('resize'));
const touch=(type,x,y)=>overlay.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerType:'touch',pointerId:51,...viewerPoint(x,y),button:0,buttons:type==='pointerup'||type==='pointercancel'?0:1}));
let beforeTouch=writes.length;touch('pointerdown',108,48);touch('pointerup',108,48);await new Promise(r=>setTimeout(r,40));
check('touch tap is one source click',writes.slice(beforeTouch).map(x=>x.action.kind).join(',')==='mousePressed,mouseReleased');
beforeTouch=writes.length;touch('pointerdown',108,48);touch('pointermove',108,20);touch('pointerup',108,20);await new Promise(r=>setTimeout(r,50));
check('touch swipe scrolls without source mouse press',writes.slice(beforeTouch).map(x=>x.action.kind).join(',')==='mouseWheel'&&Math.abs(writes.at(-1)?.action.deltaY-28)<1);
beforeTouch=writes.length;touch('pointerdown',108,48);await new Promise(r=>setTimeout(r,450));touch('pointermove',130,48);touch('pointerup',130,48);await new Promise(r=>setTimeout(r,50));
check('touch long press drags source',writes.slice(beforeTouch).map(x=>x.action.kind).join(',')==='mousePressed,mouseMoved,mouseReleased');
beforeTouch=writes.length;touch('pointerdown',108,48);await new Promise(r=>setTimeout(r,450));touch('pointercancel',108,48);await new Promise(r=>setTimeout(r,50));
check('touch cancellation releases held source button',writes.slice(beforeTouch).map(x=>x.action.kind||x.action.op).join(',')==='mousePressed,reset-input');
const recordedNode=id=>{for(const event of events){const roots=event.type===2?[event.data.node]:event.type===3&&event.data.source===0?(event.data.adds||[]).map(x=>x.node):[];for(const root of roots){const node=findNode(root,id);if(node)return node}}};
let prior=writes.length;const cross=doc.querySelector('#cross-frame'),crossRect=cross.getBoundingClientRect();overlay.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,...viewerPoint(crossRect.left+crossRect.width/2,crossRect.top+crossRect.height/2),button:0}));await new Promise(r=>setTimeout(r,40));
check('unrecorded iframe keeps outer node for pixel interaction',writes.length===prior+1&&writes.at(-1).nodeId===recordedNode('cross-frame')?.id);
const same=doc.querySelector('#same-frame'),inside=same?.contentDocument?.querySelector('#inside'),sameRect=same.getBoundingClientRect(),insideRect=inside?.getBoundingClientRect();prior=writes.length;
if(inside)overlay.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,...viewerPoint(sameRect.left+same.clientLeft+insideRect.left+insideRect.width/2,sameRect.top+same.clientTop+insideRect.top+insideRect.height/2),button:0}));await new Promise(r=>setTimeout(r,40));
check('recorded iframe subtracts border when targeting child',writes.length===prior+1&&writes.at(-1).nodeId===recordedNode('inside')?.id&&Math.abs(writes.at(-1).offsetX-0.5)<0.02&&Math.abs(writes.at(-1).offsetY-0.5)<0.02);
window.testStage='native';const openNative=id=>{const r=doc.querySelector('#'+id).getBoundingClientRect();overlay.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,...viewerPoint(r.left+r.width/2,r.top+r.height/2),button:0}));overlay.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,...viewerPoint(r.left+r.width/2,r.top+r.height/2),button:0}));};
prior=writes.length;openNative('choice');let editor=document.querySelector('#native-editor');
check('select opens trusted parent editor without source native popup',!!editor?.open&&writes.length===prior);
if(editor?.open){editor.querySelector('select').selectedIndex=1;editor.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));}
check('select submits one source form action without optimistic mirror mutation',writes.length===prior+1&&writes.at(-1).action.op==='form'&&writes.at(-1).action.kind==='select'&&writes.at(-1).action.indices.join(',')==='1'&&doc.querySelector('#choice').selectedIndex===0);
prior=writes.length;openNative('multiple');window.testStage='multi-open';editor=document.querySelector('#native-editor');if(editor?.open){const options=editor.querySelector('select').options;options[0].selected=false;options[1].selected=true;options[2].selected=true;window.testStage='multi-options';editor.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));}
window.testStage='multi-done';check('multi-select forwards exact indices once',writes.length===prior+1&&writes.at(-1).action.indices?.join(',')==='1,2');
prior=writes.length;openNative('date');window.testStage='date-open';editor=document.querySelector('#native-editor');if(editor?.open){editor.querySelector('input').value='2027-01-02';editor.querySelector('[data-cancel]').click();await new Promise(r=>setTimeout(r,30));}
check('native editor cancel has no source write',writes.length===prior&&!editor?.open&&doc.querySelector('#date').value==='2026-12-08');
openNative('date');window.testStage='date-open';editor=document.querySelector('#native-editor');if(editor?.open){editor.querySelector('input').value='2027-01-02';editor.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));}
check('date commits chosen value once',writes.length===prior+1&&writes.at(-1).action.kind==='input'&&writes.at(-1).action.value==='2027-01-02');
prior=writes.length;openNative('choice');editor=document.querySelector('#native-editor');editor?.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));check('unchanged native control does not write',writes.length===prior);
inject({type:3,timestamp:Date.now()+86400000,data:{source:1,positions:[{id:recordedNode('button').id,x:10,y:10,timeOffset:0}]}});await new Promise(r=>setTimeout(r,40));const hoverCleared=getComputedStyle(doc.querySelector('#hover .menu')).display==='none';
inject({type:3,timestamp:Date.now()-86400000,data:{source:1,positions:[{id:recordedNode('hover').id,x:10,y:120,timeOffset:-40}]}});await new Promise(r=>setTimeout(r,40));check('clock skew preserves delivered hover order',hoverCleared&&getComputedStyle(doc.querySelector('#hover .menu')).display==='block');
window.testStage='files';chooseFile('success');await new Promise(r=>setTimeout(r,100));let fileEditor=document.querySelector('#file-chooser');
check('source file chooser opens trusted viewer picker',!!fileEditor?.open&&fileEditor.querySelector('input').multiple&&fileEditor.querySelector('input').accept==='text/plain');
const uploadFile=new File([new Uint8Array(60000).fill(97)],'fixture.txt',{type:'text/plain',lastModified:1234}),data=new DataTransfer();data.items.add(uploadFile);data.items.add(new File(['end'],'second.txt',{type:'text/plain',lastModified:1234}));
if(fileEditor){fileEditor.querySelector('input').files=data.files;fileEditor.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}await new Promise(r=>setTimeout(r,150));
check('file chunks are sequential then commit exactly once',fileWrites.map(x=>x.op).join(',')==='file-begin,file-chunk,file-chunk,file-chunk,file-commit'&&fileWrites[1]?.sequence===1&&fileWrites[2]?.sequence===2&&fileWrites[1]?.offset===0&&fileWrites[2]?.offset===49152&&atob(fileWrites[1].data).length===49152&&atob(fileWrites[2].data).length===10848&&fileWrites[3]?.sequence===3&&fileWrites[3]?.index===1&&fileWrites[3]?.offset===0&&atob(fileWrites[3].data)==='end'&&!document.querySelector('#file-chooser'));
chooseFile('cancel');await new Promise(r=>setTimeout(r,100));prior=fileWrites.length;document.querySelector('#file-chooser [data-cancel]')?.click();await new Promise(r=>setTimeout(r,50));check('file cancellation sends no bytes or commit',fileWrites.length===prior+1&&fileWrites.at(-1).op==='file-cancel');
rejectFileChunk=true;chooseFile('failure');await new Promise(r=>setTimeout(r,100));prior=fileWrites.length;fileEditor=document.querySelector('#file-chooser');if(fileEditor){fileEditor.querySelector('input').files=data.files;fileEditor.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}await new Promise(r=>setTimeout(r,150));
check('failed upload is visible and never retried or committed',fileWrites.slice(prior).map(x=>x.op).join(',')==='file-begin,file-chunk'&&fileEditor?.querySelector('.native-error').textContent.includes('502')&&fileEditor.querySelector('button[type=submit]').disabled);
fileEditor?.querySelector('[data-cancel]').click();await new Promise(r=>setTimeout(r,50));
const until=async predicate=>{for(let n=0;n<100;n++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}};
// Closing a dialog may cause WebKit to re-hit-test a stationary mouse.
const clipboardWrites=()=>writes.slice(prior).filter(row=>row.action.kind!=='mouseMoved');
window.testStage='clipboard';const nativeExec=document.execCommand.bind(document),localCopies=[];let allowCopy=false;document.execCommand=command=>{if(command!=='copy')return nativeExec(command);localCopies.push(document.activeElement.value);return allowCopy;};
prior=writes.length;document.querySelector('#cut-selection').click();await new Promise(r=>setTimeout(r,60));let clipboardEditor=document.querySelector('#clipboard-editor');clipboardEditor?.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,50));
check('clipboard denial cannot delete source text',clipboardWrites().map(x=>x.action.kind).join(',')==='read'&&clipboardEditor?.querySelector('.native-error').textContent.includes('源文字未删除'));
allowCopy=true;clipboardEditor?.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await until(()=>!document.querySelector('#clipboard-editor'));
check('cut commits only after local clipboard success',clipboardWrites().map(x=>x.action.kind).join(',')==='read,cut'&&clipboardWrites().at(-1).action.selectionId==='selection-1'&&localCopies.at(-1)==='source 中文'&&!document.querySelector('#clipboard-editor'),{kinds:clipboardWrites().map(x=>x.action.kind),localCopies,error:clipboardEditor?.querySelector('.native-error')?.textContent});
prior=writes.length;input.dispatchEvent(new KeyboardEvent('keydown',{key:'c',code:'KeyC',metaKey:true,bubbles:true,cancelable:true}));input.dispatchEvent(new KeyboardEvent('keyup',{key:'c',code:'KeyC',metaKey:true,bubbles:true,cancelable:true}));await until(()=>document.querySelector('#clipboard-editor')?.open);clipboardEditor=document.querySelector('#clipboard-editor');clipboardEditor?.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,50));
check('copy shortcut reads selection once and never forwards system copy key',clipboardWrites().length===1&&clipboardWrites().at(-1).action.kind==='read'&&localCopies.at(-1)==='source 中文');
clipboardResult={status:'clipboard-error',message:'密码框内容不能复制或剪切'};document.querySelector('#copy-selection').click();await new Promise(r=>setTimeout(r,50));check('source clipboard rejection remains visible without stopping page',!document.querySelector('#clipboard-editor')&&document.querySelector('#clipboard-message').textContent.includes('密码框')&&document.querySelector('#status').hidden&&document.querySelector('#clipboard-tools').getBoundingClientRect().top>=document.querySelector('#mirror').getBoundingClientRect().bottom-1);document.execCommand=nativeExec;
check('monotonic input sequence',writes.every((x,i)=>x.sequence===i+1));check('no site handler even on click',!iframe?.contentWindow.siteCodeRan);__testReport({pass:checks.every(x=>x.pass),checks,writes});
},1500);
</script>`;
const target=mirrorPage().replace('<script src="/__linkdeck/replay.js"></script>',()=>bootstrap);

// Fully hidden WKWebViews throttle timers after modal focus changes. Keep the
// isolated test window transparent and behind other windows without activation.
async function runnerSource() {
  return (await readFile('tests/browser-engine/webkit.swift','utf8'))
    .replace('window.contentView=web','window.contentView=web;window.alphaValue=0.01;window.orderBack(nil)')
    .replace('self.finish(["pass":false,"error":"WebKit case timeout"])','self.web.evaluateJavaScript("JSON.stringify({stage:window.testStage,checks:window.testChecks})") { value,error in self.finish(["pass":false,"error":"WebKit case timeout","detail":value ?? "no value"]) }');
}
// WebKit's simulated HTTP response supplies native response headers without a
// listening service. A script-src denial proves CSP is actually being enforced.
async function cspCases(folder,recorded) {
  const path=join(folder,'webkit-mirror-csp.swift'),manifest=join(folder,'csp-cleanup.txt'),cases=join(folder,'csp-cases.json');
  let swift=await runnerSource();
  swift=swift.replace('let html: String }','let html: String; let headers: [String:String]?; let assertion: String? }')
    .replace('web.loadHTMLString(c.html.replacingOccurrences(of:"__PREVIOUS_RESULT__",with:json),baseURL:URL(string:c.origin))',`let request=URLRequest(url:URL(string:c.origin)!)
    let response=HTTPURLResponse(url:request.url!,statusCode:200,httpVersion:"HTTP/1.1",headerFields:c.headers ?? ["Content-Type":"text/html; charset=utf-8"])!
    web.loadSimulatedRequest(request,response:response,responseData:Data(c.html.replacingOccurrences(of:"__PREVIOUS_RESULT__",with:json).utf8))`)
    .replace('func webView(_ webView:WKWebView,didFail',`func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) { if index<cases.count, let assertion=cases[index].assertion { webView.evaluateJavaScript(assertion,completionHandler:nil) } }
  func webView(_ webView:WKWebView,didFail`);
  const mirror=target.replace('__PREVIOUS_RESULT__',()=>JSON.stringify(recorded).replaceAll('<','\\u003c'));
  await writeFile(path,swift);
  await writeFile(cases,JSON.stringify([
    {name:'HTTP CSP response header with nested sandboxed rrweb frame',origin:'http://mirror.linkdeck.test/',html:mirror,headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':mirrorCsp('http://console.linkdeck.test')}},
    {name:'HTTP CSP script denial control',origin:'http://mirror.linkdeck.test/denied',html:'<script>window.siteCodeRan=true</script>',headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"script-src 'none'"},assertion:'__testReport({pass:!window.siteCodeRan,checks:[{name:"CSP blocks denied scripts",pass:!window.siteCodeRan}]})'},
    // Prevent the actual OS write: this verifies native WebKit copy activation
    // and trusted event delivery without changing the user's clipboard.
    {name:'HTTP native WebKit copy capability',origin:'http://mirror.linkdeck.test/copy',html:'<!doctype html><textarea id="copy">fixture copy</textarea><script>window.copyEvents=[];document.addEventListener("copy",event=>{copyEvents.push({trusted:event.isTrusted,text:document.activeElement.value});event.preventDefault()})</script>',assertion:'document.querySelector("textarea").focus();document.querySelector("textarea").select();const ok=document.execCommand("copy");__testReport({pass:ok&&copyEvents.length===1&&copyEvents[0].trusted&&copyEvents[0].text==="fixture copy",checks:[{name:"native copy command dispatches trusted event on HTTP",pass:ok&&copyEvents.length===1&&copyEvents[0].trusted}]})'},
  ]));
  try {
    const {stdout}=await exec('xcrun',['swift',path,cases,manifest],{timeout:45000,maxBuffer:8*1024*1024});
    const results=JSON.parse(stdout);for(const row of results)assert.equal(row.result.pass,true,JSON.stringify(row));return results;
  } finally {
    if(await readFile(manifest,'utf8').then(()=>true,()=>false))await exec('xcrun',['swift',path,'--cleanup',manifest],{timeout:30000});
  }
}
const folder=await mkdtemp(join(tmpdir(),'linkdeck-mirror-webkit-')),cases=join(folder,'cases.json'),manifest=join(folder,'cleanup.txt');
try {
  const diagnostic=join(folder,'webkit-mirror-input.swift');await writeFile(diagnostic,await runnerSource());
  await writeFile(cases,JSON.stringify([{name:'record source fixture',origin:'https://source.example/app',html:source},{name:'actual mirrorPage WebKit input and replay',origin:'http://mirror.linkdeck.test/',html:target}]));
  const {stdout}=await exec('xcrun',['swift',diagnostic,cases,manifest],{timeout:45000,maxBuffer:8*1024*1024});
  const results=JSON.parse(stdout);
  for(const row of results)assert.equal(row.result.pass,true,JSON.stringify(row));
  const csp=await cspCases(folder,results[0].result);
  console.log(JSON.stringify({pass:true,engine:'WebKit',cases:[...results,...csp].map(r=>({name:r.name,checks:r.result.checks}))}));
} finally {
  if(await readFile(manifest,'utf8').then(()=>true,()=>false))await exec('xcrun',['swift',join(folder,'webkit-mirror-input.swift'),'--cleanup',manifest],{timeout:30000});
  await rm(folder,{recursive:true,force:true});
}
