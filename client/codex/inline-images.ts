import { createHash } from 'node:crypto';
import { CODEX_INLINE_PREFIX, type CodexImage } from '../../shared/codex.ts';
import { FILE_CHUNK_BYTES, MAX_PREVIEW_BYTES } from '../../shared/file-types.ts';
import { imageMagic } from '../files/upload.ts';

interface InlineData { bytes: Buffer; mime: string; version: string }
interface ImageRow { images?: CodexImage[]; turnId?: string; id?: string }
type LiveSource = { turnId: string; itemId: string };

// Keep binary data out of serialized history pages and WebSocket frames.
const contents = new WeakMap<CodexImage, InlineData>();

export function inlineImage(value: unknown, recordEnd?: number): CodexImage {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_PREVIEW_BYTES / 3) * 4 + 32) return {};
  const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i.exec(value);
  if (!header) return {};
  const encoded = value.slice(header[0].length);
  if (encoded.length % 4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) return {};
  const bytes = Buffer.from(encoded, 'base64');
  const mime = imageMagic(bytes);
  if (!mime || mime !== header[1].toLowerCase() || bytes.length > MAX_PREVIEW_BYTES) return {};
  const version = createHash('sha256').update(bytes).digest('hex');
  const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice(6);
  const image = { path: CODEX_INLINE_PREFIX + (recordEnd ?? 'live') + '/' + version + '/image.' + extension };
  contents.set(image, { bytes, mime, version });
  return image;
}

export class CodexInlineImages {
  private readonly recent = new Map<string, InlineData>();
  private readonly liveSources = new Map<string, LiveSource>();
  private size = 0;

  remember(threadId: string, rows: ImageRow[]) {
    for (const row of rows) {
      for (const image of row.images ?? []) {
        const data = contents.get(image);
        if (!data) continue;
        const key = threadId + '\0' + image.path;
        // Only retain item IDs issued by the desktop, never accept a browser-
        // supplied item ID when recovering a live image after byte eviction.
        if (row.turnId && row.id?.startsWith(row.turnId + ':')) {
          this.liveSources.set(key, { turnId: row.turnId, itemId: row.id.slice(row.turnId.length + 1) });
          if (this.liveSources.size > 2048) this.liveSources.delete(this.liveSources.keys().next().value!);
        }
        if (this.recent.has(key)) continue;
        this.recent.set(key, data);
        this.size += data.bytes.length;
        while (this.size > 2 * MAX_PREVIEW_BYTES || this.recent.size > 512) {
          const [oldest, entry] = this.recent.entries().next().value!;
          this.recent.delete(oldest);
          this.size -= entry.bytes.length;
        }
      }
    }
  }

  async preview(threadId: string, args: Record<string, unknown>, sources: {
    history?: (before: number) => Promise<ImageRow[]>;
    live?: (source: LiveSource) => Promise<ImageRow>;
  } = {}) {
    const path = String(args.path), offset = Number(args.offset ?? 0);
    const match = /^(live|[1-9]\d{0,15})\/[a-f0-9]{64}\/image\.(png|jpg|gif|webp)$/.exec(path.slice(CODEX_INLINE_PREFIX.length));
    if (!match || args.view !== 'preview') throw new Error('内嵌图片引用无效');
    const key = threadId + '\0' + path;
    let data = this.recent.get(key);
    // Byte cursors survive appends and compression. Only a matching user image
    // from this authorized thread may repopulate an evicted thumbnail.
    if (!data) {
      const source = this.liveSources.get(key);
      if (source && sources.live) this.remember(threadId, [await sources.live(source)]);
      else if (sources.history && Number.isSafeInteger(Number(match[1]))) this.remember(threadId, await sources.history(Number(match[1])));
      data = this.recent.get(key);
    }
    if (!data) throw new Error('当前会话中找不到这张图片，请重新加载消息');
    const { mime, bytes, version } = data;
    if (args.version !== undefined && args.version !== version) throw new Error('图片版本已变化');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) throw new Error('文件分块位置无效');
    return { path, view: 'preview', mime, size: bytes.length, offset, version,
      data: bytes.subarray(offset, offset + FILE_CHUNK_BYTES).toString('base64') };
  }
}
