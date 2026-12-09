import { parseHTML } from 'linkedom';
import { act } from 'react';
export async function reactDom(t, width = 1280, html) {
  const { window, document } = parseHTML(html ?? '<!doctype html><html><head><meta name="theme-color"></head><body><div id="root"></div></body></html>');
  const previous = new Map(), set = (key, value) => { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); };
  const localStorage = { getItem: () => null, setItem() {} };
  const media = query => {
    const match = query.match(/(min|max)-width:\s*(\d+)px/);
    return { matches: match ? match[1] === 'max' ? width <= Number(match[2]) : width >= Number(match[2]) : false, addEventListener() {}, removeEventListener() {} };
  };
  for (const [key, value] of Object.entries({ Event: window.Event, window, document, navigator: { userAgent: 'Node regression', clipboard: { writeText: async () => {} }, maxTouchPoints: 0, language: 'zh-CN' }, location: { href: 'http://localhost/', search: '' }, localStorage, sessionStorage: localStorage, matchMedia: media, getComputedStyle: () => ({ lineHeight: '18', paddingLeft: '0', paddingRight: '0' }), requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true })) set(key, value);
  document.oninput = null;
  set('Node', window.Node);
  set('ResizeObserver', class { observe() {} disconnect() {} });
  window.innerHeight = 800; window.innerWidth = width; window.matchMedia = media;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.HTMLElement.prototype.scrollTo = function ({ top }) { this.scrollTop = top; };
  window.HTMLElement.prototype.focus = function () { Object.defineProperty(document, 'activeElement', { value: this, configurable: true }); };
  window.HTMLElement.prototype.select = function () {};
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  t.after(async () => { await act(async () => root.unmount()); for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  return { document, window, root, act, async render(node) { await act(async () => root.render(node)); }, async click(selector) { await act(async () => document.querySelector(selector).click()); } };
}
