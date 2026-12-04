import { useState } from 'react';
import MarkdownIt from 'markdown-it';
import type { CodexCommandAction, CodexFileChangeSummary, CodexMessage } from '../../shared/codex.ts';
import { highlightCode, escapeHtml } from '../renderers/agy-highlight.ts';
import { Icon } from '../components/Icon.tsx';
import { useClipboard } from '../ui/clipboard.ts';

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
const defaultFence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const rawInfo = token.info.trim().split(/\s+/)[0] || '';
  const langLabel = escapeHtml(rawInfo || 'text');
  if (!rawInfo) {
    return `<div class="cx-code-block"><div class="cx-code-header"><span>${langLabel}</span><button type="button" data-copy-code>复制代码</button></div>${defaultFence(tokens, index, options, env, renderer)}</div>`;
  }
  const highlighted = highlightCode(token.content, rawInfo);
  return `<div class="cx-code-block"><div class="cx-code-header"><span>${langLabel}</span><button type="button" data-copy-code>复制代码</button></div><pre><code class="language-${langLabel}">${highlighted}</code></pre></div>`;
};

function renderUnifiedDiff(diff: string) {
  let leftLine = 0;
  let rightLine = 0;
  return diff.split('\n').map((line, index) => {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    let cls = 'ctx';
    let left: string | number = '';
    let right: string | number = '';
    if (hunk) {
      leftLine = Number(hunk[1]);
      rightLine = Number(hunk[2]);
      cls = 'hunk';
    } else if (/^(?:diff |index |--- |\+\+\+ |new file|deleted file)/.test(line)) {
      cls = 'meta';
    } else if (line.startsWith('+')) {
      cls = 'add';
      right = rightLine++;
    } else if (line.startsWith('-')) {
      cls = 'del';
      left = leftLine++;
    } else if (line.startsWith(' ')) {
      left = leftLine++;
      right = rightLine++;
    }
    return (
      <div key={index} className={`cx-diff-line ${cls}`}>
        <span className="cx-diff-num" aria-hidden="true">{left}</span>
        <span className="cx-diff-num" aria-hidden="true">{right}</span>
        <span className="cx-diff-text">{line}</span>
      </div>
    );
  });
}

function summarizeActions(actions: CodexCommandAction[] | undefined, running: boolean, command?: string) {
  if (!actions?.length) {
    return running ? (command ? `正在运行：${command}` : '正在运行命令…') : '已运行命令';
  }
  const reads = actions.filter(a => a.type === 'read');
  const searches = actions.filter(a => a.type === 'search');
  const lists = actions.filter(a => a.type === 'listFiles');
  const parts: string[] = [];
  if (reads.length) parts.push(`${running ? '正在读取' : '已读取'} ${reads.length === 1 ? (reads[0].name || reads[0].path || '文件') : `${reads.length} 个文件`}`);
  if (searches.length) parts.push(`${running ? '正在搜索' : '已搜索'} ${searches[0].query || searches[0].path || '工作区'}`);
  if (lists.length) parts.push(`${running ? '正在浏览' : '已列出'} ${lists[0].path || '目录'}`);
  if (!parts.length) return running ? '正在执行命令…' : '已执行命令';
  return parts.join('，');
}

function basenameOf(path: string) {
  const parts = path.split('/');
  return parts.at(-1) || path;
}

function ReasoningItem({ row }: { row: CodexMessage }) {
  const running = row.status === 'inProgress';
  const [open, setOpen] = useState(running);
  return (
    <details className="cx-activity-item cx-reasoning" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cx-activity-summary">
        <Icon name="sparkle" size={14} />
        <span className={running ? 'cx-shimmer' : undefined}>{running ? '正在思考' : '已思考过程'}</span>
        <Icon name="chevron" size={13} className="cx-disclosure-chevron" />
      </summary>
      <div className="cx-reasoning-body markdown-body" dangerouslySetInnerHTML={{ __html: markdown.render(row.text) }} />
    </details>
  );
}

function CommandItem({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void }) {
  const running = row.status === 'inProgress';
  const summary = summarizeActions(row.actions, running, row.command);
  const readablePaths = [...new Set((row.actions || []).filter(a => a.type === 'read' && a.path).map(a => a.path!))];
  return (
    <details className="cx-activity-item cx-command">
      <summary className="cx-activity-summary">
        <Icon name={row.actions?.some(a => a.type === 'search') ? 'search' : 'command'} size={14} />
        <span className={running ? 'cx-shimmer' : undefined}>{summary}</span>
        {typeof row.exitCode === 'number' && row.exitCode !== 0 && <span className="cx-exit-badge">exit {row.exitCode}</span>}
        <Icon name="chevron" size={13} className="cx-disclosure-chevron" />
      </summary>
      <div className="cx-command-body">
        {readablePaths.length > 0 && onOpenFile && (
          <div className="cx-file-chips">
            {readablePaths.map(filePath => (
              <button key={filePath} type="button" className="cx-file-chip" onClick={() => onOpenFile(filePath, 'file')} title={filePath}>
                <Icon name="file" size={12} />
                <span>{basenameOf(filePath)}</span>
              </button>
            ))}
          </div>
        )}
        <pre>{row.text}</pre>
      </div>
    </details>
  );
}

function FileChangeCard({
  change,
  onOpenFile,
}: {
  change: CodexFileChangeSummary;
  onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void;
}) {
  return (
    <details className="cx-diff-card">
      <summary className="cx-diff-summary">
        <Icon name="file" size={14} />
        <span className="cx-diff-path" title={change.path}>{change.path}</span>
        <span className="cx-diff-stats">
          <span className="cx-stat-add">+{change.additions}</span>
          <span className="cx-stat-del">-{change.deletions}</span>
        </span>
        {onOpenFile && (
          <button
            type="button"
            className="cx-diff-open-btn"
            onClick={e => {
              e.preventDefault();
              e.stopPropagation();
              onOpenFile(change.path, 'diff');
            }}
            title="在代码预览弹窗中查看完整 Diff"
          >
            预览
          </button>
        )}
        <Icon name="chevron" size={13} className="cx-disclosure-chevron" />
      </summary>
      {change.diff ? <div className="cx-diff-body">{renderUnifiedDiff(change.diff)}</div> : <p className="cx-diff-empty">无文本差异内容</p>}
    </details>
  );
}

function FileChangeItem({ row, onOpenFile }: { row: CodexMessage; onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void }) {
  if (row.changes?.length) {
    return (
      <div className="cx-diff-group">
        {row.changes.map((change, idx) => (
          <FileChangeCard key={`${row.id}:${change.path}:${idx}`} change={change} onOpenFile={onOpenFile} />
        ))}
      </div>
    );
  }
  return (
    <details className="cx-activity-item cx-command">
      <summary className="cx-activity-summary">
        <Icon name="file" size={14} />
        <span>已修改文件</span>
        <Icon name="chevron" size={13} className="cx-disclosure-chevron" />
      </summary>
      <pre className="cx-command-body">{row.text}</pre>
    </details>
  );
}

export function CodexMessageRow({
  row,
  onOpenFile,
}: {
  row: CodexMessage;
  onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void;
}) {
  const { copy, copied, error } = useClipboard();
  const kind = row.kind || (row.role === '你' || row.role === 'user' ? 'user' : row.role === '思考' ? 'reasoning' : row.role === '文件修改' ? 'fileChange' : row.role === '命令' || row.role === '终端' ? 'command' : row.role === '计划' ? 'plan' : row.role === '工具' ? 'tool' : row.role === '系统' ? 'compaction' : 'assistant');

  if (kind === 'user') {
    return (
      <article className="cx-msg cx-msg-user">
        <strong className="sr-only">你</strong>
        <div className="cx-user-bubble">
          <p>{row.text}</p>
        </div>
        <div className="cx-msg-actions">
          <button type="button" className="icon-button" aria-label="复制消息" title="复制消息" onClick={() => void copy(row.text)}>
            <Icon name={copied ? 'check' : 'copy'} size={15} />
          </button>
          <span role="status">{copied}</span>
        </div>
        {error && <p className="cx-error" role="alert">{error}</p>}
      </article>
    );
  }

  if (kind === 'reasoning') return <ReasoningItem row={row} />;
  if (kind === 'command') return <CommandItem row={row} onOpenFile={onOpenFile} />;
  if (kind === 'fileChange') return <FileChangeItem row={row} onOpenFile={onOpenFile} />;

  if (kind === 'compaction') {
    return (
      <div className="cx-activity-line cx-compaction">
        <Icon name="compact" size={14} />
        <span>{row.text || '上下文已自动压缩'}</span>
      </div>
    );
  }

  if (kind === 'imageView') {
    const filePath = row.filePath || row.text;
    return (
      <div className="cx-activity-line">
        <Icon name="image" size={14} />
        <span>已查看图像</span>
        {filePath && onOpenFile ? (
          <button type="button" className="cx-file-chip" onClick={() => onOpenFile(filePath, 'preview')}>
            {basenameOf(filePath)}
          </button>
        ) : (
          <span className="cx-muted">{filePath}</span>
        )}
      </div>
    );
  }

  if (kind === 'webSearch') {
    return (
      <div className="cx-activity-line">
        <Icon name="globe" size={14} />
        <span>已搜索网页：{row.query || row.text}</span>
      </div>
    );
  }

  if (kind === 'plan' || kind === 'tool') {
    const label = kind === 'plan' ? '执行计划' : row.toolName || row.role;
    return (
      <details className="cx-activity-item cx-plan">
        <summary className="cx-activity-summary">
          <Icon name={kind === 'plan' ? 'diff' : 'command'} size={14} />
          <span>{label}</span>
          <Icon name="chevron" size={13} className="cx-disclosure-chevron" />
        </summary>
        <div className="cx-reasoning-body markdown-body" dangerouslySetInnerHTML={{ __html: markdown.render(row.text) }} />
      </details>
    );
  }

  return (
    <article className="cx-msg cx-msg-assistant">
      <strong className="sr-only">{row.role}</strong>
      <div
        className="cx-markdown markdown-body"
        onClick={event => {
          const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy-code]');
          if (!button) return;
          const code = button.closest('.cx-code-block')?.querySelector('pre code');
          if (code) {
            void copy(code.textContent || '', '代码已复制').then(() => {
              const previous = button.textContent;
              button.textContent = '已复制';
              setTimeout(() => {
                if (button.isConnected) button.textContent = previous;
              }, 1600);
            });
          }
        }}
        dangerouslySetInnerHTML={{ __html: markdown.render(row.text) }}
      />
      <div className="cx-msg-actions">
        <button type="button" className="icon-button" aria-label="复制消息" title="复制消息" onClick={() => void copy(row.text)}>
          <Icon name={copied ? 'check' : 'copy'} size={15} />
        </button>
        <span role="status">{copied}</span>
      </div>
      {error && <p className="cx-error" role="alert">{error}</p>}
    </article>
  );
}
