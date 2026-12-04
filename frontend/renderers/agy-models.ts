import type { ModelOption, ModelOptions } from '../../shared/conversation.ts';
import type { Usage } from './types.ts';
import { popupMenu } from './agy-select.ts';
import { usagePanel } from './agy-usage.ts';

export function modelPicker(button: HTMLButtonElement, menu: HTMLElement, label: HTMLElement, onRetry: () => void, onSelect: (id: string) => void, loadUsage?: (refresh: boolean) => Promise<Usage>) {
  let options: ModelOption[] = [];
  let selected = '', failed = false, loading = true, locked = false;
  let readable = false;
  let openGroup: { trigger: HTMLButtonElement; submenu: HTMLElement; dispose?: () => void } | null;
  function name(model: ModelOption) { return [model.family, model.variant].filter(Boolean).join(' '); }
  function syncLabel(model: ModelOption) {
    label.textContent = model.family;
    if (model.variant) {
      const effort = document.createElement('span');
      effort.className = 'model-effort';
      effort.textContent = ' ' + model.variant;
      label.append(effort);
    }
    button.setAttribute('aria-label', '选择模型，' + name(model));
  }
  function item(container: HTMLElement, title: string, action: () => void, active = false, tag = '') {
    const row = document.createElement('button');
    row.type = 'button'; row.tabIndex = -1;
    row.disabled = locked || loading;
    row.setAttribute('role', 'menuitemradio');
    row.setAttribute('aria-checked', String(active));
    if (active) row.classList.add('active');
    const text = document.createElement('span');
    text.className = 'model-option-name'; text.textContent = title;
    row.append(text);
    if (tag) {
      const badge = document.createElement('small');
      badge.textContent = tag === 'New' ? '新' : tag;
      row.append(badge);
    }
    const mark = document.createElement('span');
    mark.className = 'menu-mark'; mark.setAttribute('aria-hidden', 'true');
    mark.textContent = active ? '✓' : '';
    row.append(mark);
    row.onclick = event => { event.stopPropagation(); if (!locked && !loading) action(); };
    row.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && !row.classList.contains('model-family') && row.closest('[role="menu"]') === menu) closeGroup();
    });
    container.append(row);
    return row;
  }
  function pick(model: ModelOption) {
    selected = model.id;
    syncLabel(model);
    popup.close(true);
    onSelect(selected);
  }
  function closeGroup(restore = false) {
    if (!openGroup) return;
    const { trigger, submenu, dispose } = openGroup;
    dispose?.();
    submenu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    menu.classList.remove('has-submenu');
    openGroup = null;
    if (restore) trigger.focus();
  }
  function showSubmenu(trigger: HTMLButtonElement, submenu: HTMLElement, focus: boolean, dispose?: () => void) {
    closeGroup();
    openGroup = { trigger, submenu, dispose };
    submenu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    menu.classList.add('has-submenu');
    menu.classList.toggle('submenu-left', menu.getBoundingClientRect().right + (submenu.classList.contains('usage-submenu') ? 300 : 184) > window.innerWidth);
    if (focus) popup.focus(submenu.querySelector<HTMLElement>('[aria-checked="true"]') || submenu.querySelector<HTMLElement>('[role="menuitem"],[role="menuitemradio"]'));
  }
  function group(container: HTMLElement, family: string, variants: ModelOption[]) {
    const model = variants.find(option => option.id === selected) || variants[0];
    const active = variants.some(option => option.id === selected);
    const trigger = item(container, family, () => showGroup(), active);
    trigger.classList.add('model-family');
    trigger.setAttribute('role', 'menuitem');
    trigger.removeAttribute('aria-checked');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    const effort = document.createElement('span');
    effort.className = 'model-group-effort'; effort.textContent = model.variant;
    const chevron = document.createElement('span');
    chevron.className = 'menu-chevron'; chevron.textContent = '›'; chevron.setAttribute('aria-hidden', 'true');
    trigger.append(effort, chevron);
    const submenu = document.createElement('div');
    submenu.className = 'model-submenu'; submenu.hidden = true;
    submenu.setAttribute('role', 'menu'); submenu.setAttribute('aria-label', family + ' · 思考强度');
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'model-back'; back.tabIndex = -1;
    back.textContent = '‹ ' + family; back.setAttribute('aria-label', '返回模型列表');
    back.onclick = () => closeGroup(true);
    submenu.append(back);
    const heading = document.createElement('strong'); heading.textContent = '思考强度'; submenu.append(heading);
    for (const variant of variants) item(submenu, variant.variant || variant.family, () => pick(variant), variant.id === selected, variant.tag);
    menu.append(submenu);
    function showGroup(focus = true) {
      if (!locked && !loading) showSubmenu(trigger, submenu, focus);
    }
    trigger.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') showGroup(false); });
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault(); event.stopPropagation(); showGroup();
    });
    submenu.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'Escape'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); closeGroup(true);
    });
  }
  function usage(main: HTMLElement) {
    if (!loadUsage) return;
    const trigger = document.createElement('button'); trigger.type = 'button'; trigger.tabIndex = -1;
    trigger.className = 'usage-trigger'; trigger.textContent = '查看用量'; trigger.setAttribute('role', 'menuitem');
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false'); main.append(trigger);
    const submenu = document.createElement('div'); submenu.className = 'model-submenu usage-submenu'; submenu.hidden = true;
    submenu.setAttribute('role', 'menu'); submenu.setAttribute('aria-label', '用量'); menu.append(submenu);
    const back = document.createElement('button'); back.type = 'button'; back.className = 'model-back'; back.textContent = '‹ 返回模型列表';
    back.onclick = () => closeGroup(true); submenu.append(back);
    const heading = document.createElement('strong'); heading.textContent = '用量'; submenu.append(heading);
    const panel = usagePanel(submenu, loadUsage);
    function show() {
      if (openGroup?.trigger === trigger) return;
      showSubmenu(trigger, submenu, false, () => panel.close());
      popup.focus(submenu.querySelector<HTMLElement>('[role="menuitem"]'));
      void panel.open();
    }
    trigger.onclick = event => { event.stopPropagation(); show(); };
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault(); event.stopPropagation(); show();
    });
    submenu.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'Escape'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); closeGroup(true);
    });
  }
  function draw() {
    closeGroup(); menu.replaceChildren();
    const main = document.createElement('div'); main.className = 'model-main'; menu.append(main);
    main.addEventListener('focusin', event => { if (openGroup && event.target !== openGroup.trigger) closeGroup(); });
    const heading = document.createElement('strong'); heading.textContent = '模型'; main.append(heading);
    if (failed) {
      const retry = item(main, '重新获取本机模型', () => { popup.close(); onRetry(); });
      retry.setAttribute('role', 'menuitem'); retry.removeAttribute('aria-checked');
    }
    for (const family of new Set(options.map(model => model.family))) {
      const variants = options.filter(model => model.family === family);
      if (variants.length > 1) group(main, family, variants);
      else {
        const model = variants[0];
        item(main, name(model), () => pick(model), model.id === selected, model.tag);
      }
    }
    usage(main);
  }
  const popup = popupMenu(button, menu, { draw, role: 'menu', canOpen: () => readable || (!locked && !loading), onClose: closeGroup });
  return {
    dispose: popup.dispose,
    get value() { return selected; },
    lock(value: boolean, canRead = false) { locked = value; readable = canRead; button.disabled = !readable && (locked || loading); if (button.disabled) popup.close(); },
    reset(pending = false) { selected = ''; options = []; failed = false; loading = true; popup.close(); label.textContent = pending ? '正在加载模型…' : '模型暂不可用'; button.disabled = !readable; },
    update(data: ModelOptions, preferred = '') {
      options = data.models; failed = loading = false;
      const model = options.find(model => model.id === (preferred || data.selected));
      selected = model?.id || '';
      if (model) syncLabel(model);
      else label.textContent = preferred ? '原模型已不可用，请重新选择' : '选择模型';
      button.disabled = locked && !readable;
      if (popup.isOpen) popup.open();
    },
    unavailable() { selected = ''; options = []; failed = true; loading = false; label.textContent = '模型加载失败'; button.disabled = locked && !readable; popup.close(); },
  };
}
