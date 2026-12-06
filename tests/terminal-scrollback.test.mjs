import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { reactDom } from './helpers/react-dom.mjs';
import { ScreenLines, ScrollbackLines, SCROLLBACK_CHUNK } from '../frontend/terminal/Screen.tsx';

test('scrollback renders aligned blocks and live output only touches the newest one', async t => {
  const dom = await reactDom(t);
  const rows = (from, to) => Array.from({ length: to - from }, (_, i) => `r${from + i}`);
  const render = history => dom.render(createElement('pre', { id: 'scrollback' }, createElement(ScrollbackLines, { history })));
  await render({ first: 150, top: 650, lines: rows(150, 650) });
  const chunks = () => [...dom.document.querySelectorAll('.scrollback-chunk')];
  assert.deepEqual(chunks().map(c => String(c.style.getPropertyValue('--rows'))), ['50', '200', '200', '50']);
  assert.equal(dom.document.querySelector('#scrollback').textContent, rows(150, 650).join('\n') + '\n');
  const [oldest, , full] = chunks().map(c => c.firstChild);
  await render({ first: 150, top: 652, lines: rows(150, 652) });
  assert.equal(chunks()[0].firstChild, oldest);
  assert.equal(chunks()[2].firstChild, full, 'unchanged blocks keep their text nodes');
  assert.equal(chunks().at(-1).textContent, rows(600, 652).join('\n') + '\n');
  assert.equal(SCROLLBACK_CHUNK, 200);
  await render(null);
  assert.equal(chunks().length, 0);
});

test('screen rows are separate blocks and an unchanged row keeps its DOM between frames', async t => {
  const dom = await reactDom(t);
  const frame = (lines, styles) => ({ type: 'screen', sessionId: 's', cols: 10, rows: lines.length, lines, cursor: { x: 0, y: 0 }, styles });
  const render = value => dom.render(createElement('pre', { id: 'screen' }, createElement(ScreenLines, { frame: value })));
  await render(frame(['ab', 'cd', ''], [[0, 0, 1, '#ff0000', '', 1]]));
  const rows = () => [...dom.document.querySelectorAll('.screen-row')];
  assert.deepEqual(rows().map(row => row.textContent), ['ab\n', 'cd\n', '\n']);
  assert.equal(rows()[0].querySelector('span').style.color, '#ff0000');
  const [first, second] = rows();
  await render(frame(['ab', 'ce', ''], [[0, 0, 1, '#ff0000', '', 1]]));
  assert.equal(rows()[0], first);
  assert.equal(rows()[0].firstChild, first.firstChild, 'the untouched row is not re-rendered');
  assert.equal(rows()[1], second);
  assert.equal(rows()[1].textContent, 'ce\n');
  await render(frame(['ab', 'ce', ''], [[0, 1, 2, '#00ff00', '', 0]]));
  assert.equal(rows()[0].querySelector('span').textContent, 'b', 'a style change re-renders that row');
});
