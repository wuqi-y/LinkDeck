import test from 'node:test';
import assert from 'node:assert/strict';
import { ChromeResources } from '../client/browser/site-resource.ts';
const settle=async(r,id)=>{for(let i=0;i<20;i++){await Promise.resolve();const value=r.headers(id);if(!value.pending)return value;}throw new Error('resource did not settle');};

test('mirror resource reads exact observed image bytes from Chrome cache without another website request',async()=>{
 const calls=[];const r=new ChromeResources({async call(method,params){calls.push([method,params]);assert.equal(method,'Network.getResponseBody');return {body:'AP8=',base64Encoded:true};}},'session','root');
 r.observe('https://cdn.test/a.png','Image',{frameId:'child',mimeType:'image/png',contentSize:2,requestId:'loaded-image'});
 await assert.rejects(r.open('unknown','https://cdn.test/private.png'),/授权/);assert.equal(calls.length,0);
 await r.open('image','https://cdn.test/a.png');assert.equal((await settle(r,'image')).headers['content-type'],'image/png');
 assert.deepEqual(await r.read('image'),{data:'AP8=',done:true});assert.deepEqual(calls,[['Network.getResponseBody',{requestId:'loaded-image'}]]);await r.close();
});
test('source Script Fetch documents and HTML disguised as images do not grant mirror resource access',async()=>{
 const r=new ChromeResources({call(){assert.fail('denied resource must not call Chrome');}},'s','f');
 for(const type of ['Script','Fetch','XHR','Document','Media']){r.observe('https://cdn.test/'+type,type,{mimeType:'image/png'});await assert.rejects(r.open(type,'https://cdn.test/'+type),/授权/);}
 r.observe('https://cdn.test/private','Image',{mimeType:'application/json'});await assert.rejects(r.open('private','https://cdn.test/private'),/类型|授权/);await r.close();
});
test('cached stylesheet text is UTF-8 and resource chunks remain bounded',async()=>{
 const text='/*中文*/'+ 'a'.repeat(80000);const r=new ChromeResources({async call(){return {body:text,base64Encoded:false};}},'s','f');
 r.observe('https://cdn.test/style.css','Stylesheet',{mimeType:'text/css',requestId:'css'});await r.open('css','https://cdn.test/style.css');assert.equal((await settle(r,'css')).headers['content-type'],'text/css; charset=utf-8');
 const parts=[];for(;;){const chunk=await r.read('css');assert.ok(chunk.data.length<=65536);parts.push(Buffer.from(chunk.data,'base64'));if(chunk.done)break;}assert.equal(Buffer.concat(parts).toString(),text);await r.close();
});
test('preexisting assets use only an exact native display GET and never the page resource loader',async()=>{
 const calls=[];const r=new ChromeResources({async call(method,params){calls.push([method,params]);if(method==='Network.loadNetworkResource')return{resource:{success:true,httpStatusCode:200,headers:{'Content-Type':'image/png'},stream:'native-stream'}};if(method==='IO.read')return{data:'AP8=',base64Encoded:true,eof:true};if(method==='IO.close')return{};assert.fail('unexpected call '+method);}},'s','f');
 r.observe('https://native.test/avatar','Image',{mimeType:'image/png'});await r.open('a','https://native.test/avatar');assert.equal((await settle(r,'a')).status,200);assert.deepEqual(await r.read('a'),{data:'AP8=',done:true});
 assert.deepEqual(calls[0],['Network.loadNetworkResource',{frameId:'f',url:'https://native.test/avatar',options:{disableCache:false,includeCredentials:true}}]);assert.equal(calls.at(-1)[0],'IO.close');await r.close();
});
test('native display reload rejects API/HTML redirect bodies and closes rejected streams',async()=>{
 const calls=[];const r=new ChromeResources({async call(method){calls.push(method);return{resource:{success:true,httpStatusCode:200,headers:{'content-type':'application/json'},stream:'private'}};}},'s','f');
 r.observe('https://cdn.test/expired-avatar','Image',{mimeType:'image/png'});await r.open('a','https://cdn.test/expired-avatar');await assert.rejects(settle(r,'a'),/类型/);assert.deepEqual(calls,['Network.loadNetworkResource','IO.close']);await r.close();
});
test('pending reads retain bounded slots and cancelled cache results cannot be exposed',async()=>{
 const pending=[];const r=new ChromeResources({call(){return new Promise(resolve=>pending.push(resolve));}},'s','f');r.observe('https://cdn.test/a.png','Image',{mimeType:'image/png',requestId:'pending'});
 for(let i=0;i<24;i++)await r.open(String(i),'https://cdn.test/a.png');await r.cancel('0');await assert.rejects(r.open('25','https://cdn.test/a.png'),/超限/);
 pending[0]({body:'AA==',base64Encoded:true});for(let i=0;i<8;i++)await Promise.resolve();await assert.rejects(r.read('0'),/关闭/);await r.open('25','https://cdn.test/a.png');await r.close();for(let i=1;i<pending.length;i++)pending[i]({body:'AA==',base64Encoded:true});for(let i=0;i<8;i++)await Promise.resolve();await assert.rejects(r.open('closed','https://cdn.test/a.png'),/不可用/);
});
