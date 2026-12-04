import type { AgentCaller, PreviewChunk, PreviewFile } from './types.ts';
import { FILE_CHUNK_BYTES, MAX_PREVIEW_BYTES, previewFormat } from '../../shared/file-types.ts';

export async function loadPreview(path: string, call: AgentCaller, signal: AbortSignal, progress: (read: number, size: number) => void = () => {}) {
  let offset = 0, first: Omit<PreviewFile, 'bytes'> | undefined, bytes: Uint8Array<ArrayBuffer> | undefined;
  do {
    signal.throwIfAborted();
    const value = await call<PreviewChunk>('file', { path: first?.path || path, view: 'preview', offset, ...(first && { version: first.version }) });
    signal.throwIfAborted();
    if (!value || value.view !== 'preview' || typeof value.path !== 'string' || value.offset !== offset
      || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_PREVIEW_BYTES
      || !/^[a-f\d]{64}$/.test(value.version) || !previewFormat(value.path) || value.mime !== previewFormat(value.path)!.mime
      || typeof value.data !== 'string' || value.data.length > Math.ceil(FILE_CHUNK_BYTES / 3) * 4
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data)) {
      throw new Error('本地 Client 返回的预览内容无效，请检查 Client 版本');
    }
    if (first && (['size', 'version', 'path', 'mime'] as const).some(key => value[key] !== first![key])) throw new Error('文件在读取期间发生变化，请重试');
    const part = Uint8Array.from(atob(value.data), char => char.charCodeAt(0));
    if (part.length !== Math.min(FILE_CHUNK_BYTES, value.size - offset)) throw new Error('本地 Client 返回的文件分块无效');
    if (!first) {
      first = { path: value.path, mime: value.mime, size: value.size, version: value.version, line: value.line, endLine: value.endLine };
      bytes = new Uint8Array(value.size);
    }
    bytes!.set(part, offset);
    offset += part.length;
    progress(offset, value.size);
  } while (offset < first.size);
  return { ...first!, bytes: bytes! };
}
