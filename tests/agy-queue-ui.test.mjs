import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { queueCard } from '../web/agy-queue.mjs';

const source = await readFile(new URL('../web/agy.js', import.meta.url), 'utf8');
// Exercise the page's actual click/submission handlers without connecting a
// WebSocket or opening the desktop application.
const handlers = source.slice(source.indexOf('async function loadQueue('), source.indexOf('function replacedLog('))
  + source.slice(source.indexOf('async function submitPrompt('), source.indexOf("$('compose').onsubmit"));

function page(request = async op => op === 'queue' ? [queued] : {}) {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', style: {}, disabled: id === 'send', focus() {} });
    return nodes.get(id);
  };
  const sent = [], removed = [], recovered = [], errors = [], snapshots = [];
  const context = {
    $, generation: 1, selected: { id: 'chat-a', kind: 'chat', writable: true, runStatus: 'CASCADE_RUN_STATUS_RUNNING' },
    attached: true, busy: false, sending: false, queueWorking: false, queueRequest: 0, stopping: false, nextChat: null,
    picker: { value: 'model-a' }, optimistic: null,
    queue: { drop: id => removed.push(id), markSent: (...args) => recovered.push(args), show: value => snapshots.push(value), lock() {} },
    call: async (op, args) => { sent.push({ op, args, session: context.selected.id }); return request(op, args); },
    error: message => { if (message) errors.push(message); },
    sizePrompt() {}, controls() {}, drawMessages() {}, showToast() {}, refresh: async () => {},
  };
  vm.createContext(context);
  vm.runInContext(handlers, context);
  return { context, nodes, $, sent, removed, recovered, errors, snapshots, act: (message, action = 'now') => context.queueAction(message, action) };
}

const queued = { id: 'queued-1', text: '213' };

test('queue send-now delivers its own text even when the empty composer send button is disabled', async () => {
  const ui = page();
  assert.equal(ui.$('send').disabled, true);
  await ui.act(queued);
  assert.deepEqual(ui.sent.map(event => event.op), ['queue', 'message', 'dequeue']);
  assert.equal(ui.sent[1].args.text, '213');
  assert.equal(ui.sent[1].args.delivery, 'now');
  assert.equal(ui.$('prompt').value, '');
});

test('sending a queued item preserves an unrelated composer draft', async () => {
  const ui = page();
  ui.$('prompt').value = 'a different draft';
  await ui.act(queued);
  assert.equal(ui.$('prompt').value, 'a different draft');
  assert.equal(ui.sent.find(event => event.op === 'message').args.text, queued.text);
});

test('missing model and failed sends never delete a queued message', async () => {
  const unavailable = page();
  unavailable.context.picker.value = '';
  await unavailable.act(queued);
  assert.equal(unavailable.sent.length, 0);
  assert.match(unavailable.errors.at(-1), /模型/);
  const failed = page(async op => { if (op === 'queue') return [queued]; throw new Error('offline'); });
  await failed.act(queued);
  assert.deepEqual(failed.sent.map(event => event.op), ['queue', 'message']);
  assert.deepEqual(failed.removed, []);
  assert.match(failed.errors.at(-1), /offline/);
});

test('queue actions serialize clicks and do not delete from another selected conversation', async () => {
  let complete;
  const ui = page(() => new Promise(resolve => { complete = resolve; }));
  const first = ui.act(queued);
  await ui.act(queued);
  assert.equal(ui.sent.length, 1);
  ui.context.generation++;
  ui.context.selected = { ...ui.context.selected, id: 'chat-b' };
  complete({});
  await first;
  assert.deepEqual(ui.sent.map(event => event.session), ['chat-a']);
  assert.deepEqual(ui.removed, []);
});

test('failed queue deletion reports that delivery already succeeded', async () => {
  const ui = page(async op => { if (op === 'dequeue') throw new Error('delete failed'); return op === 'queue' ? [queued] : {}; });
  await ui.act(queued);
  assert.deepEqual(ui.recovered.map(args => args[0]), [queued.id]);
  assert.match(ui.errors.at(-1), /消息已发送.*排队副本移除失败/);
  assert.deepEqual(ui.removed, []);
});

test('an older queue snapshot cannot resurrect a successfully sent and removed item', async () => {
  let finishSnapshot;
  const ui = page(op => op === 'queue' ? finishSnapshot ? [queued] : new Promise(resolve => { finishSnapshot = resolve; }) : {});
  const pending = ui.context.loadQueue();
  await ui.act(queued);
  finishSnapshot([queued]);
  await pending;
  assert.deepEqual(ui.snapshots, []);
});

test('send-now checks that the server has not already consumed the queued item', async () => {
  const ui = page(async () => []);
  await ui.act(queued);
  assert.deepEqual(ui.sent.map(event => event.op), ['queue']);
  assert.deepEqual(ui.removed, [queued.id]);
  assert.equal(ui.context.optimistic, null);
});

test('queue synchronization failures are visible instead of looking like an empty queue', async () => {
  const ui = page(async () => { throw new Error('offline'); });
  await ui.context.loadQueue();
  assert.match(ui.errors.at(-1), /排队.*offline/);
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
