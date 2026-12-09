import { useEffect, useLayoutEffect } from 'react';
import { useMedia } from './preferences.ts';

/**
 * Unified mobile viewport query: covers narrow portrait screens AND phones held
 * in landscape (short viewport height, width <= 960px), without falsely matching
 * desktop windows. Keep `(max-width: ...)` first for test-harness matchMedia.
 */
export function mobileViewportQuery(maxWidth: number) {
  return `(max-width: ${maxWidth}px), (orientation: landscape) and (max-height: 540px) and (max-width: 960px)`;
}

export function useIsMobile(maxWidth = 760) {
  return useMedia(mobileViewportQuery(maxWidth));
}

export function isCompactLandscapeViewport() {
  if (typeof window === 'undefined') return false;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const width = window.visualViewport?.width ?? window.innerWidth;
  return width > height && height <= 540 && width <= 960;
}

/** Suppresses color transitions for one paint frame so theme swaps never smear. */
export function suppressThemeTransitions() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.add('ld-theme-switching');
  // Force style flush so the suppression applies to the simultaneous theme change.
  void root.offsetWidth;
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => root.classList.remove('ld-theme-switching'));
    });
  } else {
    root.classList.remove('ld-theme-switching');
  }
}

function insidePinchZone(target: EventTarget | null) {
  const el = target as { closest?: (selector: string) => Element | null } | null;
  return Boolean(typeof el?.closest === 'function' && el.closest('[data-allow-pinch="true"]'));
}

/**
 * Installs app-like viewport behavior across all Web routes:
 * 1. Tracks visualViewport height/width/offset (--vvh/--vvw/--vvo) for mobile keyboards & rotation.
 * 2. Publishes orientation and compact-landscape data attributes on <html>, with
 *    post-rotation settle ticks for iOS Safari's delayed viewport resize.
 * 3. Blocks page-wide pinch-to-zoom, Safari gesture zoom, double-tap zoom, and
 *    Ctrl/Meta+wheel zoom everywhere EXCEPT inside `[data-allow-pinch="true"]`
 *    (the interactive image zoom viewer).
 */
export function useViewportShell() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    const style = root.style;
    let lastOrientation = '';
    let rotateTimer: ReturnType<typeof setTimeout> | undefined;
    const settleTimers: ReturnType<typeof setTimeout>[] = [];

    const update = () => {
      const width = Math.round(viewport?.width ?? window.innerWidth);
      const height = Math.round(viewport?.height ?? window.innerHeight);
      const offsetTop = Math.round(viewport?.offsetTop ?? 0);
      style.setProperty('--vvh', `${height}px`);
      style.setProperty('--vvw', `${width}px`);
      style.setProperty('--vvo', `${offsetTop}px`);

      const orientation = width > height ? 'landscape' : 'portrait';
      const compactLandscape = width > height && height <= 540 && width <= 960;
      root.dataset.orientation = orientation;
      if (compactLandscape) root.dataset.mobileLandscape = 'true';
      else delete root.dataset.mobileLandscape;

      if (lastOrientation && lastOrientation !== orientation) {
        root.dataset.rotating = 'true';
        clearTimeout(rotateTimer);
        rotateTimer = setTimeout(() => { delete root.dataset.rotating; }, 220);
        // iOS Safari can retain a non-zero page scroll offset after rotation.
        if ((window.scrollX || 0) !== 0 || (window.scrollY || 0) !== 0) window.scrollTo?.(0, 0);
      }
      lastOrientation = orientation;
    };

    const onOrientationChange = () => {
      update();
      while (settleTimers.length) clearTimeout(settleTimers.pop());
      // Mobile browsers often finish animating toolbar / safe-area changes 100-350ms after rotation.
      for (const delay of [80, 220, 420]) {
        settleTimers.push(setTimeout(update, delay));
      }
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', onOrientationChange);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    const screenOrientation = typeof screen !== 'undefined' ? screen.orientation : undefined;
    screenOrientation?.addEventListener?.('change', onOrientationChange);

    return () => {
      clearTimeout(rotateTimer);
      while (settleTimers.length) clearTimeout(settleTimers.pop());
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', onOrientationChange);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      screenOrientation?.removeEventListener?.('change', onOrientationChange);
      style.removeProperty('--vvh');
      style.removeProperty('--vvw');
      style.removeProperty('--vvo');
      delete root.dataset.orientation;
      delete root.dataset.mobileLandscape;
      delete root.dataset.rotating;
    };
  }, []);

  useEffect(() => {
    let lastTouchEnd = 0;

    // Prevent two-finger pinch zoom anywhere outside an explicit image zoom canvas.
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length > 1 && !insidePinchZone(event.target)) {
        event.preventDefault();
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length > 1 && !insidePinchZone(event.target)) {
        event.preventDefault();
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (insidePinchZone(event.target)) return;
      const now = Date.now();
      // Guard against iOS Safari double-tap-to-zoom while leaving text inputs/buttons intact.
      if (now - lastTouchEnd <= 300) {
        const target = event.target as Element | null;
        if (!target?.closest('input, textarea, [contenteditable="true"], button, a, label, summary')) {
          event.preventDefault();
        }
      }
      lastTouchEnd = now;
    };
    // Safari-specific trackpad & iOS gesture events.
    const onGesture = (event: Event) => {
      if (!insidePinchZone(event.target)) event.preventDefault();
    };
    // Desktop / trackpad pinch emits Ctrl+wheel.
    const onWheel = (event: WheelEvent) => {
      if ((event.ctrlKey || event.metaKey) && !insidePinchZone(event.target)) {
        event.preventDefault();
      }
    };

    const active = { passive: false } as const;
    document.addEventListener('touchstart', onTouchStart, active);
    document.addEventListener('touchmove', onTouchMove, active);
    document.addEventListener('touchend', onTouchEnd, active);
    document.addEventListener('gesturestart', onGesture, active);
    document.addEventListener('gesturechange', onGesture, active);
    document.addEventListener('gestureend', onGesture, active);
    window.addEventListener('wheel', onWheel, active);

    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('gesturestart', onGesture);
      document.removeEventListener('gesturechange', onGesture);
      document.removeEventListener('gestureend', onGesture);
      window.removeEventListener('wheel', onWheel);
    };
  }, []);
}
