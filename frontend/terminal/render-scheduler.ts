import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isHostedTerminal } from '../../shared/terminal.ts';
import type { Terminal, TerminalState } from './store.ts';

const SCROLL_SETTLE_MS = 120;
const FOLLOW_DISTANCE = 36;
const SCREEN_LOADING_DELAY_MS = 180;
const SCREEN_WAIT_LIMIT_MS = 3000;
const EDGE_NOTICE_MS = 2400;

type ScrollEdge = 'top' | 'bottom';
type Display = Pick<TerminalState, 'selected' | 'frame' | 'history'> & {
  revision: number;
  loading: 'history' | 'screen' | null;
  edge: ScrollEdge | null;
};
type ScrollCell = Parameters<Terminal['scroll']>[1];
type ScreenFrame = NonNullable<TerminalState['frame']>;
interface RemoteScroll {
  before?: ScreenFrame;
  ready?: ScreenFrame;
  queued?: { lines: number; cell: ScrollCell };
  moving: boolean;
  loading: boolean;
  noticeTimer: number;
  settleTimer?: number;
  deadlineTimer?: number;
}
export interface TerminalViewport {
  revision: number;
  top: number;
  height: number;
  lineHeight: number;
  moving: boolean;
}

function snapshot({ selected, frame, history, loadingOlder }: TerminalState, revision: number, screenLoading = false, edge: ScrollEdge | null = null): Display {
  const loading = screenLoading ? 'screen' : loadingOlder && !frame?.alternate ? 'history' : null;
  return { selected, frame, history, revision, loading, edge };
}

function visibleScreenChanged(before: ScreenFrame, frame: ScreenFrame) {
  if (before === frame) return false;
  if (frame.lines.length !== before.lines.length || frame.lines.some((line, row) => line !== before.lines[row])) return true;
  const styles = frame.styles ?? [], previousStyles = before.styles ?? [];
  return styles.length !== previousStyles.length || styles.some((run, index) => run.some((value, part) => value !== previousStyles[index][part]));
}

function afterIdle(callback: () => void) {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(callback, { timeout: 250 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(callback, 0);
  return () => window.clearTimeout(id);
}

function usesHostedTerminal({ devices, selected }: TerminalState) {
  const device = devices.find(item => item.id === selected?.deviceId);
  const session = device?.sessions.find(item => item.id === selected?.sessionId);
  return isHostedTerminal(session?.source ?? device?.terminal);
}

export function useTerminalDisplay(terminal: Terminal, screen: RefObject<HTMLElement | null>, font: number) {
  const [display, setDisplay] = useState(() => snapshot(terminal.store.getState(), 0));
  const [showBottom, setShowBottom] = useState(false);
  const viewport = useRef<TerminalViewport>({ revision: 0, top: 0, height: 0, lineHeight: 0, moving: false });
  const controller = useRef<{
    layout: (first: number | undefined, revision: number, font: number) => void;
    toBottom: () => void;
    scrollRemote: (lines: number, cell: ScrollCell) => void;
  }>(null);
  const scrollRemote = useCallback((lines: number, cell: ScrollCell) => controller.current?.scrollRemote(lines, cell), []);

  useLayoutEffect(() => {
    const node = screen.current!;
    const metrics = viewport.current;
    const nativeScrollEnd = 'onscrollend' in node;
    let source = terminal.store.getState(), revision = metrics.revision, published: Display | undefined;
    let hosted = usesHostedTerminal(source);
    let visibleRevision = -1, visibleFirst: number | undefined, measuredFont: number | undefined;
    let frameId: number | undefined, settleTimer: number | undefined, cancelIdle: (() => void) | undefined;
    let scrollDirty = false, endPending = false, scrolling = false, measure = false, resized = false;
    let following = true, bottomVisible = false, wantsOlder = false, maxTop = 0;
    let programTop: number | undefined, scrollLeft = node.scrollLeft;
    let remote: RemoteScroll | undefined;
    let remoteEdge: { side: ScrollEdge; frame: ScreenFrame } | undefined, edgeTimer: number | undefined;
    let verticalPadding = 0;

    function schedule() {
      frameId ??= requestAnimationFrame(update);
    }

    function endScroll() {
      endPending = true;
      schedule();
    }

    function readViewport() {
      metrics.top = node.scrollTop;
      metrics.height = node.clientHeight;
      maxTop = node.scrollHeight - metrics.height;
      measure = false;
    }

    function stopRemoteScroll() {
      if (!remote) return;
      window.clearTimeout(remote.noticeTimer);
      window.clearTimeout(remote.settleTimer);
      window.clearTimeout(remote.deadlineTimer);
      remote = undefined;
    }

    function clearRemoteEdge() {
      window.clearTimeout(edgeTimer);
      remoteEdge = undefined;
    }

    function limitRemoteRows(lines: number, frame: ScreenFrame) {
      const visibleRows = metrics.lineHeight > 0
        ? Math.floor((metrics.height - verticalPadding) / metrics.lineHeight)
        : frame.rows;
      const half = Math.max(1, Math.floor(Math.min(visibleRows, frame.rows) / 2));
      return Math.max(-half, Math.min(half, lines));
    }

    function advanceRemoteScroll() {
      const pending = remote, frame = source.frame;
      if (!pending || !frame) return;
      // The Web UI sees screen pushes; cursor-only updates do not release queued wheel input.
      if (pending.before) {
        if (!visibleScreenChanged(pending.before, frame)) return;
        pending.before = undefined;
        window.clearTimeout(pending.deadlineTimer);
        pending.ready = frame;
        if (pending.queued) {
          // Present this half-screen before sending another batch.
          schedule();
          return;
        }
      }
      const batch = pending.queued;
      if (!batch) {
        if (!pending.moving) stopRemoteScroll();
        return;
      }

      pending.queued = undefined;
      pending.before = frame;
      const lines = limitRemoteRows(batch.lines, frame);
      if (!terminal.scroll(lines, batch.cell) || remote !== pending) {
        stopRemoteScroll();
        schedule();
        return;
      }
      pending.deadlineTimer = window.setTimeout(() => {
        // A slow frame might have arrived before the next animation callback.
        if (source.frame && visibleScreenChanged(frame, source.frame)) { schedule(); return; }
        const reversed = pending.queued && Math.sign(pending.queued.lines) !== Math.sign(lines);
        stopRemoteScroll();
        if (!reversed) {
          clearRemoteEdge();
          remoteEdge = { side: lines < 0 ? 'top' : 'bottom', frame };
          edgeTimer = window.setTimeout(() => { clearRemoteEdge(); schedule(); }, EDGE_NOTICE_MS);
        }
        schedule();
      }, SCREEN_WAIT_LIMIT_MS);
    }

    function cancelHistoryIdle() {
      cancelIdle?.();
      cancelIdle = undefined;
    }

    function scheduleOlder(prepended: boolean) {
      if (prepended || !wantsOlder) return;
      // Hosted terminals can fetch while the gesture is active. iTerm2 waits for idle.
      if (hosted ? source.loadingOlder : scrolling || cancelIdle) return;
      wantsOlder = false;
      if (source.loadingOlder || source.frame?.alternate || metrics.top >= Math.max(240, metrics.height)) return;
      if (hosted) {
        if (!source.frame?.mouse && terminal.loadOlder()) following = false;
        return;
      }
      if (following) return;
      const requestRevision = revision;
      cancelIdle = afterIdle(() => {
        cancelIdle = undefined;
        if (requestRevision === revision && !scrollDirty && !scrolling && !following && !source.frame?.alternate) terminal.loadOlder();
        schedule();
      });
    }

    function update() {
      frameId = undefined;
      const previousTop = metrics.top;
      if (measure || scrollDirty) readViewport();
      if (scrollDirty) {
        // Our own anchoring writes also emit scroll events.
        const left = node.scrollLeft;
        if (programTop === undefined || Math.abs(metrics.top - programTop) >= 1 || scrollLeft !== left) {
          following = maxTop - metrics.top < FOLLOW_DISTANCE;
          scrolling = true;
          if (!hosted) {
            wantsOlder = true;
            cancelHistoryIdle();
          } else if (metrics.top !== previousTop) wantsOlder = metrics.top < previousTop;
          if (!nativeScrollEnd) {
            window.clearTimeout(settleTimer);
            settleTimer = window.setTimeout(endScroll, SCROLL_SETTLE_MS);
          }
        }
        scrollLeft = left;
        scrollDirty = false;
        programTop = undefined;
      }
      if (endPending) {
        scrolling = false;
        endPending = false;
      }
      if (resized && following && !scrolling) setTop(maxTop);
      resized = false;
      metrics.moving = scrolling;
      const show = !following && maxTop > 24;
      if (show !== bottomVisible) {
        bottomVisible = show;
        setShowBottom(show);
      }

      // Restore the reader's anchor before checking for another page.
      const prepended = revision === visibleRevision && source.history !== null && visibleFirst !== undefined && source.history.first < visibleFirst;
      scheduleOlder(prepended);
      advanceRemoteScroll();
      if (remoteEdge && source.frame && visibleScreenChanged(remoteEdge.frame, source.frame)) clearRemoteEdge();
      const next = snapshot(source, revision, remote?.loading, remoteEdge?.side);
      // Keep the last complete viewport while waiting. Apply a ready half-screen in one frame.
      const hold = (scrolling && !(hosted && prepended)) || Boolean(remote) || (!following && (next.loading === 'history' || Boolean(cancelIdle)));
      if (hold && published?.revision === revision) {
        next.frame = remote?.ready ?? published.frame;
        next.history = published.history;
      }
      if (!published || next.frame !== published.frame || next.history !== published.history
        || next.revision !== published.revision || next.loading !== published.loading || next.edge !== published.edge) {
        published = next;
        setDisplay(next);
      }
    }

    const stopMotion = () => {
      window.clearTimeout(settleTimer);
      cancelHistoryIdle();
      scrollDirty = endPending = scrolling = metrics.moving = wantsOlder = false;
      programTop = undefined;
    };

    const setTop = (position: number) => {
      const target = Math.max(0, Math.min(maxTop, position));
      if (Math.abs(metrics.top - target) >= 1) {
        metrics.top = programTop = target;
        node.scrollTop = target;
      }
    };

    controller.current = {
      layout(first, layoutRevision, size) {
        if (layoutRevision !== revision) return;
        if (size !== measuredFont) {
          metrics.lineHeight = parseFloat(getComputedStyle(node.querySelector('#grid')!).lineHeight);
          const style = getComputedStyle(node);
          verticalPadding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
          measuredFont = size;
        }
        if (following && !scrolling && !scrollDirty) {
          readViewport();
          setTop(maxTop);
        } else if (visibleRevision === layoutRevision && first !== undefined && visibleFirst !== undefined && first !== visibleFirst) {
          readViewport();
          setTop(metrics.top + (visibleFirst - first) * metrics.lineHeight);
          if (first < visibleFirst) wantsOlder = true;
        } else measure = true;
        visibleRevision = layoutRevision;
        visibleFirst = first;
        schedule();
      },
      toBottom() {
        stopMotion();
        following = true;
        readViewport();
        setTop(maxTop);
        schedule();
      },
      scrollRemote(lines, cell) {
        const { frame, selected, attached } = source;
        if (published?.selected !== selected || !attached || !frame?.mouse || (!hosted && !frame.alternate)) return;
        if (remoteEdge && remoteEdge.side !== (lines < 0 ? 'top' : 'bottom')) {
          clearRemoteEdge();
          schedule();
        }
        const starting = !remote;
        const pending = remote ??= {
          moving: true, loading: false,
          noticeTimer: window.setTimeout(() => {
            if (remote) remote.loading = true;
            schedule();
          }, SCREEN_LOADING_DELAY_MS),
        };
        const queued = pending.queued?.lines ?? 0;
        const total = Math.sign(queued) === Math.sign(lines) ? queued + lines : lines;
        pending.queued = { lines: limitRemoteRows(total, frame), cell };
        pending.moving = true;
        window.clearTimeout(pending.settleTimer);
        pending.settleTimer = window.setTimeout(() => { pending.moving = false; schedule(); }, SCROLL_SETTLE_MS);
        if (starting) advanceRemoteScroll();
        else schedule();
      },
    };

    const onScroll = () => {
      scrollDirty = metrics.moving = true;
      endPending = false;
      if (!nativeScrollEnd) window.clearTimeout(settleTimer);
      schedule();
    };
    const onWheel = (event: WheelEvent) => {
      // At the top the browser has nowhere to scroll, so it emits no scroll event.
      if (hosted && event.deltaY < 0 && !event.ctrlKey && metrics.top <= 0 && !source.frame?.alternate && !source.frame?.mouse) {
        wantsOlder = true;
        schedule();
      }
    };
    const resize = new ResizeObserver(([entry]) => {
      verticalPadding = node.clientHeight - entry.contentRect.height;
      resized = measure = true;
      schedule();
    });
    resize.observe(node);
    node.addEventListener('scroll', onScroll, { passive: true });
    node.addEventListener('wheel', onWheel, { passive: true });
    if (nativeScrollEnd) node.addEventListener('scrollend', endScroll);
    const unsubscribe = terminal.store.subscribe(next => {
      const previous = source;
      source = next;
      const changedSession = next.selected !== previous.selected;
      const wasHosted = hosted;
      if (changedSession || next.devices !== previous.devices) hosted = usesHostedTerminal(next);
      const changedHost = hosted !== wasHosted;
      const replacedHistory = previous.history?.lines.length && next.history !== previous.history
        && (!next.history || next.history.top < previous.history.top || next.history.first >= previous.history.top);
      if (changedSession || changedHost || next.frame?.cols !== previous.frame?.cols || next.frame?.alternate !== previous.frame?.alternate
        || ((hosted || next.frame?.alternate) && next.frame?.mouse !== previous.frame?.mouse) || replacedHistory) {
        metrics.revision = ++revision;
        stopRemoteScroll();
        clearRemoteEdge();
        cancelHistoryIdle();
        wantsOlder = false;
        if (changedSession) {
          following = true;
          stopMotion();
        }
      }
      if ((remote || remoteEdge) && (!next.attached || (next.error && next.error !== previous.error))) {
        stopRemoteScroll();
        clearRemoteEdge();
        schedule();
      }
      if (next.frame !== previous.frame || next.history !== previous.history || next.loadingOlder !== previous.loadingOlder || changedSession || changedHost) schedule();
    });
    schedule();
    return () => {
      controller.current = null;
      unsubscribe();
      resize.disconnect();
      node.removeEventListener('scroll', onScroll);
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('scrollend', endScroll);
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      stopMotion();
      stopRemoteScroll();
      clearRemoteEdge();
    };
  }, [terminal, screen]);

  const fullscreen = Boolean(display.frame?.alternate && display.frame.mouse);
  const first = fullscreen ? undefined : display.history?.first;
  const top = fullscreen ? undefined : display.history?.top;
  const rows = display.frame?.rows;
  useLayoutEffect(() => {
    controller.current?.layout(first, display.revision, font);
  }, [first, top, rows, display.revision, font]);

  return { display, showBottom, viewport, scrollRemote, toBottom: () => controller.current?.toBottom() };
}
