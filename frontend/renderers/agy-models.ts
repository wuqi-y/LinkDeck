import type { ModelOption, ModelOptions } from '../../shared/conversation.ts';
import type { Usage } from './types.ts';
import { popupMenu } from './agy-select.ts';
import { usagePanel } from './agy-usage.ts';
import { isCompactLandscapeViewport } from '../ui/viewport.ts';

export function modelPicker(button: HTMLButtonElement, menu: HTMLElement, label: HTMLElement, onRetry: () => void, onSelect: (id: string) => void, loadUsage?: (refresh: boolean) => Promise<Usage>) {
  let options: ModelOption[] = [];
  let selected = '', failed = false, loading = true, locked = false;
  let readable = false;
  const openGroups: { trigger: HTMLButtonElement; submenu: HTMLElement; dispose?: () => void }[] = [];
  function detail(model: ModelOption) { return [model.planner, model.variant].filter(Boolean).join(' '); }
  function name(model: ModelOption) { return [model.family, detail(model)].filter(Boolean).join(' '); }
  function syncLabel(model: ModelOption) {
    label.textContent = model.family;
    if (detail(model)) {
      const effort = document.createElement('span');
      effort.className = 'model-effort';
      effort.textContent = ' ' + detail(model);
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
    container.append(row);
    return row;
  }
  function pick(model: ModelOption) {
    selected = model.id;
    syncLabel(model);
    popup.close(true);
    onSelect(selected);
  }
  function closeGroups(level = 0, restore = false) {
    const parent = openGroups[level]?.trigger;
    for (const { trigger, submenu, dispose } of openGroups.splice(level).reverse()) {
      dispose?.();
      submenu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    }
    menu.classList.toggle('has-submenu', openGroups.length > 0);
    menu.classList.toggle('has-child-menu', openGroups.length > 1);
    if (restore) parent?.focus();
  }
  function showSubmenu(level: number, trigger: HTMLButtonElement, submenu: HTMLElement, focus: boolean, width: number, dispose?: () => void) {
    const mobileSheet = window.innerWidth < 800 || isCompactLandscapeViewport();
    const bounds = menu.getBoundingClientRect();
    const workspace = menu.closest('.workspace')?.getBoundingClientRect();
    const right = Math.min(window.innerWidth, workspace?.right ?? window.innerWidth) - bounds.right;
    const left = bounds.left - Math.max(0, workspace?.left ?? 0);
    const stack = mobileSheet || Math.max(right, left) < width;
    if (!focus && !dispose && (mobileSheet || (level === 0 ? stack : menu.classList.contains('submenu-stack')))) return;
    if (openGroups[level]?.trigger !== trigger) {
      closeGroups(level);
      openGroups.push({ trigger, submenu, dispose });
      submenu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      menu.classList.add('has-submenu');
      menu.classList.toggle('has-child-menu', level > 0);
      if (level === 0) {
        menu.classList.toggle('submenu-left', right < width && right < left);
        menu.classList.toggle('submenu-stack', stack);
      }
      // Align side panels with their trigger while keeping the last option on screen.
      if (!dispose && !menu.classList.contains('submenu-stack') && !mobileSheet) {
        const bottom = Math.min(window.innerHeight, workspace?.bottom ?? window.innerHeight);
        const top = Math.max(Math.max(0, workspace?.top ?? 0) + 8, Math.min(trigger.getBoundingClientRect().top, bottom - submenu.offsetHeight - 8));
        if (Number.isFinite(top)) submenu.style.top = `${top - bounds.top}px`;
      }
    }
    if (focus) popup.focus(submenu.querySelector<HTMLElement>('.active') || submenu.querySelector<HTMLElement>('[role="menuitem"],[role="menuitemradio"]'));
  }
  function submenuKeys(submenu: HTMLElement, level: number) {
    submenu.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'Escape'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation(); closeGroups(level, true);
    });
  }
  function closeOnSibling(container: HTMLElement, level: number) {
    container.addEventListener('focusin', event => { if (openGroups[level] && event.target !== openGroups[level].trigger) closeGroups(level); });
    container.addEventListener('pointerover', event => {
      const row = (event.target as HTMLElement).closest('button');
      if (row && !row.classList.contains('model-family') && openGroups[level]) closeGroups(level);
    });
  }
  function group(container: HTMLElement, family: string, variants: ModelOption[], level = 0) {
    const children = !level && variants.some(option => option.planner);
    const current = variants.find(option => option.id === selected);
    const model = current || variants.find(option => option.preferred) || variants[0];
    const active = Boolean(current);
    const trigger = item(container, family, () => showGroup(), active);
    trigger.classList.add('model-family');
    trigger.setAttribute('role', 'menuitem');
    trigger.removeAttribute('aria-checked');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    const effort = document.createElement('span');
    effort.className = 'model-group-effort'; effort.textContent = children ? detail(model) : model.variant;
    const chevron = document.createElement('span');
    chevron.className = 'menu-chevron'; chevron.textContent = '›'; chevron.setAttribute('aria-hidden', 'true');
    trigger.append(effort, chevron);
    const submenu = document.createElement('div');
    submenu.className = 'model-submenu'; submenu.hidden = true;
    if (children) submenu.classList.add('model-planners');
    if (level) submenu.classList.add('model-planner-efforts');
    const headingLabel = children ? '模型' : '思考强度';
    submenu.setAttribute('role', 'menu'); submenu.setAttribute('aria-label', family + ' · ' + headingLabel);
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'model-back'; back.tabIndex = -1;
    back.textContent = '‹ ' + family; back.setAttribute('aria-label', level ? '返回 Orchestrator 模型列表' : '返回模型列表');
    back.onclick = () => closeGroups(level, true);
    submenu.append(back);
    if (!children) {
      const heading = document.createElement('strong'); heading.textContent = headingLabel; submenu.append(heading);
    }
    menu.append(submenu);
    if (children) {
      closeOnSibling(submenu, level + 1);
      for (const planner of new Set(variants.map(option => option.planner))) {
        if (planner) group(submenu, planner, variants.filter(option => option.planner === planner), level + 1);
      }
    } else {
      for (const variant of variants) item(submenu, variant.variant || variant.family, () => pick(variant), variant.id === selected, variant.tag);
    }
    function showGroup(focus = true) {
      if (!locked && !loading) showSubmenu(level, trigger, submenu, focus, children ? 444 : 184);
    }
    trigger.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') showGroup(false); });
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault(); event.stopPropagation(); showGroup();
    });
    submenuKeys(submenu, level);
  }
  function usage(main: HTMLElement) {
    if (!loadUsage) return;
    const trigger = document.createElement('button'); trigger.type = 'button'; trigger.tabIndex = -1;
    trigger.className = 'usage-trigger'; trigger.textContent = '查看用量'; trigger.setAttribute('role', 'menuitem');
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false'); main.append(trigger);
    const submenu = document.createElement('div'); submenu.className = 'model-submenu usage-submenu'; submenu.hidden = true;
    submenu.setAttribute('role', 'menu'); submenu.setAttribute('aria-label', '用量'); menu.append(submenu);
    const back = document.createElement('button'); back.type = 'button'; back.className = 'model-back'; back.textContent = '‹ 返回模型列表';
    back.onclick = () => closeGroups(0, true); submenu.append(back);
    const heading = document.createElement('strong'); heading.textContent = '用量'; submenu.append(heading);
    const panel = usagePanel(submenu, loadUsage);
    function show() {
      if (openGroups[0]?.trigger === trigger) return;
      showSubmenu(0, trigger, submenu, false, 300, () => panel.close());
      popup.focus(submenu.querySelector<HTMLElement>('[role="menuitem"]'));
      void panel.open();
    }
    trigger.onclick = event => { event.stopPropagation(); show(); };
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault(); event.stopPropagation(); show();
    });
    submenuKeys(submenu, 0);
  }
  function draw() {
    closeGroups(); menu.replaceChildren();
    const main = document.createElement('div'); main.className = 'model-main'; menu.append(main);
    closeOnSibling(main, 0);
    const heading = document.createElement('strong'); heading.textContent = '模型'; main.append(heading);
    if (failed) {
      const retry = item(main, '重新获取本机模型', () => { popup.close(); onRetry(); });
      retry.setAttribute('role', 'menuitem'); retry.removeAttribute('aria-checked');
    }
    for (const family of new Set(options.map(model => model.family))) {
      const variants = options.filter(model => model.family === family);
      if (variants.length > 1 || variants[0].planner) group(main, family, variants);
      else {
        const model = variants[0];
        item(main, name(model), () => pick(model), model.id === selected, model.tag);
      }
    }
    usage(main);
  }
  const popup = popupMenu(button, menu, { draw, role: 'menu', canOpen: () => readable || (!locked && !loading), onClose: () => closeGroups() });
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
