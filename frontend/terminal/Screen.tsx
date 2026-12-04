import type { ReactNode } from 'react';
import type { TerminalScreen } from '../../shared/terminal.ts';
export function ScreenLines({ frame }: { frame: TerminalScreen | null }) {
  if (!frame) return null;
  if (!frame.styles?.length) return frame.lines.join('\n');
  const content: ReactNode[] = []; let index = 0;
  for (const [row, line] of frame.lines.entries()) {
    let offset = 0;
    while (frame.styles[index]?.[0] === row) {
      const [, start, end, fg, bg, flags] = frame.styles[index++];
      content.push(line.slice(offset, start));
      content.push(<span key={`${row}:${start}`} style={{ color: fg, backgroundColor: bg, fontWeight: flags & 1 ? 'bold' : undefined, fontStyle: flags & 2 ? 'italic' : undefined, opacity: flags & 4 ? .65 : undefined }}>{line.slice(start, end)}</span>);
      offset = end;
    }
    content.push(line.slice(offset) + (row < frame.lines.length - 1 ? '\n' : ''));
  }
  return content;
}
