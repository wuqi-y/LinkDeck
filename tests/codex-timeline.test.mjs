import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { reactDom } from './helpers/react-dom.mjs';
import { CodexTranscript } from '../frontend/codex/CodexTimeline.tsx';
import {
  buildTurns, explorationLines, formatElapsed, groupIcon, groupSummary, liveHeader, reasoningHeading, skillName,
  splitMentionedFiles, thoughtLabel, workedForLabel,
} from '../frontend/codex/timeline-model.ts';

const user = (turnId, id, text = '请修复') => ({ id: `${turnId}:${id}`, turnId, role: '你', kind: 'user', text });
const read = (turnId, id, path, extra = {}) => ({ id: `${turnId}:${id}`, turnId, role: '命令', kind: 'command', text: `cat ${path}`, command: `cat ${path}`, status: 'completed', exitCode: 0, actions: [{ type: 'read', command: `cat ${path}`, path, name: path.split('/').at(-1) }], ...extra });
const list = (turnId, id, path) => ({ id: `${turnId}:${id}`, turnId, role: '命令', kind: 'command', text: `ls ${path}`, command: `ls ${path}`, status: 'completed', exitCode: 0, actions: [{ type: 'listFiles', command: `ls ${path}`, path }] });
const exec = (turnId, id, command, extra = {}) => ({ id: `${turnId}:${id}`, turnId, role: '命令', kind: 'command', text: `${command}\n${extra.status || 'completed'}\nok`, command, status: 'completed', exitCode: 0, ...extra });
const think = (turnId, id, text, extra = {}) => ({ id: `${turnId}:${id}`, turnId, role: '思考', kind: 'reasoning', text, status: 'completed', ...extra });
const say = (turnId, id, text, extra = {}) => ({ id: `${turnId}:${id}`, turnId, role: 'Codex', kind: 'assistant', text, ...extra });
const edit = (turnId, id, paths) => ({ id: `${turnId}:${id}`, turnId, role: '文件修改', kind: 'fileChange', text: '', status: 'completed', changes: paths.map(path => ({ path, kind: 'update', diff: '+x', additions: 1, deletions: 0 })) });

test('tool rows group across thoughts; messages break groups; a single row stays plain', () => {
  const [turn] = buildTurns([
    user('t1', 'u'), read('t1', 'a', '/p/a.ts'), think('t1', 'r', '**Planning**'), read('t1', 'b', '/p/b.ts'), exec('t1', 'c', 'npm test'),
    say('t1', 'm', '我先看看', { phase: 'commentary' }), exec('t1', 'd', 'git status'), say('t1', 'f', 'done'),
  ], null);
  assert.deepEqual(turn.work.map(e => e.type), ['group', 'row', 'row']);
  // The thought between two reads stays inside their group but adds no summary part.
  assert.deepEqual(turn.work[0].rows.map(r => r.id), ['t1:a', 't1:r', 't1:b', 't1:c']);
  assert.equal(turn.final.text, 'done');
  assert.equal(turn.folded, true);
  // The zh-CN unit list pattern joins parts without a separator.
  assert.equal(groupSummary(turn.work[0].rows), '已读取文件运行了命令');
  assert.equal(groupSummary([edit('t', 'e', ['/a', '/b']), read('t', 'r', '/c'), exec('t', 'x', 'ls')]), '编辑了文件读取文件运行了命令');
  assert.equal(groupSummary([exec('t', 'x', 'ls'), edit('t', 'e', ['/a'])]), '编辑了一个文件运行了命令');
  const skill = read('t', 's', '/Users/me/.codex/skills/review/SKILL.md');
  assert.equal(skillName(skill.actions[0].path), 'review');
  assert.equal(skillName('/p/docs/SKILL.md'), null);
  assert.equal(groupSummary([skill, read('t', 'r', '/c'), exec('t', 'x', 'ls')]), '加载了一个工具读取文件运行了命令');
  assert.equal(explorationLines(skill)[0].text, '已读取review技能');
  // The settled header shows the icon of the row behind its first part.
  assert.equal(groupIcon([skill, exec('t', 'x', 'ls')]), 'wrench');
  assert.equal(groupIcon([list('t', 'l', '/p'), exec('t', 'x', 'ls')]), 'folder');
  assert.equal(groupIcon([exec('t', 'x', 'ls'), read('t', 'r', '/c')]), 'book');
  assert.equal(groupIcon([exec('t', 'x', 'ls'), exec('t', 'y', 'pwd')]), 'console');
});

test('nothing folds while running until the final answer starts, and stopped turns never fold', () => {
  const rows = [user('t1', 'u'), exec('t1', 'a', 'npm test', { status: 'inProgress' })];
  let [turn] = buildTurns(rows, 't1');
  assert.equal(turn.running, true);
  assert.equal(turn.folded, false);
  assert.deepEqual(liveHeader([rows[1]], null), { key: `active:${rows[1].id}:正在运行 npm test`, label: '正在运行 npm test', icon: 'console', between: false });
  assert.equal(liveHeader([{ ...rows[1], status: 'completed' }], null).between, true);
  assert.equal(liveHeader([rows[1]], 'Checking tests').label, 'Checking tests');
  [turn] = buildTurns([...rows, say('t1', 'c', '我先看看', { phase: 'commentary' })], 't1');
  assert.equal(turn.final, null);
  [turn] = buildTurns([...rows, say('t1', 'f', '完成', { phase: 'final_answer', status: 'inProgress' })], 't1');
  assert.equal(turn.folded, true);
  assert.match(workedForLabel({ ...turn, startedAt: 0 }, 65_000), /^处理中，已用时 1分钟 5秒$/);
  [turn] = buildTurns([user('t2', 'u'), exec('t2', 'a', 'ls'), say('t2', 'f', '部分结果')], null, { id: 't2', status: 'interrupted', startedAt: 0, completedAt: 3000 });
  assert.equal(turn.stopped, true);
  assert.equal(turn.folded, false);
  assert.equal(workedForLabel(turn, 0), '你已停止，已用时 3秒');
});

test('history rows without turn ids split on user messages; finished thoughts fold behind 已完成思考', () => {
  const turns = buildTurns([
    { id: '1', role: '你', text: 'a', completedAt: 1000 }, { id: '2', role: '命令', text: 'ls\nfile' },
    { id: '3', role: 'Codex', text: 'answer', completedAt: 63_000 }, { id: '4', role: '你', text: 'b' },
    { id: '5', role: '思考', kind: 'reasoning', text: '**Summary**', status: 'completed' },
  ], null);
  assert.equal(turns.length, 2);
  assert.equal(workedForLabel(turns[0], 0), '用时 1分钟 2秒');
  assert.equal(turns[1].work.length, 1);
  assert.equal(thoughtLabel(turns[1].work[0].row), '已完成思考');
});

test('thoughts before or after a tool run stand alone; the streaming one is the live status', () => {
  const [turn] = buildTurns([
    user('t1', 'u'), think('t1', 'r1', 'first', { startedAt: 0, completedAt: 4_400 }), exec('t1', 'a', 'ls'), exec('t1', 'b', 'pwd'),
    think('t1', 'r2', 'after'), think('t1', 'empty', '  '), think('t1', 'live', '**Checking output**', { status: 'inProgress' }),
  ], 't1');
  assert.deepEqual(turn.work.map(e => e.id), ['t1:r1', 'group:t1:a', 't1:r2']);
  assert.equal(thoughtLabel(turn.work[0].row), '已思考 4秒');
  assert.equal(turn.thinking, 'Checking output');
});

test('labels: elapsed time, thinking heading and attached-file prefix', () => {
  assert.equal(formatElapsed(4_400), '4秒');
  assert.equal(formatElapsed(3_720_000), '1小时 2分钟');
  assert.equal(reasoningHeading('**Inspecting files**\n\nbody\n\n**Running tests**\nmore'), 'Running tests');
  assert.deepEqual(splitMentionedFiles('# Files mentioned by the user:\n\n## a.txt: /tmp/a.txt\n\n## My request:\n看看'), { files: [{ name: 'a.txt', path: '/tmp/a.txt' }], text: '看看' });
  assert.equal(splitMentionedFiles('普通消息').text, '普通消息');
});

test('transcript folds finished work behind 用时 and renders shell footers without red badges', async t => {
  const dom = await reactDom(t);
  const rows = [
    user('t1', 'u'), read('t1', 'a', '/p/a.ts'), exec('t1', 'b', 'npm test', { exitCode: 1, status: 'failed', startedAt: 1000 }),
    say('t1', 'f', '**完成**', { completedAt: 11_000 }),
  ];
  await dom.render(createElement(CodexTranscript, { rows }));
  const triggers = () => [...dom.document.querySelectorAll('.cx-disc-trigger')];
  assert.equal(triggers().length, 1);
  assert.equal(triggers()[0].textContent, '用时 10秒');
  assert.match(dom.document.querySelector('.cx-msg-assistant.final').innerHTML, /<strong>完成<\/strong>/);
  assert.equal(dom.document.querySelector('.cx-exit-badge'), null);
  await dom.act(async () => triggers()[0].click());
  const group = triggers().find(b => b.textContent.includes('已读取文件运行了命令'));
  assert.ok(group);
  await dom.act(async () => group.click());
  const run = triggers().find(b => b.textContent.includes('已运行'));
  await dom.act(async () => run.click());
  assert.equal(dom.document.querySelector('.cx-exec-foot').textContent, '退出码 1');
  assert.match(dom.document.querySelector('.cx-exec-body').textContent, /^\$ npm test\nok$/);
});

test('the live status rides on the latest activity group, else sits below the work', async t => {
  const dom = await reactDom(t);
  const status = () => dom.document.querySelector('.cx-live-status');
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u')], activeTurnId: 't1' }));
  assert.match(status().textContent, /正在思考/);
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u'), think('t1', 'r', '**Reading the layout**\nsteps', { status: 'inProgress' })], activeTurnId: 't1' }));
  assert.equal(status().textContent, 'Reading the layout');
  assert.doesNotMatch(dom.document.body.textContent, /steps/);
  // A running command owns the header, even as a single row.
  const running = exec('t1', 'c', 'npm test', { status: 'inProgress' });
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u'), read('t1', 'a', '/p/a.ts'), running], activeTurnId: 't1' }));
  assert.equal(status(), null);
  const header = dom.document.querySelector('.cx-tool-group .cx-disc-trigger [role=status]');
  assert.equal(header.textContent, '正在运行 npm test');
  // Between tools the last active label stays up instead of flashing "处理中".
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u'), read('t1', 'a', '/p/a.ts'), { ...running, status: 'completed' }], activeTurnId: 't1' }));
  assert.equal(dom.document.querySelector('.cx-tool-group .cx-disc-trigger [role=status]').textContent, '正在运行 npm test');
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u'), read('t1', 'a', '/p/a.ts'), { ...running, status: 'completed' }] }));
  assert.equal(dom.document.querySelector('.cx-tool-group .cx-disc-trigger').textContent, '已读取文件运行了命令');
  await dom.render(createElement(CodexTranscript, { rows: [], activeTurnId: 't9' }));
  assert.match(status().textContent, /正在思考/);
});

test('local markdown links render as file citations that open the viewer instead of navigating', async t => {
  const dom = await reactDom(t);
  const opened = [];
  const text = '改动在 [Routes.tsx:22](/p/src/Routes.tsx#L22) · [channel.ts](/p/server/channel.ts) · [notes](docs/My%20Notes.md#L1)，'
    + '参考 [文档](https://example.com/x) 和 README.md';
  await dom.render(createElement(CodexTranscript, { rows: [user('t1', 'u'), say('t1', 'f', text)], onOpenFile: (...args) => opened.push(args) }));
  const cites = [...dom.document.querySelectorAll('.cx-cite')];
  assert.deepEqual(cites.map(c => c.textContent), ['Routes.tsx (line 22)', 'channel.ts', 'My Notes.md']);
  assert.deepEqual(cites.map(c => c.querySelector('.cx-cite-icon').getAttribute('data-kind')), ['react', 'typescript', 'document']);
  assert.equal(dom.document.querySelectorAll('.cx-markdown a').length, 1);
  assert.equal(dom.document.querySelector('.cx-markdown a').getAttribute('target'), '_blank');
  await dom.act(async () => cites[0].click());
  await dom.act(async () => cites[2].click());
  assert.deepEqual(opened, [['/p/src/Routes.tsx#L22'], ['docs/My Notes.md#L1']]);
});
