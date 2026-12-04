import { menuDom } from './menu-dom.mjs';

export function timelineDom(t) {
  const fixture = menuDom(t);
  const { document } = fixture;
  const prototype = Object.getPrototypeOf(document);
  const append = prototype.append;
  prototype.append = function (...children) {
    append.call(this, ...children.map(child => {
      if (typeof child !== 'string') return child;
      const text = document.createElement('text'); text.textContent = child; return text;
    }));
  };
  Object.defineProperties(prototype, {
    firstChild: { get() { return this.children[0]; } },
    firstElementChild: { get() { return this.children[0]; } },
    lastElementChild: { get() { return this.children.at(-1); } },
    childElementCount: { get() { return this.children.length; } },
  });
  prototype.removeChild = function (child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentElement = null;
    return child;
  };
  prototype.insertBefore = function (child, before) {
    child.parentElement?.removeChild(child);
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
    child.parentElement = this;
    return child;
  };
  const query = prototype.querySelectorAll;
  prototype.querySelectorAll = function (selector) {
    if (selector === 'details[open]') return query.call(this, 'details').filter(node => node.open);
    return query.call(this, selector);
  };
  document.createElementNS = (_, tag) => document.createElement(tag);
  const timeline = document.createElement('main'), progress = document.createElement('aside');
  document.append(timeline, progress);
  return { ...fixture, timeline, progress };
}
