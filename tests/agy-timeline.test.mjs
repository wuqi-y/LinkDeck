import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The web server aliases the bundled Markdown renderer; resolve that alias for Node.
const source = (await readFile(new URL('../web/agy-timeline.mjs', import.meta.url), 'utf8'))
  .replaceAll("'./markdown-it.mjs'", JSON.stringify(import.meta.resolve('markdown-it/browser')))
  .replaceAll(/'\.\/(agy-[^']+\.mjs)'/g, (_, name) => JSON.stringify(new URL('../web/' + name, import.meta.url).href));
const { groupTurns } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('working commentary remains visible between tool groups, instead of hiding inside execution details', () => {
  const [turn] = groupTurns([
    { offset: 0, index: 0, role: '你', text: '分析项目' },
    { offset: 50, index: 1, role: 'agy', text: '先查看代码。', calls: [{ name: 'read_file', title: 'app.js', path: '/app.js' }] },
    { offset: 100, index: 2, role: 'result', state: 'DONE', output: '内容' },
    { offset: 150, index: 3, role: 'agy', text: '接下来运行检查。', calls: [{ name: 'run_command', title: '检查', command: 'npm test' }] },
  ]);
  assert.deepEqual(turn.events.filter(event => event.kind === 'answer').map(event => event.text), ['先查看代码。', '接下来运行检查。']);
  assert.deepEqual(turn.events.map(event => event.kind), ['answer', 'work', 'answer', 'work']);
  assert.equal(turn.steps[0].state, 'DONE');
});

test('plans show the latest successful checklist once at its original position and focus stays separate from tool history', () => {
  const plan = [{ title: '读取', status: 'done' }, { title: '分析', status: 'in_progress' }];
  const [turn] = groupTurns([
    { offset: 0, index: 0, role: '你', text: '分析' },
    { offset: 50, index: 1, role: 'agy', text: '开始', calls: [{ name: 'update_steps', title: 'update_steps', plan: [{ title: '读取', status: 'in_progress' }] }] },
    { offset: 100, index: 2, role: 'result', state: 'DONE' },
    { offset: 150, index: 3, role: 'agy', text: '已经读取', calls: [{ name: 'update_steps', title: 'update_steps', plan }, { name: 'update_focus', title: 'update_focus', focus: '深入分析' }] },
    { offset: 200, index: 4, role: 'result', state: 'DONE' },
    { offset: 250, index: 5, role: 'result', state: 'DONE' },
  ]);
  assert.deepEqual(turn.plan, plan);
  assert.equal(turn.focus, '深入分析');
  assert.deepEqual(turn.events.map(event => event.kind), ['answer', 'plan', 'answer']);
  assert.equal(turn.events[1].items, turn.plan);
  assert.equal(turn.steps.length, 3);
});

test('live tool rows reconcile by explicit step index and remain visible when a page starts at a result', () => {
  const call = { index: 41, name: 'run_command', title: '运行检查', command: 'npm test' };
  const result = { offset: 'live-41', index: 41, role: 'result', call, state: 'RUNNING', output: 'first line' };
  const [paired] = groupTurns([
    { offset: 0, index: 38, role: '你', text: '检查' },
    { offset: 50, index: 39, role: 'agy', text: '', calls: [call] }, result,
  ]);
  assert.equal(paired.steps.length, 1);
  assert.equal(paired.steps[0].output, 'first line');
  const [orphan] = groupTurns([result]);
  assert.equal(orphan.steps.length, 1);
  assert.equal(orphan.events[0].entries[0].command, 'npm test');
  assert.equal(orphan.steps[0].state, 'RUNNING');
});

const { renderTimeline } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const { timelineDom } = await import('./helpers/timeline-dom.mjs');

test('file and review entries request local content only when clicked', t => {
  const { timeline, progress } = timelineDom(t);
  const requests = [];
  const rows = [
    { offset: 0, index: 0, role: '你', text: '检查' },
    { offset: 30, index: 1, role: 'result', state: 'DONE', file: '/workspace/app.js', added: 2, removed: 1,
      call: { index: 1, name: 'edit_file', title: '编辑文件', path: '/workspace/app.js' } },
  ];
  const options = { onOpenFile: request => requests.push(request) };
  renderTimeline(timeline, progress, rows, 'CASCADE_RUN_STATUS_IDLE', () => {}, options);
  renderTimeline(timeline, progress, rows, 'CASCADE_RUN_STATUS_IDLE', () => {}, options);
  assert.deepEqual(requests, []);
  timeline.querySelector('.changed-file').click();
  assert.deepEqual(requests, [{ path: '/workspace/app.js', view: 'diff' }]);
  progress.querySelector('.overview-item').click();
  timeline.querySelector('.step-detail').querySelector('.file-ref').click();
  assert.deepEqual(requests.slice(1), [
    { path: '/workspace/app.js', view: 'diff' }, { path: '/workspace/app.js', view: 'file' },
  ]);
});

test('markdown local links and inline paths open files while web links and code blocks stay intact', t => {
  const { timeline, progress } = timelineDom(t);
  const text = '[绝对路径](/workspace/app.ts:12) [相对路径](src/app.ts#L3-L5) [文件 URI](file:///workspace/a%20b.ts#L7) '
    + '`src/app.ts` `/workspace/app.ts:8` [短文件名](app.ts:9) `app.ts:10` [网站](https://example.com)\n\n/workspace/plain.ts\n\n```sh\ncat /workspace/app.ts\n```';
  renderTimeline(timeline, progress, [{ offset: 0, role: 'agy', text }], '', () => {});
  const html = timeline.querySelector('.markdown').innerHTML;
  assert.match(html, /class="file-ref"[^>]*data-path="\/workspace\/app.ts:12"/);
  assert.match(html, /data-path="src\/app.ts#L3-L5"/);
  assert.match(html, /data-path="file:\/\/\/workspace\/a%20b.ts#L7"/);
  assert.match(html, /data-path="src\/app.ts"/);
  assert.match(html, /data-path="app.ts:9"/);
  assert.match(html, /data-path="app.ts:10"/);
  assert.match(html, /data-path="\/workspace\/plain.ts"/);
  assert.match(html, /<a [^>]*href="https:\/\/example.com"/);
  assert.equal((html.match(/data-path="\/workspace\/app.ts"/g) || []).length, 0);
});

test('running turns display their real focus and checklist alongside the visible reply', t => {
  const { timeline, progress } = timelineDom(t);
  renderTimeline(timeline, progress, [
    { offset: 0, index: 0, role: '你', text: '分析' },
    { offset: 30, index: 1, role: 'result', state: 'DONE', call: { index: 1, name: 'update_steps', title: '任务' }, plan: [{ title: '分析', status: 'in_progress' }] },
    { offset: 60, index: 2, role: 'result', state: 'DONE', call: { index: 2, name: 'update_focus', title: '状态' }, focus: '检查模型差异' },
    { offset: 90, index: 3, role: 'agy', text: '已找到真实样本。', state: 'GENERATING' },
  ], 'CASCADE_RUN_STATUS_RUNNING', () => {});
  assert.equal(timeline.querySelector('.plan-item').textContent, '分析');
  assert.equal(timeline.querySelector('.working-status').textContent, '检查模型差异');
  assert.equal(progress.querySelector('.plan-item').textContent, '分析');
  assert.match(timeline.querySelector('.markdown').innerHTML, /已找到真实样本/);
  assert.equal(timeline.querySelector('.reply-actions'), null);
});

test('live snapshots replace only their step window and never duplicate persisted messages', async () => {
  const { mergeLiveRows } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  assert.equal(typeof mergeLiveRows, 'function');
  const persisted = [
    { offset: 0, index: 0, role: '你', text: '任务' },
    { offset: 50, index: 1, role: 'agy', text: '旧内容' },
    { offset: 100, index: 2, role: 'agy', text: '内部旧行' },
    { offset: 150, index: 4, role: 'agy', text: '快照之后才落盘' },
  ];
  const live = { start: 1, end: 4, rows: [
    { offset: 'live-1', index: 1, role: 'agy', text: '新内容' },
    { offset: 'live-3', index: 3, role: 'agy', text: '生成中的正文' },
  ] };
  const merged = mergeLiveRows(persisted, live);
  assert.deepEqual(merged.map(row => row.index), [0, 1, 3, 4]);
  assert.deepEqual(merged.map(row => row.text), ['任务', '新内容', '生成中的正文', '快照之后才落盘']);
  assert.equal(merged[1].offset, 50);
  const hidden = mergeLiveRows([{ offset: 50, index: 1, role: 'result', output: '旧版内部内容', exitCode: 0 }], {
    start: 1, end: 2, rows: [{ offset: 'live-1', index: 1, role: 'result', hidden: true, state: 'RUNNING' }],
  });
  assert.equal(hidden[0].output, undefined);
  assert.equal(hidden[0].exitCode, undefined);
  assert.equal(hidden[0].offset, 50);
});

test('stream updates keep previous paragraphs and open tool details mounted, including equal-length corrections', t => {
  const { timeline, progress } = timelineDom(t);
  const prefix = 'a'.repeat(30), suffix = 'b'.repeat(30);
  const rows = [
    { offset: 0, index: 0, role: '你', text: '检查' },
    { offset: 50, index: 1, role: 'agy', text: '先看文件。', calls: [{ name: 'read_file', title: 'file', path: '/file' }] },
    { offset: 100, index: 2, role: 'result', state: 'DONE', output: 'first' },
    { offset: 'live-3', index: 3, role: 'agy', text: prefix + 'OLD' + suffix, state: 'GENERATING' },
  ];
  renderTimeline(timeline, progress, rows, 'CASCADE_RUN_STATUS_RUNNING', () => {});
  const article = timeline.firstChild;
  const paragraph = timeline.querySelector('.markdown');
  const tools = timeline.querySelector('.execution'); tools.open = true;
  rows[3] = { ...rows[3], text: prefix + 'NEW' + suffix };
  renderTimeline(timeline, progress, rows, 'CASCADE_RUN_STATUS_RUNNING', () => {});
  assert.equal(timeline.firstChild, article);
  assert.equal(timeline.querySelector('.markdown'), paragraph);
  assert.equal(timeline.querySelector('.execution'), tools);
  assert.equal(tools.open, true);
  assert.match(timeline.querySelectorAll('.markdown').at(-1).innerHTML, /NEW/);
  const detail = timeline.querySelector('.tool-step'); detail.open = true;
  const output = detail.querySelectorAll('pre').at(-1);
  output.scrollTop = 120; output.scrollLeft = 30;
  rows[2] = { ...rows[2], output: 'second output' };
  renderTimeline(timeline, progress, rows, 'CASCADE_RUN_STATUS_RUNNING', () => {});
  assert.equal(timeline.querySelector('.tool-step'), detail);
  assert.equal(detail.open, true);
  assert.match(detail.textContent, /second output/);
  assert.equal(detail.querySelectorAll('pre').at(-1), output);
  assert.equal(output.scrollTop, 120);
  assert.equal(output.scrollLeft, 30);
});

test('a checklist keeps every visible tool accessible in the overview', t => {
  const { timeline, progress } = timelineDom(t);
  renderTimeline(timeline, progress, [
    { offset: 0, index: 0, role: '你', text: '分析' },
    { offset: 30, index: 1, role: 'result', state: 'DONE', call: { index: 1, name: 'update_steps', title: '任务' }, plan: [{ title: '分析', status: 'in_progress' }] },
    { offset: 60, index: 2, role: 'result', state: 'DONE', call: { index: 2, name: 'read_file', title: '源文件', path: '/app.js' } },
    { offset: 90, index: 3, role: 'result', state: 'DONE', hidden: true, call: { index: 3, name: 'internal', title: '内部操作' } },
  ], 'CASCADE_RUN_STATUS_RUNNING', () => {});
  const details = progress.querySelector('.overview-progress');
  assert.match(details.textContent, /源文件/);
  assert.doesNotMatch(details.textContent, /内部操作/);
});

test('an idle run with a canceled final step is not reported as completed', t => {
  const { timeline, progress } = timelineDom(t);
  renderTimeline(timeline, progress, [
    { offset: 0, index: 0, role: '你', text: '检查' },
    { offset: 20, index: 1, role: 'agy', text: '开始检查', state: 'DONE' },
    { offset: 30, index: 2, role: 'result', state: 'CANCELED', call: { index: 2, name: 'run_command', title: '测试', command: 'npm test' } },
  ], 'CASCADE_RUN_STATUS_IDLE', () => {});
  assert.equal(progress.querySelector('.run-state').querySelector('b').textContent, '已取消');
});
