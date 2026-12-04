import test from 'node:test';
import assert from 'node:assert/strict';
import { queueCard } from '../frontend/renderers/agy-queue.ts';
import { agyPage, queued } from './helpers/antigravity.mjs';
import { tick } from './helpers/transport.mjs';

test('queue send-now delivers its own text with an empty composer', async t => {
  const ui = await agyPage(t); await ui.act();
  assert.deepEqual(ui.sent().map(e => e.op), ['queue', 'message', 'dequeue']);
  assert.equal(ui.sent()[1].args.text, '213'); assert.equal(ui.sent()[1].args.delivery, 'now');
  assert.equal(ui.state().draft, ''); assert.deepEqual(ui.state().queue, []);
});
test('sending a queued item preserves an unrelated composer draft', async t => {
  const ui = await agyPage(t); ui.client.store.setState({ draft: 'a different draft' }); await ui.act();
  assert.equal(ui.state().draft, 'a different draft'); assert.equal(ui.sent()[1].args.text, queued.text);
});
test('missing model and failed sends never delete a queued message', async t => {
  const ui = await agyPage(t); ui.client.store.setState({ model: '' }); await ui.act();
  assert.equal(ui.sent().length, 0); assert.match(ui.state().error, /模型/);
  ui.client.store.setState({ model: 'model-a' }); ui.socket.handler = async op => { if (op === 'queue') return [queued]; throw new Error('offline'); };
  await ui.act(); assert.deepEqual(ui.sent().map(e => e.op), ['queue', 'message']);
  assert.deepEqual(ui.state().queue, [queued]); assert.match(ui.state().error, /offline/);
});
test('queue actions serialize clicks and never delete from a newly selected conversation', async t => {
  let complete; const ui = await agyPage(t, () => new Promise(resolve => { complete = resolve; }));
  const first = ui.act(); await ui.act(); await tick(); assert.equal(ui.sent().length, 1);
  ui.client.choose({ ...ui.state().selected, id: 'chat-b' }); complete([queued]); await first;
  assert.deepEqual(ui.sent().map(e => e.sessionId), ['chat-a']);
});
test('failed queue deletion reports accepted delivery and keeps the item delete-only', async t => {
  const ui = await agyPage(t, async op => { if (op === 'dequeue') throw new Error('delete failed'); return op === 'queue' ? [queued] : {}; });
  await ui.act(); assert.equal(ui.state().queue[0].sent, true); assert.match(ui.state().error, /消息已发送.*排队副本移除失败/);
  const count = ui.sent().length; await ui.act(ui.state().queue[0]); assert.equal(ui.sent().length, count);
});
test('an older queue snapshot cannot resurrect a sent and removed item', async t => {
  let finish; const ui = await agyPage(t, op => op === 'queue' ? finish ? [queued] : new Promise(resolve => { finish = resolve; }) : {});
  const pending = ui.client.loadQueue(); await tick(); await ui.act(); finish([queued]); await pending;
  assert.deepEqual(ui.state().queue, []);
});
test('send-now does not resend a queued item already consumed by the host', async t => {
  const ui = await agyPage(t, async () => []); await ui.act();
  assert.deepEqual(ui.sent().map(e => e.op), ['queue']); assert.deepEqual(ui.state().queue, []); assert.equal(ui.state().optimistic, null);
});
test('queue synchronization failures remain visible', async t => {
  const ui = await agyPage(t, async () => { throw new Error('offline'); }); await ui.client.loadQueue(); assert.match(ui.state().error, /排队.*offline/);
});

function element() {
  return {
    children: [], attrs: {}, classList: { toggle() {} },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(key, value) { this.attrs[key] = value; },
  };
}

test('the queue keeps accepted items delete-only across snapshots and disables actions while busy', t => {
  const previous = globalThis.document;
  globalThis.document = { createElement: element };
  t.after(() => { globalThis.document = previous; });
  const root = element(), list = element(), count = element(), toggle = element();
  const queue = queueCard(root, list, count, toggle, () => {});
  queue.show([queued]);
  queue.lock(true);
  const actions = () => list.children[0].children[1].children.filter(node => node.type === 'button');
  assert.ok(actions().every(button => button.disabled));
  queue.markSent(queued.id);
  queue.show([{ ...queued }]);
  assert.deepEqual(actions().map(button => button.title), ['删除']);
  queue.lock(false);
  assert.equal(actions()[0].disabled, false);
});
