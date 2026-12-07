import type { IBuffer, IBufferCell, Terminal } from '@xterm/headless';
import type { StyleRun } from '../../shared/terminal.ts';
import { MAX_FRAME_BYTES } from '../../shared/protocol.ts';

// Same palette and frame rules as the iTerm2 bridge (client/bridge/iterm_bridge.py),
// so a Web page renders both terminals alike.
const ANSI_BASE = [
  '393b40', 'ed777d', '92cb97', 'e4c786', '82a9e4', 'c09cdb', '83c7c9', 'd9dadd',
  '85878c', 'ff999e', 'ade1ac', 'f4dba0', 'a2c2f4', 'd5b1ed', 'a2dedf', 'f4f4f5',
];
const encoder = new TextEncoder();
const hex = (value: number) => value.toString(16).padStart(2, '0');

export function paletteColor(index: number) {
  if (index < 16) return `#${ANSI_BASE[index]}`;
  if (index < 232) {
    const levels = [0, 95, 135, 175, 215, 255], cube = index - 16;
    return `#${[Math.floor(cube / 36), Math.floor(cube / 6) % 6, cube % 6].map(v => hex(levels[v])).join('')}`;
  }
  return `#${hex(8 + 10 * (index - 232)).repeat(3)}`;
}

function color(cell: IBufferCell, part: 'Fg' | 'Bg') {
  const value = part === 'Fg' ? cell.getFgColor() : cell.getBgColor();
  if (part === 'Fg' ? cell.isFgRGB() : cell.isBgRGB()) return `#${hex(value >> 16 & 255)}${hex(value >> 8 & 255)}${hex(value & 255)}`;
  if (part === 'Fg' ? cell.isFgPalette() : cell.isBgPalette()) return paletteColor(value);
  return '';
}

/** Terminal text is data, not HTML or executable control sequences. */
export const cleanText = (value: string) => [...value].filter(char => { const code = char.codePointAt(0)!; return code >= 32 && code !== 127; }).join('');

/** One row as text plus style runs with UTF-16 offsets, the browser's string units. */
export function readRow(buffer: IBuffer, index: number, cols: number, row: number, runs: StyleRun[] | null) {
  const line = buffer.getLine(index);
  if (!line) return '';
  let text = '', visible = 0, run: StyleRun | null = null;
  const cell = buffer.getNullCell();
  for (let x = 0; x < cols; x++) {
    if (!line.getCell(x, cell)) break;
    // The trailing half of a wide glyph has width 0 and no text of its own.
    if (cell.getWidth() === 0) continue;
    const chars = cleanText(cell.getChars()) || ' ', start = text.length;
    text += chars;
    if (chars !== ' ') visible = text.length;
    if (!runs) continue;
    let fg = color(cell, 'Fg'), bg = color(cell, 'Bg');
    const flags = (cell.isBold() ? 1 : 0) | (cell.isItalic() ? 2 : 0) | (cell.isDim() ? 4 : 0);
    if (cell.isInverse()) [fg, bg] = [bg || '#17181a', fg || '#dedee1'];
    if (!fg && !bg && !flags) { run = null; continue; }
    if (run && run[2] === start && run[3] === fg && run[4] === bg && run[5] === flags) run[2] = text.length;
    else { run = [row, start, text.length, fg, bg, flags]; runs.push(run); }
    if (bg) visible = text.length;
  }
  return text.slice(0, visible);
}

/** Keeps the newest contiguous rows that fit in one frame next to `frame`. */
export function historySuffix(lines: string[], frame: unknown) {
  let budget = MAX_FRAME_BYTES - encoder.encode(JSON.stringify(frame)).length - 1024;
  if (budget < 0) throw new Error('终端屏幕超过传输上限');
  for (let index = lines.length - 1; index >= 0; index--) {
    budget -= encoder.encode(JSON.stringify(lines[index])).length + 1;
    if (budget < 0 || lines[index].length > 32000) return lines.slice(index + 1);
  }
  return lines;
}

/** The visible screen of `term` as a `screen` message without history. */
export function screenFrame(term: Terminal, sessionId: string) {
  const buffer = term.buffer.active, { cols, rows } = term;
  let runs: StyleRun[] | null = [];
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    lines.push(readRow(buffer, buffer.baseY + y, cols, y, runs));
    // Keep a readable text frame even for extremely fragmented color output.
    if (runs && runs.length > 4096) runs = null;
  }
  // Runs past the trimmed text only cover blank default cells; cut them to the text.
  const styles = (runs ?? []).filter(run => run[1] < lines[run[0]].length).map(run => [run[0], run[1], Math.min(run[2], lines[run[0]].length), run[3], run[4], run[5]] as StyleRun);
  if (encoder.encode(lines.join('\n')).length > 512 * 1024) throw new Error('终端屏幕超过 512 KiB');
  return {
    ...(styles.length && { styles }),
    type: 'screen' as const, sessionId, cols, rows, lines,
    cursor: { x: Math.max(0, Math.min(cols, buffer.cursorX)), y: Math.max(0, Math.min(rows - 1, buffer.cursorY)) },
    ...(buffer.type === 'alternate' && { alternate: true }),
    ...(term.modes.mouseTrackingMode !== 'none' && { mouse: true }),
  };
}
