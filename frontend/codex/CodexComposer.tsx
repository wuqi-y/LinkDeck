import { useId, useState, type FormEvent, type RefObject } from 'react';
import type { CodexModelInfo, CodexTokenUsage } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';
import { ErrorNotice } from '../components/ErrorNotice.tsx';
import { CodexModelPicker } from './CodexModelPicker.tsx';
import { AttachButton, AttachmentTray } from '../components/AttachmentTray.tsx';
import { pastedFiles, type Attachment } from '../ui/attachments.ts';

/** The Codex App's context card: the last turn's tokens against the model window, rounded to whole k. */
export function contextUsage(usage?: CodexTokenUsage | null) {
  if (!usage?.limit || usage.limit <= 0 || !Number.isFinite(usage.used) || usage.used < 0) return null;
  const used = Math.min(usage.used, usage.limit);
  const percent = Math.round((used / usage.limit) * 100);
  return {
    ratio: used / usage.limit,
    status: percent >= 50 ? `${percent}% 已满` : `${percent}% 已用（剩余 ${Math.max(0, 100 - percent)}%）`,
    tokens: `已用 ${Math.round(used / 1000)}k 标记，共 ${Math.round(usage.limit / 1000)}k`,
    label: `背景信息用量：${percent}%`,
  };
}

function ContextRing({ usage }: { usage?: CodexTokenUsage | null }) {
  const tipId = useId();
  const info = contextUsage(usage);
  if (!info) return null;
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  return (
    // Focusable so keyboard and touch users can open the same card as hover.
    <span className="cx-context" tabIndex={0} role="img" aria-label={info.label} aria-describedby={tipId}>
      <span className="cx-context-ring">
        <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
          <circle cx="9" cy="9" r={radius} className="cx-ring-bg" />
          <circle cx="9" cy="9" r={radius} className="cx-ring-fill" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - info.ratio)} />
        </svg>
      </span>
      <span className="cx-context-tip" id={tipId} role="tooltip">
        <span className="cx-context-tip-label">背景信息窗口：</span>
        <span>{info.status}</span>
        <span>{info.tokens}</span>
      </span>
    </span>
  );
}

export function CodexComposer({
  inputRef,
  draft,
  onDraftChange,
  onSubmit,
  onStop,
  creating,
  active,
  canTakeover,
  canStop,
  canQueue,
  canSend,
  writable,
  pending,
  busyOther,
  status,
  error,
  models,
  selectedModel,
  selectedEffort,
  onSelectModel,
  onSelectEffort,
  tokenUsage,
  attachments = [],
  attachmentNotice = '',
  canAttach = false,
  onAddFiles,
  onRemoveAttachment,
  onPreviewAttachment,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (next: string) => void;
  onSubmit: (event: FormEvent) => void;
  onStop: () => void;
  creating: boolean;
  active: boolean;
  canTakeover: boolean;
  canStop: boolean;
  canQueue: boolean;
  canSend: boolean;
  writable: boolean;
  pending: boolean;
  busyOther: boolean;
  status: string;
  error: string;
  models: CodexModelInfo[];
  selectedModel: string;
  selectedEffort: string;
  onSelectModel: (model: string, defaultEffort: string) => void;
  onSelectEffort: (effort: string) => void;
  tokenUsage?: CodexTokenUsage | null;
  attachments?: Attachment[];
  attachmentNotice?: string;
  canAttach?: boolean;
  onAddFiles?: (files: File[]) => void;
  onRemoveAttachment?: (localId: string) => void;
  onPreviewAttachment?: (item: Attachment) => void;
}) {
  const hasDraft = Boolean(draft.trim()) || attachments.length > 0;
  const [dragging, setDragging] = useState(false);
  const attachDisabled = pending || !writable || !canAttach || !onAddFiles;
  const showSendButton = !active || hasDraft;
  const sendLabel = creating ? '新建并发送' : active ? (canQueue ? '加入队列' : '补充当前任务') : '发送消息';

  return (
    <div className="cx-composer-wrap">
      <ErrorNotice message={error || attachmentNotice} />
      <form
        className={`cx-composer codex-composer${dragging ? ' dragging' : ''}`}
        onSubmit={onSubmit}
        onDragOver={event => {
          if (attachDisabled || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onDrop={event => {
          setDragging(false);
          if (attachDisabled || !event.dataTransfer.files.length) return;
          event.preventDefault();
          onAddFiles!([...event.dataTransfer.files]);
        }}
      >
        <AttachmentTray items={attachments} onRemove={id => onRemoveAttachment?.(id)} onPreview={onPreviewAttachment} disabled={pending} />
        <label className="sr-only" htmlFor="codex-message">
          {sendLabel}
        </label>
        <textarea
          ref={inputRef}
          id="codex-message"
          rows={2}
          value={draft}
          disabled={pending}
          onChange={event => onDraftChange(event.target.value)}
          onPaste={event => {
            if (attachDisabled) return;
            const files = pastedFiles(event);
            if (!files.length) return;
            event.preventDefault();
            onAddFiles!(files);
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          placeholder={canTakeover ? '加入会话后，和 Codex 一起工作' : active ? (canQueue ? '输入下一条消息（回车加入队列）…' : '补充要求，调整当前任务…') : '和 Codex 一起工作'}
        />
        <div className="cx-composer-bar">
          <div className="cx-composer-left">
            {canAttach && <AttachButton className="cx-attach-btn" onFiles={files => onAddFiles?.(files)} disabled={attachDisabled} />}
            <span className={`cx-access-label${writable ? ' writable' : ''}`} title={status}>
              {writable ? '完全访问' : '只读'}
            </span>
          </div>

          <div className="cx-composer-right">
            <ContextRing usage={tokenUsage} />
            <CodexModelPicker
              models={models}
              selectedModel={selectedModel}
              selectedEffort={selectedEffort}
              disabled={pending || !writable}
              onSelectModel={onSelectModel}
              onSelectEffort={onSelectEffort}
            />
            {active && canStop && (
              <button
                type="button"
                className="cx-stop-btn"
                aria-label="停止执行"
                title="停止执行"
                disabled={pending || !writable || busyOther}
                onClick={onStop}
              >
                <span className="cx-stop-square" />
                <span className="sr-only">停止执行</span>
              </button>
            )}
            {showSendButton && (
              <button
                type="submit"
                className={`cx-send-btn send-button${hasDraft ? ' ready' : ''}`}
                aria-label={sendLabel}
                title={`${sendLabel}（Enter）；换行（Shift + Enter）`}
                disabled={!canSend}
              >
                {pending ? <span className="cx-pending-spinner" /> : <Icon name="arrow" size={18} />}
              </button>
            )}
          </div>
        </div>
      </form>
      <div className="cx-composer-footnote" role="status">
        <span className={active ? 'cx-run-status active' : 'cx-run-status'}>{status}</span>
        {busyOther && <span>另一个页面正在控制此会话</span>}
      </div>
    </div>
  );
}
