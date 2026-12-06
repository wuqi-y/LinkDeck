import type { Scrollback, ScrollbackPage } from '../../shared/terminal.ts';
import { MAX_HISTORY_LINES } from '../../shared/protocol.ts';

/** Rows kept in the browser, live window plus pages loaded by scrolling up. */
export const MAX_RETAINED_LINES = 20_000;

// Each update carries the newest suffix. A cached full frame can arrive just
// after the first live update when joining an already watched session.
function mergeWindow(previous: Scrollback | null | undefined, update: Scrollback) {
  const { first, top, lines } = update;
  const suffixStart = top - lines.length;
  if (suffixStart === first) return update;
  if (!previous || suffixStart > previous.top || suffixStart < previous.first) {
    return { first: suffixStart, top, lines };
  }
  const start = Math.max(first, previous.first);
  if (!lines.length && previous.first === start && previous.top === top) return previous;
  const retained = previous.lines.slice(start - previous.first, suffixStart - previous.first);
  return { first: start, top, lines: retained.concat(lines) };
}

/**
 * `keepOlder` holds on to rows older than the live window (pages the viewer
 * loaded) while the terminal width is unchanged. Rows iTerm2 itself dropped,
 * such as after clearing the buffer, shrink the window below its full size and
 * are dropped here too.
 */
export function mergeHistory(previous: Scrollback | null | undefined, update: Scrollback | null | undefined, keepOlder = false): Scrollback | null {
  if (!update) return null;
  const next = mergeWindow(previous, update);
  if (!keepOlder || !previous || update.top - update.first < MAX_HISTORY_LINES || update.top < previous.top
    || previous.first >= next.first || previous.top < next.first) return next;
  const lines = previous.lines.slice(0, next.first - previous.first).concat(next.lines).slice(-MAX_RETAINED_LINES);
  return { first: next.top - lines.length, top: next.top, lines };
}

/** Prepends an older page when it ends exactly where the retained rows begin. */
export function prependHistory(history: Scrollback, page: ScrollbackPage): Scrollback | null {
  if (page.top !== history.first) return null;
  if (!page.lines.length) return history;
  return { first: page.first, top: history.top, lines: page.lines.concat(history.lines) };
}
