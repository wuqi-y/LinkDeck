import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePresence } from '../ui/presence.ts';

/** Menus close on outside interaction; Escape returns focus to their trigger. */
export function Popover({ label, trigger, children, className = '' }: { label: string; trigger: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), id = useId();
  const presence = usePresence(open);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!open || !node) return;
    const align = () => {
      node.style.translate = '';
      const rect = node.getBoundingClientRect?.();
      if (!rect || !rect.width) return;
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      let dx = 0, dy = 0;
      if (rect.right > vw - 10) dx = vw - 10 - rect.right;
      if (rect.left + dx < 10) dx = 10 - rect.left;
      if (rect.bottom > vh - 10) dy = Math.max(-(rect.top - 10), vh - 10 - rect.bottom);
      if (dx || dy) node.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
    };
    align();
    window.addEventListener('resize', align);
    window.addEventListener('orientationchange', align);
    return () => {
      window.removeEventListener('resize', align);
      window.removeEventListener('orientationchange', align);
      node.style.translate = '';
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); button.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keyboard); };
  }, [open]);

  return <div className={`popover ${className}`} ref={root} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
  }}>
    <button ref={button} type="button" className="icon-button popover-trigger" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>{trigger}</button>
    {presence.mounted && <div ref={panel} id={id} className="popover-panel" data-state={presence.state} inert={!open} onClick={event => {
      if ((event.target as HTMLElement).closest('button:not(:disabled), a')) { setOpen(false); button.current?.focus(); }
    }}>{children}</div>}
  </div>;
}
