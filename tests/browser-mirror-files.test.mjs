import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { MirrorFiles } from '../client/browser/mirror-files.ts';
import { mirrorFileCommand, MIRROR_FILE_CHUNK_BYTES, MIRROR_FILE_MAX_BYTES } from '../shared/mirror-files.ts';

async function fixture(t, options={}) {
 let documentId='document';const calls=[];let intercept;
 const rpc={async call(method,params){calls.push({method,params});const pending=intercept?.(method,params);if(pending)return pending;if(method==='DOM.describeNode')return{node:{nodeType:1,nodeName:'INPUT',localName:'input',attributes:['type','file','accept','.txt,image/*']}};return{};}};
 const bridge=new MirrorFiles(rpc,'session',()=>documentId);t.after(()=>bridge.close());await bridge.enable();await bridge.onChooser({backendNodeId:12,frameId:'frame',mode:options.multiple?'selectMultiple':'selectSingle'},documentId);
 const chooser=bridge.metadata(),command=(op,values={})=>bridge.execute({op,documentId:chooser.documentId,chooserId:chooser.chooserId,...values});
 return{bridge,calls,chooser,command,navigate(){documentId='next';return bridge.reset();},intercept(fn){intercept=fn;}};
}

test('file transfer preserves safe basename and changes native file input once using private temporary paths',async t=>{
 const f=await fixture(t),content=Buffer.from('中文 fixture');assert.equal(f.chooser.accept,'.txt,image/*');assert.equal(f.chooser.multiple,false);
 const begun=await f.command('file-begin',{files:[{name:'测 试.txt',size:content.length,type:'text/plain',lastModified:1234567890000}]});
 await f.command('file-chunk',{uploadId:begun.uploadId,index:0,sequence:1,offset:0,data:content.toString('base64')});
 const committed=await f.command('file-commit',{uploadId:begun.uploadId});assert.equal(committed.status,'selected');assert.equal(f.bridge.metadata(),null);
 const set=f.calls.filter(c=>c.method==='DOM.setFileInputFiles');assert.equal(set.length,1);assert.equal(set[0].params.backendNodeId,12);const path=set[0].params.files[0];assert.equal(basename(path),'测 试.txt');assert.deepEqual(await readFile(path),content);
 if(process.platform!=='win32'){assert.equal((await stat(path)).mode&0o777,0o600);assert.equal((await stat(dirname(dirname(path)))).mode&0o777,0o700);}
 await assert.rejects(f.command('file-commit',{uploadId:begun.uploadId}),/失效|已完成/);assert.equal(f.calls.filter(c=>c.method==='DOM.setFileInputFiles').length,1);
 await f.bridge.close();await assert.rejects(access(path));assert.equal(f.calls.at(-1).method,'Page.setInterceptFileChooserDialog');assert.equal(f.calls.at(-1).params.enabled,false);
});

test('manifest validation rejects paths, reserved names and oversized input before creating native selection',()=>{
 const base={op:'file-begin',documentId:'doc',chooserId:'chooser'};
 for(const name of ['../secret','a/b','a\\b','.','..','a\0b','CON','con.txt','LPT1.txt','a.','a ','/etc/passwd'])assert.throws(()=>mirrorFileCommand({...base,files:[{name,size:1}]}),/文件名/);
 assert.throws(()=>mirrorFileCommand({...base,files:[{name:'a.txt',path:'/etc/passwd',size:1}]}),/路径|属性/);
 assert.throws(()=>mirrorFileCommand({...base,files:[{name:'a',size:MIRROR_FILE_MAX_BYTES+1}]}),/大小/);
 assert.throws(()=>mirrorFileCommand({...base,files:Array.from({length:17},()=>({name:'a',size:0}))}),/数量/);
 assert.throws(()=>mirrorFileCommand({op:'file-chunk',documentId:'doc',chooserId:'chooser',uploadId:'up',index:0,sequence:1,offset:0,data:Buffer.alloc(MIRROR_FILE_CHUNK_BYTES+1).toString('base64')}),/数据块/);
});

test('single chooser refuses multiple files; chunks reject duplicates, gaps and excess bytes',async t=>{
 const f=await fixture(t);await assert.rejects(f.command('file-begin',{files:[{name:'a',size:1},{name:'b',size:1}]}),/单个/);
 const b=await f.command('file-begin',{files:[{name:'a',size:2}]});const chunk={uploadId:b.uploadId,index:0,sequence:1,offset:0,data:'YQ=='};
 await assert.rejects(f.command('file-chunk',{...chunk,sequence:2}),/序号/);await f.command('file-chunk',chunk);
 await assert.rejects(f.command('file-chunk',chunk),/序号/);await assert.rejects(f.command('file-chunk',{...chunk,sequence:2,offset:0}),/位置/);
 await assert.rejects(f.command('file-chunk',{...chunk,sequence:2,offset:1,data:'YWI='}),/大小/);await assert.rejects(f.command('file-commit',{uploadId:b.uploadId}),/未完整/);
 await f.command('file-chunk',{...chunk,sequence:2,offset:1});await f.command('file-commit',{uploadId:b.uploadId});assert.equal(f.calls.filter(c=>c.method==='DOM.setFileInputFiles').length,1);
});

test('cancelling or navigating never clears a previously selected native input and removes uploaded bytes',async t=>{
 const f=await fixture(t),b=await f.command('file-begin',{files:[{name:'a',size:1}]});await f.command('file-chunk',{uploadId:b.uploadId,index:0,sequence:1,offset:0,data:'YQ=='});
 await f.command('file-cancel');assert.equal(f.bridge.metadata(),null);assert.equal(f.calls.some(c=>c.method==='DOM.setFileInputFiles'),false);await assert.rejects(f.command('file-commit',{uploadId:b.uploadId}),/失效/);
 await f.bridge.onChooser({backendNodeId:15,frameId:'frame',mode:'selectSingle'},'document');const next=f.bridge.metadata();await f.navigate();await assert.rejects(f.bridge.execute({op:'file-begin',chooserId:next.chooserId,documentId:'document',files:[{name:'b',size:0}]}),/文档|失效/);assert.equal(f.calls.some(c=>c.method==='DOM.setFileInputFiles'),false);
});

test('unknown native commit is never retried and its temporary file remains available until cleanup',async t=>{
 const f=await fixture(t),b=await f.command('file-begin',{files:[{name:'empty.txt',size:0}]});let path;
 f.intercept((method,params)=>{if(method==='DOM.setFileInputFiles'){path=params.files[0];return Promise.reject(new Error('CDP timeout, result unknown'));}});
 await assert.rejects(f.command('file-commit',{uploadId:b.uploadId}),/timeout/);await assert.rejects(f.command('file-commit',{uploadId:b.uploadId}),/重试|已完成|失效/);assert.equal(f.calls.filter(c=>c.method==='DOM.setFileInputFiles').length,1);assert.equal((await readFile(path)).length,0);
 await f.navigate();await assert.rejects(access(path));
});

test('replacing a chooser invalidates old uploads before any native commit',async t=>{
 const f=await fixture(t),b=await f.command('file-begin',{files:[{name:'empty.txt',size:0}]});await f.bridge.onChooser({backendNodeId:16,frameId:'frame',mode:'selectMultiple'},'document');assert.notEqual(f.bridge.metadata().chooserId,f.chooser.chooserId);
 await assert.rejects(f.command('file-commit',{uploadId:b.uploadId}),/失效/);assert.equal(f.calls.some(c=>c.method==='DOM.setFileInputFiles'),false);
});

test('commit waits for the final disk write and a concurrent duplicate cannot replay a chunk',async t=>{
 const f=await fixture(t),bytes=Buffer.alloc(MIRROR_FILE_CHUNK_BYTES,123),b=await f.command('file-begin',{files:[{name:'chunk.bin',size:bytes.length}]});
 const chunk={uploadId:b.uploadId,index:0,sequence:1,offset:0,data:bytes.toString('base64')};const writing=f.command('file-chunk',chunk);
 await assert.rejects(f.command('file-chunk',chunk),/序号/);await f.command('file-commit',{uploadId:b.uploadId});await writing;
 const path=f.calls.find(c=>c.method==='DOM.setFileInputFiles').params.files[0];assert.deepEqual(await readFile(path),bytes);
});

test('navigation while a commit validates its source node prevents the native selection',async t=>{
 const f=await fixture(t),b=await f.command('file-begin',{files:[{name:'empty.txt',size:0}]});let release;
 f.intercept(method=>method==='DOM.describeNode'?new Promise(resolve=>{release=resolve;}):undefined);
 const commit=f.command('file-commit',{uploadId:b.uploadId});const rejected=assert.rejects(commit,/文档|失效/);
 for(let i=0;i<100&&!release;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(release);
 const resetting=f.navigate();release({node:{nodeName:'INPUT',attributes:['type','file']}});await rejected;await resetting;assert.equal(f.calls.some(c=>c.method==='DOM.setFileInputFiles'),false);
});

test('close during chooser interception setup restores the hook after late enable completes',async()=>{
 const calls=[];let release;const bridge=new MirrorFiles({call(method,params){calls.push({method,params});return params.enabled?new Promise(resolve=>{release=resolve;}):Promise.resolve({});}},'session',()=> 'document');
 const enabling=bridge.enable(),closing=bridge.close();release({});await enabling;await closing;assert.deepEqual(calls.map(c=>c.params.enabled),[true,false]);
});
