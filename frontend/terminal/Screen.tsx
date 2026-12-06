import { memo, useRef, type CSSProperties, type ReactNode } from 'react';
import type { Scrollback, TerminalScreen } from '../../shared/terminal.ts';

/** Rows per scrollback block, aligned to iTerm2's absolute row numbers. */
export const SCROLLBACK_CHUNK = 200;

const Chunk = memo(function Chunk({ text, rows }: { text: string; rows: number }) {
  return <span className="scrollback-chunk" style={{ '--rows': rows } as CSSProperties}>{text}</span>;
});

interface CachedChunk { end: number; head: string; tail: string; text: string }

/**
 * History rows in blocks. A row's text never changes once it scrolls off, so a
 * block whose range and edge rows match is reused instead of joined again.
 */
export function ScrollbackLines({ history }: { history: Scrollback | null }) {
  const cache = useRef(new Map<number, CachedChunk>());
  if (!history?.lines.length) { cache.current.clear(); return null; }
  const { first, top, lines } = history;
  const next = new Map<number, CachedChunk>(), chunks: ReactNode[] = [];
  for (let start = first; start < top;) {
    const end = Math.min(top, (Math.floor(start / SCROLLBACK_CHUNK) + 1) * SCROLLBACK_CHUNK);
    const head = lines[start - first], tail = lines[end - 1 - first];
    const cached = cache.current.get(start);
    const chunk = cached && cached.end === end && cached.head === head && cached.tail === tail ? cached
      : { end, head, tail, text: lines.slice(start - first, end - first).join('\n') + '\n' };
    next.set(start, chunk);
    chunks.push(<Chunk key={start} text={chunk.text} rows={end - start} />);
    start = end;
  }
  cache.current = next;
  return chunks;
}
type Run = NonNullable<TerminalScreen['styles']>[number];

/** One screen row as its own block, so a frame that changes one row lays out one row. */
const Row = memo(function Row({ line, runs, signature: _signature }: { line: string; runs: Run[]; signature: string }) {
  if (!runs.length) return <span className="screen-row">{line + '\n'}</span>;
  const content: ReactNode[] = [];
  let offset = 0;
  for (const [, start, end, fg, bg, flags] of runs) {
    if (start > offset) content.push(line.slice(offset, start));
    content.push(<span key={start} style={{ color: fg, backgroundColor: bg, fontWeight: flags & 1 ? 'bold' : undefined, fontStyle: flags & 2 ? 'italic' : undefined, opacity: flags & 4 ? .65 : undefined }}>{line.slice(start, end)}</span>);
    offset = end;
  }
  content.push(line.slice(offset) + '\n');
  return <span className="screen-row">{content}</span>;
}, (a, b) => a.line === b.line && a.signature === b.signature);

export function ScreenLines({ frame }: { frame: TerminalScreen | null }) {
  if (!frame) return null;
  const byRow: Run[][] = frame.lines.map(() => []);
  for (const run of frame.styles || []) byRow[run[0]]?.push(run);
  return frame.lines.map((line, row) => <Row key={row} line={line} runs={byRow[row]} signature={byRow[row].map(run => run.join(',')).join(';')} />);
}
