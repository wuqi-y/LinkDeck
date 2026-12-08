import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Loads the previous page as the reader scrolls near the top of the
 * conversation. `load` resolves to false when the page could not be read; the
 * sentinel then waits for a click instead of retrying in a loop.
 */
export function LoadOlder({ load, loading, className = 'load-older', scrollRoot }: {
  load: () => Promise<boolean>; loading: boolean; className?: string; scrollRoot?: RefObject<HTMLElement | null>;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const latest = useRef(load);
  useLayoutEffect(() => { latest.current = load; });
  const [stalled, setStalled] = useState(false);
  const busy = useRef(false);
  const observable = typeof IntersectionObserver !== 'undefined';

  useEffect(() => {
    const element = sentinel.current;
    if (!element || loading || stalled || !observable) return;
    const root = scrollRoot?.current ?? element.closest<HTMLElement>('.conversation-scroll, .cx-scroll, main');
    // A fresh observer reports the current state, so a page that leaves the
    // sentinel in view chains straight into the next one.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || busy.current) return;
      busy.current = true;
      void latest.current().then(ok => { if (!ok) setStalled(true); }, () => setStalled(true)).finally(() => { busy.current = false; });
    }, { root, rootMargin: '600px 0px 0px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading, stalled, observable, scrollRoot]);

  const retry = () => {
    setStalled(false);
    void load().then(ok => { if (!ok) setStalled(true); });
  };

  return (
    <div ref={sentinel} className={`${className} load-older-sentinel`} role="status" aria-live="polite">
      {loading ? <span className="load-older-spinner">正在加载较早记录…</span>
        : stalled || !observable ? <button type="button" onClick={retry}>{stalled ? '重新加载较早记录' : '加载较早记录'}</button>
          : null}
    </div>
  );
}
