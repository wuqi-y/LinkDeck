import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';

type NavDirection = 'forward' | 'back' | 'switch';

function routeDepth(pathname: string) {
  if (pathname === '/') return 0;
  if (/^\/(codex|agents)\/[^/]+\/[^/]+/.test(pathname)) return 2;
  return 1;
}

function routeSurface(pathname: string) {
  if (pathname === '/') return 'home';
  if (pathname === '/terminal') return 'terminal';
  if (pathname === '/agy') return 'agy';
  if (/^\/(codex|agents)(\/|$)/.test(pathname)) return 'codex';
  return pathname;
}

/**
 * Lightweight, native-feeling route transition stage.
 * Never changes React `key` on the wrapper so active workspace shells and
 * WebSocket channels stay mounted across in-place route changes.
 * Animates top-level surface transitions and clears `data-animating` once
 * settled so `display: contents` leaves `position: fixed` descendants intact.
 */
export function RouteTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const prevPath = useRef(pathname);
  const stageRef = useRef<HTMLDivElement>(null);
  const [nav, setNav] = useState<{ direction: NavDirection; active: boolean }>({
    direction: 'switch',
    active: false,
  });

  useEffect(() => {
    if (prevPath.current === pathname) return;
    const fromPath = prevPath.current;
    const fromDepth = routeDepth(fromPath);
    const toDepth = routeDepth(pathname);
    prevPath.current = pathname;
    const direction: NavDirection = toDepth > fromDepth ? 'forward' : toDepth < fromDepth ? 'back' : 'switch';
    const sameSurface = routeSurface(fromPath) === routeSurface(pathname);
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (sameSurface || reduced) {
      setNav({ direction, active: false });
      return;
    }
    const stage = stageRef.current;
    if (stage && stage.dataset.animating === 'true') {
      stage.dataset.animating = 'false';
      void stage.offsetWidth;
      stage.dataset.animating = 'true';
    }
    setNav({ direction, active: true });
    const timer = setTimeout(() => {
      setNav(current => (current.active ? { ...current, active: false } : current));
    }, 260);
    return () => clearTimeout(timer);
  }, [pathname]);

  return (
    <div
      ref={stageRef}
      className="ld-route-stage"
      data-nav={nav.direction}
      data-animating={nav.active ? 'true' : undefined}
      onAnimationEnd={event => {
        if (event.target !== event.currentTarget) return;
        setNav(current => (current.active ? { ...current, active: false } : current));
      }}
    >
      {children}
    </div>
  );
}
