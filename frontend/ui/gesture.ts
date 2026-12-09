import { useEffect, type RefObject } from 'react';

function isInteractiveSwipeTarget(target: EventTarget | null) {
  const el = target as { closest?: (selector: string) => Element | null } | null;
  return Boolean(
    typeof el?.closest === 'function'
    && el.closest('[data-allow-pinch="true"], [role="slider"], input[type="range"], dialog[open]'),
  );
}

/**
 * Native-app-like left-edge swipe right gesture (e.g. open drawer or navigate back).
 * Ignores touches inside open dialogs, sliders, pinch zones, or horizontally scrolled areas.
 */
export function useLeftEdgeSwipe({
  enabled,
  onSwipe,
  edgeWidth = 26,
  threshold = 56,
}: {
  enabled: boolean;
  onSwipe: () => void;
  edgeWidth?: number;
  threshold?: number;
}) {
  useEffect(() => {
    if (!enabled) return;
    let startX = 0, startY = 0, tracking = false, fired = false;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || isInteractiveSwipeTarget(event.target)) return;
      const touch = event.touches[0];
      if (touch.clientX > edgeWidth) return;
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
      fired = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || fired || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (dy > 32 && dy > dx) { tracking = false; return; }
      if (dx >= threshold && dx > dy * 1.4) {
        fired = true;
        tracking = false;
        navigator.vibrate?.(6);
        onSwipe();
      }
    };

    const reset = () => { tracking = false; fired = false; };
    const passive = { passive: true } as const;
    document.addEventListener('touchstart', onTouchStart, passive);
    document.addEventListener('touchmove', onTouchMove, passive);
    document.addEventListener('touchend', reset, passive);
    document.addEventListener('touchcancel', reset, passive);
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', reset);
      document.removeEventListener('touchcancel', reset);
    };
  }, [enabled, onSwipe, edgeWidth, threshold]);
}

/**
 * Interactive follow-finger swipe-to-dismiss for mobile drawers (swipe left/right)
 * and bottom sheets (swipe down from top or grab handle).
 */
export function useSwipeDismiss({
  target,
  enabled,
  direction,
  onDismiss,
  threshold = 72,
}: {
  target: RefObject<HTMLElement | null>;
  enabled: boolean;
  direction: 'left' | 'right' | 'down';
  onDismiss: () => void;
  threshold?: number;
}) {
  useEffect(() => {
    const node = target.current;
    if (!enabled || !node) return;
    let startX = 0, startY = 0, delta = 0, dragging = false, decided = false;

    const findScrollable = (el: Element | null): HTMLElement | null => {
      let cur = el instanceof HTMLElement ? el : null;
      while (cur && cur !== node) {
        const style = getComputedStyle(cur);
        if (/(auto|scroll)/.test(style.overflowY) && cur.scrollHeight > cur.clientHeight + 2) return cur;
        cur = cur.parentElement;
      }
      return node.scrollHeight > node.clientHeight + 2 ? node : null;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (direction === 'down') {
        const scroller = findScrollable(event.target as Element | null);
        // Only start vertical sheet drag when at scroll top (or from the grabber/header).
        const onHandle = (event.target as Element | null)?.closest('.ld-sheet-handle, .modal-header, .home-dialog-head, .overview-heading, .cx-inspector-head');
        if (scroller && scroller.scrollTop > 2 && !onHandle) return;
      }
      startX = touch.clientX;
      startY = touch.clientY;
      delta = 0;
      dragging = true;
      decided = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!dragging || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const primary = direction === 'down' ? dy : direction === 'left' ? -dx : dx;
      const secondary = direction === 'down' ? Math.abs(dx) : Math.abs(dy);

      if (!decided) {
        if (Math.abs(primary) < 8 && secondary < 8) return;
        if (primary <= 0 || secondary > primary * 1.15) { dragging = false; return; }
        decided = true;
        node.style.transition = 'none';
      }
      delta = Math.max(0, primary);
      if (direction === 'down') node.style.transform = `translate3d(0, ${delta}px, 0)`;
      else if (direction === 'left') node.style.transform = `translate3d(${-delta}px, 0, 0)`;
      else node.style.transform = `translate3d(${delta}px, 0, 0)`;
    };

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      const shouldDismiss = decided && delta >= threshold;
      node.style.transition = '';
      node.style.transform = '';
      decided = false;
      delta = 0;
      if (shouldDismiss) onDismiss();
    };

    const passive = { passive: true } as const;
    node.addEventListener('touchstart', onTouchStart, passive);
    node.addEventListener('touchmove', onTouchMove, passive);
    node.addEventListener('touchend', finish, passive);
    node.addEventListener('touchcancel', finish, passive);
    return () => {
      node.style.transition = '';
      node.style.transform = '';
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchmove', onTouchMove);
      node.removeEventListener('touchend', finish);
      node.removeEventListener('touchcancel', finish);
    };
  }, [target, enabled, direction, onDismiss, threshold]);
}
