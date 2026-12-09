import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { BrowserSites } from '../server/sites.ts';

class Response extends Writable {
  headers = {}; parts = []; statusCode = 0; headersSent = false;
  setHeader(key, value) { this.headers[key.toLowerCase()] = value; }
  writeHead(status, headers = {}) { this.statusCode = status; for (const [key,value] of Object.entries(headers)) this.setHeader(key,value); this.headersSent = true; return this; }
  flushHeaders() { this.headersSent = true; }
  _write(part, _encoding, done) { this.parts.push(Buffer.from(part)); done(); }
  text() { return Buffer.concat(this.parts).toString(); }
}
const request = (host, path, method='GET', body='', headers={}) => Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {url:path,method,headers:{host,...headers},socket:{}});
async function fixture(t) {
  const calls=[], notices=[], sites=new BrowserSites('https://apps.test','https://remote.test',(...args)=>notices.push(args));
  t.after(()=>sites.close());
  const device={id:'device',chrome:{epoch:'epoch',status:'ready',tabs:[{id:'tab',url:'https://source.test/app',supported:true}]}},viewer={};
  sites.tunnel.ready=()=>true;
  sites.tunnel.call=async(_owner,command)=>{
    calls.push(command);
    if(command.op==='open')return{mode:'mirror',origin:'https://source.test',path:'/app',documentId:'document-1'};
    if(command.op==='poll')return{documentId:'document-1',url:'https://source.test/app',width:800,height:600,pending:true};
    if(command.op==='input')return command.documentId==='document-1'?{accepted:true}:{status:'stale-document',documentId:'document-1',sequence:command.sequence};
    if(command.op==='surfaces')return{documentId:'document-1',surfaces:[]};
    if(command.op==='close')return{};
    throw new Error('Unexpected Chrome operation '+command.op);
  };
  const grant=await sites.open(viewer,device,'tab',()=>true),host=new URL(grant.url).host;
  const enter=new Response();await sites.handle(request(host,'/__linkdeck/enter','POST','token='+grant.token,{origin:'https://remote.test'}),enter);
  const cookie=enter.headers['set-cookie']?.split(';')[0];
  return{sites,calls,notices,device,viewer,grant,host,enter,cookie};
}

test('mirror entry initializes only the source recorder, never exports storage or runs the source app remotely',async t=>{
  const f=await fixture(t);
  assert.equal(f.enter.statusCode,200,f.enter.text());
  assert.match(f.enter.text(),/\/__linkdeck\/replay\.js/);
  assert.doesNotMatch(f.enter.text(),/localStorage|indexedDB|siteStorage|location\.replace/);
  assert.deepEqual(f.calls.map(c=>c.op),['open']);
  const poll=new Response();await f.sites.handle(request(f.host,'/__linkdeck/poll?after=0','GET','',{cookie:f.cookie}),poll);
  assert.equal(poll.statusCode,200,poll.text());assert.equal(JSON.parse(poll.text()).documentId,'document-1');
  for(const [url,method] of [['/__linkdeck/storage','GET'],['/login','POST'],['/__linkdeck/fetch/https%3A%2F%2Fsource.test/api','GET']]){
    const denied=new Response();await f.sites.handle(request(f.host,url,method,'',{cookie:f.cookie}),denied);assert.equal(denied.statusCode,502);
  }
  assert.deepEqual(f.calls.map(c=>c.op),['open','poll']);
});

test('input is origin bound and is never replayed after a completed or unknown write',async t=>{
  const f=await fixture(t);
  const input={documentId:'document-1',sequence:1,action:{op:'text',text:'hello'}};
  const send=async(value,headers={})=>{const out=new Response();await f.sites.handle(request(f.host,'/__linkdeck/input','POST',JSON.stringify(value),{cookie:f.cookie,origin:'https://'+f.host,...headers}),out);return out;};
  assert.equal((await send(input)).statusCode,200);
  assert.equal((await send(input)).statusCode,502);
  assert.equal(f.calls.filter(c=>c.op==='input').length,1);
  assert.equal((await send({...input,sequence:2},{origin:'https://evil.test'})).statusCode,502);
  const stale=await send({...input,sequence:2,documentId:'old-document'});
  assert.equal(stale.statusCode,200);assert.equal(JSON.parse(stale.text()).status,'stale-document');
  const call=f.sites.tunnel.call;
  f.sites.tunnel.call=async(owner,c)=>{if(c.op==='input'){f.calls.push(c);throw new Error('timeout, result unknown');}return call(owner,c);};
  assert.equal((await send({...input,sequence:3})).statusCode,502);
  assert.equal((await send({...input,sequence:3})).statusCode,502);
  assert.equal(f.calls.filter(c=>c.op==='input').length,3);
});

test('a tab can have only one mirror controller and navigation does not copy its storage',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.sites.open({},f.device,'tab',()=>true),/另一个|正在控制/);
  f.device.chrome.tabs[0].url='https://other.test/page';f.sites.catalog(f.device);
  assert.equal(f.notices.length,0);
  assert.equal(f.sites.authorize(request(f.host,'/','GET','',{cookie:f.cookie})).tabId,'tab');
  f.sites.revokeViewer(f.viewer,'closed');
  assert.throws(()=>f.sites.authorize(request(f.host,'/','GET','',{cookie:f.cookie})),/关闭/);
});

test('file upload endpoint requires share authorization and forwards only validated chooser commands',async t=>{
  const f=await fixture(t),original=f.sites.tunnel.call;
  f.sites.tunnel.call=async(owner,command)=>{
    if(command.op==='file-begin'){f.calls.push(command);return{uploadId:'upload-1'};}
    return original(owner,command);
  };
  const body={op:'file-begin',documentId:'document-1',chooserId:'chooser-1',files:[{name:'test.txt',size:0,type:'text/plain'}]};
  const send=async(value,headers={})=>{const out=new Response();await f.sites.handle(request(f.host,'/__linkdeck/files','POST',JSON.stringify(value),{cookie:f.cookie,origin:'https://'+f.host,...headers}),out);return out;};
  const result=await send(body);assert.equal(result.statusCode,200,result.text());assert.equal(JSON.parse(result.text()).uploadId,'upload-1');
  assert.equal((await send(body,{origin:'https://evil.test'})).statusCode,502);
  assert.equal((await send({...body,files:[{name:'../secret',size:0}]})).statusCode,502);
  assert.equal((await send({...body,op:'resource-open',url:'file:///secret'})).statusCode,502);
  assert.equal(f.calls.filter(c=>c.op==='file-begin').length,1);
});

test('audio belongs to the active document and disabling it closes source capture',async t=>{
  const f=await fixture(t),original=f.sites.tunnel.call,ops=[];
  f.sites.tunnel.call=async(owner,command)=>{
    if(command.op.startsWith('audio-')){ops.push(command.op);return{documentId:command.documentId,chunks:[]};}
    return original(owner,command);
  };
  const audio=async(id,method='GET')=>{
    const out=new Response();await f.sites.handle(request(f.host,'/__linkdeck/audio?documentId='+id,method,'',{cookie:f.cookie,origin:'https://'+f.host}),out);return out;
  };
  assert.equal((await audio('old-document')).statusCode,409);
  assert.equal((await audio('document-1')).statusCode,200);
  assert.equal((await audio('document-1','DELETE')).statusCode,200);
  assert.deepEqual(ops,['audio-read','audio-close']);
});
