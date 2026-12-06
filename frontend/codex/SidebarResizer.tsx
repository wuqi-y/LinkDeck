import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { readPreference, writePreference } from '../ui/preferences.ts';

export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 480;
/** Dragging the edge narrower than this folds the sidebar away. */
export const SIDEBAR_COLLAPSE_AT = 150;
const STORAGE_KEY = 'codex-sidebar-width';

/** The widest sidebar that still leaves room for the conversation. */
export function sidebarMax(viewport: number) {
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(viewport * 0.45)));
}

/** Where a drag that would make the sidebar `raw` pixels wide lands. */
export function resolveSidebarDrag(raw: number, max: number) {
  if (raw < SIDEBAR_COLLAPSE_AT) return { collapsed: true as const, width: null };
  return { collapsed: false as const, width: Math.round(Math.min(max, Math.max(SIDEBAR_MIN, raw))) };
}

export function readSidebarWidth() {
  const value = Number(readPreference(STORAGE_KEY));
  return Number.isFinite(value) && value >= SIDEBAR_MIN && value <= SIDEBAR_MAX ? value : null;
}

/**
 * The drag handle on the sidebar's right edge. It stays mounted while the
 * sidebar is folded, so the same drag can pull it back open.
 */
export function SidebarResizer({ width, collapsed, onResize, onCollapse }: {
  width: number | null;
  collapsed: boolean;
  onResize: (width: number | null) => void;
  onCollapse: (collapsed: boolean) => void;
}) {
  const drag = useRef<{ x: number; start: number; last: number | null; stop: () => void } | null>(null);
  useEffect(() => () => drag.current?.stop(), []);

  const current = () => {
    const sidebar = document.getElementById('codex-directory');
    return collapsed || !sidebar ? 0 : sidebar.getBoundingClientRect().width;
  };

  const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const shell = event.currentTarget.closest('.cx-shell');
    const state = { x: event.clientX, start: current(), last: width, stop: () => {} };
    const move = (next: PointerEvent) => {
      const result = resolveSidebarDrag(state.start + next.clientX - state.x, sidebarMax(window.innerWidth));
      onCollapse(result.collapsed);
      if (result.width !== null) { state.last = result.width; onResize(result.width); }
    };
    const end = () => {
      state.stop();
      if (state.last !== null) writePreference(STORAGE_KEY, String(state.last));
    };
    state.stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      shell?.classList.remove('resizing');
      drag.current = null;
    };
    drag.current?.stop();
    drag.current = state;
    shell?.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const keyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    const delta = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    if (!delta) return;
    event.preventDefault();
    if (collapsed) { if (delta > 0) onCollapse(false); return; }
    const now = current();
    const result = delta < 0 && now <= SIDEBAR_MIN ? resolveSidebarDrag(0, 0) : resolveSidebarDrag(now + delta, sidebarMax(window.innerWidth));
    onCollapse(result.collapsed);
    if (result.width !== null) { onResize(result.width); writePreference(STORAGE_KEY, String(result.width)); }
  };

  const reset = () => {
    onCollapse(false);
    onResize(null);
    writePreference(STORAGE_KEY, '');
  };

  return (
    <div
      className="cx-sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-controls="codex-directory"
      aria-label="调整项目栏宽度"
      aria-valuemin={0}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={collapsed ? 0 : width ?? undefined}
      title="拖动调整宽度，向左拖到底可收起；双击恢复默认"
      tabIndex={0}
      onPointerDown={begin}
      onKeyDown={keyboard}
      onDoubleClick={reset}
    />
  );
}
