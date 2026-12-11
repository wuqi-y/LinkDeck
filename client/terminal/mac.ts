import { userInfo } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { HostedTerminal, shellEnv, type HostedTerminalOptions } from './hosted.ts';

const exec = promisify(execFile);
async function processDirectories(pids: number[]) {
  const paths = new Map<number, string>();
  let stdout: string;
  try {
    ({ stdout } = await exec('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-F0pn'], { timeout: 1800 }));
  } catch (error) {
    // lsof exits 1 when a shell from this batch has already exited.
    const failure = error as { code?: unknown; stdout?: string };
    if (failure.code !== 1) throw error;
    stdout = failure.stdout || '';
  }
  let pid = 0;
  for (const field of stdout.split('\0')) {
    const record = field.replace(/^\n/, '');
    if (record.startsWith('p')) pid = Number(record.slice(1));
    if (pid && record.startsWith('n/')) paths.set(pid, record.slice(1));
  }
  return paths;
}

export class MacTerminalHost extends HostedTerminal {
  constructor({ shell = userInfo().shell || '/bin/zsh', env = shellEnv(), ...options }: HostedTerminalOptions & { shell?: string } = {}) {
    super({
      kind: 'shell', name: '终端', label: '本机终端', prefix: 'sh', shell, args: ['-l'],
      // Shell integrations may report the working directory using OSC 7.
      processDirectories, cwdOsc: 7, readCwd(data) {
        try {
          const url = new URL(data);
          if (url.protocol !== 'file:') return null;
          url.hostname = '';
          return fileURLToPath(url);
        } catch { return null; }
      },
    }, { ...options, env: { ...env, SHELL: shell } });
  }
}
