import type { SidecarAttachment } from '../types.ts';
import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

/** Antigravity desktop composer limits (Hub `max-media-attachments`, 20 MB total). */
export const AGY_MAX_ATTACHMENTS = 5;
export const AGY_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export interface Media { mimeType: string; description: string; displayName?: string; inlineData: string; uri: string }
type Save = (media: Omit<Media, 'uri'> & { uri?: string }) => Promise<string>;

/** The host resolved these from its private upload store; recheck shape and file type before reading. */
export function checkAttachments(value: unknown): SidecarAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > AGY_MAX_ATTACHMENTS) throw new Error(`每条消息最多 ${AGY_MAX_ATTACHMENTS} 个附件`);
  return value.map(entry => {
    const a = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {};
    if (typeof a.path !== 'string' || !isAbsolute(a.path) || a.path.length > 4096 || a.path.includes('\0')) throw new Error('附件路径无效');
    if (typeof a.name !== 'string' || !a.name || a.name.length > 255 || /[\0/\\\r\n]/.test(a.name)) throw new Error('附件名无效');
    if (typeof a.mime !== 'string' || a.mime.length > 100 || (a.mime && !/^[\w.+-]+\/[\w.+-]+$/.test(a.mime))) throw new Error('附件类型无效');
    if (typeof a.image !== 'boolean') throw new Error('附件类型无效');
    return { path: a.path, name: a.name, mime: a.mime, image: a.image };
  });
}

/**
 * Mirrors the desktop Hub: each file is first saved with SaveMediaAsArtifact,
 * then sent as `media`. Images keep their bytes alongside the returned URI;
 * other files travel by URI only.
 */
export async function cascadeMedia(attachments: SidecarAttachment[], save: Save): Promise<Media[]> {
  let total = 0;
  const files = await Promise.all(attachments.map(async attachment => {
    const st = await lstat(attachment.path);
    if (!st.isFile()) throw new Error(`附件“${attachment.name}”不可读取`);
    total += st.size;
    return attachment;
  }));
  if (total > AGY_MAX_TOTAL_BYTES) throw new Error('附件总大小超过 20 MB');
  const media: Media[] = [];
  for (const file of files) {
    const data = (await readFile(file.path)).toString('base64');
    const mimeType = file.mime || 'application/octet-stream';
    const base = { mimeType, description: file.name, ...(!file.image && { displayName: file.name }) };
    const uri = await save({ ...base, inlineData: data });
    if (!uri) throw new Error(`Antigravity 未保存附件“${file.name}”`);
    media.push({ ...base, inlineData: file.image ? data : '', uri });
  }
  return media;
}
