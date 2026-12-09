import type { BrowserAction } from '../../shared/browser.ts';

/** CDP key modifiers alone do not invoke native editing shortcuts on macOS.
 * The command is derived locally from a validated key, never supplied by Web. */
export function mirrorEditCommands(action: Extract<BrowserAction, { op: 'key' }>) {
  if (action.kind !== 'keyDown' || !(action.modifiers & 6) || (action.modifiers & 1)) return {};
  const key = action.key.toLowerCase(), shift = Boolean(action.modifiers & 8);
  const command = key === 'a' ? 'selectAll' : key === 'z' ? shift ? 'redo' : 'undo' : key === 'y' ? 'redo' : undefined;
  return command ? { commands: [command] } : {};
}
