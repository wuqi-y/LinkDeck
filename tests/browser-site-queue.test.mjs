import test from 'node:test';
import assert from 'node:assert/strict';
import { SiteQueue } from '../server/site-queue.ts';

test('module bursts queue fairly and release capacity on completion and cancellation',async()=>{
  const q=new SiteQueue(2,3), a=await q.acquire(), b=await q.acquire();
  const abort=new AbortController(); const canceled=q.acquire(abort.signal), order=[];
  const c=q.acquire().then(release=>{order.push('c');return release;});
  const d=q.acquire().then(release=>{order.push('d');return release;});
  await assert.rejects(q.acquire(),/等待/);
  abort.abort();await assert.rejects(canceled,/取消/);
  a();a(); const releaseC=await c;assert.deepEqual(order,['c']);
  b();const releaseD=await d;assert.deepEqual(order,['c','d']);releaseC();releaseD();
  const release=await q.acquire();release();
});
test('revocation rejects all waiting requests and never admits a new request',async()=>{
  const q=new SiteQueue(1,2), release=await q.acquire(), pending=q.acquire();
  q.close();await assert.rejects(pending,/关闭/);await assert.rejects(q.acquire(),/关闭/);release();
});
