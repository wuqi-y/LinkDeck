export const MAX_HOSTED_TERMINALS = 16;
export type TerminalKind = 'iterm2' | 'powershell' | 'shell';
export interface ITerm2Status { status: 'offline' | 'connecting' | 'ready' | 'error'; detail: string }

export function isHostedTerminal(kind: TerminalKind | undefined) {
  return kind === 'powershell' || kind === 'shell';
}

export function terminalLabel(kind: TerminalKind = 'iterm2') {
  return kind === 'powershell' ? 'PowerShell' : kind === 'shell' ? '终端' : 'iTerm2';
}

export interface TerminalSession {
  id: string;
  title: string;
  window: string;
  tab: string;
  tabTitle?: string;
  cwd?: string;
  /** Present for iTerm2 panes shared alongside a Mac's hosted terminals. */
  source?: 'iterm2';
  /** Last output or local focus, in ms, rounded down to 15 s. */
  activeAt?: number;
}

export interface Scrollback { first: number; top: number; lines: string[] }
export interface ScrollbackPage extends Scrollback { floor: number; cols: number }
export type StyleRun = [row: number, start: number, end: number, foreground: string, background: string, flags: number];
export interface TerminalScreen {
  type: 'screen';
  sessionId: string;
  cols: number;
  rows: number;
  lines: string[];
  cursor: { x: number; y: number };
  styles?: StyleRun[];
  history?: Scrollback;
  /** A full-screen program (alternate screen) is showing; iTerm2 keeps no scrollback for it. */
  alternate?: boolean;
  /** The program receives mouse wheel events, so scrolling is forwarded to it as iTerm2 does locally. */
  mouse?: boolean;
}
