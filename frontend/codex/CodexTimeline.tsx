import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import MarkdownIt from 'markdown-it';
import { CODEX_INLINE_PREFIX, splitMentionedFiles, type CodexFileChangeSummary, type CodexMessage, type CodexTurnInfo } from '../../shared/codex.ts';
import { isImageMime } from '../../shared/attachments.ts';
import { previewFormat } from '../../shared/file-types.ts';
import { highlightCode, escapeHtml } from '../renderers/agy-highlight.ts';
import { Icon } from '../components/Icon.tsx';
import { useClipboard } from '../ui/clipboard.ts';
import { useSmoothText } from '../ui/smooth-text.ts';
import { decodeFileHref, isLocalFile } from '../renderers/file-links.ts';
import { citationOpen } from './file-citation.ts';
import { loadPreview } from '../renderers/agy-file-transfer.ts';
import { errorMessage } from '../../shared/errors.ts';
import type { AgentCaller } from '../renderers/types.ts';
import { messageMemory } from '../../shared/codex-message-metadata.ts';
import { MessageActions, type ForkMessage } from './MessageActions.tsx';
import {
  buildTurns, explorationLines, groupIcon, groupSummary, isExploration, isGroupable, liveHeader,
  rowKind, stripCitationTokens, thoughtLabel, workedForLabel, type ActivityIcon, type Entry,
  type LiveHeader, type TurnFileEdit, type TurnView,
} from './timeline-model.ts';

export type OpenFile = (path: string, view?: 'file' | 'diff' | 'preview') => void;

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
// "README.md" is not a website: only scheme or www links are auto-linked.
markdown.linkify.set({ fuzzyLink: false });
markdown.validateLink = url => /^(?:https?:|mailto:)/i.test(url) || isLocalFile(url);
// A local link renders as a Codex App file citation; its label is replaced by the file name.
markdown.core.ruler.after('inline', 'codex_file_citations', state => {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue;
    const children = [];
    let skipping = false;
    for (const token of block.children) {
      if (token.type === 'link_open' && isLocalFile(String(token.attrGet('href') || ''))) {
        token.meta = { ...token.meta, citation: decodeFileHref(String(token.attrGet('href'))) };
        children.push(token);
        skipping = true;
        continue;
      }
      if (skipping && token.type === 'link_close') { token.meta = { ...token.meta, citation: true }; skipping = false; }
      else if (skipping) continue;
      children.push(token);
    }
    block.children = children;
  }
});
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index];
  if (typeof token.meta?.citation === 'string') return citationOpen(token.meta.citation);
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.link_close = (tokens, index, options, _env, renderer) => (
  tokens[index].meta?.citation ? '</button>' : renderer.renderToken(tokens, index, options));
const defaultFence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const rawInfo = token.info.trim().split(/\s+/)[0] || '';
  const langLabel = escapeHtml(rawInfo || 'text');
  const header = `<div class="cx-code-header"><span>${langLabel}</span><button type="button" data-copy-code>复制代码</button></div>`;
  if (!rawInfo) return `<div class="cx-code-block">${header}${defaultFence(tokens, index, options, env, renderer)}</div>`;
  return `<div class="cx-code-block">${header}<pre><code class="language-${langLabel}">${highlightCode(token.content, rawInfo)}</code></pre></div>`;
};

const running = (row: CodexMessage) => row.status === 'inProgress';
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
const previewCaller = createContext<AgentCaller | undefined>(undefined);

function Markdown({ text, className = '', onOpenFile }: { text: string; className?: string; onOpenFile?: OpenFile }) {
  const { copy } = useClipboard();
  const clean = useMemo(() => stripCitationTokens(text), [text]);
  const html = useMemo(() => markdown.render(clean), [clean]);
  return (
    <div
      className={`cx-markdown markdown-body ${className}`}
      onClick={event => {
        const cite = (event.target as HTMLElement).closest<HTMLButtonElement>('.cx-cite');
        if (cite) {
          event.preventDefault();
          if (cite.dataset.path) onOpenFile?.(cite.dataset.path);
          return;
        }
        const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy-code]');
        const code = button?.closest('.cx-code-block')?.querySelector('pre code');
        if (!button || !code) return;
        void copy(code.textContent || '', '代码已复制').then(() => {
          button.textContent = '已复制';
          setTimeout(() => { if (button.isConnected) button.textContent = '复制代码'; }, 1600);
        });
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** Height + opacity disclosure (Codex App: 0.3s cubic(.19,1,.22,1) open, 0.15s close). Content mounts on first open. */
export function Disclosure({
  summary, children, className = '', defaultOpen = false, chevron = 'hover',
}: { summary: ReactNode; children: ReactNode; className?: string; defaultOpen?: boolean; chevron?: 'hover' | 'always' }) {
  const [open, setOpen] = useState(defaultOpen);
  const [visited, setVisited] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={`cx-disc ${className}`} data-state={open ? 'open' : 'closed'}>
      <button
        type="button"
        className={`cx-disc-trigger chevron-${chevron}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => { setVisited(true); setOpen(value => !value); }}
      >
        {summary}
        <Icon name="chevron" size={12} className="cx-disc-chevron" />
      </button>
      <div id={id} className="cx-disc-panel" inert={!open}>
        <div className="cx-disc-inner">{visited && children}</div>
      </div>
    </div>
  );
}

function Shimmer({ children }: { children: ReactNode }) {
  return <span className="cx-shimmer">{children}</span>;
}

/** Activity icon in the Codex App icon slot before a row label. */
function RowIcon({ name }: { name: ActivityIcon }) {
  return <Icon name={name} size={15} className="cx-row-icon" />;
}

// ---- Tools ----

function commandParts(row: CodexMessage) {
  let command = row.command || '';
  let output = row.text;
  if (!command) {
    // Saved history rows carry "command\noutput".
    const newline = output.indexOf('\n');
    command = newline < 0 ? output : output.slice(0, newline);
    output = newline < 0 ? '' : output.slice(newline + 1);
  } else {
    if (output.startsWith(command)) output = output.slice(command.length).replace(/^\n/, '');
    if (row.status && output.startsWith(row.status)) output = output.slice(row.status.length).replace(/^\n/, '');
  }
  return { command, output };
}

function execFooter(row: CodexMessage) {
  if (running(row)) return '';
  if (typeof row.exitCode === 'number') return row.exitCode === 0 ? '成功' : `退出码 ${row.exitCode}`;
  if (row.status === 'completed') return '成功';
  if (row.status && row.status !== 'inProgress') return '已停止';
  return '';
}

function ShellCard({ row }: { row: CodexMessage }) {
  const { command, output } = commandParts(row);
  const { copy, copied } = useClipboard();
  const footer = execFooter(row);
  return (
    <div className="cx-exec-card">
      <div className="cx-exec-head">
        <span>Shell</span>
        <button type="button" className="cx-exec-copy" aria-label="复制命令" title="复制命令" onClick={() => void copy(command, '命令已复制')}>
          <Icon name={copied ? 'check' : 'copy'} size={13} />
        </button>
      </div>
      <pre className="cx-exec-body"><span className="cx-exec-prompt">$ {command}</span>{output && `\n${output.replace(/\n$/, '')}`}</pre>
      {footer && <div className={`cx-exec-foot${footer === '成功' ? '' : ' failed'}`}>{footer}</div>}
    </div>
  );
}

function ExecRow({ row }: { row: CodexMessage }) {
  const { command } = commandParts(row);
  const live = running(row);
  return (
    <Disclosure
      className="cx-tool-row"
      summary={
        <span className="cx-row-label">
          <RowIcon name="console" />
          <span className="cx-row-text">{live ? <><Shimmer>正在运行</Shimmer> {command}</> : <>已运行 {command}</>}</span>
        </span>
      }
    >
      <ShellCard row={row} />
    </Disclosure>
  );
}

function ExplorationRow({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: OpenFile }) {
  const lines = explorationLines(row);
  const live = running(row);
  return (
    <div className="cx-explore">
      {lines.map(({ action, icon, text }, index) => {
        const label = <><RowIcon name={icon} /><span className="cx-row-text">{live && index === lines.length - 1 ? <Shimmer>{text}</Shimmer> : text}</span></>;
        return action.type === 'read' && action.path && onOpenFile ? (
          <button key={index} type="button" className="cx-explore-line link" title={action.path} onClick={() => onOpenFile(action.path!, 'file')}>
            {label}
          </button>
        ) : (
          <div key={index} className="cx-explore-line" title={action.path || action.command}>{label}</div>
        );
      })}
    </div>
  );
}

function DiffLines({ diff }: { diff: string }) {
  let left = 0, right = 0;
  return (
    <>
      {diff.split('\n').map((line, index) => {
        const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        let cls = 'ctx', l: number | string = '', r: number | string = '';
        if (hunk) { left = Number(hunk[1]); right = Number(hunk[2]); cls = 'hunk'; }
        else if (/^(?:diff |index |--- |\+\+\+ |new file|deleted file)/.test(line)) cls = 'meta';
        else if (line.startsWith('+')) { cls = 'add'; r = right++; }
        else if (line.startsWith('-')) { cls = 'del'; l = left++; }
        else if (line.startsWith(' ')) { l = left++; r = right++; }
        return (
          <div key={index} className={`cx-diff-line ${cls}`}>
            <span className="cx-diff-num" aria-hidden="true">{l}</span>
            <span className="cx-diff-num" aria-hidden="true">{r}</span>
            <span className="cx-diff-text">{line}</span>
          </div>
        );
      })}
    </>
  );
}

const MAX_DIFF_PREVIEW = 120_000;

function FileChangeRow({ change, live, onOpenFile }: { change: CodexFileChangeSummary; live: boolean; onOpenFile?: OpenFile }) {
  const created = change.kind === 'add', deleted = change.kind === 'delete';
  const verb = live ? (created ? '正在创建' : '正在编辑') : created ? '已创建' : deleted ? '文件已删除' : '已编辑的文件';
  return (
    <Disclosure
      className="cx-tool-row cx-file-row"
      summary={
        <span className="cx-row-label">
          <RowIcon name="pencil" />
          {live ? <Shimmer>{verb}</Shimmer> : verb}
          <span className="cx-file-name" title={change.path}>{created && <span className="cx-new-dot" aria-label="新文件" />}{basename(change.path)}</span>
          {(change.additions > 0 || change.deletions > 0) && (
            <span className="cx-diff-stats">
              <span className="cx-stat-add">+{change.additions}</span>
              <span className="cx-stat-del">−{change.deletions}</span>
            </span>
          )}
        </span>
      }
    >
      <div className="cx-diff-card">
        <div className="cx-diff-head">
          <span className="cx-diff-path" title={change.path}>{change.path}</span>
          {onOpenFile && <button type="button" className="cx-diff-open-btn" onClick={() => onOpenFile(change.path, 'diff')}>查看完整 Diff</button>}
        </div>
        {!change.diff ? <p className="cx-diff-empty">无文本差异内容</p>
          : change.diff.length > MAX_DIFF_PREVIEW ? <p className="cx-diff-empty">Diff 过大，无法预览</p>
            : <div className="cx-diff-body"><DiffLines diff={change.diff} /></div>}
      </div>
    </Disclosure>
  );
}

/** A finished thought: "已思考 5秒", collapsed; expanding shows its summary. */
function ThoughtRow({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: OpenFile }) {
  return (
    <Disclosure className="cx-tool-row cx-thought" summary={<span className="cx-row-label"><span className="cx-row-text">{thoughtLabel(row)}</span></span>}>
      <Markdown className="cx-thought-body" text={row.text} onOpenFile={onOpenFile} />
    </Disclosure>
  );
}

function ToolRow({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: OpenFile }) {
  const kind = rowKind(row), live = running(row);
  if (kind === 'reasoning') return <ThoughtRow row={row} onOpenFile={onOpenFile} />;
  if (kind === 'command') return isExploration(row.actions) ? <ExplorationRow row={row} onOpenFile={onOpenFile} /> : <ExecRow row={row} />;
  if (kind === 'fileChange') {
    if (!row.changes?.length) {
      return <div className="cx-explore-line"><RowIcon name="pencil" /><span className="cx-row-text">{live ? <Shimmer>正在编辑文件</Shimmer> : '已编辑的文件'}</span></div>;
    }
    return <>{row.changes.map((change, index) => <FileChangeRow key={`${change.path}:${index}`} change={change} live={live} onOpenFile={onOpenFile} />)}</>;
  }
  if (kind === 'webSearch') {
    return (
      <div className="cx-explore-line">
        <RowIcon name="search" />
        <span className="cx-row-text">{live ? <Shimmer>正在搜索网页</Shimmer> : '已搜索网页'} {row.query && <span className="cx-row-faint">{row.query}</span>}</span>
      </div>
    );
  }
  const name = row.toolName || row.text || '工具';
  return (
    <div className="cx-explore-line">
      <RowIcon name="wrench" />
      <span className="cx-row-text">{live ? <Shimmer>正在调用</Shimmer> : '已调用'} <span className="cx-row-faint">{name}</span></span>
    </div>
  );
}

/**
 * The live header holds each label for at least 1s, keeps the last active
 * label while Codex is between tools, and shows "处理中" only after 1s with
 * nothing else to show (Codex App agent-activity header).
 */
function useSteadyHeader(header: LiveHeader) {
  const [shown, setShown] = useState<LiveHeader | null>(null);
  const [late, setLate] = useState(false);
  const since = useRef(0);
  useLayoutEffect(() => {
    if (header.between || shown?.key === header.key) return;
    const apply = () => {
      since.current = Date.now();
      setShown(previous => ({ ...header, icon: header.icon ?? previous?.icon ?? null }));
    };
    const wait = shown ? 1000 - (Date.now() - since.current) : 0;
    if (wait <= 0) { apply(); return; }
    const timer = setTimeout(apply, wait);
    return () => clearTimeout(timer);
  }, [header, shown]);
  useEffect(() => {
    if (!header.between || shown) { setLate(false); return; }
    const timer = setTimeout(() => setLate(true), 1000);
    return () => clearTimeout(timer);
  }, [header.between, shown]);
  if (!header.between) return shown && shown.key !== header.key ? shown : { ...header, icon: header.icon ?? shown?.icon ?? null };
  return shown ?? (late ? header : null);
}

function LiveGroupLabel({ header }: { header: LiveHeader }) {
  const shown = useSteadyHeader(header);
  if (!shown) return <span className="cx-row-label" aria-hidden="true" />;
  return (
    <span className="cx-row-label" role="status">
      <RowIcon name={shown.icon ?? 'wrench'} />
      <span className="cx-row-text"><Shimmer>{shown.label}</Shimmer></span>
    </span>
  );
}

function ToolGroup({ rows, live, onOpenFile }: { rows: CodexMessage[]; live?: LiveHeader; onOpenFile?: OpenFile }) {
  const summary = live ? <LiveGroupLabel header={live} /> : (
    <span className="cx-row-label">
      <RowIcon name={groupIcon(rows)} />
      <span className="cx-row-text">{groupSummary(rows)}</span>
    </span>
  );
  return (
    <Disclosure className="cx-tool-group" summary={summary}>
      <div className="cx-tool-group-body">
        {rows.map(row => <ToolRow key={row.id} row={row} onOpenFile={onOpenFile} />)}
      </div>
    </Disclosure>
  );
}

// ---- Messages ----

function CopyButton({ text, label = '复制消息' }: { text: string; label?: string }) {
  const { copy, copied, error } = useClipboard();
  return (
    <>
      <button type="button" className="icon-button" aria-label={label} title={error || label} onClick={() => void copy(text)}>
        <Icon name={copied ? 'check' : 'copy'} size={15} />
      </button>
      <span className="sr-only" role="status">{copied}</span>
    </>
  );
}

function MessageImage({ path, onOpenFile }: { path: string; onOpenFile?: OpenFile }) {
  const call = useContext(previewCaller), button = useRef<HTMLButtonElement>(null);
  const [src, setSrc] = useState(''), [failure, setFailure] = useState('');
  const name = basename(path);
  useEffect(() => {
    setSrc('');
    setFailure('');
    if (!call || !button.current) return;
    const controller = new AbortController();
    let url = '';
    const load = () => {
      void loadPreview(path, call, controller.signal).then(image => {
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
          setSrc(url);
        }
      }).catch(error => { if (!controller.signal.aborted) setFailure(errorMessage(error)); });
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer?.disconnect();
      load();
    });
    if (observer) observer.observe(button.current); else load();
    return () => { observer?.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [call, path]);
  return (
    <button ref={button} type="button" className="cx-user-att cx-user-image" title={failure || name} disabled={!onOpenFile} onClick={() => onOpenFile?.(path, 'preview')}>
      {src && !failure ? <img src={src} alt={name} onError={() => setFailure('浏览器无法显示这张图片')} /> : <><Icon name="image" size={14} /><span>{failure ? '图片无法加载' : name}</span></>}
    </button>
  );
}

function UserMessage({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: OpenFile }) {
  const { files, text } = splitMentionedFiles(row.text);
  // An embedded image and its desktop preamble describe the same attachment.
  // Older cached rows may still need the preamble as their only source.
  const structured = row.images || [];
  const unmatched = files.filter(file => !structured.some(image => image.path && !image.path.startsWith(CODEX_INLINE_PREFIX) && basename(image.path) === file.name));
  const imageFiles = unmatched.filter(file => isImageMime(previewFormat(file.path)?.mime || ''));
  const mentioned = unmatched.filter(file => !imageFiles.includes(file));
  const images = structured.map(image => {
    if (image.path && !image.path.startsWith(CODEX_INLINE_PREFIX)) return image;
    const file = imageFiles.shift();
    return image.path ? image : file ?? image;
  });
  images.push(...imageFiles);
  return (
    <article className="cx-msg cx-msg-user">
      <strong className="sr-only">你</strong>
      {(images.length > 0 || mentioned.length > 0) && (
        <ul className="cx-user-attachments" aria-label="附件">
          {/* Structured images can use either a signed desktop reference or a Web upload path. */}
          {images.map((image, index) => (
            <li key={`i${index}`}>
              {image.path && isImageMime(previewFormat(image.path)?.mime || '') ? (
                <MessageImage key={image.path} path={image.path} onOpenFile={onOpenFile} />
              ) : image.path && onOpenFile ? (
                <button type="button" className="cx-user-att" title={image.path} onClick={() => onOpenFile(image.path!, 'preview')}>
                  <Icon name="image" size={14} /><span>{basename(image.path)}</span>
                </button>
              ) : (
                <span className="cx-user-att"><Icon name="image" size={14} /><span>图片</span></span>
              )}
            </li>
          ))}
          {mentioned.map(file => (
            <li key={file.path}>
              <button type="button" className="cx-user-att" title={file.path} disabled={!onOpenFile} onClick={() => onOpenFile?.(file.path)}>
                <Icon name="file" size={14} /><span>{file.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {text && (
        <>
          <div className="cx-user-bubble"><p>{text}</p></div>
          <div className="cx-msg-actions"><CopyButton text={text} /></div>
        </>
      )}
    </article>
  );
}

const COLLAPSED_EDIT_FILES = 3;

function TurnEditsCard({ edits, onOpenFile }: { edits: TurnFileEdit[]; onOpenFile?: OpenFile }) {
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [openPaths, setOpenPaths] = useState<Set<string>>(() => new Set());

  const totalAdd = edits.reduce((sum, e) => sum + e.additions, 0);
  const totalDel = edits.reduce((sum, e) => sum + e.deletions, 0);
  const canCollapse = edits.length > COLLAPSED_EDIT_FILES;
  const visible = canCollapse && !showAllFiles ? edits.slice(0, COLLAPSED_EDIT_FILES) : edits;
  const allExpanded = edits.length > 0 && edits.every(e => openPaths.has(e.path));

  const toggleViewAll = () => {
    if (allExpanded) {
      setOpenPaths(new Set());
    } else {
      setShowAllFiles(true);
      setOpenPaths(new Set(edits.map(e => e.path)));
    }
  };

  const togglePath = (path: string) => {
    setOpenPaths(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <section className="cx-edits-card" aria-label={`已编辑 ${edits.length} 个文件`}>
      <div className="cx-edits-head">
        <div className="cx-edits-lead">
          <span className="cx-edits-icon" aria-hidden="true">
            <Icon name="diff" size={16} />
          </span>
          <div className="cx-edits-meta">
            <div className="cx-edits-title">已编辑 {edits.length} 个文件</div>
            <div className="cx-edits-stats">
              <span className="cx-stat-add">+{totalAdd}</span>
              <span className="cx-stat-del">-{totalDel}</span>
            </div>
          </div>
        </div>
        <div className="cx-edits-actions">
          <button type="button" className="cx-edits-btn" aria-expanded={allExpanded} onClick={toggleViewAll}>
            {allExpanded ? '收起变更' : '查看变更'}
          </button>
        </div>
      </div>

      <ul className="cx-edits-list">
        {visible.map(file => {
          const isOpen = openPaths.has(file.path);
          return (
            <li key={file.path} className="cx-edits-item">
              <button
                type="button"
                className={`cx-edits-row${isOpen ? ' open' : ''}`}
                aria-expanded={isOpen}
                title={file.path}
                onClick={() => togglePath(file.path)}
              >
                <span className="cx-edits-path">
                  {file.dir && <span className="cx-edits-dir">{file.dir}</span>}
                  <span className="cx-edits-base">{file.name}</span>
                </span>
                <span className="cx-diff-stats">
                  <span className="cx-stat-add">+{file.additions}</span>
                  <span className="cx-stat-del">-{file.deletions}</span>
                </span>
              </button>
              {isOpen && (
                <div className="cx-edits-diff">
                  <div className="cx-diff-head">
                    <span className="cx-diff-path" title={file.path}>{file.path}</span>
                    {onOpenFile && (
                      <div className="cx-edits-diff-actions">
                        <button type="button" className="cx-diff-open-btn" onClick={() => onOpenFile(file.path, 'file')}>
                          打开文件
                        </button>
                        <button type="button" className="cx-diff-open-btn" onClick={() => onOpenFile(file.path, 'diff')}>
                          查看完整 Diff
                        </button>
                      </div>
                    )}
                  </div>
                  {!file.diff ? (
                    <p className="cx-diff-empty">无文本差异内容</p>
                  ) : file.diff.length > MAX_DIFF_PREVIEW ? (
                    <p className="cx-diff-empty">Diff 过大，无法预览</p>
                  ) : (
                    <div className="cx-diff-body"><DiffLines diff={file.diff} /></div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {canCollapse && (
        <button
          type="button"
          className="cx-edits-toggle"
          aria-expanded={showAllFiles}
          onClick={() => setShowAllFiles(v => !v)}
        >
          <span>{showAllFiles ? '收起文件' : `展开全部 ${edits.length} 个文件`}</span>
          <Icon name="chevron" size={12} className={`cx-edits-chevron${showAllFiles ? ' open' : ''}`} />
        </button>
      )}
    </section>
  );
}

function AssistantMessage({ row, final, onOpenFile, after, actions }: { row: CodexMessage; final: boolean; onOpenFile?: OpenFile; after?: ReactNode; actions?: ReactNode }) {
  const streaming = running(row);
  const text = useSmoothText(messageMemory(row.text).text, streaming);
  return (
    <article className={`cx-msg cx-msg-assistant${final ? ' final' : ''}${streaming ? ' streaming' : ''}`}>
      <strong className="sr-only">Codex</strong>
      <Markdown text={text} onOpenFile={onOpenFile} />
      {after}
      {final && !streaming && <div className="cx-msg-actions"><CopyButton text={messageMemory(row.text).text} />{actions}</div>}
    </article>
  );
}

function UserInputRow({ row }: { row: CodexMessage }) {
  const qa = row.qa || [];
  if (!qa.length) return null;
  if (row.status === 'inProgress') {
    return (
      <div className="cx-qa-pending" role="status">
        <div className="cx-qa-pending-line">
          <Icon name="question" size={15} className="cx-row-icon" />
          <Shimmer>正在提问（{qa.length} 个问题）</Shimmer>
        </div>
        <div className="cx-qa-pending-sub">
          <Icon name="sliders" size={14} className="cx-row-icon" />
          <span>正在等待你的回答</span>
        </div>
      </div>
    );
  }
  return (
    <Disclosure
      className="cx-tool-row cx-qa-summary"
      chevron="always"
      defaultOpen
      summary={
        <span className="cx-row-label">
          <Icon name="question" size={15} className="cx-row-icon" />
          <span className="cx-row-text">已询问 {qa.length} 个问题</span>
        </span>
      }
    >
      <ul className="cx-qa-list">
        {qa.map((item, idx) => (
          <li key={item.id || idx} className="cx-qa-item">
            <p className="cx-qa-q">{item.question}</p>
            {item.answer && <p className="cx-qa-a">{item.answer}</p>}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function PlanCard({ row, onOpenFile, defaultOpen = true }: { row: CodexMessage; onOpenFile?: OpenFile; defaultOpen?: boolean }) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const { copy, copied } = useClipboard();
  return (
    <section className="cx-plan-card" aria-label="方案计划">
      <header className="cx-plan-head">
        <div className="cx-plan-head-left">
          <Icon name="sparkle" size={15} className="cx-row-icon" />
          <span>计划</span>
        </div>
        <div className="cx-plan-head-actions">
          <button type="button" className="icon-button" aria-label="复制计划" title="复制计划" onClick={() => void copy(row.text, '计划已复制')}>
            <Icon name={copied ? 'check' : 'copy'} size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={expanded ? '收起计划' : '展开计划'}
            aria-expanded={expanded}
            title={expanded ? '收起计划' : '展开计划'}
            onClick={() => setExpanded(v => !v)}
          >
            <Icon name="chevron" size={14} className={`cx-plan-chevron${expanded ? ' open' : ''}`} />
          </button>
        </div>
      </header>
      {expanded && <Markdown className="cx-plan-body" text={row.text} onOpenFile={onOpenFile} />}
    </section>
  );
}

function StandaloneRow({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: OpenFile }) {
  const kind = rowKind(row);
  if (kind === 'user') return <UserMessage row={row} onOpenFile={onOpenFile} />;
  if (kind === 'assistant') return <AssistantMessage row={row} final={false} onOpenFile={onOpenFile} />;
  if (kind === 'userInput') return <UserInputRow row={row} />;
  if (kind === 'compaction') return <div className="cx-divider"><span>{row.text || '上下文已自动压缩'}</span></div>;
  if (kind === 'imageView') {
    const path = row.filePath || row.text;
    return (
      <div className="cx-explore-line">
        <Icon name="image" size={14} className="cx-row-icon" />
        <span className="cx-row-text">
          已查看图像{' '}
          {path && onOpenFile ? <button type="button" className="cx-inline-link" onClick={() => onOpenFile(path, 'preview')}>{basename(path)}</button>
            : <span className="cx-row-faint">{path}</span>}
        </span>
      </div>
    );
  }
  if (kind === 'plan') return <PlanCard row={row} onOpenFile={onOpenFile} />;
  return <ToolRow row={row} onOpenFile={onOpenFile} />;
}

const entryRows = (entry: Entry) => (entry.type === 'group' ? entry.rows : [entry.row]);

function EntryView({ entry, live, onOpenFile }: { entry: Entry; live?: LiveHeader; onOpenFile?: OpenFile }) {
  // The latest activity owns the live header, so even a single running row renders as a group.
  if (entry.type === 'group' || live) return <ToolGroup rows={entryRows(entry)} live={live} onOpenFile={onOpenFile} />;
  return <StandaloneRow row={entry.row} onOpenFile={onOpenFile} />;
}

function useNow(enabled: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

function TurnBlock({ turn, now, isLastTurn, onOpenFile, onFork, forkDisabled }: { turn: TurnView; now: number; isLastTurn: boolean; onOpenFile?: OpenFile; onFork?: ForkMessage; forkDisabled?: boolean }) {
  const last = turn.work.at(-1);
  const owner = turn.running && !turn.final && last && (last.type === 'group' || isGroupable(last.row)) ? last : null;
  const ownerRows = owner ? entryRows(owner) : null;
  const header = useMemo(() => (ownerRows ? liveHeader(ownerRows, turn.thinking) : undefined), [ownerRows, turn.thinking]);
  const work = turn.work.map(entry => (
    <EntryView key={entry.id} entry={entry} live={entry === owner ? header : undefined} onOpenFile={onOpenFile} />
  ));
  // Without an activity group to carry it, the live status sits below the work.
  const status = turn.running && !turn.final && !owner ? turn.thinking || '正在思考' : null;
  const showEdits = !turn.running && turn.edits.length > 0 && ((Boolean(turn.final) && !running(turn.final!)) || turn.stopped);
  const editsCard = showEdits ? <TurnEditsCard edits={turn.edits} onOpenFile={onOpenFile} /> : undefined;
  return (
    <section className="cx-turn" data-running={turn.running || undefined}>
      {turn.lead.map(row => <UserMessage key={row.id} row={row} onOpenFile={onOpenFile} />)}
      {turn.folded ? (
        <Disclosure className="cx-worked" chevron="always" summary={<span className="cx-row-label"><span className="cx-row-text">{workedForLabel(turn, now)}</span></span>}>
          <div className="cx-worked-body">{work}</div>
        </Disclosure>
      ) : (
        work.length > 0 && <div className="cx-work">{work}</div>
      )}
      {status && <div className={`cx-live-status${turn.thinking ? ' now' : ''}`} role="status"><Shimmer>{status}</Shimmer></div>}
      {turn.plan && <PlanCard row={turn.plan} onOpenFile={onOpenFile} defaultOpen={isLastTurn} />}
      {turn.final ? <AssistantMessage row={turn.final} final onOpenFile={onOpenFile} after={editsCard}
        actions={<MessageActions row={turn.final} completedAt={turn.completedAt} hooks={turn.hooks} onFork={onFork} forkDisabled={forkDisabled || turn.running} />} /> : editsCard}
    </section>
  );
}

/** Codex App transcript: turns, grouped tool activity, folded work and live status. */
export function CodexTranscript({
  rows, activeTurnId = null, lastTurn, onOpenFile, call, onFork, forkDisabled,
}: { rows: CodexMessage[]; activeTurnId?: string | null; lastTurn?: CodexTurnInfo | null; onOpenFile?: OpenFile; call?: AgentCaller; onFork?: ForkMessage; forkDisabled?: boolean }) {
  const turns = useMemo(() => buildTurns(rows, activeTurnId, lastTurn), [rows, activeTurnId, lastTurn]);
  const now = useNow(Boolean(activeTurnId));
  const waiting = Boolean(activeTurnId) && !turns.some(turn => turn.id === activeTurnId);
  return (
    <previewCaller.Provider value={call}>
      <div className="cx-transcript" aria-live="polite">
        {turns.map((turn, idx) => <TurnBlock key={turn.id} turn={turn} now={now} isLastTurn={idx === turns.length - 1} onOpenFile={onOpenFile} onFork={onFork} forkDisabled={forkDisabled} />)}
        {waiting && <div className="cx-live-status" role="status"><Shimmer>正在思考</Shimmer></div>}
      </div>
    </previewCaller.Provider>
  );
}
