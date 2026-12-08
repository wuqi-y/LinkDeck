import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { Scrollback, TerminalScreen } from '../../shared/terminal.ts';
import type { TerminalViewport } from './render-scheduler.ts';

/** Rows per scrollback block, aligned to iTerm2's absolute row numbers. */
export const SCROLLBACK_CHUNK = 200;
const PREPARE_BUDGET_MS = 8;
const CHUNKS_PER_FRAME = 2;

const Chunk = memo(function Chunk({ text, rows }: { text?: string; rows: number }) {
  const pending = text === undefined;
  return <span className={`scrollback-chunk${pending ? ' scrollback-placeholder' : ''}`} style={{ '--rows': rows } as CSSProperties}
    aria-hidden={pending || undefined}>{text}</span>;
});

interface Block { start: number; end: number; head: string; tail: string }
interface CachedChunk extends Block { text: string }

function cachedText(cache: Map<number, CachedChunk>, block: Block) {
  const cached = cache.get(block.start);
  return cached?.end === block.end && cached.head === block.head && cached.tail === block.tail ? cached : undefined;
}

function joinBlock({ first, lines }: Scrollback, { start, end }: Block) {
  return lines.slice(start - first, end - first).join('\n') + '\n';
}

type ScrollbackProps = { history: Scrollback | null; renderWhileScrolling?: boolean } & (
  { revision: number; viewport: RefObject<TerminalViewport> } | { revision?: undefined; viewport?: undefined }
);

/**
 * History rows in blocks. A row's text never changes once it scrolls off, so a
 * block whose range and edge rows match is reused instead of joined again.
 */
export const ScrollbackLines = memo(function ScrollbackLines({ history, revision, viewport, renderWhileScrolling = false }: ScrollbackProps) {
  const cache = useRef(new Map<number, CachedChunk>());
  const [prepared, setPrepared] = useState(cache.current);
  const request = useRef(0);
  const blocks = useMemo(() => {
    if (!history?.lines.length) return [];
    const { first, top, lines } = history;
    const result: Block[] = [];
    for (let start = first; start < top;) {
      const end = Math.min(top, (Math.floor(start / SCROLLBACK_CHUNK) + 1) * SCROLLBACK_CHUNK);
      result.push({ start, end, head: lines[start - first], tail: lines[end - 1 - first] });
      start = end;
    }
    return result;
  }, [history]);

  useLayoutEffect(() => {
    if (!history || !viewport) return;
    const source = history;
    const { first } = source;
    const sequence = ++request.current;
    const retained = new Map<number, CachedChunk>(), pending: Block[] = [];
    for (const block of blocks) {
      const cached = cachedText(cache.current, block);
      if (cached) retained.set(block.start, cached);
      else pending.push(block);
    }
    cache.current = retained;
    if (!pending.length) return;

    let frameId: number;
    const prepare = () => {
      const { top: pixels, height, lineHeight, moving, revision: currentRevision } = viewport.current;
      if (sequence !== request.current || revision !== currentRevision) return;
      if (lineHeight > 0 && (!moving || renderWhileScrolling)) {
        const start = first + pixels / lineHeight, end = start + height / lineHeight;
        const distance = (block: Block) => Math.max(start - block.end, block.start - end, 0);
        // A fetched page can enter the viewport before the scroll gesture ends.
        // Prepare those visible rows immediately and defer offscreen work.
        if (!moving || pending.some(block => distance(block) === 0)) {
          const deadline = performance.now() + PREPARE_BUDGET_MS;
          pending.sort((a, b) => distance(b) - distance(a));
          const next = new Map(cache.current);
          // Cap DOM insertions so React and browser layout have time in this frame.
          for (let count = 0; pending.length && count < CHUNKS_PER_FRAME; count++) {
            if (count && performance.now() >= deadline) break;
            const block = pending.at(-1)!;
            if (moving && distance(block) > 0) break;
            pending.pop();
            next.set(block.start, { ...block, text: joinBlock(source, block) });
          }
          cache.current = next;
          setPrepared(next);
        }
      }
      if (pending.length) frameId = requestAnimationFrame(prepare);
    };
    frameId = requestAnimationFrame(prepare);
    return () => { request.current++; cancelAnimationFrame(frameId); };
  }, [blocks, history, revision, viewport, renderWhileScrolling]);

  if (!history) return null;
  // Standalone rendering has no measured viewport and renders its existing static markup.
  return blocks.map(block => <Chunk key={block.start} text={viewport ? cachedText(prepared, block)?.text : joinBlock(history, block)}
    rows={block.end - block.start} />);
});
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

export const ScreenLines = memo(function ScreenLines({ frame }: { frame: TerminalScreen | null }) {
  if (!frame) return null;
  const byRow: Run[][] = frame.lines.map(() => []);
  for (const run of frame.styles || []) byRow[run[0]]?.push(run);
  return frame.lines.map((line, row) => <Row key={row} line={line} runs={byRow[row]} signature={byRow[row].map(run => run.join(',')).join(';')} />);
});
