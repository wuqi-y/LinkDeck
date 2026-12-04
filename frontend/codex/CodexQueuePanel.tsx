import type { CodexQueuedMessage } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';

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
        {items.map(item => (
          <li key={item.id} className="cx-queue-item">
            <span className="cx-queue-leading" aria-hidden="true">
              <Icon name="steer" size={14} />
            </span>
            <span className="cx-queue-text" title={item.text}>
              {item.text || '(空白消息)'}
            </span>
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
        ))}
      </ul>
    </section>
  );
}
