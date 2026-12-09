import test from 'node:test';
import assert from 'node:assert/strict';
import { SiteTunnel } from '../server/site-tunnel.ts';

test('site tunnel tickets are single-use and responses belong to their device', async t => {
  const tunnel = new SiteTunnel(); t.after(() => tunnel.close());
  const a = {}, b = {}, messages = [];
  const socket = { readyState: 1, bufferedAmount: 0, send(raw) { messages.push(JSON.parse(raw)); }, close() {} };
  const ticket = tunnel.issue(a), peer = tunnel.bind(a, ticket, socket);
  assert.throws(() => tunnel.bind(a, ticket, socket), /失效/);
  const pending = tunnel.call(a, { op: 'read', siteId: 'site1', id: 'r1' });
  const sent = messages.at(-1);
  const other = tunnel.bind(b, tunnel.issue(b), socket);
  assert.throws(() => other.receive({ type: 'site-result', requestId: sent.requestId, value: {} }), /请求/);
  peer.receive({ type: 'site-result', requestId: sent.requestId, value: { data: 'YQ==', done: false } });
  assert.deepEqual(await pending, { data: 'YQ==', done: false });
  const lost = tunnel.call(a, { op: 'read', siteId: 'site1', id: 'r1' });
  peer.close(); await assert.rejects(lost, /断开/);
});
