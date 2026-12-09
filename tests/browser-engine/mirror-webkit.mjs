// Replay-engine probe, not the real Safari/HTTP/authentication acceptance suite.
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const [recordPath,replayPath]=process.argv.slice(2);
if(!recordPath||!replayPath)throw new Error('Usage: node tests/browser-engine/mirror-webkit.mjs <record UMD> <replay UMD>');
const record=await readFile(recordPath,'utf8');
const replay=await readFile(replayPath,'utf8');
const html=String.raw`<!doctype html><div id="root"></div><script>${record}</script><script>${replay}</script><script>
(async()=>{
 const wait=ms=>new Promise(r=>setTimeout(r,ms));const checks=[];const check=(name,pass,detail)=>checks.push({name,pass,detail});
 const source=document.createElement('iframe');source.style.cssText='width:600px;height:400px';document.body.append(source);const w=source.contentWindow,d=source.contentDocument;
 d.open();d.write('<!doctype html><html><head><style id="style">.x { color: rgb(1,2,3) }</style></head><body><input id="field" value="before"><button id="btn" onclick="window.siteClicks=(window.siteClicks||0)+1">click</button><div id="text" class="x">before</div><div id="shadow"></div><div id="closed"></div><iframe id="child" srcdoc="<p id=inside>child</p>"></iframe></body></html>');d.close();
 await wait(100);w.eval(${JSON.stringify(record)});const events=[];
 const stop=w.rrwebRecord.record({emit:e=>events.push(e),recordCanvas:false,inlineStylesheet:true,recordAfter:'DOMContentLoaded',maskAllInputs:false,slimDOMOptions:{script:true}});
 await wait(100);
 const open=d.querySelector('#shadow').attachShadow({mode:'open'});open.innerHTML='<style>.x { color: rgb(4,5,6) }</style><span class="x">shadow-before</span>';
 const closed=d.querySelector('#closed').attachShadow({mode:'closed'});closed.innerHTML='<span>closed-before</span>';
 d.querySelector('#field').value='after';d.querySelector('#field').dispatchEvent(new w.Event('input',{bubbles:true}));d.querySelector('#text').textContent='after';d.querySelector('#style').sheet.insertRule('.x { background-color: rgb(7,8,9) }');
 const sheet=new w.CSSStyleSheet();sheet.replaceSync('.x { font-size: 31px }');d.adoptedStyleSheets=[sheet];
 await wait(100);open.querySelector('span').textContent='shadow-after';closed.querySelector('span').textContent='closed-after';const shadowSheet=new w.CSSStyleSheet();shadowSheet.replaceSync('.x { font-size: 27px }');open.adoptedStyleSheets=[shadowSheet];
 await wait(100);stop();
 const rp=new rrwebReplay.Replayer([], {root:document.querySelector('#root'),liveMode:true,UNSAFE_replayCanvas:false,mouseTail:false,useVirtualDom:false});rp.startLive(Date.now());for(const e of events)rp.addEvent(e);await wait(1800);
 const rd=rp.iframe.contentDocument,rw=rp.iframe.contentWindow;if(!rd.querySelector('#text')){__testReport({pass:false,error:'missing mirror DOM',events:events.map(e=>({type:e.type,source:e.data?.source,t:e.timestamp})),html:rd.documentElement?.outerHTML});return;}
 check('replay sandbox excludes scripts',rp.iframe.getAttribute('sandbox')==='allow-same-origin');
 check('DOM mutation',rd.querySelector('#text')?.textContent==='after');check('input value',rd.querySelector('#field')?.value==='after');
 check('CSSOM insertRule',rw.getComputedStyle(rd.querySelector('#text')).backgroundColor==='rgb(7, 8, 9)',rw.getComputedStyle(rd.querySelector('#text')).backgroundColor);
 check('adopted stylesheet',rw.getComputedStyle(rd.querySelector('#text')).fontSize==='31px',rw.getComputedStyle(rd.querySelector('#text')).fontSize);
 check('open shadow mutation',rd.querySelector('#shadow')?.shadowRoot?.textContent.includes('shadow-after'));
 check('shadow adopted stylesheet',Boolean(rd.querySelector('#shadow')?.shadowRoot?.querySelector('span')) && rw.getComputedStyle(rd.querySelector('#shadow').shadowRoot.querySelector('span')).fontSize==='27px');
 check('same origin iframe',rd.querySelector('#child')?.contentDocument?.querySelector('#inside')?.textContent==='child');
 const sourceId=w.rrwebRecord.record.mirror.getId(d.querySelector('#btn'));check('mirror id stable',rp.getMirror().getId(rd.querySelector('#btn'))===sourceId,sourceId);check('source node lookup',w.rrwebRecord.record.mirror.getNode(sourceId)===d.querySelector('#btn'));
 rp.enableInteract();rd.querySelector('#btn').click();await wait(50);check('site inline handler never executes remotely',rw.siteClicks===undefined);
 check('closed shadow boundary explicitly detected (unsupported)',!rd.querySelector('#closed')?.shadowRoot);
 __testReport({pass:checks.every(x=>x.pass),checks,events:events.map(e=>({type:e.type,source:e.data?.source,t:e.timestamp})),html:rd.documentElement.outerHTML});rp.destroy();source.remove();
})().catch(e=>__testReport({pass:false,error:e.name+':'+e.message,stack:e.stack}));
</script>`;
const folder=await mkdtemp(join(tmpdir(),'linkdeck-mirror-webkit-')),cases=join(folder,'cases.json'),manifest=join(folder,'cleanup.txt'),exec=promisify(execFile);
try {
 await writeFile(cases,JSON.stringify([{name:'rrweb WebKit live DOM replay',origin:'http://mirror.linkdeck.test/',html}]));
 const {stdout}=await exec('xcrun',['swift','tests/browser-engine/webkit.swift',cases,manifest],{timeout:60000,maxBuffer:2*1024*1024});
 const results=JSON.parse(stdout);
 for(const result of results)assert.equal(result.result.pass,true,JSON.stringify(result.result));
 console.log(JSON.stringify({pass:true,engine:'WKWebView',cases:results.map(r=>({name:r.name,checks:r.result.checks})),limits:['engine-only synthetic fixture','closed Shadow DOM unsupported','not actual Safari transport/CDP/input acceptance']},null,2));
} finally {
 if(await readFile(manifest,'utf8').then(()=>true,()=>false))await exec('xcrun',['swift','tests/browser-engine/webkit.swift','--cleanup',manifest],{timeout:30000});
 await rm(folder,{recursive:true,force:true});
}

