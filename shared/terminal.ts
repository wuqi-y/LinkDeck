export interface TerminalSession {
  id: string;
  title: string;
  window: string;
  tab: string;
  tabTitle?: string;
  cwd?: string;
}

export interface Scrollback { first: number; top: number; lines: string[] }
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
}
