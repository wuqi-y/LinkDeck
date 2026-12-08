import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useRef } from 'react';
import { reactDom } from './helpers/react-dom.mjs';
import { environment, Socket, tick } from './helpers/transport.mjs';
import { ScreenLines, ScrollbackLines, SCROLLBACK_CHUNK } from '../frontend/terminal/Screen.tsx';
import { useTerminalDisplay } from '../frontend/terminal/render-scheduler.ts';
import { createTerminal } from '../frontend/terminal/store.ts';

for (const kind of ['powershell', 'iterm2']) test(`${kind} fetches older output at its scroll boundary and keeps the visible row anchored`, async t => {
  const socket = new Socket();
  const selection = { deviceId: kind, sessionId: 'session-1' };
  const terminal = createTerminal(environment(socket, [{ deviceId: selection.deviceId, password: 'test-device-password' }]));
  t.after(() => terminal.channel.stop());
  terminal.channel.start(); await tick(); socket.onopen();
  socket.receive({ type: 'catalog', devices: [{ id: selection.deviceId, name: kind, status: 'ready', terminal: kind,
    sessions: [{ id: selection.sessionId, title: 'Shell', window: '1', tab: '1' }] }] });
  terminal.select(selection);
  socket.receive({ type: 'attached', ...selection });
  const rows = (first, top) => Array.from({ length: top - first }, (_, i) => `line ${first + i}`);
  socket.receive({ type: 'screen', ...selection, cols: 120, rows: 1, lines: ['PS>'], cursor: { x: 0, y: 0 },
    history: { first: 1200, top: 2200, lines: rows(1200, 2200) } });

  const dom = await reactDom(t);
  const frames = new Map();
  let frameId = 0;
  globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  const advance = () => dom.act(async () => {
    for (const id of [...frames.keys()]) {
      const callback = frames.get(id);
      frames.delete(id);
      callback?.();
    }
  });
  const lineHeight = 18;
  let top = 0;
  const measure = node => Object.defineProperties(node, {
    onscrollend: { value: null }, clientHeight: { value: 600 }, scrollLeft: { value: 0 },
    scrollHeight: { get: () => (Number(node.dataset.rows) + 1) * lineHeight },
    scrollTop: { get: () => top, set: value => { top = value; } },
  });
  function View() {
    const screen = useRef(null);
    const { display, viewport } = useTerminalDisplay(terminal, screen, 13.5);
    return createElement('div', { ref: node => { screen.current = node; if (node && !Object.hasOwn(node, 'scrollTop')) measure(node); },
      'data-rows': display.history.lines.length }, createElement('div', { id: 'grid' },
      createElement(ScrollbackLines, { history: display.history, revision: display.revision, viewport, renderWhileScrolling: kind === 'powershell' })));
  }
  await dom.render(createElement(View));
  await advance();
  const screen = dom.document.querySelector('[data-rows]');
  const scrollToTop = async () => { screen.scrollTop = 0; screen.dispatchEvent(new dom.window.Event('scroll')); await advance(); };
  const requests = () => socket.messages.filter(message => message.type === 'scrollback');
  const receivePage = async (first, top, floor) => {
    socket.receive({ type: 'scrollback-result', requestId: requests().at(-1).requestId, value: { first, top, floor, cols: 120, lines: rows(first, top) } });
    await tick(); await advance();
  };

  await scrollToTop();
  if (kind === 'iterm2') {
    assert.equal(requests().length, 0, 'iTerm2 waits for the scroll gesture to end');
    screen.dispatchEvent(new dom.window.Event('scrollend'));
    await advance();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.deepEqual(requests().map(request => request.before), [1200]);
  await receivePage(700, 1200, 400);
  assert.equal(Number(screen.dataset.rows), 1500);
  assert.equal(screen.scrollTop, 500 * lineHeight);
  if (kind === 'iterm2') return;

  terminal.store.setState({ attached: false });
  await scrollToTop();
  await advance();
  assert.match(screen.textContent, /line 700\n/);
  assert.equal(requests().length, 1);
  terminal.store.setState({ attached: true });
  const wheel = new dom.window.Event('wheel');
  Object.defineProperty(wheel, 'deltaY', { value: -100 });
  screen.dispatchEvent(wheel);
  await advance();
  assert.deepEqual(requests().map(request => request.before), [1200, 700]);
  await receivePage(400, 700, 400);
  await scrollToTop();
  assert.equal(Number(screen.dataset.rows), 1800);
  assert.equal(requests().length, 2, 'no more requests after the oldest retained row');
});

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
