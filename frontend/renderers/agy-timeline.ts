import { errorMessage } from '../../shared/errors.ts';
import MarkdownIt from 'markdown-it';
import type { AskQuestionEntry, ConversationRow, DisplayCall, LiveSnapshot, PlanItem, Timing } from '../../shared/conversation.ts';
import type { AgyItem } from '../antigravity/store.ts';
import type { FileReference, Report } from './types.ts';
interface Step extends DisplayCall, Timing { key: string; exitCode?: number; hidden?: boolean; output?: string; file?: string; waitingInteraction?: boolean }
type WorkEvent = { kind: 'work'; offset: number | string; at?: number; index?: number; end?: number; entries: Step[] };
type TurnEvent = WorkEvent | (ConversationRow & { kind: 'answer' | 'system' }) | { kind: 'plan'; offset: number | string; index?: number; end?: number; at?: number; items: PlanItem[] };
interface Turn { user?: ConversationRow & { optimistic?: boolean }; events: TurnEvent[]; steps: Step[]; files: Map<string, { added: number; removed: number }>; at?: number; plan?: PlanItem[]; focus?: string }
interface Options {
  optimistic?: { text: string; at: number } | null; plugins?: AgyItem[]; onSelectPlugin?: (plugin: AgyItem) => void;
  onToast?: Report; onOpenFile?: (reference: FileReference) => void | Promise<void>; turnRail?: HTMLElement | null;
  onFork?: (stepIndex: number) => Promise<void>; forkDisabled?: boolean;
}
interface Handlers { report: Report; onToast?: Report; onOpenFile?: Options['onOpenFile'] }
const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
import { icon, relativeTime } from './agy-tree.ts';
import { escapeHtml, highlightCode, normalizeLang } from './agy-highlight.ts';
import { decodeFileHref, isLocalFile } from './file-links.ts';

const md = new MarkdownIt({ html: false, linkify: true });
md.disable('image');
md.validateLink = url => /^https?:\/\//i.test(url) || isLocalFile(url);

function fileLinkOpen(path: string) {
  const base = path.split('/').pop()!.replace(/(?:#L?\d.*|:\d.*)$/, '');
  const ext = base.includes('.') ? base.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : 'file';
  return `<button type="button" class="file-ref" data-ext="${escapeHtml(ext)}" data-path="${escapeHtml(path)}" title="查看本地文件：${escapeHtml(path)}"><span class="file-badge" aria-hidden="true"></span>`;
}

md.renderer.rules.link_open = (tokens, i) => {
  const href = String(tokens[i].attrGet('href') || '');
  if (isLocalFile(href)) {
    // File URIs retain their encoding so the host can decode the path without
    // losing the line-number fragment.
    return fileLinkOpen(decodeFileHref(href));
  }
  return '<a target="_blank" rel="noopener noreferrer" href="' + escapeHtml(href) + '">';
};

md.renderer.rules.link_close = (tokens, i) => {
  let n = i - 1;
  while (n >= 0 && tokens[n].type !== 'link_open') n--;
  return isLocalFile(String(tokens[n]?.attrGet('href') || '')) ? '</button>' : '</a>';
};

const inlineCode = md.renderer.rules.code_inline;
md.renderer.rules.code_inline = (tokens, i, options, env, renderer) => tokens[i].meta?.localFile
  ? fileLinkOpen(tokens[i].content) + '<code>' + escapeHtml(tokens[i].content) + '</code></button>'
  : inlineCode!(tokens, i, options, env, renderer);

md.core.ruler.after('inline', 'local_file_references', state => {
  for (const block of state.tokens) {
    if (block.type !== 'inline') continue;
    let linkDepth = 0;
    const children = [];
    for (const token of block.children || []) {
      if (token.type === 'link_open') linkDepth++;
      if (token.type === 'link_close') linkDepth--;
      if (!linkDepth && token.type === 'code_inline' && isLocalFile(token.content)) token.meta = { localFile: true };
      if (linkDepth || token.type !== 'text') { children.push(token); continue; }
      const pattern = /(?:^|\s)((?:file:\/\/|~\/|\.{1,2}\/|\/)[^\s<>`"'()[\]，。；！？]+)/g;
      let start = 0;
      for (const match of token.content.matchAll(pattern)) {
        const path = match[1].replace(/[.,;!?]+$/, '');
        const index = match.index + match[0].length - match[1].length;
        const prefix = new state.Token('text', '', 0); prefix.content = token.content.slice(start, index);
        const open = new state.Token('link_open', 'a', 1); open.attrSet('href', path);
        const label = new state.Token('text', '', 0); label.content = path;
        children.push(prefix, open, label, new state.Token('link_close', 'a', -1));
        start = index + path.length;
      }
      const tail = new state.Token('text', '', 0); tail.content = token.content.slice(start);
      children.push(tail);
    }
    block.children = children;
  }
});

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const rawLang = (token.info || '').trim().split(/\s+/)[0] || '';
  const lang = normalizeLang(rawLang) || 'code';
  const label = escapeHtml(rawLang || 'text');
  const highlighted = highlightCode(token.content, lang);
  return `<div class="code-block" data-lang="${escapeHtml(lang)}">`
    + `<div class="code-head">`
    + `<span class="code-lang">${label}</span>`
    + `<div class="code-actions">`
    + `<button type="button" class="code-btn" data-action="wrap" aria-pressed="false" title="切换自动换行"><svg class="icon"><use href="#i-wrap"/></svg><span>换行</span></button>`
    + `<button type="button" class="code-btn" data-action="copy" title="复制代码"><svg class="icon"><use href="#i-copy"/></svg><span>复制</span></button>`
    + `</div>`
    + `</div>`
    + `<pre class="code-body"><code>${highlighted}</code></pre>`
    + `</div>\n`;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== '') node.textContent = text;
  return node;
}

function fileButton(path: string, view: string, cls = '') {
  const button = el('button', 'file-ref ' + cls, cls ? undefined : path);
  button.type = 'button';
  button.dataset.path = path;
  button.dataset.view = view;
  button.title = (view === 'diff' ? '查看本地差异：' : '查看本地文件：') + path;
  return button;
}

function rich(text = '') {
  const node = el('div', 'markdown');
  node.innerHTML = md.render(text);
  return node;
}

function fold(key: string, title: string, open: Set<string | undefined>) {
  const box = el('details');
  box.dataset.key = key;
  box.open = open.has(key);
  box.append(el('summary', '', title));
  return box;
}

function formatClock(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

async function copyText(text: string, report?: Report, onSuccess?: () => void) {
  try {
    await navigator.clipboard.writeText(text);
    onSuccess?.();
    return true;
  } catch {
    report?.('复制失败，请检查浏览器剪贴板权限');
    return false;
  }
}

const wired = new WeakMap<HTMLElement, Handlers>();
const clickHandlers = new WeakMap<HTMLElement, (event: MouseEvent) => Promise<void>>();
export function disposeTimeline(...containers: HTMLElement[]) {
  for (const container of containers) {
    const handler = clickHandlers.get(container);
    if (handler) container.removeEventListener('click', handler);
    clickHandlers.delete(container); wired.delete(container);
    for (const node of container.querySelectorAll<HTMLElement>('button')) clearTimeout(copyTimers.get(node));
    container.replaceChildren();
  }
}
function ensureHandlers(timeline: HTMLElement, progress: HTMLElement, report: Report, onToast?: Report, onOpenFile?: Options['onOpenFile']) {
  for (const container of [timeline, progress]) {
    const registered = wired.has(container);
    wired.set(container, { report, onToast, onOpenFile });
    if (registered) continue;
    const handler = async (event: MouseEvent) => {
      const { report, onToast, onOpenFile } = wired.get(container)!;
      const codeBtn = (event.target as Element).closest<HTMLElement>('.code-btn');
      if (codeBtn) {
        const block = codeBtn.closest('.code-block');
        if (!block) return;
        const action = codeBtn.dataset.action;
        if (action === 'wrap') {
          const wrapped = block.classList.toggle('wrapped');
          codeBtn.setAttribute('aria-pressed', String(wrapped));
          return;
        }
        if (action === 'copy') {
          const code = block.querySelector('pre code')?.textContent ?? '';
          if (await copyText(code, report)) {
            const label = codeBtn.querySelector('span');
            codeBtn.classList.add('copied');
            if (label) label.textContent = '已复制';
            onToast?.('已复制代码');
            clearTimeout(copyTimers.get(codeBtn));
            copyTimers.set(codeBtn, setTimeout(() => {
              codeBtn.classList.remove('copied');
              if (label) label.textContent = '复制';
            }, 1600));
          }
        }
        return;
      }
      const fileRef = (event.target as Element).closest<HTMLElement>('.file-ref');
      if (fileRef) {
        event.preventDefault();
        const path = fileRef.dataset.path;
        if (!path) return;
        if (!onOpenFile) { report?.('文件查看暂不可用'); return; }
        try { await onOpenFile({ path, view: fileRef.dataset.view || 'file' }); }
        catch (error) { report?.(errorMessage(error)); }
        return;
      }
      const btn = (event.target as Element).closest<HTMLElement>('[data-copy-text]');
      if (btn?.dataset.copyText && await copyText(btn.dataset.copyText, report)) {
        onToast?.(btn.dataset.copyLabel || '已复制');
      }
    };
    clickHandlers.set(container, handler);
    container.addEventListener('click', handler);
  }
}

// Pages can start between a tool call and its result. Reconcile by stable step
// index after prepending a page, without pairing a result to a different call.
export function mergeLiveRows(rows: ConversationRow[], live: LiveSnapshot | null) {
  const saved = new Map(rows.filter(row => Number.isInteger(row.index)).map(row => [row.index, row]));
  const liveIndices = new Set(live?.rows.map(row => row.index));
  const merged = live ? rows.filter(row => !Number.isInteger(row.index) || row.index! < live.start || row.index! >= live.end
    || (row.images?.length && !liveIndices.has(row.index))) : [...rows];
  for (const row of live?.rows || []) {
    // Keep the persisted byte offset for pagination; step indices identify live updates.
    let persisted = saved.get(row.index);
    // Older transcripts may omit step_index. Pair one saved input with one live
    // input only when both share the exact host timestamp and message text.
    if (!persisted && row.role === '你' && row.at !== undefined) {
      const match = merged.findIndex(item => item.role === '你' && item.index === undefined
        && item.at === row.at && item.text?.trim() === row.text?.trim());
      if (match >= 0) persisted = merged.splice(match, 1)[0];
    }
    merged.push({ ...row, offset: persisted?.offset ?? row.offset, ...(row.role === '你' && persisted?.images && { images: persisted.images }) });
  }
  return merged.sort((a, b) => Number.isInteger(a.index) && Number.isInteger(b.index)
    ? a.index! - b.index! : (a.at || 0) - (b.at || 0) || Number(a.offset) - Number(b.offset));
}

export function groupTurns(rows: ConversationRow[], optimistic: Options['optimistic'] = null) {
  const source: (ConversationRow & { optimistic?: boolean })[] = optimistic
    ? [...rows, { offset: 'opt-' + optimistic.at, role: '你', text: optimistic.text, at: optimistic.at, optimistic: true }]
    : rows;
  const turns: Turn[] = [];
  let turn: Turn | undefined, group: WorkEvent | null;
  const tools = new Map<number, Step>();
  function addTurn(user?: Turn['user']) {
    turn = { user, events: [], steps: [], files: new Map(), at: user?.at };
    turns.push(turn); group = null; tools.clear();
  }
  function addTool(call: DisplayCall, row: ConversationRow, index?: number) {
    if (!group) {
      group = { kind: 'work', offset: row.index ?? row.offset, at: row.at, entries: [] };
      turn!.events.push(group);
    }
    const step = { ...call, key: Number.isInteger(index) ? 'step-' + index : row.offset + '-' + turn!.steps.length };
    group.entries.push(step);
    turn!.steps.push(step);
    if (Number.isInteger(index)) tools.set(index!, step);
    return step;
  }
  for (const row of source) {
    if (row.role === '你') { addTurn(row); continue; }
    if (!turn) addTurn();
    if (row.role === 'result') {
      const step = tools.get(row.index!) || (row.call && addTool(row.call, row, row.index));
      if (step) Object.assign(step, row.call, row);
      if (row.file) {
        const stats = turn!.files.get(row.file) || { added: 0, removed: 0 };
        stats.added += row.added || 0; stats.removed += row.removed || 0;
        turn!.files.set(row.file, stats);
      }
      continue;
    }
    if (row.calls?.length) {
      // A planner response can contain both visible commentary and tool calls.
      // Like the desktop, keep that commentary outside the collapsed tool group.
      if (row.text) {
        turn!.events.push({ ...row, kind: 'answer' });
        group = null;
      }
      row.calls.forEach((call, i) => {
        addTool(call, row, call.index ?? (Number.isInteger(row.index) ? row.index! + 1 + i : undefined));
      });
    } else {
      group = null;
      turn!.events.push({ ...row, kind: row.role === 'agy' ? 'answer' : 'system' });
    }
  }
  for (const turn of turns) {
    const completed = turn.steps.filter(step => stepState(step) === 'done');
    turn.plan = completed.findLast(step => step.plan?.length)?.plan;
    turn.focus = completed.findLast(step => typeof step.focus === 'string')?.focus;
    let anchored = false;
    turn.events = turn.events.flatMap<TurnEvent>(event => {
      if (event.kind !== 'work') return [event];
      const events: TurnEvent[] = [];
      // The desktop updates one plan at its first successful update_steps anchor.
      // update_focus is a status label, not an extra "tool completed" row.
      if (!anchored && turn.plan && event.entries.some(step => step.plan?.length && stepState(step) === 'done')) {
        events.push({ kind: 'plan', offset: event.offset, items: turn.plan });
        anchored = true;
      }
      const entries = event.entries.filter(visibleTool);
      if (entries.length) events.push({ ...event, entries });
      return events;
    });
  }
  return turns;
}

function stepState(step: Timing & { exitCode?: number }) {
  if ((Number.isInteger(step.exitCode) && step.exitCode !== 0) || /ERROR|FAILED/.test(step.state || '')) return 'failed';
  if (/CANCEL|INTERRUPT/.test(step.state || '')) return 'canceled';
  if (step.state === 'WAITING') return 'waiting';
  if (step.end || (['DONE', 'CLEARED', 'UNSPECIFIED'].includes(step.state || '') && !step.background)) return 'done';
  if (['RUNNING', 'GENERATING'].includes(step.state || '')) return 'running';
  return step.background ? 'background' : 'unknown';
}

function visibleTool(step: Step) {
  return (!step.hidden && !['update_steps', 'update_focus'].includes(step.name)) || ['failed', 'canceled'].includes(stepState(step));
}

function workLabel(steps: Step[], running: boolean, focus?: string) {
  if (running) return focus || steps.findLast(step => ['running', 'waiting'].includes(stepState(step)))?.title || steps.at(-1)?.title || '正在处理';
  const commands = steps.filter(step => step.command || /command|terminal/.test(step.name));
  const edits = steps.filter(step => step.file || /edit|write|replace/.test(step.name));
  const files = steps.filter(step => !commands.includes(step) && !edits.includes(step));
  if (steps.length === 1) {
    const state = stepState(steps[0]);
    const prefix = state === 'failed' ? '失败：' : state === 'canceled' ? '已取消：' : commands.length ? '已运行 ' : edits.length ? '已编辑 ' : '已查看 ';
    return prefix + steps[0].title;
  }
  return [files.length && '已浏览文件', commands.length && '运行命令', edits.length && '编辑文件'].filter(Boolean).join('，');
}

function planCard(items: PlanItem[], running: boolean, compact = false) {
  const card = el('div', compact ? 'plan-card compact' : 'plan-card');
  const list = el('ol', 'plan-list');
  list.setAttribute('aria-label', `任务计划，已完成 ${items.filter(item => item.status === 'done').length}/${items.length} 项`);
  for (const item of items) {
    const row = el('li', 'plan-item ' + item.status);
    row.dataset.status = item.status;
    const mark = el('span', 'plan-icon');
    mark.setAttribute('aria-hidden', 'true');
    if (item.status === 'done') mark.append(icon('check'));
    else if (item.status === 'failed') mark.append(icon('x'));
    else if (item.status === 'in_progress') {
      mark.classList.add(running ? 'plan-working' : 'plan-paused');
      if (running) mark.append(el('i'), el('i'), el('i'), el('i'));
    }
    row.title = item.title;
    row.append(mark, el('span', 'plan-title', item.title));
    list.append(row);
  }
  card.append(list);
  return card;
}

function parseOutputAnswers(output?: string): string[] {
  if (!output) return [];
  const matches = [...output.matchAll(/^A(\d+):\s*(.+)$/gm)];
  const result: string[] = [];
  for (const m of matches) {
    const idx = Number(m[1]) - 1;
    if (idx >= 0) result[idx] = m[2].trim();
  }
  return result;
}

function askQuestionCard(questions: AskQuestionEntry[], output?: string, waiting?: boolean) {
  const card = el('div', 'ask-card' + (waiting ? ' waiting' : ''));
  const head = el('div', 'ask-head');
  head.append(icon('sliders'), el('span', '', `${questions.length} questions`));
  card.append(head);
  const parsed = parseOutputAnswers(output);
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const row = el('div', 'ask-item');
    row.append(el('p', 'ask-q', q.question));
    const selectedTexts = (q.selectedOptionIds || [])
      .map(id => q.options.find(o => o.id === id)?.text || id)
      .filter(Boolean);
    const answer = q.skipped
      ? '已跳过'
      : [...selectedTexts, q.writeInResponse].filter(Boolean).join(' · ') || parsed[i] || (waiting ? '等待回答…' : '');
    if (answer) row.append(el('p', 'ask-a', answer));
    card.append(row);
  }
  return card;
}

function stepLine(step: Step, open: Set<string | undefined>, scope: string) {
  if (step.name === 'ask_question' && step.questions?.length) {
    return askQuestionCard(step.questions, step.output, step.waitingInteraction || stepState(step) === 'waiting');
  }
  const state = stepState(step);
  const hasDetail = step.command || step.path || step.output;
  const line = el(hasDetail ? 'summary' : 'div', 'step ' + state);
  const badge = el('span', 'step-icon');
  if (state === 'done') badge.append(icon('check'));
  else if (state === 'failed' || state === 'canceled') badge.append(icon('x'));
  else badge.append(el('i'));
  line.append(badge, el('span', 'step-title', step.title));
  const ms = (step.end ?? NaN) - (step.started ?? step.at ?? NaN);
  const status = { failed: '失败', canceled: '已取消', waiting: '等待确认', done: '已完成', running: '执行中', unknown: '等待结果', background: '已转入后台' }[state];
  line.title = step.name + ' · ' + status;
  line.append(el('small', '', Number.isFinite(ms) ? (ms / 1000).toFixed(1) + 's' : status));
  if (!hasDetail) return line;
  const box = fold(scope + '-step-' + step.key, '', open);
  box.className = 'tool-step';
  box.replaceChildren(part('summary', [step.title, state, ms], line));
  const detail = el('div', 'step-detail');
  for (const [label, text] of [['命令', step.command], ['文件', step.path], ['输出', step.output]] as const) {
    if (!text) continue;
    const content = label === '文件' ? fileButton(text, 'file') : el('pre', '', text);
    detail.append(part(label, label, el('small', '', label)), part(label + '-content', text, content));
  }
  box.append(part('detail', [step.command, step.path, step.output], detail, true));
  return part(step.key, step, box, true);
}

function changedFiles(turn: Turn, open: Set<string | undefined>) {
  const files = [...turn!.files];
  let added = 0, removed = 0;
  for (const [, stats] of files) { added += stats.added; removed += stats.removed; }
  const box = fold('files-' + (turn.user?.offset ?? turn.events[0]?.offset), files.length + ' 个文件已更改', open);
  box.className = 'changes';
  box.firstElementChild!.append(el('span', 'added', ' +' + added), el('span', 'removed', ' −' + removed));
  for (const [path, stats] of files) {
    const file = fileButton(path, 'diff', 'changed-file');
    const name = el('span', 'changed-name', path.split('/').pop() || path);
    const diff = el('small', '');
    diff.append(el('span', 'added', '+' + stats.added + ' '), el('span', 'removed', '−' + stats.removed));
    file.append(name, diff);
    box.append(file);
  }
  return box;
}

function turnKey(turn: Turn, index: number) {
  if (Number.isInteger(turn.user?.index)) return 'input-' + turn.user!.index;
  if (turn.user?.offset != null) return String(turn.user.offset);
  if (turn.events[0]?.offset != null) return 'pre-' + turn.events[0].offset;
  return 'turn-' + index;
}

function turnSignature(turn: Turn, activeRunning: boolean) {
  // Equal-length corrections to streamed text/output are still real updates.
  return JSON.stringify([turn.user, turn.events, [...turn!.files], turn.focus, activeRunning]);
}

const renderedParts = new WeakMap<Element, { key: string; sig: string; container: boolean }>();
function part<T extends Element>(key: string, value: unknown, node: T, container = false) {
  renderedParts.set(node, { key, sig: JSON.stringify(value), container });
  return node;
}

// Keep unchanged nodes attached: removing/reinserting a whole turn loses text
// selection, focus and the reader's position inside expanded tool output.
function syncParts(parent: Element, nextNodes: Element[]) {
  const existing = new Map([...parent.children].map(node => [renderedParts.get(node)?.key, node]));
  const nodes = nextNodes.map(next => {
    const info = renderedParts.get(next), prev = info && existing.get(info.key);
    if (!prev || !info) return next;
    const old = renderedParts.get(prev)!;
    if (old.sig === info.sig) return prev;
    if (prev.tagName === 'PRE' && next.tagName === 'PRE') {
      const { scrollTop, scrollLeft } = prev;
      prev.textContent = next.textContent;
      prev.scrollTop = scrollTop; prev.scrollLeft = scrollLeft;
      renderedParts.set(prev, info);
      return prev;
    }
    if (!old.container || !info.container) return next;
    prev.className = next.className;
    syncParts(prev, [...next.children]);
    renderedParts.set(prev, info);
    return prev;
  });
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null);
  });
  while (parent.children.length > nodes.length) parent.removeChild(parent.lastElementChild!);
}

function renderTurn(key: string, sig: string, turn: Turn, open: Set<string | undefined>, report: Report, activeRunning: boolean, { onToast, onFork, forkDisabled }: Options) {
  const article = el('article', 'turn');
  article.dataset.turnKey = key;
  renderedParts.set(article, { key, sig, container: true });
  if (turn.user) {
    const { images, text, optimistic } = turn.user;
    if (images?.length) {
      const group = el('div', 'agy-user-images');
      for (const [i, path] of images.entries()) {
        const button = fileButton(path, 'preview', 'agy-user-image');
        button.title = `查看图片 ${i + 1}`;
        button.setAttribute('aria-label', button.title);
        button.append(el('span', '', '图片'));
        group.append(button);
      }
      article.append(part('images', images, group));
    }
    if (text || optimistic) article.append(part('user', [text, optimistic], el('div', 'user-bubble' + (optimistic ? ' optimistic' : ''), text)));
  }
  for (const [i, event] of turn.events.entries()) {
    const eventKey = event.kind + '-' + (event.index ?? event.offset);
    if (event.kind === 'work') {
      const running = activeRunning && (i === turn.events.length - 1 || event.entries.some(step => stepState(step) === 'running'));
      const box = fold('work-' + event.offset, workLabel(event.entries, running, turn.focus), open);
      box.className = 'execution' + (running ? ' is-active' : '');
      part('summary', box.firstElementChild!.textContent, box.firstElementChild!);
      for (const step of event.entries) {
        const node = stepLine(step, open, 'timeline');
        box.append(renderedParts.has(node) ? node : part(step.key, step, node));
      }
      article.append(part(eventKey, [event, running, turn.focus], box, true));
    } else if (event.kind === 'plan') {
      article.append(part(eventKey, [event.items, activeRunning], planCard(event.items, activeRunning)));
    } else if (event.kind === 'system') {
      const box = fold('system-' + event.offset, event.title || '通知', open);
      box.className = 'system-event'; box.append(rich(event.text)); article.append(part(eventKey, event, box));
    } else {
      const body = rich(event.text);
      body.classList.toggle('streaming', activeRunning && ['RUNNING', 'GENERATING'].includes(event.state || ''));
      article.append(part(eventKey, [event, activeRunning], body));
    }
  }
  if (turn!.files.size) article.append(part('files', [...turn!.files], changedFiles(turn, open)));
  if (activeRunning) {
    const current = turn.steps.findLast(step => ['running', 'waiting'].includes(stepState(step)));
    const working = el('div', 'working-status', turn.user?.optimistic ? '正在发送…' : turn.focus || current?.title || '正在思考…');
    working.setAttribute('role', 'status');
    article.append(part('working', working.textContent, working));
  }
  const reply = turn.events.findLast(e => e.kind === 'answer');
  if (reply?.kind === 'answer' && !activeRunning) {
    const actions = el('div', 'reply-actions'), copy = el('button', 'tool copy-reply');
    copy.type = 'button'; copy.title = '复制回复'; copy.setAttribute('aria-label', copy.title);
    const label = el('span', '', '复制');
    copy.append(icon('copy'), label);
    copy.onclick = async () => {
      if (await copyText(reply.text || '', report)) {
        copy.classList.add('copied');
        label.textContent = '已复制';
        onToast?.('已复制回复');
        clearTimeout(copyTimers.get(copy));
        copyTimers.set(copy, setTimeout(() => { copy.classList.remove('copied'); label.textContent = '复制'; }, 1600));
      }
    };
    actions.append(copy);
    const index = reply.index;
    if (onFork && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0) {
      const fork = el('button', 'tool fork-reply');
      fork.type = 'button';
      fork.title = '从这条回复分叉到新聊天';
      fork.disabled = Boolean(forkDisabled);
      fork.append(icon('branch'), el('span', '', '分叉聊天'));
      fork.onclick = () => void onFork(index);
      actions.append(fork);
    }
    if (reply.at) {
      const time = el('time', '', relativeTime(reply.at));
      time.dateTime = new Date(reply.at).toISOString(); time.title = new Date(reply.at).toLocaleString();
      actions.append(time);
    }
    article.append(part('actions', [reply, Boolean(onFork), forkDisabled], actions));
  }
  return article;
}

function collectSummary(turns: Turn[]) {
  const latest = turns.at(-1);
  if (!latest) return null;
  const diffSource = latest.files.size ? [latest] : turns;
  const filesMap = new Map<string, { added: number; removed: number }>();
  for (const t of diffSource) {
    for (const [path, stats] of t.files) {
      const cur = filesMap.get(path) || { added: 0, removed: 0 };
      cur.added += stats.added;
      cur.removed += stats.removed;
      filesMap.set(path, cur);
    }
  }
  let added = 0, removed = 0;
  for (const s of filesMap.values()) { added += s.added; removed += s.removed; }

  const referenced = new Set<string>();
  const refSource = latest.steps.some(s => s.path) || latest.files.size ? [latest] : turns;
  for (const t of refSource) {
    for (const p of t.files.keys()) referenced.add(p);
    for (const s of t.steps) if (s.path) referenced.add(s.path);
  }

  const commands = latest.steps.filter(s => s.command);
  return { latest, filesMap, added, removed, referenced: [...referenced], commands };
}

function renderOverviewRow(key: string, iconName: string, label: string, badgeNode: HTMLElement | null, open: Set<string | undefined>, items: HTMLElement[]) {
  const box = el('details', 'overview-row');
  box.dataset.key = key;
  box.open = open.has(key);
  const summary = el('summary', 'overview-summary');
  summary.append(icon(iconName), el('span', 'overview-label', label));
  if (badgeNode) summary.append(badgeNode);
  box.append(summary);
  const body = el('div', 'overview-items');
  body.append(...items);
  box.append(body);
  return box;
}

function renderTurnRail(rail: HTMLElement | null | undefined, turns: Turn[], timeline: HTMLElement) {
  if (!rail) return;
  if (turns.length < 2) {
    rail.hidden = true;
    rail.replaceChildren();
    return;
  }
  rail.hidden = false;
  const sig = turns.map((t, i) => turnKey(t, i) + ':' + (t.user?.text?.slice(0, 24) || '')).join('|');
  if (rail.dataset.sig === sig) return;
  rail.dataset.sig = sig;
  const dots = turns.map((turn, index) => {
    const key = turnKey(turn, index);
    const btn = el('button', 'rail-dot');
    btn.type = 'button';
    btn.dataset.turnKey = key;
    const preview = (turn.user?.text || '').replace(/\s+/g, ' ').trim();
    btn.title = preview ? preview.slice(0, 60) + (preview.length > 60 ? '…' : '') : '第 ' + (index + 1) + ' 轮';
    btn.setAttribute('aria-label', btn.title);
    btn.onclick = () => {
      const target = [...timeline.children].find(node => (node as HTMLElement).dataset.turnKey === key);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    return btn;
  });
  rail.replaceChildren(...dots);
}

export function renderTimeline(timeline: HTMLElement, progress: HTMLElement, rows: ConversationRow[], status: string, report: Report, options: Options = {}) {
  const { optimistic = null, plugins = [], onSelectPlugin, onToast, onOpenFile, turnRail } = options;
  ensureHandlers(timeline, progress, report, onToast, onOpenFile);
  const open = new Set([...timeline.querySelectorAll<HTMLElement>('details[open]'), ...progress.querySelectorAll<HTMLElement>('details[open]')].map(n => n.dataset.key));
  const turns = groupTurns(rows, optimistic);
  const isRunning = status === 'CASCADE_RUN_STATUS_RUNNING' || Boolean(optimistic);

  const existing = new Map([...timeline.children].map(node => [(node as HTMLElement).dataset.turnKey, node]));
  const nextNodes = turns.map((turn, index) => {
    const key = turnKey(turn, index);
    const isLast = index === turns.length - 1;
    const activeRunning = isLast && isRunning;
    const sig = turnSignature(turn, activeRunning) + (options.onFork ? options.forkDisabled ? ':locked' : ':fork' : '');
    const prev = existing.get(key);
    if (prev && renderedParts.get(prev)?.sig === sig) return prev;
    return renderTurn(key, sig, turn, open, report, activeRunning, options);
  });

  syncParts(timeline, nextNodes);

  renderTurnRail(turnRail, turns, timeline);

  const summary = collectSummary(turns);
  const pluginSig = plugins.map(p => p.id + ':' + p.title).join(',');
  const progressSig = summary
    ? JSON.stringify([status, turns.length, [...summary.filesMap], summary.referenced, summary.latest.steps, summary.latest.plan, summary.latest.focus, pluginSig])
    : `empty:${pluginSig}`;
  if (progress.dataset.sig === progressSig) return;
  progress.dataset.sig = progressSig;

  progress.replaceChildren();
  if (!summary && !plugins.length) {
    progress.append(el('p', 'empty-progress', '暂无执行记录'));
    return;
  }

  const list = el('section', 'overview-list');
  if (summary?.filesMap.size) {
    const diffBadge = el('span', 'overview-metric');
    diffBadge.append(el('span', 'added', '+' + summary.added), ' ', el('span', 'removed', '−' + summary.removed));
    const items = [...summary.filesMap].map(([path, stats]) => {
      const btn = fileButton(path, 'diff', 'overview-item');
      const name = el('span', 'overview-item-name', path.split('/').pop() || path);
      const counts = el('small', '');
      counts.append(el('span', 'added', '+' + stats.added + ' '), el('span', 'removed', '−' + stats.removed));
      btn.append(name, counts);
      return btn;
    });
    list.append(renderOverviewRow('ov-review', 'diff', '审查', diffBadge, open, items));
  }
  if (summary?.referenced.length) {
    const items = summary.referenced.map(path => {
      const btn = fileButton(path, 'file', 'overview-item');
      btn.append(el('span', 'overview-item-name', path.split('/').pop() || path), el('small', '', '查看'));
      return btn;
    });
    list.append(renderOverviewRow('ov-files', 'file', '文件', el('span', 'overview-count', String(summary.referenced.length)), open, items));
  }
  if (summary?.commands.length) {
    const items = summary.commands.map(step => {
      const btn = el('button', 'overview-item');
      btn.type = 'button';
      btn.title = '点击复制命令：' + step.command;
      btn.dataset.copyText = step.command!;
      btn.dataset.copyLabel = '已复制命令';
      const cmd = el('span', 'overview-item-name mono', step.command!.split('\n')[0]);
      const st = stepState(step);
      const code = el('small', st === 'failed' ? 'removed' : '', Number.isInteger(step.exitCode) ? 'exit ' + step.exitCode : st === 'running' ? '运行中' : '✓');
      btn.append(cmd, code);
      return btn;
    });
    list.append(renderOverviewRow('ov-term', 'terminal', '终端', el('span', 'overview-count', String(summary.commands.length)), open, items));
  }
  if (plugins.length) {
    const items = plugins.map(plugin => {
      const btn = el('button', 'overview-item');
      btn.type = 'button';
      btn.append(el('span', 'overview-item-name', plugin.title), el('small', '', '打开'));
      btn.onclick = () => onSelectPlugin?.(plugin);
      return btn;
    });
    list.append(renderOverviewRow('ov-plugins', 'plugin', '插件', el('span', 'overview-count', String(plugins.length)), open, items));
  }
  if (list.childElementCount) progress.append(list);

  if (!summary) return;
  const latest = summary.latest;
  const steps = latest.steps;
  const background = steps.filter(s => s.background);
  if (background.length) {
    const tasks = fold('background', '后台任务  ' + background.length, open);
    tasks.className = 'overview-bg';
    for (const step of background) tasks.append(stepLine(step, open, 'background'));
    progress.append(tasks);
  }
  const section = el('section', 'overview-progress');
  const head = el('div', 'section-caption');
  head.append(el('strong', '', '任务进度'), el('span', '', String(steps.length)));
  section.append(head);

  const finalEvent = latest.events.at(-1);
  const finalState = stepState((finalEvent?.kind === 'work' ? finalEvent.entries.at(-1) : undefined) || finalEvent || steps.at(-1) || {});
  const idleState = ['failed', 'canceled'].includes(finalState) ? finalState : 'done';
  const stateKey = ({ CASCADE_RUN_STATUS_IDLE: idleState, CASCADE_RUN_STATUS_RUNNING: 'running', CASCADE_RUN_STATUS_CANCELING: 'canceling' } as Record<string, string>)[status] || 'idle';
  const stateLabel = ({ done: '已完成', failed: '执行失败', canceled: '已取消', running: '执行中', canceling: '正在取消', idle: '执行记录' } as Record<string, string>)[stateKey];
  const banner = el('div', 'run-state');
  const ring = el('span', 'state-ring ' + stateKey);
  if (stateKey === 'done') ring.append(icon('check'));
  else if (stateKey === 'failed' || stateKey === 'canceled') ring.append(icon('x'));
  else if (stateKey === 'running' || stateKey === 'canceling') ring.append(el('i', 'spinner-arc'));
  else ring.append(el('i', 'state-dot'));
  banner.append(ring, el('b', '', isRunning && latest.focus ? latest.focus : stateLabel));
  section.append(banner);

  if (latest.plan?.length) section.append(planCard(latest.plan, isRunning, true));
  const visibleSteps = steps.filter(visibleTool);
  const previous = latest.plan?.length ? visibleSteps : visibleSteps.slice(0, -4);
  if (previous.length) {
    const more = fold('earlier-steps', latest.plan?.length ? '工具调用详情 · ' + previous.length : '查看之前的 ' + previous.length + ' 步', open);
    for (const step of previous) more.append(stepLine(step, open, 'progress'));
    section.append(more);
  }
  if (!latest.plan?.length) for (const step of visibleSteps.slice(-4)) section.append(stepLine(step, open, 'progress'));
  const end = Math.max(0, ...latest.events.map(e => e.end || e.at || 0), ...steps.map(s => s.end || 0));
  const foot = el('div', 'progress-foot');
  foot.append(el('span', '', '工具调用 ' + steps.length));
  const clock = formatClock(end - (latest.at ?? NaN));
  if (clock) foot.append(el('span', '', '用时 ' + clock));
  section.append(foot);
  progress.append(section);
}
