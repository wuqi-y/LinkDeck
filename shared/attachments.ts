// Shared by browser, relay and host: attachment limits must agree end to end.
import { FILE_CHUNK_BYTES } from './file-types.ts';
import { requireString } from './protocol.ts';

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_CHUNK_BYTES = FILE_CHUNK_BYTES;
export const IMAGE_MIME = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const UPLOAD_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface AttachmentRef { uploadId: string }
export interface UploadChunk { uploadId: string; name: string; mime: string; size: number; offset: number; data: string }
export interface UploadResult { uploadId: string; received: number; complete: boolean }

export const isImageMime = (mime: string) => (IMAGE_MIME as readonly string[]).includes(mime);

export function validateUploadChunk(args: Record<string, unknown>): UploadChunk {
  const uploadId = requireString(args.uploadId, '附件 ID', 36);
  if (!UPLOAD_ID.test(uploadId)) throw new Error('附件 ID 无效');
  const name = requireString(args.name, '附件名', 255);
  if (/[\0/\\\r\n]/.test(name) || name === '.' || name === '..') throw new Error('附件名无效');
  const mime = typeof args.mime === 'string' ? args.mime : '';
  if (mime.length > 100 || (mime && !/^[\w.+-]+\/[\w.+-]+$/.test(mime))) throw new Error('附件类型无效');
  const { size, offset } = args;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_ATTACHMENT_BYTES) throw new Error(`附件需小于 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset >= size) throw new Error('附件分块偏移无效');
  const data = args.data;
  if (typeof data !== 'string' || !data || data.length > Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4 || !BASE64.test(data)) throw new Error('附件分块无效');
  return { uploadId, name, mime, size, offset, data };
}

export function validateAttachmentRefs(value: unknown): AttachmentRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${MAX_ATTACHMENTS} 个附件`);
  const ids = value.map(entry => {
    const id = entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>).uploadId : undefined;
    if (typeof id !== 'string' || !UPLOAD_ID.test(id)) throw new Error('附件引用无效');
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error('附件重复');
  return ids.map(uploadId => ({ uploadId }));
}
