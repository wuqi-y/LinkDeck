import { useRef } from 'react';
import type { Attachment } from '../ui/attachments.ts';
import { Icon } from './Icon.tsx';

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Thumbnails for images, chips for other files; each shows upload progress and can be removed. */
export function AttachmentTray({ items, onRemove, onPreview, disabled }: {
  items: Attachment[]; onRemove(localId: string): void; onPreview?(item: Attachment): void; disabled?: boolean;
}) {
  if (!items.length) return null;
  return (
    <ul className="att-tray" aria-label="附件">
      {items.map(item => {
        const percent = item.size ? Math.round((item.sent / item.size) * 100) : 0;
        const state = item.status === 'error' ? `上传失败：${item.error}` : item.status === 'uploading' ? `正在上传 ${percent}%` : '已就绪';
        return (
          <li key={item.localId} className={`att-item ${item.image ? 'att-image' : 'att-file'} ${item.status}`} title={`${item.name} · ${size(item.size)} · ${state}`}>
            {(() => {
              const content = item.image && item.previewUrl ? (
                <img src={item.previewUrl} alt={item.name} />
              ) : (
                <>
                  <span className="att-file-icon"><Icon name="file" size={16} /></span>
                  <span className="att-file-text">
                    <span className="att-name">{item.name}</span>
                    <span className="att-meta">{item.status === 'error' ? '上传失败' : item.status === 'uploading' ? `${percent}%` : size(item.size)}</span>
                  </span>
                </>
              );
              return onPreview
                ? <button type="button" className="att-open" aria-label={`预览 ${item.name}`} onClick={() => onPreview(item)}>{content}</button>
                : content;
            })()}
            {item.status === 'uploading' && (
              <span className="att-progress" aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
            )}
            {item.status === 'error' && item.image && <span className="att-error-mark" aria-hidden="true">!</span>}
            <span className="sr-only" role="status">{state}</span>
            <button type="button" className="att-remove" aria-label={`移除 ${item.name}`} disabled={disabled} onClick={() => onRemove(item.localId)}>
              <Icon name="close" size={11} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A plain file input keeps the native picker: photo library, camera and Files on phones. */
export function AttachButton({ onFiles, disabled, className = '' }: { onFiles(files: File[]): void; disabled?: boolean; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={`att-add ${className}`} aria-label="添加照片和文件" title="添加照片和文件" disabled={disabled} onClick={() => input.current?.click()}>
        <Icon name="plus" size={17} />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={event => {
          const files = [...(event.currentTarget.files || [])];
          event.currentTarget.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
