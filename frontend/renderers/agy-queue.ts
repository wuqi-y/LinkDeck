import type { QueueItem } from '../antigravity/store.ts';
// The queue card mirrors the desktop client: follow-ups wait above the composer
// until the running turn ends, and each row can send now, be edited, or be removed.
export function queueCard(root: HTMLElement, list: HTMLElement, count: HTMLElement, toggle: HTMLButtonElement, onAction: (item: QueueItem, action: string) => void) {
  let items: QueueItem[] = [];
  let collapsed = false, locked = false;
  const sent = new Set<string>();

  function draw() {
    root.hidden = !items.length;
    root.classList.toggle('collapsed', collapsed);
    count.textContent = String(items.length);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    list.replaceChildren(...items.map(message => {
      const row = document.createElement('li');
      row.className = 'queue-row';
      const text = document.createElement('span');
      text.className = 'queue-text';
      text.textContent = message.text;
      const actions = document.createElement('span');
      actions.className = 'queue-actions';
      // A local placeholder has no Antigravity id yet, so it cannot be removed or sent early.
      const buttons = message.local ? [] : sent.has(message.id) ? [['i-trash', '删除', 'delete']]
        : [['i-arrow', '立即发送', 'now'], ['i-pencil', '编辑', 'edit'], ['i-trash', '删除', 'delete']];
      if (message.local || sent.has(message.id)) {
        const note = document.createElement('small');
        note.className = 'queue-note';
        note.textContent = message.local ? '同步中' : '已发送，待移出队列';
        actions.append(note);
      }
      for (const [icon, label, action] of buttons) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = locked;
        button.title = label;
        button.setAttribute('aria-label', label + '：' + message.text.slice(0, 60));
        button.innerHTML = '<svg class="icon"><use href="#' + icon + '"/></svg>';
        button.onclick = () => onAction(message, action);
        actions.append(button);
      }
      row.append(text, actions);
      return row;
    }));
  }

  toggle.onclick = () => { collapsed = !collapsed; draw(); };
  return {
    dispose() { toggle.onclick = null; },
    get items() { return items; },
    show(next: QueueItem[]) {
      items = next;
      for (const id of sent) if (!items.some(message => message.id === id)) sent.delete(id);
      draw();
    },
    lock(value: boolean) { if (locked !== value) { locked = value; draw(); } },
    // Retain this state across polling: a failed delete must not offer to send
    // the same accepted message again.
    markSent(id: string) { sent.add(id); draw(); },
    add(text: string) { items = [...items, { id: '', text, local: true }]; draw(); },
    dropLocal() { items = items.filter(message => !message.local); draw(); },
    drop(id: string) { items = items.filter(message => message.id !== id); sent.delete(id); draw(); },
    clear() { items = []; sent.clear(); draw(); },
  };
}
