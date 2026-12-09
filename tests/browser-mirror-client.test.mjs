import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ChromeMirror } from '../client/browser/mirror.ts';
import { MIRROR_RUNTIME } from '../client/browser/mirror-runtime.ts';

function runtime() {
  let emit, stopped = false;
  const nodes = new Map();
  const record = Object.assign(options => { emit = options.emit; emit({ type: 2, data: { node: { id: 1, textContent: 'source' } } }); return () => { stopped = true; }; }, { mirror: { getNode: id => nodes.get(id), getId: node => [...nodes].find(([, value]) => node === value)?.[0] ?? -1 } });
  const document = { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, documentElement: { clientWidth: 800, clientHeight: 600 } };
  const context = vm.createContext({ window: { innerWidth: 800, innerHeight: 600 }, document, location: { href: 'https://source.test/app' }, TextEncoder, Uint8Array, btoa, setTimeout, clearTimeout, performance });
  const value = vm.runInContext('(' + MIRROR_RUNTIME + ')', context)(record);
  return { value, nodes, document, emit: event => emit(event), stopped: () => stopped };
}

test('hidden pixel surfaces are skipped while visible canvas rectangles remain available', () => {
  const r = runtime();
  const canvas = (left, width) => ({ tagName: 'CANVAS', nodeType: 1, isConnected: true, ownerDocument: { defaultView: null }, getBoundingClientRect: () => ({ left, top: 5, width, height: width }) });
  const hidden = canvas(0, 0), visible = canvas(10, 20); r.nodes.set(2, hidden); r.nodes.set(3, visible);
  r.document.querySelectorAll = () => [hidden, visible];
  const result = r.value.execute('surfaces');
  assert.equal(result.surfaces.length, 1); assert.equal(result.surfaces[0].id, 3);
  r.value.execute('close');
});

test('partially offscreen surfaces report the same visible clip used for image capture', () => {
  const r = runtime(), canvas = { tagName: 'CANVAS', nodeType: 1, isConnected: true, ownerDocument: { defaultView: null },
    getBoundingClientRect: () => ({ left: -10, top: 580, width: 100, height: 40 }) };
  r.nodes.set(2, canvas); r.document.querySelectorAll = () => [canvas];
  const surface = r.value.execute('surfaces').surfaces[0];
  assert.deepEqual({ x: surface.x, y: surface.y, width: surface.width, height: surface.height }, { x: 0, y: 580, width: 90, height: 20 });
  r.value.execute('close');
});

test('unacknowledged events fail explicitly at the memory bound without discarding earlier deltas', () => {
  const r = runtime();
  r.emit({ type: 3, data: { text: 'x'.repeat(32 * 1024 * 1024) } });
  assert.throws(() => r.value.execute('poll', { after: 0 }), /32 MiB/);
  assert.equal(r.stopped(), true);
  r.value.execute('close');
});

test('mirror chunks are UTF-8 bounded, replayed until acknowledged and never skip events', () => {
  const r = runtime(), first = r.value.execute('poll', { after: 0 });
  assert.equal(first.chunk.sequence, 1);
  assert.deepEqual(r.value.execute('poll', { after: 0 }).chunk, first.chunk);
  r.emit({ type: 3, data: { text: '中🙂'.repeat(15000) } });
  const chunks = [];
  let after = 1;
  for (;;) {
    const next = r.value.execute('poll', { after });
    if (next.pending) break;
    assert.equal(next.chunk.sequence, ++after);
    assert.ok(Buffer.from(next.chunk.data, 'base64').length <= 24 * 1024);
    chunks.push(next.chunk);
  }
  assert.ok(chunks.length > 1);
  assert.equal(chunks[0].part, 0);
  assert.equal(chunks.at(-1).part + 1, chunks[0].total);
  assert.equal(JSON.parse(Buffer.concat(chunks.map(c => Buffer.from(c.data, 'base64')))).data.text, '中🙂'.repeat(15000));
  assert.throws(() => r.value.execute('poll', { after: after + 1 }), /确认/);
  r.value.execute('close'); assert.equal(r.stopped(), true);
});

test('batch polling drains a burst in order, bounds bytes and repeats unacknowledged chunks', () => {
  const r = runtime();
  for (let i = 0; i < 60; i++) r.emit({ type: 3, data: { source: 3, y: i } });
  const poll = after => r.value.execute('poll', { after, batch: true });
  const first = poll(0).chunks;
  assert.equal(first.length, 32);
  assert.deepEqual(poll(0).chunks, first);
  const second = poll(32).chunks;
  assert.deepEqual(Array.from([...first, ...second], row => row.sequence), Array.from({length:61}, (_, i) => i + 1));
  assert.equal(poll(61).pending, true);
  r.emit({ type: 3, data: { text: 'x'.repeat(100000) } });
  assert.equal(poll(61).chunks.length, 2);
  r.value.execute('close');
});

function fixture() {
  const calls = [], runtimes = new Map();
  let mirror, document = 1, currentEpoch = 'epoch1', url = 'https://source.test/app', intercept;
  const rpc = { async call(method, params = {}, sessionId) {
    calls.push({ method, params, sessionId });
    const handled = intercept?.(method, params); if (handled) return handled;
    if (method === 'Target.attachToTarget') return { sessionId: 'session1' };
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame1', url } } };
    if (method === 'Page.getResourceTree') return { frameTree: { resources: [] } };
    if (method === 'Runtime.enable') mirror.event({ method: 'Runtime.executionContextCreated', sessionId: 'session1', params: { context: { id: document, uniqueId: 'context' + document, auxData: { isDefault: true, frameId: 'frame1' } } } });
    if (method === 'Runtime.evaluate') { const id = 'runtime' + document; runtimes.set(id, runtime()); return { result: { objectId: id } }; }
    if (method === 'Runtime.callFunctionOn') {
      const run = runtimes.get(params.objectId); assert.ok(run, 'runtime object must belong to current source document');
      const args = params.arguments.map(a => a.value);
      return { result: { value: run.value.execute(args[0], args[1]) } };
    }
    if (method === 'DOM.getDocument') return { root: { nodeId: 1, children: [] } };
    return {};
  } };
  mirror = new ChromeMirror(() => ({ rpc, epoch: currentEpoch, tabs: [{ id: 'tab1', url }] }));
  return { mirror, calls, runtimes, setIntercept(value) { intercept = value; }, epoch(value) { currentEpoch = value; }, async open() { return mirror.execute({ op: 'open', siteId: 'site1', tabId: 'tab1', epoch: 'epoch1' }); },
    navigate(next = 'https://other.test/next') {
      document++; url = next;
      mirror.event({ method: 'Runtime.executionContextsCleared', sessionId: 'session1', params: {} });
      mirror.event({ method: 'Page.frameNavigated', sessionId: 'session1', params: { frame: { id: 'frame1', url } } });
      mirror.event({ method: 'Runtime.executionContextCreated', sessionId: 'session1', params: { context: { id: document, uniqueId: 'context' + document, auxData: { isDefault: true, frameId: 'frame1' } } } });
    } };
}

test('native file chooser is relayed through the source mirror and invalidated on navigation', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  assert.ok(f.calls.some(c => c.method === 'Page.setInterceptFileChooserDialog' && c.params.enabled));
  f.setIntercept(method => method === 'DOM.describeNode' ? Promise.resolve({ node: { nodeName: 'INPUT', attributes: ['type', 'file', 'accept', '.txt'] } }) : undefined);
  f.mirror.event({ method: 'Page.fileChooserOpened', sessionId: 'session1', params: { backendNodeId: 25, frameId: 'frame1', mode: 'selectSingle' } });
  await new Promise(resolve => setImmediate(resolve));
  const poll = await f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 0 });
  assert.equal(poll.fileChooser.accept, '.txt');
  const scope = { siteId: 'site1', documentId: opened.documentId, chooserId: poll.fileChooser.chooserId };
  const begun = await f.mirror.execute({ ...scope, op: 'file-begin', files: [{ name: 'test.txt', size: 0, type: 'text/plain' }] });
  await f.mirror.execute({ ...scope, op: 'file-commit', uploadId: begun.uploadId });
  assert.equal(f.calls.filter(c => c.method === 'DOM.setFileInputFiles').length, 1);
  f.navigate();
  await assert.rejects(f.mirror.execute({ ...scope, op: 'file-commit', uploadId: begun.uploadId }), /失效|改变/);
});

test('source mirror opens without copying storage or executing the page in a second world', async t => {
  const f = fixture(); t.after(() => f.mirror.clear());
  const opened = await f.open();
  assert.equal(opened.mode, 'mirror'); assert.equal(opened.origin, 'https://source.test');
  assert.equal(opened.path, '/app'); assert.ok(opened.documentId);
  assert.equal(f.calls.some(c => /createIsolatedWorld|Screencast|setDeviceMetrics|IndexedDB|DOMStorage/.test(c.method)), false);
  const first = await f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 0 });
  assert.equal(first.chunk.sequence, 1); assert.equal(first.width, 800);
  assert.deepEqual((await f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 0 })).chunk, first.chunk);
});

test('source input is serialized and a completed or pending duplicate cannot execute twice', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  let finish;
  f.setIntercept(method => method === 'Input.insertText' ? new Promise(resolve => { finish = resolve; }) : undefined);
  const input = { op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1, action: { op: 'text', text: '一次' } };
  const first = f.mirror.execute(input);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(f.mirror.execute(input), /重复|序号/);
  finish({}); await first;
  await assert.rejects(f.mirror.execute(input), /重复|序号/);
  assert.equal(f.calls.filter(c => c.method === 'Input.insertText').length, 1);
  await assert.rejects(f.mirror.execute({ ...input, sequence: 3 }), /序号/);
});

test('navigation retains site, replaces document, rejects old inputs and does not reset input sequence', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  await f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1, action: { op: 'text', text: 'before' } });
  f.navigate();
  const stale = await f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 2, action: { op: 'text', text: 'stale' } });
  assert.equal(stale.status, 'stale-document'); assert.equal(stale.sequence, 2);
  let next;
  for (let n = 0; n < 10; n++) {
    next = await f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 999 });
    if (next.chunk) break;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.notEqual(next.documentId, opened.documentId); assert.equal(next.chunk.sequence, 1); assert.equal(next.url, 'https://other.test/next');
  await f.mirror.execute({ op: 'input', siteId: 'site1', documentId: next.documentId, sequence: 3, action: { op: 'text', text: 'after' } });
  assert.deepEqual(f.calls.filter(c => c.method === 'Input.insertText').map(c => c.params.text), ['before', 'after']);
});

test('navigation while an input waits in the queue acknowledges it as unexecuted without a sequence gap', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open(); let finish;
  f.setIntercept(method => method === 'Input.insertText' ? new Promise(resolve => { finish = resolve; }) : undefined);
  const first = f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1, action: { op: 'text', text: 'before' } });
  const second = f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 2, action: { op: 'text', text: 'stale' } });
  await new Promise(resolve => setImmediate(resolve)); f.navigate(); finish({});
  await first; const skipped = await second;
  assert.equal(skipped.status, 'stale-document'); assert.equal(skipped.sequence, 2);
  assert.deepEqual(f.calls.filter(c => c.method === 'Input.insertText').map(c => c.params.text), ['before']);
});

test('surface operations return pending for a replaced document rather than a fatal capture error', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open(); f.navigate();
  for (const op of ['surfaces', 'surface']) {
    const result = await f.mirror.execute({ op, siteId: 'site1', documentId: opened.documentId, nodeId: 7 });
    assert.equal(result.pending, true); assert.notEqual(result.documentId, opened.documentId);
  }
  assert.equal(f.calls.some(c => c.method === 'Page.captureScreenshot'), false);
});

test('navigation while polling discards the old response and reports the new document as pending', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open(); let finish;
  f.setIntercept((method, params) => method === 'Runtime.callFunctionOn' && params.arguments?.[0]?.value === 'poll' ? new Promise(resolve => { finish = resolve; }) : undefined);
  const polling = f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 0 });
  await new Promise(resolve => setImmediate(resolve)); f.navigate();
  finish({ result: { value: { pending: true, width: 800, height: 600 } } });
  const result = await polling; assert.equal(result.pending, true); assert.notEqual(result.documentId, opened.documentId);
});

test('poll returns pending immediately while a navigating document has no execution context', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  f.mirror.event({ method: 'Runtime.executionContextsCleared', sessionId: 'session1', params: {} });
  const next = await f.mirror.execute({ op: 'poll', siteId: 'site1', documentId: opened.documentId, after: 0 });
  assert.equal(next.pending, true); assert.notEqual(next.documentId, opened.documentId);
  assert.equal(next.width, 800); assert.equal(next.height, 600);
});

test('source mouse resolves node position and never trusts viewer coordinates', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  f.runtimes.get('runtime1').nodes.set(7, { nodeType: 1, isConnected: true, ownerDocument: { defaultView: null }, getBoundingClientRect: () => ({ left: 20, top: 30, width: 100, height: 40 }) });
  await f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1, nodeId: 7, offsetX: 0.25, offsetY: 0.5,
    action: { op: 'mouse', kind: 'mouseMoved', x: 500, y: 500, button: 'none', buttons: 0, modifiers: 0, clickCount: 0, deltaX: 0, deltaY: 0 } });
  const event = f.calls.find(c => c.method === 'Input.dispatchMouseEvent'); assert.equal(event.params.x, 45); assert.equal(event.params.y, 50);
});

test('targets removed or scrolled out of view skip the input without interrupting later input', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  const { nodes } = f.runtimes.get('runtime1');
  const send = (sequence, action) => f.mirror.execute({op:'input', siteId:'site1', documentId:opened.documentId, nodeId:7, offsetX:0.5, offsetY:0.5, sequence, action});
  const wheel = {op:'mouse', kind:'mouseWheel', x:10, y:20, button:'none', buttons:0, clickCount:0, modifiers:0, deltaX:0, deltaY:40};
  for (const [i, top] of [undefined, -50, 600].entries()) {
    if (top !== undefined) nodes.set(7, {nodeType:1,isConnected:true,ownerDocument:{defaultView:null},getBoundingClientRect:()=>({left:0,top,width:20,height:20})});
    assert.deepEqual(await send(i+1, wheel), {status:'stale-target', sequence:i+1, documentId:opened.documentId});
  }
  assert.equal(f.calls.some(row => row.method === 'Input.dispatchMouseEvent'), false);
  await send(4, {op:'text',text:'ok'});
  assert.equal(f.calls.at(-1).method, 'Input.insertText');
});

test('a closed or revoked source cannot execute queued inputs', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  f.epoch('different');
  await assert.rejects(f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1, action: { op: 'text', text: 'no' } }), /失效|改变/);
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
});

test('cancelling an in-flight attachment detaches its late source session', async () => {
  const f = fixture(); let attached;
  f.setIntercept(method => method === 'Target.attachToTarget' ? new Promise(resolve => { attached = resolve; }) : undefined);
  const opening = f.open(), failed = assert.rejects(opening, /失效/);
  await new Promise(resolve => setImmediate(resolve)); await f.mirror.close('site1');
  attached({ sessionId: 'late-session' }); await failed;
  assert.ok(f.calls.some(c => c.method === 'Target.detachFromTarget' && c.params.sessionId === 'late-session'));
});

test('cancelling recorder setup stops a late runtime before detaching', async () => {
  const f = fixture(); let evaluated;
  f.setIntercept(method => method === 'Runtime.evaluate' ? new Promise(resolve => { evaluated = resolve; }) : undefined);
  const opening = f.open(), failed = assert.rejects(opening, /失效/);
  await new Promise(resolve => setImmediate(resolve));
  const late = runtime(); f.runtimes.set('late-runtime', late);
  const closing = f.mirror.close('site1');
  evaluated({ result: { objectId: 'late-runtime' } });
  await failed; await closing;
  assert.equal(late.stopped(), true);
});

test('revoke blocks queued writes and releases held keys before detaching', async () => {
  const f = fixture(); const opened = await f.open(); let finish;
  f.setIntercept((method, params) => method === 'Input.dispatchKeyEvent' && params.type === 'keyDown' ? new Promise(resolve => { finish = resolve; }) : undefined);
  const first = f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 1,
    action: { op: 'key', kind: 'keyDown', key: 'Control', code: 'ControlLeft', modifiers: 2, keyCode: 17 } });
  const second = f.mirror.execute({ op: 'input', siteId: 'site1', documentId: opened.documentId, sequence: 2, action: { op: 'text', text: 'do not send' } });
  const rejected = assert.rejects(second, /失效/);
  await new Promise(resolve => setImmediate(resolve)); const closing = f.mirror.close('site1'); finish({});
  await first; await rejected; await closing;
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
  const released = f.calls.findIndex(c => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyUp');
  assert.ok(released > 0); assert.ok(released < f.calls.findIndex(c => c.method === 'Target.detachFromTarget'));
});

test('surface capture is clipped to a supported visible node and cannot capture ordinary page containers', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const opened = await f.open();
  const nodes = f.runtimes.get('runtime1').nodes;
  nodes.set(7, { tagName: 'CANVAS', nodeType: 1, isConnected: true, ownerDocument: { defaultView: null }, getBoundingClientRect: () => ({ left: 20, top: 30, width: 100, height: 40 }) });
  nodes.set(8, { ...nodes.get(7), tagName: 'DIV' });
  f.setIntercept(method => method === 'Page.captureScreenshot' ? { data: '/9j/AAAA' } : undefined);
  const frame = await f.mirror.execute({ op: 'surface', siteId: 'site1', documentId: opened.documentId, nodeId: 7 });
  assert.equal(frame.width, 100); assert.equal(frame.height, 40);
  assert.deepEqual(f.calls.find(c => c.method === 'Page.captureScreenshot').params.clip, { x: 20, y: 30, width: 100, height: 40, scale: 1 });
  await assert.rejects(f.mirror.execute({ op: 'surface', siteId: 'site1', documentId: opened.documentId, nodeId: 8 }), /像素表面/);
  assert.equal(f.calls.filter(c => c.method === 'Page.captureScreenshot').length, 1);
});

test('surface removed, collapsed or scrolled away before capture does not stop the page', async t => {
  const f = fixture(); t.after(() => f.mirror.clear());
  const { documentId } = await f.open(), { nodes } = f.runtimes.get('runtime1');
  const capture = () => f.mirror.execute({ op: 'surface', siteId: 'site1', documentId, nodeId: 7 });
  const canvas = { tagName: 'CANVAS', nodeType: 1, isConnected: true, ownerDocument: { defaultView: null } };
  for (const rect of [null, { left: 100, top: 200, width: 0, height: 0 }, { left: 1500, top: 0, width: 40, height: 40 }]) {
    if (rect) nodes.set(7, { ...canvas, getBoundingClientRect: () => rect });
    assert.equal((await capture()).pending, true);
  }
  assert.equal(f.calls.filter(c => c.method === 'Page.captureScreenshot').length, 0);
});

test('a native JS prompt can be answered while a source input and poll are blocked', async t => {
  const f = fixture(); t.after(() => f.mirror.clear());
  const { documentId } = await f.open();
  const pending = {};
  f.setIntercept((method, params) => {
    if (method === 'Input.insertText') return new Promise(resolve => { pending.input = resolve; });
    if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'poll') return new Promise(resolve => { pending.poll = resolve; });
    if (method === 'Page.handleJavaScriptDialog') {
      pending.input({}); pending.poll({ result: { value: { pending: true, width: 800, height: 600 } } });
      f.mirror.event({ method: 'Page.javascriptDialogClosed', sessionId: 'session1', params: {} }); return {};
    }
  });
  const execute = (op, args={}) => f.mirror.execute({siteId:'site1', documentId, op, ...args});
  const click = execute('input', {sequence:1, action:{op:'text',text:'x'}});
  const poll = execute('poll', {after:0});
  await new Promise(resolve => setImmediate(resolve));
  f.mirror.event({method:'Page.javascriptDialogOpening', sessionId:'session1', params:{type:'prompt',message:'Test?', defaultPrompt:'value',url:'https://source.test/app'}});
  const result = await Promise.race([poll, new Promise(resolve=>setTimeout(()=>resolve({}),100))]);
  if (!result.dialog) { pending.input({}); pending.poll({result:{value:{pending:true,width:800,height:600}}}); }
  assert.equal(result.dialog?.message, 'Test?'); assert.equal((await click).status,'dialog-open');
  assert.equal((await execute('poll',{after:0})).dialog.id,result.dialog.id);
  await execute('dialog-answer',{dialogId:result.dialog.id,accept:true,promptText:'response'});
  await assert.rejects(execute('dialog-answer',{dialogId:result.dialog.id,accept:true}),/失效/);
  assert.deepEqual(f.calls.filter(c => c.method === 'Page.handleJavaScriptDialog').map(c => c.params), [{ accept:true, promptText:'response' }]);
});

test('the viewer receives native new-window and source download notices, scoped to the document', async t => {
  const f = fixture(); t.after(() => f.mirror.clear()); const {documentId} = await f.open();
  const poll = () => f.mirror.execute({op:'poll',siteId:'site1',documentId,after:0});
  const event = (method,params) => f.mirror.event({method,params,sessionId:'session1'});
  event('Page.windowOpen',{url:'https://source.test/other',userGesture:true});
  const first = (await poll()).notice;
  assert.match(first.message,/标签页/);
  event('Page.downloadWillBegin',{guid:'native-guid',suggestedFilename:'report.txt',url:'blob:https://source.test/native-id'});
  const second = (await poll()).notice;
  assert.notEqual(first.id,second.id);assert.match(second.message,/report\.txt/);
  f.navigate();
  assert.equal((await poll()).notice,undefined);
});
