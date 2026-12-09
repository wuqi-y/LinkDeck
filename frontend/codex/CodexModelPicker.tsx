import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CodexModelInfo } from '../../shared/codex.ts';
import { Icon } from '../components/Icon.tsx';
import { usePresence } from '../ui/presence.ts';
import { useIsMobile } from '../ui/viewport.ts';

const EFFORT_LABELS: Record<string, string> = {
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
};

export function effortLabel(effort: string) {
  return EFFORT_LABELS[effort] || effort;
}

export function CodexModelPicker({
  models,
  selectedModel,
  selectedEffort,
  disabled,
  onSelectModel,
  onSelectEffort,
}: {
  models: CodexModelInfo[];
  selectedModel: string;
  selectedEffort: string;
  disabled: boolean;
  onSelectModel: (model: string, defaultEffort: string) => void;
  onSelectEffort: (effort: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'effort' | 'models'>('effort');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const presence = usePresence(open, 170);
  const mobile = useIsMobile(760);

  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!open || !node || mobile) {
      if (node) node.style.translate = '';
      return;
    }
    const align = () => {
      node.style.translate = '';
      const rect = node.getBoundingClientRect?.();
      if (!rect || !rect.width) return;
      const vw = document.documentElement.clientWidth || window.innerWidth;
      let dx = 0;
      if (rect.left < 10) dx = 10 - rect.left;
      else if (rect.right > vw - 10) dx = vw - 10 - rect.right;
      if (dx) node.style.translate = `${Math.round(dx)}px 0`;
    };
    align();
    window.addEventListener('resize', align);
    window.addEventListener('orientationchange', align);
    return () => {
      window.removeEventListener('resize', align);
      window.removeEventListener('orientationchange', align);
      node.style.translate = '';
    };
  }, [open, view, mobile]);

  const currentModel = models.find(m => m.model === selectedModel || m.id === selectedModel) || models[0];
  const efforts = currentModel?.supportedReasoningEfforts || [];
  const activeEffort = efforts.some(e => e.reasoningEffort === selectedEffort)
    ? selectedEffort
    : currentModel?.defaultReasoningEffort || efforts[0]?.reasoningEffort || '';
  const effortIndex = Math.max(0, efforts.findIndex(e => e.reasoningEffort === activeEffort));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!models.length || !selectedModel) {
    return <span className="cx-model-static">{selectedModel ? selectedModel : models.length ? '…' : 'Codex'}</span>;
  }

  const displayName = currentModel?.displayName || selectedModel || 'Codex';
  const currentEffortText = activeEffort ? effortLabel(activeEffort) : '';
  const hasMultipleEfforts = efforts.length > 1;
  const maxIndex = Math.max(1, efforts.length - 1);
  const fillPercent = efforts.length <= 1 ? 100 : (effortIndex / maxIndex) * 100;

  const pickByPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || efforts.length <= 1) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * maxIndex);
    const next = efforts[idx]?.reasoningEffort;
    if (next) onSelectEffort(next);
  };

  return (
    <div className="cx-model-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`cx-model-trigger${open ? ' open' : ''}`}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`选择模型与思考强度：${displayName}${currentEffortText ? ` ${currentEffortText}` : ''}`}
        onClick={() => {
          setView(hasMultipleEfforts ? 'effort' : 'models');
          setOpen(v => !v);
        }}
      >
        <span className="cx-model-name">{displayName}</span>
        {currentEffortText && <span className="cx-model-effort">{currentEffortText}</span>}
      </button>

      {presence.mounted && (
        <>
        <div className="cx-model-backdrop" data-state={presence.state} aria-hidden="true" onPointerDown={() => setOpen(false)} />
        <div
          ref={popoverRef}
          id={menuId}
          className={`cx-model-popover ${view === 'effort' ? 'cx-effort-popover' : 'cx-models-popover'}`}
          data-state={presence.state}
          inert={!open}
          role={open ? 'dialog' : undefined}
          aria-label="模型与思考强度"
        >
          <span className="ld-sheet-handle" aria-hidden="true" />
          {view === 'effort' && hasMultipleEfforts ? (
            <div className="cx-effort-panel">
              <div className="cx-effort-badge">
                <span className="cx-effort-value">{currentEffortText}</span>
                <button
                  type="button"
                  className="cx-effort-switch"
                  onClick={() => setView('models')}
                  title="切换模型"
                >
                  <span>{displayName}</span>
                  <Icon name="chevron" size={12} />
                </button>
              </div>
              <div
                ref={trackRef}
                className="cx-effort-slider"
                role="slider"
                tabIndex={0}
                aria-label="思考强度"
                aria-valuemin={0}
                aria-valuemax={maxIndex}
                aria-valuenow={effortIndex}
                aria-valuetext={currentEffortText}
                onPointerDown={event => {
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  pickByPointer(event.clientX);
                }}
                onPointerMove={event => {
                  if (event.buttons === 1 || event.pointerType === 'touch') pickByPointer(event.clientX);
                }}
                onKeyDown={event => {
                  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const next = efforts[Math.min(maxIndex, effortIndex + 1)];
                    if (next) onSelectEffort(next.reasoningEffort);
                  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    const prev = efforts[Math.max(0, effortIndex - 1)];
                    if (prev) onSelectEffort(prev.reasoningEffort);
                  }
                }}
              >
                <div className="cx-effort-fill" style={{ width: `calc(${fillPercent}% + ${effortIndex === 0 ? 18 : 10}px)` }} />
                <div className="cx-effort-dots" aria-hidden="true">
                  {efforts.map((opt, idx) => (
                    <span key={opt.reasoningEffort} className={`cx-effort-dot${idx === effortIndex ? ' current' : ''}`} title={effortLabel(opt.reasoningEffort)} />
                  ))}
                </div>
                <div className="cx-effort-thumb" style={{ left: effortIndex === 0 ? '1px' : effortIndex === maxIndex ? 'calc(100% - var(--cx-thumb, 26px) - 1px)' : `calc(${fillPercent}% - var(--cx-thumb, 26px) / 2)` }} />
              </div>
            </div>
          ) : (
            <div className="cx-model-list" role="listbox" aria-label="选择模型">
              <p className="cx-popover-title">选择模型</p>
              {models.map(item => {
                const selected = item.model === currentModel?.model;
                return (
                  <button
                    key={item.model}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`cx-model-option${selected ? ' selected' : ''}`}
                    onClick={() => {
                      onSelectModel(item.model, item.defaultReasoningEffort);
                      if (item.supportedReasoningEfforts.length > 1) setView('effort');
                      else setOpen(false);
                    }}
                  >
                    <span className="cx-model-option-name">{item.displayName}</span>
                    {selected && <Icon name="check" size={15} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        </>
      )}
    </div>
  );
}
