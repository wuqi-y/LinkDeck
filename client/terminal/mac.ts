import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { HostedTerminal, shellEnv, type HostedTerminalOptions } from './hosted.ts';

export class MacTerminalHost extends HostedTerminal {
  constructor({ shell = userInfo().shell || '/bin/zsh', env = shellEnv(), ...options }: HostedTerminalOptions & { shell?: string } = {}) {
    super({
      kind: 'shell', name: '终端', label: '本机终端', prefix: 'sh', shell, args: ['-l'],
      // Shell integrations may report the working directory using OSC 7.
      cwdOsc: 7, readCwd(data) {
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
