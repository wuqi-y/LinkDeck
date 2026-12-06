import { useEffect, useRef, useState } from 'react';

/**
 * Polling delivers streamed text in bursts. While `streaming`, reveal the new
 * tail gradually so a burst plays out over roughly one poll interval instead of
 * jumping. Text that is not streaming (history, completed rows) shows at once.
 */
export function useSmoothText(text: string, streaming: boolean, spanMs = 600) {
  const [shown, setShown] = useState(text);
  const shownRef = useRef(text);
  const frame = useRef<number | undefined>(undefined);

  useEffect(() => {
    const target = text;
    const reduce = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // A rewrite (not an append), a finished row, or no animation support: jump.
    if (!streaming || reduce || typeof requestAnimationFrame !== 'function' || !target.startsWith(shownRef.current)) {
      shownRef.current = target;
      setShown(target);
      return;
    }
    const from = shownRef.current.length, backlog = target.length - from;
    if (backlog <= 0) return;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / spanMs);
      const next = target.slice(0, from + Math.ceil(backlog * progress));
      shownRef.current = next;
      setShown(next);
      if (progress < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current); };
  }, [text, streaming, spanMs]);

  return shown;
}
