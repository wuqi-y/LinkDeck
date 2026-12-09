import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { mirrorPage, mirrorCsp } from '../../server/mirror-page.ts';
const require = createRequire(import.meta.url), exec = promisify(execFile);
const replay = await readFile(join(dirname(require.resolve('@rrweb/replay')), 'replay.umd.min.cjs'), 'utf8');
const folder = await mkdtemp(join(tmpdir(), 'linkdeck-top-layer-')), capture = join(folder, 'capture.json'), cases = join(folder, 'cases.json'), manifest = join(folder, 'cleanup.txt'), swiftPath = join(folder, 'top-layer.swift');
try {
  await exec('node_modules/.bin/electron', ['tests/browser-engine/mirror-top-layer-source.cjs', capture], { timeout: 35000, maxBuffer: 2 * 1024 * 1024 });
  const phases = JSON.parse(await readFile(capture, 'utf8'));
  const nodeIds = {}, parts = [];
  const visit = node => { if (node.attributes?.id) nodeIds[node.attributes.id] = node.id; for (const child of node.childNodes || []) visit(child); };
  for (const phase of phases) for (const chunk of phase.chunks) {
    parts.push(Buffer.from(chunk.data, 'base64'));
    if (chunk.part + 1 !== chunk.total) continue;
    const event = JSON.parse(Buffer.concat(parts)); parts.length = 0;
    if (event.type === 2) visit(event.data.node);
    if (event.type === 3 && event.data.source === 0) for (const added of event.data.adds) visit(added.node);
  }
  const bootstrap = `<script>${replay}</script><script>
const phases=${JSON.stringify(phases).replaceAll('<', '\\u003c')},nodeIds=${JSON.stringify(nodeIds)};let phase=0,index=0,wake;const writes=[],checks=[];
const response=()=>{const current=phases[phase],chunk=current.chunks[index++];return new Response(JSON.stringify({documentId:'doc',url:'https://source.test/',width:current.source.width,height:current.source.height,...(chunk?{chunk}:{pending:true})}))};
window.fetch=async(url,options={})=>{if(url.startsWith('/__linkdeck/poll')){if(index<phases[phase].chunks.length)return response();return new Promise(resolve=>wake=resolve)}if(url.startsWith('/__linkdeck/surfaces'))return new Response(JSON.stringify({documentId:'doc',surfaces:[]}));if(url==='/__linkdeck/input'){writes.push(JSON.parse(options.body));return new Response('{}')}throw Error('unexpected '+url)};
window.addEventListener('error',e=>__testReport({pass:false,error:e.message,phase}));
window.addEventListener('unhandledrejection',e=>__testReport({pass:false,error:String(e.reason?.stack||e.reason),phase,checks}));
setTimeout(async()=>{
const check=(name,pass,detail)=>checks.push({name,pass,detail}),wait=ms=>new Promise(r=>setTimeout(r,ms));
for(;;){
const src=phases[phase].source,frame=document.querySelector('#stage iframe'),doc=frame.contentDocument,modal=doc.querySelector('#modal'),pop=doc.querySelector('#pop');
check(phases[phase].name+' modal state',!!modal&&modal.matches(':modal')===src.modal&&modal.open===src.open);
check(phases[phase].name+' popover state',!!pop&&pop.matches(':popover-open')===src.pop);
check(phases[phase].name+' portal state',!!doc.querySelector('#portal')===src.portal);
if(phase>0)check(phases[phase].name+' preserves parent input across native transitions',document.activeElement===document.querySelector('#input'));

if(src.modal){const rect=modal.getBoundingClientRect();check(phases[phase].name+' escapes clipping',Math.abs(rect.x-src.modalRect.x)<4&&Math.abs(rect.y-src.modalRect.y)<4,{actual:{x:rect.x,y:rect.y},source:src.modalRect});check(phases[phase].name+' backdrop CSS',getComputedStyle(modal,'::backdrop').backgroundColor==='rgba(20, 40, 60, 0.5)');}
if(src.pop){check(phases[phase].name+' popover CSS',getComputedStyle(pop).backgroundColor==='rgb(11, 22, 33)');const r=pop.getBoundingClientRect();check(phases[phase].name+' visible outside clipping',r.width>0&&r.height>0&&r.x>80);}
const target=src.pop?doc.querySelector('#pop-action'):src.modal?doc.querySelector('#modal-action'):src.portal?doc.querySelector('#portal-action'):null;
if(target){const r=target.getBoundingClientRect(),overlay=document.querySelector('#interaction'),prior=writes.length;for(const type of ['pointerdown','pointerup'])overlay.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0,buttons:type==='pointerdown'?1:0}));await wait(30);check(phases[phase].name+' routes click to source node',writes.length===prior+2&&writes.at(-1).nodeId===nodeIds[src.hits[target.id]]&&writes.at(-2).nodeId===writes.at(-1).nodeId&&writes.at(-1).action.kind==='mouseReleased');check(phases[phase].name+' keeps trusted input focus',document.activeElement===document.querySelector('#input'));}
check(phases[phase].name+' source JS absent',frame.contentWindow.siteRuns===undefined&&frame.contentWindow.clicks===undefined);
if(++phase===phases.length)break;index=0;const pending=wake;wake=null;pending(response());await wait(150);
}
__testReport({pass:checks.every(c=>c.pass),checks});
},800);
</script>`;
  const html = mirrorPage().replace('<script src="/__linkdeck/replay.js"></script>', () => bootstrap);
  const swift = (await readFile('tests/browser-engine/webkit.swift', 'utf8'))
    .replace('window.contentView=web', 'window.contentView=web;window.alphaValue=0.01;window.orderBack(nil)')
    .replace('let html: String }', 'let html: String; let headers: [String:String]? }')
    .replace('web.loadHTMLString(c.html.replacingOccurrences(of:"__PREVIOUS_RESULT__",with:json),baseURL:URL(string:c.origin))', `let request=URLRequest(url:URL(string:c.origin)!)
    let response=HTTPURLResponse(url:request.url!,statusCode:200,httpVersion:"HTTP/1.1",headerFields:c.headers ?? ["Content-Type":"text/html; charset=utf-8"])!
    web.loadSimulatedRequest(request,response:response,responseData:Data(c.html.replacingOccurrences(of:"__PREVIOUS_RESULT__",with:json).utf8))`);
  await writeFile(swiftPath, swift); await writeFile(cases, JSON.stringify([
    { name: 'Chromium production recorder to WebKit production viewer native top layer', origin: 'http://mirror.linkdeck.test/', html },
    { name: 'Native top layer under actual HTTP CSP response', origin: 'http://mirror.linkdeck.test/csp', html, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': mirrorCsp('http://console.linkdeck.test') } },
  ]));
  const { stdout } = await exec('xcrun', ['swift', swiftPath, cases, manifest], { timeout: 35000, maxBuffer: 4 * 1024 * 1024 });
  const results = JSON.parse(stdout); for (const result of results) assert.equal(result.result.pass, true, JSON.stringify(result));
  console.log(JSON.stringify({ pass: true, cases: results }));
} finally {
  if (await readFile(manifest, 'utf8').then(() => true, () => false)) await exec('xcrun', ['swift', swiftPath, '--cleanup', manifest], { timeout: 30000 });
  await rm(folder, { recursive: true, force: true });
}
