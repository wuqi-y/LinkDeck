import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useRef } from 'react';
import { useConversationScroll } from '../frontend/ui/conversation-scroll.ts';
import { reactDom } from './helpers/react-dom.mjs';

test('new output follows the bottom, reading older output stays put, and prepending preserves the anchor', async t => {
  const dom = await reactDom(t);
  let resized, preserve, latest, disconnected = 0;
  globalThis.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} disconnect() { disconnected++; } };
  function View({ session }) {
    const content = useRef(null);
    ({ preserveScroll: preserve, scrollToBottom: latest } = useConversationScroll(content, session));
    return createElement('main', null, createElement('section', { ref: content }, 'messages'));
  }
  await dom.render(createElement(View, { session: 'one' }));
  const scroll = dom.document.querySelector('main');
  let height = 1200, top = 0;
  Object.defineProperties(scroll, {
    scrollHeight: { get: () => height }, clientHeight: { value: 600 },
    scrollTop: { get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 600)); } },
  });
  resized(); assert.equal(top, 600);
  height = 1600; resized(); assert.equal(top, 1000);
  await dom.act(async () => { scroll.scrollTop = 200; scroll.dispatchEvent(new dom.window.Event('scroll')); });
  height = 1800; resized(); assert.equal(top, 200);
  preserve(); height = 2200; resized(); assert.equal(top, 600);
  height = 2400; resized(); assert.equal(top, 600);
  await dom.act(async () => latest()); assert.equal(top, 1800);
  height = 2600; resized(); assert.equal(top, 2000);
  await dom.render(createElement(View, { session: 'two' }));
  assert.equal(disconnected, 1); assert.equal(top, 2000);
});

test('the Codex page follows its own scroll pane rather than the outer main element', async t => {
  const dom = await reactDom(t);
  let resized;
  globalThis.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} disconnect() {} };
  function View() {
    const content = useRef(null);
    useConversationScroll(content, 'codex');
    return createElement('main', null, createElement('div', { className: 'cx-scroll' }, createElement('section', { ref: content }, 'messages')));
  }
  await dom.render(createElement(View));
  const pane = dom.document.querySelector('.cx-scroll');
  let height = 900, top = 0;
  Object.defineProperties(pane, {
    scrollHeight: { get: () => height }, clientHeight: { value: 500 },
    scrollTop: { get: () => top, set: value => { top = Math.max(0, Math.min(value, height - 500)); } },
  });
  resized(); assert.equal(top, 400);
  height = 1300; resized(); assert.equal(top, 800);
});
