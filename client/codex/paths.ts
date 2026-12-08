import { win32 } from 'node:path';

const WINDOWS_NAMESPACE = '\\\\?\\';
const LEGACY_PATH_SPECIAL = /[. ](?:\\|$)|(?:^|\\)(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:[. :\\]|$)/i;

export function codexPathKey(path: string, platform: string = process.platform) {
  if (platform !== 'win32') return path;
  // Codex indexes spell the same drive path with and without the Win32 namespace.
  // Only pair canonical spellings. Win32 can interpret special names differently.
  if (/^[A-Za-z]:\\/.test(path) && !LEGACY_PATH_SPECIAL.test(path)) {
    const namespaced = win32.toNamespacedPath(path);
    if (namespaced === WINDOWS_NAMESPACE + path) return namespaced.toLowerCase();
  }
  return path.toLowerCase();
}

export const sameCodexPath = (a: string, b: string, platform: string = process.platform) =>
  codexPathKey(a, platform) === codexPathKey(b, platform);
