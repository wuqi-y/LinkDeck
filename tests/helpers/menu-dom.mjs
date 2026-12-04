// Small event/element fixture for menu behavior. It exercises the real controllers
// without a browser, network, or a dependency on the application's server.
export function menuDom(t) {
  const previous = globalThis.document, previousWindow = globalThis.window;
  class Element {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.className = '';
      this.style = {};
      this.classList = {
        add: (...names) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
        remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
        contains: name => this.className.split(' ').includes(name),
        toggle: (name, force = !this.classList.contains(name)) => { this.classList[force ? 'add' : 'remove'](name); return force; },
      };
    }
    set textContent(value) { this.children = []; this.text = String(value); }
    get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join(''); }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    removeAttribute(key) { this.attributes.delete(key); }
    append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
    replaceChildren(...children) { this.children = []; this.text = ''; this.append(...children); }
    addEventListener(type, handler) { const handlers = this.listeners.get(type) || []; handlers.push(handler); this.listeners.set(type, handlers); }
    removeEventListener(type, handler) { this.listeners.set(type, (this.listeners.get(type) || []).filter(fn => fn !== handler)); }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
    matches(selector) {
      return selector.split(',').some(part => {
        part = part.trim();
        const attrs = [...part.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
        const tag = /^[a-z]+/i.exec(part)?.[0];
        const cls = /\.([\w-]+)/.exec(part)?.[1];
        return (!tag || this.tagName === tag.toUpperCase()) && (!cls || this.classList.contains(cls))
          && attrs.every(([, key, value]) => value === undefined ? this.attributes.has(key) : this.getAttribute(key) === value);
      });
    }
    closest(selector) { for (let node = this; node; node = node.parentElement) { if (selector === '[hidden]' ? node.hidden : node.matches(selector)) return node; } return null; }
    querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 40, right: 320, top: 300, bottom: 340 }; }
    click() { if (!this.disabled) this.dispatch('click'); }
    dispatch(type, values = {}) {
      const event = { type, target: this, currentTarget: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...values };
      for (let node = this; node; node = node.parentElement) {
        event.currentTarget = node;
        node['on' + type]?.(event);
        for (const handler of node.listeners.get(type) || []) handler(event);
        if (event.stopped) break;
      }
      return event;
    }
  }
  const document = new Element('document');
  document.createElement = tag => new Element(tag);
  document.activeElement = null;
  globalThis.document = document;
  globalThis.window = { innerWidth: 1200 };
  t.after(() => { globalThis.document = previous; globalThis.window = previousWindow; });
  const wrapper = document.createElement('div'), anchor = document.createElement('button'), menu = document.createElement('div');
  menu.id = 'fixture-menu'; menu.hidden = true;
  document.append(wrapper); wrapper.append(anchor, menu);
  return { document, wrapper, anchor, menu, key: (element, key) => element.dispatch('keydown', { key }) };
}
