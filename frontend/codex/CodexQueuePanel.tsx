import type { CodexQueuedMessage } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';
import { splitMentionedFiles } from './timeline-model.ts';

/** Queued text may carry the attached-file preamble; show file names plus the request instead. */
function queueLabel(raw: string) {
  const { files, text } = splitMentionedFiles(raw);
  const names = files.map(file => file.name).join('、');
  const body = text.replace(/\s+/g, ' ').trim();
  if (names && body) return { label: body, files: names };
  return { label: body || names, files: '' };
}

export function CodexQueuePanel({
  items,
  disabled,
  onSteer,
  onDelete,
}: {
  items: CodexQueuedMessage[];
  disabled: boolean;
  onSteer: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="cx-queue-tray" aria-label="后续消息队列">
      <ul className="cx-queue-list">
        {items.map(item => {
          const { label, files } = queueLabel(item.text);
          return (
          <li key={item.id} className="cx-queue-item">
            <span className="cx-queue-leading" aria-hidden="true">
              <Icon name="steer" size={14} />
            </span>
            <span className="cx-queue-text" title={files ? `${label}\n附件：${files}` : label}>
              {label || '(空白消息)'}
            </span>
            {files && (
              <span className="cx-queue-files" title={files}>
                <Icon name="file" size={12} />
                <span>{files}</span>
              </span>
            )}
            <div className="cx-queue-actions">
              <button
                type="button"
                className="cx-queue-steer"
                disabled={disabled}
                title="立即引导当前任务执行这条消息"
                onClick={() => onSteer(item.id)}
              >
                <Icon name="steer" size={13} />
                <span>引导</span>
              </button>
              <button
                type="button"
                className="icon-button cx-queue-delete"
                disabled={disabled}
                aria-label="删除排队消息"
                title="删除排队消息"
                onClick={() => onDelete(item.id)}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          </li>
          );
        })}
      </ul>
    </section>
  );
}
