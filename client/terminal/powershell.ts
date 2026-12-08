import { existsSync } from 'node:fs';
import path from 'node:path';
import { HostedTerminal, type HostedTerminalOptions } from './hosted.ts';

/** Prefers PowerShell 7 (pwsh) and falls back to Windows PowerShell, which every Windows has. */
export function findPowerShell(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync) {
  const dirs = (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  const pwsh = [...dirs.map(dir => path.win32.join(dir, 'pwsh.exe')), path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')].find(exists);
  return pwsh ?? path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// The prompt reports the current folder with OSC 9;9 (as Windows Terminal reads it),
// keeping whatever prompt the user's profile defined.
const PROMPT_HOOK = String.raw`$global:__remoteSshPrompt = $function:prompt
function global:prompt {
  $location = $executionContext.SessionState.Path.CurrentLocation
  $osc = if ($location.Provider.Name -eq 'FileSystem') { "$([char]27)]9;9;$($location.ProviderPath)$([char]7)" } else { '' }
  $osc + (& $global:__remoteSshPrompt)
}`;
export const powershellArgs = () => ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(PROMPT_HOOK, 'utf16le').toString('base64')];

export class PowerShellHost extends HostedTerminal {
  constructor({ shell = findPowerShell(), ...options }: HostedTerminalOptions & { shell?: string } = {}) {
    super({
      kind: 'powershell', name: 'PowerShell', prefix: 'ps', shell, args: powershellArgs(),
      label: /pwsh(?:\.exe)?$/i.test(shell) ? 'PowerShell 7' : 'Windows PowerShell',
      cwdOsc: 9, readCwd: data => data.startsWith('9;') ? data.slice(2).replace(/^"(.*)"$/, '$1') : null,
    }, options);
  }
}

export { shellEnv } from './hosted.ts';
