import { useEffect, useState } from 'react';

export type PresenceState = 'open' | 'closed';

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// Without animation frames (tests, some embedded views) nothing animates: mount and unmount at once.
const animates = () => typeof requestAnimationFrame === 'function' && !reducedMotion();

/**
 * Keeps an element mounted for its exit animation. Render while `mounted`, and
 * put `state` on `data-state` so CSS can animate both directions.
 */
export function usePresence(open: boolean, exitMs = 150) {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<PresenceState>(open ? 'open' : 'closed');
  useEffect(() => {
    if (open) {
      setMounted(true);
      // Next frame so the closed → open transition actually runs on mount.
      if (!animates()) { setState('open'); return; }
      const frame = requestAnimationFrame(() => setState('open'));
      return () => cancelAnimationFrame(frame);
    }
    setState('closed');
    if (!animates()) { setMounted(false); return; }
    const timer = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(timer);
  }, [open, exitMs]);
  return { mounted: open || (mounted && animates()), state: open ? state : 'closed' as PresenceState };
}
