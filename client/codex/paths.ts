import { windowsPathKey } from '../files/windows-path.ts';

export const codexPathKey = (path: string, platform: string = process.platform) =>
  platform === 'win32' ? windowsPathKey(path) : path;

export const sameCodexPath = (a: string, b: string, platform: string = process.platform) =>
  codexPathKey(a, platform) === codexPathKey(b, platform);
