// Both device/project selectors and the model menu use the same focus lifecycle.
// Key events must be handled on the popup as well as its trigger: options are siblings.
export function popupMenu(anchor: HTMLButtonElement, menu: HTMLElement, { draw, canOpen = () => !anchor.disabled, role = 'listbox', onClose = () => {} }: { draw: () => void; canOpen?: () => boolean; role?: string; onClose?: () => void }) {
  const rows = () => {
    const panel = menu.contains(document.activeElement) ? document.activeElement?.closest('[role="' + role + '"]') || menu : menu;
    return [...panel.querySelectorAll('button')].filter(row => !row.disabled && !row.closest('[hidden]')
      && row.closest('[role="' + role + '"]') === panel
      && (role === 'listbox' ? row.getAttribute('role') === 'option' : row.getAttribute('role')?.startsWith('menuitem')));
  };
  let backdrop: HTMLDivElement | null = null;
  function removeBackdrop() {
    backdrop?.remove();
    backdrop = null;
  }
  function focus(row: HTMLElement | null | undefined) { row?.focus(); row?.scrollIntoView({ block: 'nearest' }); }
  function close(restore = false) {
    removeBackdrop();
    if (menu.hidden) return;
    menu.hidden = true;
    anchor.setAttribute('aria-expanded', 'false');
    onClose();
    if (restore) anchor.focus();
  }
  function open() {
    if (!canOpen() || anchor.disabled) return;
    draw();
    if (typeof menu.parentElement?.insertBefore === 'function' && !backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'agy-menu-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation(); close(true); });
      menu.parentElement.insertBefore(backdrop, menu);
    }
    menu.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    const items = rows();
    focus(items.find(row => row.getAttribute('aria-selected') === 'true' || row.classList.contains('active')) || items[0]);
  }
  function keydown(event: KeyboardEvent) {
    if (menu.hidden) {
      if (event.target === anchor && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation(); open();
      }
      return;
    }
    if (event.key === 'Tab') { close(true); return; }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); close(true); return;
    }
    const items = rows();
    const index = items.findIndex(item => item === document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      focus(items[next]);
    } else if (['Enter', ' '].includes(event.key) && index >= 0) {
      event.preventDefault(); event.stopPropagation(); items[index].click();
    }
  }
  anchor.setAttribute('aria-haspopup', role);
  anchor.setAttribute('aria-expanded', 'false');
  anchor.setAttribute('aria-controls', menu.id);
  menu.setAttribute('role', role);
  const click = (event: MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    if (menu.hidden) open(); else close(true);
  };
  anchor.addEventListener('click', click);
  anchor.addEventListener('keydown', keydown);
  menu.addEventListener('keydown', keydown);
  const outside = (event: Event) => {
    if (!anchor.contains(event.target as Node) && !menu.contains(event.target as Node)) close();
  };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('focusin', outside);
  return { dispose() { close(); anchor.removeEventListener('click', click); anchor.removeEventListener('keydown', keydown); menu.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); }, close, open, focus, get isOpen() { return !menu.hidden; } };
}

// A select that looks like the rest of the composer menus instead of the platform popup.
export function customSelect(anchor: HTMLButtonElement, menu: HTMLElement, onChange: (value: string) => void) {
  let options: { value: string; label: string }[] = [];
  let value = '', disabled = false;
  // The project trigger already contains folder and chevron icons.
  const label = anchor.querySelector('span') || anchor;
  function syncLabel() { label.textContent = options.find(option => option.value === value)?.label || ''; }

  function draw() {
    menu.replaceChildren();
    for (const option of options) {
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.value = option.value;
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.value === value));
      if (option.value === value) row.classList.add('active');
      const text = document.createElement('span');
      text.className = 'select-option-label';
      text.textContent = option.label;
      const mark = document.createElement('span');
      mark.className = 'menu-mark';
      mark.textContent = option.value === value ? '✓' : '';
      row.append(text, mark);
      row.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const changed = option.value !== value;
        value = option.value;
        syncLabel();
        popup.close();
        anchor.focus();
        if (changed) onChange(value);
      };
      menu.append(row);
    }
  }

  anchor.setAttribute('role', 'combobox');
  const popup = popupMenu(anchor, menu, { draw, canOpen: () => !disabled && options.length > 0 });

  return {
    dispose: popup.dispose,
    get value() { return value; },
    set value(next) { value = options.some(option => option.value === next) ? next : options[0]?.value || ''; syncLabel(); popup.close(); },
    get length() { return options.length; },
    get disabled() { return disabled; },
    set disabled(next) { disabled = next; anchor.disabled = next || !options.length; if (anchor.disabled) popup.close(); },
    setOptions(next: { value: string; label: string }[], preferred = value) {
      const nextValue = next.some(option => option.value === preferred) ? preferred : next[0]?.value || '';
      const unchanged = value === nextValue && options.length === next.length
        && options.every((option, index) => option.value === next[index].value && option.label === next[index].label);
      const focused = menu.contains(document.activeElement) ? (document.activeElement as HTMLElement | null)?.dataset.value : undefined;
      options = next;
      value = nextValue;
      syncLabel();
      anchor.disabled = disabled || !options.length;
      if (anchor.disabled) popup.close();
      // Catalog refreshes run while the user is navigating. Keep their focus and scroll.
      if (!unchanged && popup.isOpen) {
        const scrollTop = menu.scrollTop;
        draw();
        const rows = [...menu.querySelectorAll<HTMLElement>('[role="option"]')];
        if (focused !== undefined) popup.focus(rows.find(row => row.dataset.value === focused) || rows.find(row => row.dataset.value === value));
        menu.scrollTop = scrollTop;
      }
    },
  };
}
