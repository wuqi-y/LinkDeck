import type { AgyItem } from '../antigravity/store.ts';
import { AGY_PROJECTLESS } from '../../shared/agy.ts';
const ns = 'http://www.w3.org/2000/svg';
export function icon(name: string, extra = '') {
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', extra ? 'icon ' + extra : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
function button(className: string, title: string, click: () => void) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.title = title;
  el.onclick = click;
  return el;
}
export function relativeTime(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  return Math.floor(minutes / 1440) + 'd';
}

function isAgyRunning(item: AgyItem) {
  return item.runStatus === 'CASCADE_RUN_STATUS_RUNNING';
}

function compareAgyChats(a: AgyItem, b: AgyItem) {
  const runDiff = Number(isAgyRunning(b)) - Number(isAgyRunning(a));
  if (runDiff !== 0) return runDiff;
  return (b.updatedAt || 0) - (a.updatedAt || 0);
}

function groupMetrics(chats: AgyItem[]) {
  const hasChats = chats.length > 0;
  let runningMax = -1;
  let overallMax = -1;
  for (const chat of chats) {
    const t = chat.updatedAt || 0;
    if (t > overallMax) overallMax = t;
    if (isAgyRunning(chat) && t > runningMax) runningMax = t;
  }
  return { hasChats, hasRunning: runningMax >= 0, runningMax, overallMax };
}

export function projectTree(container: HTMLElement, open: (item: AgyItem) => void) {
  const collapsed = new Set<string>(), expanded = new Set<string>();
  let items: AgyItem[] = [];
  let query = '', selected = '';
  function toggle(set: Set<string>, key: string) {
    if (set.has(key)) set.delete(key);
    else set.add(key);
    draw();
  }
  function row(item: AgyItem) {
    const el = button('row', item.title, () => open(item));
    if (item.id === selected) { el.classList.add('current'); el.setAttribute('aria-current', 'page'); }
    if (item.kind === 'plugin') el.append(icon('plugin'));
    else if (item.runStatus === 'CASCADE_RUN_STATUS_RUNNING') {
      const dot = document.createElement('span');
      dot.className = 'run-dot';
      dot.title = '运行中';
      el.append(dot);
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = item.title;
    el.append(name);
    if (item.updatedAt) {
      const time = document.createElement('time'), date = new Date(item.updatedAt);
      time.dateTime = date.toISOString();
      time.title = date.toLocaleString();
      time.textContent = relativeTime(item.updatedAt);
      el.append(time);
    }
    return el;
  }
  function section(label: string, count: number, content: DocumentFragment) {
    const name = 'section:' + label, sectionEl = document.createElement('section');
    const head = button('section-toggle', label, () => toggle(collapsed, name));
    const title = document.createElement('span');
    title.className = 'section-label';
    title.textContent = label;
    const badge = document.createElement('span');
    badge.className = 'section-count';
    badge.textContent = String(count);
    head.append(title, badge, icon('down', 'chevron'));
    head.setAttribute('aria-expanded', String(!collapsed.has(name)));
    sectionEl.append(head);
    if (!collapsed.has(name)) sectionEl.append(content);
    return sectionEl;
  }
  function draw() {
    const groups = new Map<string, { name: string; chats: AgyItem[]; target?: AgyItem }>(), plugins = document.createDocumentFragment();
    let pluginCount = 0, projectCount = 0;
    for (const item of items) {
      if (item.kind === 'plugin') {
        if ((item.title + ' ' + item.project).toLowerCase().includes(query)) {
          plugins.append(row(item));
          pluginCount++;
        }
        continue;
      }
      const key = item.projectId || item.project;
      if (!groups.has(key)) groups.set(key, { name: item.project, chats: [] });
      const group = groups.get(key)!;
      if (item.kind === 'project') group.target = item;
      else group.chats.push(item);
    }
    const sortedGroups = [...groups.entries()]
      .map(([key, group]) => {
        const matchesProject = group.name.toLowerCase().includes(query);
        const chats = group.chats
          .filter(item => matchesProject || item.title.toLowerCase().includes(query))
          .sort(compareAgyChats);
        return { key, group, matchesProject, chats, metrics: groupMetrics(chats) };
      })
      .filter(entry => entry.matchesProject || entry.chats.length > 0)
      .sort((a, b) => {
        if (a.metrics.hasRunning !== b.metrics.hasRunning) return Number(b.metrics.hasRunning) - Number(a.metrics.hasRunning);
        if (a.metrics.hasRunning && b.metrics.hasRunning && a.metrics.runningMax !== b.metrics.runningMax) {
          return b.metrics.runningMax - a.metrics.runningMax;
        }
        if (a.metrics.hasChats !== b.metrics.hasChats) return Number(b.metrics.hasChats) - Number(a.metrics.hasChats);
        return b.metrics.overallMax - a.metrics.overallMax;
      });
    const projects = document.createDocumentFragment();
    const recent = document.createDocumentFragment();
    for (const { key, group, chats } of sortedGroups) {
      if (key === AGY_PROJECTLESS.id) {
        for (const chat of chats) recent.append(row(chat));
        continue;
      }
      projectCount++;
      const block = document.createElement('div'), head = document.createElement('div');
      block.className = 'group'; head.className = 'group-heading';
      const groupKey = items[0].deviceId + '/' + key;
      const folder = button('row project-row', group.name, () => toggle(collapsed, groupKey));
      folder.append(icon('folder'));
      const name = document.createElement('span');
      name.className = 'name'; name.textContent = group.name; folder.append(name);
      head.append(folder);
      if (group.target) {
        const create = button('tool', '在 ' + group.name + ' 新建会话', () => open(group.target!));
        create.setAttribute('aria-label', create.title);
        create.append(icon('plus')); head.append(create);
      }
      block.append(head);
      const shown = !collapsed.has(groupKey) || Boolean(query);
      folder.setAttribute('aria-expanded', String(shown));
      if (shown) {
        const list = document.createElement('div');
        list.className = 'sessions';
        const all = expanded.has(groupKey) || Boolean(query);
        for (const item of all ? chats : chats.slice(0, 6)) list.append(row(item));
        if (!query && chats.length > 6) {
          const more = button('more', group.name, () => toggle(expanded, groupKey));
          more.textContent = all ? '收起' : '查看全部（' + chats.length + '）'; list.append(more);
        }
        block.append(list);
      }
      projects.append(block);
    }
    container.replaceChildren();
    if (pluginCount) container.append(section('插件', pluginCount, plugins));
    if (projectCount) container.append(section('项目', projectCount, projects));
    if (recent.childElementCount) container.append(section('最近', recent.childElementCount, recent));
    return Boolean(container.childElementCount);
  }
  return (entries: AgyItem[], search: string, selectedId: string) => {
    selected = selectedId;
    items = entries; query = search.trim().toLowerCase();
    return draw();
  };
}
