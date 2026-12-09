import { useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react';
import { usePresence } from '../ui/presence.ts';
import { useSwipeDismiss } from '../ui/gesture.ts';
import { useMedia } from '../ui/preferences.ts';

function focusableElements(container: HTMLElement | null) {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter(el => !el.closest('[hidden]') && (el.getClientRects ? el.getClientRects().length > 0 || el.offsetParent !== null : true));
}

/**
 * Industry-standard animated modal & mobile bottom sheet.
 * - Desktop: centered frosted card with scale + opacity enter/exit
 * - Mobile portrait: native bottom sheet with drag handle & swipe-down dismiss
 * - Mobile landscape: compact centered card with internal scroll & safe-area insets
 * - Removes dialog role & turns inert immediately on close so assistive tech
 *   and synchronous tests never observe a closing ghost dialog.
 */
export function Modal({
  open,
  onClose,
  role = 'dialog',
  labelledBy,
  describedBy,
  canDismiss = true,
  wide = false,
  className = '',
  backdropClassName = '',
  asForm = false,
  onSubmit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  role?: 'dialog' | 'alertdialog';
  labelledBy?: string;
  describedBy?: string;
  canDismiss?: boolean;
  wide?: boolean;
  className?: string;
  backdropClassName?: string;
  asForm?: boolean;
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
}) {
  const presence = usePresence(open, 175);
  const cardRef = useRef<HTMLDivElement & HTMLFormElement>(null);
  const portraitSheet = useMedia('(max-width: 600px)');

  useSwipeDismiss({
    target: cardRef,
    enabled: open && canDismiss && portraitSheet,
    direction: 'down',
    onDismiss: onClose,
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && canDismiss) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusableElements(cardRef.current);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previous?.isConnected) previous.focus();
    };
  }, [open, canDismiss, onClose]);

  if (!presence.mounted) return null;

  const dialogProps = {
    ref: cardRef,
    className: `ld-modal-card${wide ? ' ld-modal-wide' : ''}${className ? ` ${className}` : ''}`,
    role: open ? role : undefined,
    'aria-modal': open ? ('true' as const) : undefined,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
  };

  return (
    <div
      className={`ld-modal-backdrop${backdropClassName ? ` ${backdropClassName}` : ''}`}
      data-state={presence.state}
      inert={!open}
      aria-hidden={!open || undefined}
      role="presentation"
      onPointerDown={event => {
        if (event.target === event.currentTarget && canDismiss) onClose();
      }}
    >
      {asForm ? (
        <form {...dialogProps} onSubmit={onSubmit}>
          <span className="ld-sheet-handle" aria-hidden="true" />
          {children}
        </form>
      ) : (
        <div {...dialogProps}>
          <span className="ld-sheet-handle" aria-hidden="true" />
          {children}
        </div>
      )}
    </div>
  );
}

/** Animated confirmation dialog that replaces native window.confirm. */
export function ConfirmModal({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel = '取消',
  danger = true,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="alertdialog"
      labelledBy={titleId}
      describedBy={bodyId}
      className="home-dialog home-confirm"
      backdropClassName="home-modal"
    >
      <div className="ld-modal-head">
        <h2 id={titleId}>{title}</h2>
      </div>
      <p id={bodyId} className="ld-modal-lead home-dialog-lead">{body}</p>
      <div className="ld-modal-actions home-dialog-actions">
        <button ref={cancelRef} type="button" className="btn-ghost" onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={danger ? 'danger-button' : 'primary'}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
