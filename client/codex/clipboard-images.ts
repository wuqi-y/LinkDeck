import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { CODEX_IMAGE_PREFIX, type CodexImage } from '../../shared/codex.ts';
import { readPreview } from '../files/read.ts';
import { sameCodexPath } from './paths.ts';

const clipboardName = /^codex-clipboard-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.(?:png|jpe?g|webp)$/i;

export class CodexClipboardImages {
  private readonly key = randomBytes(32);
  private signature(threadId: string, name: string) {
    return createHmac('sha256', this.key).update(threadId + '\0' + name).digest();
  }

  async referenceRows<Row extends { images?: CodexImage[] }>(threadId: string, rows: Row[]): Promise<Row[]> {
    if (!rows.some(row => row.images?.some(image => image.path && clipboardName.test(basename(image.path))))) return rows;
    const temp = resolve(tmpdir()), canonical = await realpath(temp);
    return rows.map(row => {
      if (!row.images) return row;
      const images = row.images.map(image => {
        if (!image.path) return image;
        const name = basename(image.path), folder = dirname(resolve(image.path));
        if (!clipboardName.test(name) || (!sameCodexPath(folder, temp) && !sameCodexPath(folder, canonical))) return image;
        // Only structured user attachments mint references. A browser-supplied
        // path, a typed file link or a reference from another thread grants nothing.
        return { path: `${CODEX_IMAGE_PREFIX}${this.signature(threadId, name).toString('hex')}/${name}` };
      });
      return { ...row, images };
    });
  }

  async preview(threadId: string, args: Record<string, unknown>) {
    const ref = String(args.path);
    const [signature, name, extra] = ref.slice(CODEX_IMAGE_PREFIX.length).split('/');
    if (args.view !== 'preview' || extra !== undefined || !name || !clipboardName.test(name) || !/^[\da-f]{64}$/.test(signature)
      || !timingSafeEqual(Buffer.from(signature, 'hex'), this.signature(threadId, name))) throw new Error('当前会话的截图引用无效');
    const path = join(await realpath(tmpdir()), name);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('截图必须是本机临时目录中的普通图片');
    const image = await readPreview(path, { offset: Number(args.offset ?? 0), version: args.version as string | undefined });
    if (!sameCodexPath(await realpath(path), path)) throw new Error('截图在读取期间发生变化');
    return { ...image, path: ref };
  }
}
