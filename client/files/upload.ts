import { lstat, mkdir, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isImageMime, validateAttachmentRefs, validateUploadChunk, type UploadResult } from '../../shared/attachments.ts';

export interface StoredAttachment { uploadId: string; name: string; mime: string; size: number; path: string; image: boolean }
interface Entry extends StoredAttachment { received: number }

// Only uploads still in flight count; sent files stay referenced by chat history.
const MAX_PENDING = 64;
// Next to the Client's Electron profile (gitignored), outside the OS temp purge.
const defaultRoot = fileURLToPath(new URL('../../.client-data/uploads', import.meta.url));

export function imageMagic(head: Buffer): string | null {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.subarray(0, 6).toString('latin1') === 'GIF87a' || head.subarray(0, 6).toString('latin1') === 'GIF89a') return 'image/gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** The file name used on disk. Windows forbids some characters and device names that are
 * valid elsewhere (a `:` would even open an NTFS stream); those are replaced there. */
export function diskName(name: string, platform = process.platform) {
  if (platform !== 'win32') return name;
  let safe = [...name].map(char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').replace(/[. ]+$/, '');
  if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(safe)) safe = '_' + safe;
  // Keep the full path under the 260-character limit many Windows programs still have.
  if (safe.length > 120) {
    const ext = /\.[^.]{1,16}$/.exec(safe)?.[0] || '';
    safe = safe.slice(0, 120 - ext.length) + ext;
  }
  return safe || 'attachment';
}

/** Attachments sent from the browser land in a private Client directory and
 * are referenced later by ID. The browser never chooses a host path. Files are
 * kept after sending: Codex history refers to them by path. The relay server
 * only forwards upload chunks and never stores them. */
export class UploadStore {
  private entries = new Map<string, Entry>();
  private ready?: Promise<void>;
  constructor(readonly root = defaultRoot, private platform = process.platform) {}

  private prepare() {
    return this.ready ??= (async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const info = await lstat(this.root);
      // Windows has no POSIX owner or mode bits; the directory inherits the ACL of the user's checkout.
      const shared = this.platform !== 'win32' && (info.uid !== process.getuid?.() || (info.mode & 0o077));
      if (!info.isDirectory() || info.isSymbolicLink() || shared) {
        throw new Error('附件目录必须仅当前用户可访问');
      }
    })().catch(error => { this.ready = undefined; throw error; });
  }

  async chunk(args: Record<string, unknown>): Promise<UploadResult> {
    const chunk = validateUploadChunk(args);
    await this.prepare();
    let entry = this.entries.get(chunk.uploadId);
    if (!entry) {
      if (chunk.offset !== 0) throw new Error('附件上传已过期，请重新添加');
      const pending = [...this.entries.values()].filter(e => e.received < e.size).length;
      if (pending >= MAX_PENDING) throw new Error('正在上传的附件过多，请稍后再试');
      const dir = join(this.root, chunk.uploadId);
      await mkdir(dir, { mode: 0o700 });
      entry = { uploadId: chunk.uploadId, name: chunk.name, mime: chunk.mime, size: chunk.size, path: join(dir, diskName(chunk.name, this.platform)),
        image: false, received: 0 };
      this.entries.set(chunk.uploadId, entry);
    }
    if (entry.name !== chunk.name || entry.size !== chunk.size || entry.mime !== chunk.mime) throw new Error('附件分块与上传信息不一致');
    // Chunks arrive in order; a duplicate retry of the last chunk is acknowledged.
    const data = Buffer.from(chunk.data, 'base64');
    if (chunk.offset + data.length === entry.received && chunk.offset < entry.received) {
      return { uploadId: entry.uploadId, received: entry.received, complete: entry.received === entry.size };
    }
    if (chunk.offset !== entry.received || entry.received + data.length > entry.size) throw new Error('附件分块顺序无效，请重新添加');
    const file = await open(entry.path, entry.received ? 'a' : 'wx', 0o600);
    try { await file.write(data); } finally { await file.close(); }
    entry.received += data.length;
    if (entry.received === entry.size) {
      const head = Buffer.alloc(12);
      const reader = await open(entry.path, 'r');
      try { await reader.read(head, 0, 12, 0); } finally { await reader.close(); }
      const detected = imageMagic(head);
      // Treat as an image only when the declared type and the bytes agree.
      entry.image = Boolean(detected && isImageMime(entry.mime) && detected === entry.mime);
      if ((await stat(entry.path)).size !== entry.size) throw new Error('附件写入不完整，请重新添加');
    }
    return { uploadId: entry.uploadId, received: entry.received, complete: entry.received === entry.size };
  }

  /** Resolves completed uploads for a message; unknown or partial IDs fail the whole send. */
  resolve(value: unknown): StoredAttachment[] {
    return validateAttachmentRefs(value).map(({ uploadId }) => {
      const entry = this.entries.get(uploadId);
      if (!entry || entry.received !== entry.size) throw new Error('附件尚未上传完成或已失效，请重新添加');
      const { uploadId: id, name, mime, size, path, image } = entry;
      return { uploadId: id, name, mime, size, path, image };
    });
  }
}

export let uploads = new UploadStore();

/** Installed apps keep attachments in the writable, private Electron profile. */
export function configureUploads(directory: string) { uploads = new UploadStore(directory); }
