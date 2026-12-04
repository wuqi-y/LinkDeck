import type { FormEvent, RefObject } from 'react';
import type { CodexModelInfo, CodexTokenUsage } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';
import { ErrorNotice } from '../components/ErrorNotice.tsx';
import { CodexModelPicker } from './CodexModelPicker.tsx';

function ContextRing({ usage }: { usage?: CodexTokenUsage | null }) {
  if (!usage || !usage.limit || usage.limit <= 0) return null;
  const ratio = Math.min(1, Math.max(0, usage.used / usage.limit));
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const percent = Math.round(ratio * 100);
  const formatTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const title = `上下文用量：${formatTokens(usage.used)} / ${formatTokens(usage.limit)} (${percent}%)`;
  return (
    <span className="cx-context-ring" title={title} aria-label={title}>
      <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
        <circle cx="9" cy="9" r={radius} className="cx-ring-bg" />
        <circle
          cx="9"
          cy="9"
          r={radius}
          className="cx-ring-fill"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
      </svg>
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
}) {
  const hasDraft = Boolean(draft.trim());
  const showSendButton = !active || hasDraft;
  const sendLabel = creating ? '新建并发送' : active ? (canQueue ? '加入队列' : '补充当前任务') : '发送消息';

  return (
    <div className="cx-composer-wrap">
      <ErrorNotice message={error} />
      <form className="cx-composer codex-composer" onSubmit={onSubmit}>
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
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          placeholder={canTakeover ? '加入会话后，和 Codex 一起工作' : active ? (canQueue ? '输入下一条消息（回车加入队列）…' : '补充要求，调整当前任务…') : '和 Codex 一起工作'}
        />
        <div className="cx-composer-bar">
          <div className="cx-composer-left">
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
