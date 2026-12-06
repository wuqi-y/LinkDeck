import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { usePresence } from '../ui/presence.ts';

/** Menus close on outside interaction; Escape returns focus to their trigger. */
export function Popover({ label, trigger, children, className = '' }: { label: string; trigger: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), id = useId();
  const presence = usePresence(open);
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
    {presence.mounted && <div id={id} className="popover-panel" data-state={presence.state} inert={!open} onClick={event => {
      if ((event.target as HTMLElement).closest('button:not(:disabled), a')) { setOpen(false); button.current?.focus(); }
    }}>{children}</div>}
  </div>;
}
