import { readFile } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { errorCode } from '../../shared/errors.ts';
import { compareVersions } from '../update/manifest.ts';

/** OWL reports this version in About. The MSIX and Chromium versions differ. */
export async function prefersSharedBackend(application: string, platform: string) {
  const file = platform === 'win32' ? win32.join(win32.dirname(application), 'resources', 'owl-app.ini')
    : posix.join(application, 'Contents/Resources/owl-app.ini');
  let ini: string;
  try { ini = await readFile(file, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return false; throw error; }
  const version = /^AppVersion\s*=\s*([^\s]+)[ \t]*\r?$/mi.exec(ini)?.[1];
  if (!version) throw new Error('无法读取 OWL 的 AppVersion');
  return compareVersions(version, '26.1209.21633') >= 0;
}
