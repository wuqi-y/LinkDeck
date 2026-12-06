import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { reactDom } from './helpers/react-dom.mjs';
import { LoadOlder } from '../frontend/components/LoadOlder.tsx';

function observers(t) {
  const live = new Set();
  class Observer {
    constructor(callback, options) { this.callback = callback; this.options = options; }
    observe(element) { this.element = element; live.add(this); }
    disconnect() { live.delete(this); }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
  globalThis.IntersectionObserver = Observer;
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'IntersectionObserver', previous); else delete globalThis.IntersectionObserver; });
  return { live, show: () => { for (const observer of [...live]) observer.callback([{ isIntersecting: true, target: observer.element }]); } };
}

test('reaching the top loads the next page without a click, one page at a time', async t => {
  const dom = await reactDom(t), io = observers(t);
  const calls = [];
  let finish;
  function Harness() {
    const [loading, setLoading] = useState(false);
    const load = async () => {
      calls.push(Date.now()); setLoading(true);
      const ok = await new Promise(resolve => { finish = resolve; });
      setLoading(false); return ok;
    };
    return createElement('main', null, createElement(LoadOlder, { load, loading }));
  }
  await dom.render(createElement(Harness));
  assert.equal(dom.document.querySelector('.load-older button'), null, 'no manual button');
  assert.equal([...io.live][0].options.root, dom.document.querySelector('main'));
  await dom.act(async () => io.show());
  await dom.act(async () => io.show());
  assert.equal(calls.length, 1);
  assert.match(dom.document.querySelector('.load-older').textContent, /正在加载/);
  await dom.act(async () => finish(true));
  // The re-armed observer still sees the sentinel and asks for the next page.
  await dom.act(async () => io.show());
  assert.equal(calls.length, 2);
  // A failed page waits for a click instead of retrying in a loop.
  await dom.act(async () => finish(false));
  assert.equal(io.live.size, 0);
  const retry = dom.document.querySelector('.load-older button');
  assert.equal(retry.textContent, '重新加载较早记录');
  await dom.act(async () => retry.click());
  assert.equal(calls.length, 3);
});
