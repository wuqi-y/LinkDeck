import { directoryKey, directoryPath } from '../../shared/terminal-directories.ts';
import { readPreference, writePreference } from '../ui/preferences.ts';

const storageKey = (deviceId: string) => 'remote-terminal-directories:' + deviceId;

export function recentDirectories(deviceId: string): string[] {
  try {
    const paths: unknown = JSON.parse(readPreference(storageKey(deviceId), '[]'));
    return Array.isArray(paths) ? paths.slice(0, 64).map(directoryPath) : [];
  } catch (error) {
    console.warn('无法读取最近使用的终端目录', error);
    return [];
  }
}

export function mergeDirectories(paths: string[], windows: boolean) {
  const unique = new Map<string, string>();
  for (const path of paths) {
    const key = directoryKey(path, windows);
    if (!unique.has(key)) unique.set(key, path);
  }
  return [...unique.values()];
}

export function rememberDirectory(deviceId: string, path: string, windows: boolean) {
  // Terminal integration can report a remote URI or a non-filesystem PowerShell location.
  try { directoryPath(path); } catch { return; }
  const recent = recentDirectories(deviceId);
  if (recent[0] === path) return;
  writePreference(storageKey(deviceId), JSON.stringify(mergeDirectories([path, ...recent], windows).slice(0, 64)));
}
