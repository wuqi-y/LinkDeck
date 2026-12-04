import type { Scrollback } from '../../shared/terminal.ts';
// Each update carries the newest suffix. A cached full frame can arrive just
// after the first live update when joining an already watched session.
export function mergeHistory(previous: Scrollback | null | undefined, update: Scrollback | null | undefined) {
  if (!update) return null;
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
