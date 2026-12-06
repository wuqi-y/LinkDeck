import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Follow new output only while reading the bottom; older pages keep their visible position. */
export function useConversationScroll(content: RefObject<HTMLElement | null>, session: string) {
  const anchor = useRef<{ top: number; height: number } | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const scrollElement = useCallback(() => content.current?.closest<HTMLElement>('.conversation-scroll, .cx-scroll, main'), [content]);
  useLayoutEffect(() => {
    const element = content.current, scroll = scrollElement();
    if (!element || !scroll) return;
    let following = true;
    anchor.current = null;
    const position = () => {
      following = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
      setAwayFromBottom(!following);
    };
    const resize = () => {
      if (anchor.current) {
        scroll.scrollTop = anchor.current.top + scroll.scrollHeight - anchor.current.height;
        anchor.current = null;
      } else if (following) scroll.scrollTop = scroll.scrollHeight;
    };
    scroll.scrollTop = scroll.scrollHeight;
    setAwayFromBottom(false);
    scroll.addEventListener('scroll', position, { passive: true });
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    // The viewport changes when the composer grows or the on-screen keyboard opens.
    observer.observe(scroll);
    return () => { observer.disconnect(); scroll.removeEventListener('scroll', position); };
  }, [content, session, scrollElement]);
  const preserveScroll = useCallback(() => {
    const scroll = scrollElement();
    if (scroll) anchor.current = { top: scroll.scrollTop, height: scroll.scrollHeight };
  }, [scrollElement]);
  const scrollToBottom = useCallback(() => {
    const scroll = scrollElement();
    if (scroll) { scroll.scrollTop = scroll.scrollHeight; scroll.dispatchEvent(new Event('scroll')); }
  }, [scrollElement]);
  return { preserveScroll, awayFromBottom, scrollToBottom };
}
