// Shared by the host and browser: transfer limits and MIME selection must agree.
export const FILE_CHUNK_BYTES = 192 * 1024;
export const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

export interface PreviewFormat { kind: 'image' | 'html' | 'markdown' | 'table' | 'pdf' | 'video' | 'audio'; mime: string; text: boolean }
const formats = new Map<string, PreviewFormat>();
function register(kind: PreviewFormat['kind'], text: boolean, types: [string, string][]) {
  for (const [extensions, mime] of types) {
    for (const ext of extensions.split(' ')) formats.set(ext, { kind, mime, text });
  }
}
register('image', false, [['png', 'image/png'], ['jpg jpeg', 'image/jpeg'], ['gif', 'image/gif'],
  ['webp', 'image/webp'], ['avif', 'image/avif'], ['bmp', 'image/bmp'], ['ico', 'image/x-icon']]);
register('image', true, [['svg', 'image/svg+xml']]);
register('html', true, [['html htm', 'text/html']]);
register('markdown', true, [['md markdown', 'text/markdown']]);
register('table', true, [['csv', 'text/csv'], ['tsv', 'text/tab-separated-values']]);
register('pdf', false, [['pdf', 'application/pdf']]);
register('video', false, [['mp4 m4v', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime']]);
register('audio', false, [['mp3', 'audio/mpeg'], ['wav', 'audio/wav'], ['ogg oga', 'audio/ogg'],
  ['m4a', 'audio/mp4'], ['flac', 'audio/flac'], ['aac', 'audio/aac']]);

export function previewFormat(path: string) {
  path = path.replace(/(?:#L?\d+(?:[-:]L?\d+)?|:\d+(?::\d+)?(?:-\d+)?)$/, '');
  if (path.startsWith('file://')) {
    try { path = decodeURIComponent(new URL(path).pathname); } catch { return null; }
  }
  const name = path.split('/').pop()!;
  if (!name.includes('.')) return null;
  return formats.get(name.split('.').pop()!.toLowerCase()) || null;
}
