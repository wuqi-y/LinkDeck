import { useCallback, useLayoutEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent } from 'react';
import { ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, isImageMime, type AttachmentRef, type UploadResult } from '../../shared/attachments.ts';
import { errorMessage } from '../../shared/errors.ts';

export interface Attachment {
  localId: string;
  uploadId: string;
  name: string;
  mime: string;
  size: number;
  image: boolean;
  previewUrl?: string;
  /** The picked file, kept in this browser for preview before sending. */
  file: File;
  sent: number;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
}

type Caller = <T>(op: 'upload', args: Record<string, unknown>) => Promise<T>;

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Pasted screenshots have generic names; give them a stable, readable one. */
function fileName(file: File) {
  const clean = (file.name || '').replace(/[\0/\\\r\n]/g, '_').slice(0, 200);
  if (clean && clean !== 'image.png') return clean;
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  return `pasted-${stamp}.${ext}`;
}

/** Collects files from paste, drop or a picker and uploads them to the host in order. */
export function useAttachments(call: Caller, scope = '', canUpload = true) {
  const [items, setItems] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState('');
  const queue = useRef(Promise.resolve());
  const waiting = useRef<Attachment[]>([]);
  const alive = useRef(true);
  // Source of truth for the upload loop: it must see an added file before React re-renders.
  const current = useRef<Attachment[]>([]);
  const update = useCallback((next: (list: Attachment[]) => Attachment[]) => {
    current.current = next(current.current);
    if (alive.current) setItems(current.current);
  }, []);

  // StrictMode runs this cleanup once on mount; re-arm so uploads are not skipped forever.
  useLayoutEffect(() => {
    alive.current = true;
    setItems([]);
    setNotice('');
    return () => {
      alive.current = false;
      for (const item of current.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      current.current = [];
      waiting.current = [];
      queue.current = Promise.resolve();
    };
  }, [scope]);

  const patch = (localId: string, change: Partial<Attachment>) => {
    if (alive.current) update(list => list.map(item => item.localId === localId ? { ...item, ...change } : item));
  };

  const upload = async (item: Attachment) => {
    const { file } = item;
    try {
      for (let offset = 0; offset < file.size; offset += ATTACHMENT_CHUNK_BYTES) {
        if (!alive.current || !current.current.some(entry => entry.localId === item.localId)) return;
        const bytes = new Uint8Array(await file.slice(offset, offset + ATTACHMENT_CHUNK_BYTES).arrayBuffer());
        // Agy can switch the active upload destination while the file is being read.
        if (!alive.current || !current.current.some(entry => entry.localId === item.localId)) return;
        const result = await call<UploadResult>('upload', { uploadId: item.uploadId, name: item.name, mime: item.mime, size: item.size, offset, data: base64(bytes) });
        patch(item.localId, { sent: result.received, ...(result.complete && { status: 'ready' }) });
      }
    } catch (error) {
      patch(item.localId, { status: 'error', error: errorMessage(error) });
    }
  };

  useLayoutEffect(() => {
    if (!canUpload) return;
    for (const item of waiting.current.splice(0)) queue.current = queue.current.then(() => upload(item));
  }, [items, canUpload, call]);

  const add = useCallback((files: Iterable<File>) => {
    const list = [...files];
    if (!list.length) return;
    const room = MAX_ATTACHMENTS - current.current.length;
    const accepted: Attachment[] = [];
    const problems: string[] = [];
    for (const file of list) {
      if (accepted.length >= room) { problems.push(`最多 ${MAX_ATTACHMENTS} 个附件`); break; }
      if (!file.size) { problems.push(`${file.name || '文件'} 为空`); continue; }
      if (file.size > MAX_ATTACHMENT_BYTES) { problems.push(`${file.name} 超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`); continue; }
      const image = isImageMime(file.type);
      accepted.push({
        localId: crypto.randomUUID(), uploadId: crypto.randomUUID(), name: fileName(file), mime: file.type, size: file.size, image,
        ...(image && { previewUrl: URL.createObjectURL(file) }), file, sent: 0, status: 'uploading',
      });
    }
    setNotice(problems.join('；'));
    if (!accepted.length) return;
    waiting.current.push(...accepted);
    update(items => [...items, ...accepted]);
  }, [update]);

  const remove = useCallback((localId: string) => {
    const gone = current.current.find(item => item.localId === localId);
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
    waiting.current = waiting.current.filter(item => item.localId !== localId);
    update(list => list.filter(item => item.localId !== localId));
  }, [update]);

  const clear = useCallback(() => {
    waiting.current = [];
    for (const item of current.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    update(() => []);
    setNotice('');
  }, [update]);

  const refs: AttachmentRef[] = items.filter(item => item.status === 'ready').map(item => ({ uploadId: item.uploadId }));
  const uploading = items.some(item => item.status === 'uploading');
  const failed = items.some(item => item.status === 'error');
  return { items, refs, uploading, failed, notice, add, remove, clear };
}

/** Files from a paste event; text pastes are left to the browser. */
export function pastedFiles(event: ClipboardEvent | ReactClipboardEvent) {
  const data = event.clipboardData;
  if (!data) return [];
  const files = [...data.files];
  if (files.length) return files;
  return [...data.items].flatMap(item => item.kind === 'file' ? [item.getAsFile()].filter((f): f is File => Boolean(f)) : []);
}
