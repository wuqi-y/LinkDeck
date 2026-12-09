import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, open, rm, utimes, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireId } from '../../shared/protocol.ts';
import { mirrorFileCommand, MIRROR_FILE_TOTAL_BYTES, type MirrorFile, type MirrorFileChooser, type MirrorFileCommand } from '../../shared/mirror-files.ts';
import type { CdpConnection } from './cdp.ts';

interface StoredFile { metadata: MirrorFile; path: string; handle?: FileHandle; reserved: number; written: number }
interface Upload { id: string; folder?: string; files: StoredFile[]; total: number; sequence: number; pending: number; queue: Promise<unknown>; failure?: unknown; committed: boolean }
interface Chooser { info: MirrorFileChooser; backendNodeId: number; frameId: string; phase: 'waiting' | 'preparing' | 'uploading' | 'committing' | 'finished'; upload?: Upload }

/** Only a native file-chooser event grants permission to select newly uploaded
 * bytes. No remote command accepts a local path or clears an existing FileList. */
export class MirrorFiles {
  private chooser?: Chooser;
  private uploads = new Set<Upload>();
  private closed = false;
  private enabled?: Promise<void>;
  private cleanup = Promise.resolve();
  private closing?: Promise<void>;
  constructor(private rpc: CdpConnection, private sessionId: string, private currentDocumentId: () => string) {}
  enable() {
    if (this.closed) return Promise.reject(new Error('文件上传桥已关闭'));
    return this.enabled ??= this.rpc.call('Page.setInterceptFileChooserDialog', { enabled: true }, this.sessionId, { closeOnTimeout: false }).then(() => {});
  }
  metadata(): MirrorFileChooser | null { return this.chooser && this.chooser.phase !== 'finished' ? { ...this.chooser.info } : null; }
  async onChooser(event: Record<string, unknown>, documentId: string) {
    if (this.closed || documentId !== this.currentDocumentId()) throw new Error('文件选择器文档已失效');
    const backendNodeId = Number(event.backendNodeId), frameId = requireId(event.frameId, '文件选择器 frame');
    if (!Number.isSafeInteger(backendNodeId) || backendNodeId < 1 || !['selectSingle', 'selectMultiple'].includes(String(event.mode))) throw new Error('本机文件选择器无效');
    const old = this.chooser;
    const next: Chooser = { info: { chooserId: randomUUID(), documentId, multiple: event.mode === 'selectMultiple', accept: '' }, backendNodeId, frameId, phase: 'waiting' };
    this.chooser = next;
    try {
      if (old?.upload && !old.upload.committed) await this.discard(old.upload);
      const node = await this.describe(next);
      if (node.has('webkitdirectory')) throw new Error('当前镜像文件选择器不支持目录上传');
      this.check(next); next.info.accept = (node.get('accept') || '').slice(0, 2048);
    } catch (error) { next.phase = 'finished'; throw error; }
  }
  private check(chooser: Chooser) {
    if (this.closed || this.chooser !== chooser || chooser.info.documentId !== this.currentDocumentId()) throw new Error('文件选择器或源文档已失效');
  }
  private async describe(chooser: Chooser) {
    this.check(chooser);
    const result = await this.rpc.call('DOM.describeNode', { backendNodeId: chooser.backendNodeId }, this.sessionId, { closeOnTimeout: false });
    this.check(chooser);
    const node = result.node as { nodeName?: string; attributes?: string[] }, attributes = new Map<string, string>();
    const attrs = node?.attributes || [];
    for (let i = 0; i < attrs.length; i += 2) attributes.set(attrs[i].toLowerCase(), attrs[i + 1]);
    if (node?.nodeName !== 'INPUT' || attributes.get('type')?.toLowerCase() !== 'file') throw new Error('本机文件选择节点已改变');
    return attributes;
  }
  async execute(value: Record<string, unknown>): Promise<Record<string, unknown>> {
    const input = mirrorFileCommand(value), chooser = this.chooser;
    if (!chooser || chooser.info.chooserId !== input.chooserId || chooser.info.documentId !== input.documentId) throw new Error('文件选择器已失效');
    this.check(chooser);
    if (input.op === 'file-cancel') {
      this.chooser = undefined;
      if (chooser.upload && !chooser.upload.committed) await this.discard(chooser.upload);
      return { status: 'cancelled' };
    }
    if (input.op === 'file-begin') return this.begin(chooser, input.files);
    const upload = chooser.upload;
    if (!upload || upload.id !== input.uploadId || chooser.phase === 'finished') throw new Error('上传请求已完成或失效，不能重试');
    if (input.op === 'file-chunk') return this.chunk(chooser, upload, input);
    return this.commit(chooser, upload);
  }
  private async begin(chooser: Chooser, files: MirrorFile[]) {
    if (chooser.phase !== 'waiting') throw new Error('文件上传已经开始，不能重试');
    if (!chooser.info.multiple && files.length !== 1) throw new Error('本机选择器只允许单个文件');
    const total = files.reduce((sum, row) => sum + row.size, 0);
    if (this.uploads.size >= 32 || [...this.uploads].reduce((sum, row) => sum + row.total, total) > MIRROR_FILE_TOTAL_BYTES) throw new Error('当前页面保留的上传文件超过 128 MiB 或数量限制');
    const upload: Upload = { id: randomUUID(), files: [], total, sequence: 0, pending: 0, queue: Promise.resolve(), committed: false };
    chooser.phase = 'preparing'; chooser.upload = upload; this.uploads.add(upload);
    const setup = (async () => {
      upload.folder = await mkdtemp(join(tmpdir(), 'linkdeck-mirror-upload-')); await chmod(upload.folder, 0o700); this.check(chooser);
      for (const metadata of files) {
        const directory = join(upload.folder, randomUUID()); await mkdir(directory, { mode: 0o700 }); this.check(chooser);
        const path = join(directory, metadata.name), handle = await open(path, 'wx', 0o600);
        upload.files.push({ metadata, path, handle, reserved: 0, written: 0 }); this.check(chooser);
      }
      chooser.phase = 'uploading'; return { uploadId: upload.id };
    })();
    upload.queue = setup;
    try { return await setup; }
    catch (error) {
      upload.failure = error; chooser.phase = 'finished';
      try { await this.discard(upload); }
      catch (cleanup) { throw new AggregateError([error, cleanup], '创建上传临时文件及清理失败', { cause: cleanup }); }
      throw error;
    }
  }
  private queue<T>(chooser: Chooser, upload: Upload, run: () => Promise<T>) {
    upload.pending++;
    const action = upload.queue.then(async () => { this.check(chooser); if (upload.failure) throw upload.failure; return run(); });
    upload.queue = action.catch(error => { upload.failure = error; });
    return action.finally(() => { upload.pending--; });
  }
  private chunk(chooser: Chooser, upload: Upload, input: Extract<MirrorFileCommand, { op: 'file-chunk' }>) {
    if (chooser.phase !== 'uploading' || upload.failure) throw new Error('上传已经结束或失败，不能继续');
    if (input.sequence !== upload.sequence + 1) throw new Error('上传数据序号重复或不连续');
    if (upload.pending >= 24) throw new Error('上传数据队列已满');
    const file = upload.files[input.index]; if (!file) throw new Error('上传文件索引无效');
    if (input.offset !== file.reserved) throw new Error('上传数据位置不连续');
    const bytes = Buffer.from(input.data, 'base64'); if (file.reserved + bytes.length > file.metadata.size) throw new Error('上传数据超过声明文件大小');
    // Reserve the sequence and offset before awaiting disk I/O. Retried chunks
    // cannot duplicate data, even while the original write is still pending.
    upload.sequence = input.sequence; file.reserved += bytes.length;
    return this.queue(chooser, upload, async () => {
      let offset = 0;
      while (offset < bytes.length) {
        this.check(chooser);
        const result = await file.handle!.write(bytes, offset, bytes.length - offset, input.offset + offset);
        if (!result.bytesWritten) throw new Error('上传临时文件写入失败'); offset += result.bytesWritten;
      }
      file.written += bytes.length; return { sequence: input.sequence, received: file.written };
    });
  }
  private async commit(chooser: Chooser, upload: Upload) {
    if (chooser.phase !== 'uploading' || upload.failure) throw new Error('上传已结束或失败，不能重试提交');
    if (upload.files.some(file => file.reserved !== file.metadata.size)) throw new Error('上传文件尚未完整接收');
    chooser.phase = 'committing';
    try {
      return await this.queue(chooser, upload, async () => {
        if (upload.files.some(file => file.written !== file.metadata.size)) throw new Error('上传文件尚未完整写入');
        await this.closeHandles(upload);
        for (const file of upload.files) if (file.metadata.lastModified !== undefined) {
          const seconds = file.metadata.lastModified / 1000; await utimes(file.path, seconds, seconds);
        }
        await this.describe(chooser); this.check(chooser);
        // From this point the result can be unknown. Keep files alive for Chrome
        // and never repeat DOM.setFileInputFiles under this upload ID.
        upload.committed = true;
        await this.rpc.call('DOM.setFileInputFiles', { backendNodeId: chooser.backendNodeId, files: upload.files.map(file => file.path) }, this.sessionId);
        this.check(chooser); return { status: 'selected' };
      });
    } finally { chooser.phase = 'finished'; }
  }
  private async closeHandles(upload: Upload) {
    const results = await Promise.allSettled(upload.files.map(async file => { const handle = file.handle; file.handle = undefined; await handle?.close(); }));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), '关闭上传临时文件失败');
  }
  private async discard(upload: Upload) {
    await Promise.allSettled([upload.queue]);
    await this.closeHandles(upload);
    if (upload.folder) await rm(upload.folder, { recursive: true, force: true });
    this.uploads.delete(upload);
  }
  reset() {
    this.chooser = undefined;
    const pending = [...this.uploads];
    // The previous reset caller receives its own failure. A failed cleanup must
    // not prevent a later reset from attempting to remove the remaining files.
    const clean = this.cleanup.catch(() => {}).then(async () => {
      const results = await Promise.allSettled(pending.map(upload => this.discard(upload)));
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), '清理上传临时文件失败');
    });
    this.cleanup = clean; return clean;
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    return this.closing = (async () => {
      const results = await Promise.allSettled([this.reset(), (async () => {
        if (!this.enabled) return;
        await this.enabled;
        await this.rpc.call('Page.setInterceptFileChooserDialog', { enabled: false }, this.sessionId, { closeOnTimeout: false });
      })()]);
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), '关闭文件上传桥失败');
    })();
  }
}
