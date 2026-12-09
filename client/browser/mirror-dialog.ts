import { randomUUID } from 'node:crypto';
import { requireId, requireString } from '../../shared/protocol.ts';
import type { CdpConnection } from './cdp.ts';

interface Dialog {
  id: string;
  type: string;
  message: string;
  defaultPrompt: string;
  documentId: string;
}

/** Chrome pauses the renderer for modal dialogs, including the input which
 * opened one. Poll and the HTTP input receipt must remain available to Web. */
export class MirrorDialog {
  current?: Dialog;
  private answering = false;
  private listeners = new Set<() => void>();

  open(params: Record<string, unknown>, documentId: string) {
    this.current = { id: randomUUID(), type: String(params.type), documentId,
      message: String(params.message ?? '').slice(0, 8192), defaultPrompt: String(params.defaultPrompt ?? '').slice(0, 4096) };
    this.answering = false;
    for (const listener of this.listeners) listener();
  }
  clear() { this.current = undefined; this.answering = false; }

  interrupt<T>(work: Promise<T>, onOpen: () => T): Promise<T> {
    if (this.current) return Promise.resolve(onOpen());
    return new Promise<T>((resolve, reject) => {
      const listener = () => { this.listeners.delete(listener); resolve(onOpen()); };
      this.listeners.add(listener);
      void work.then(value => { this.listeners.delete(listener); resolve(value); },
        error => { this.listeners.delete(listener); reject(error); });
    });
  }

  async answer(rpc: CdpConnection, sessionId: string, input: Record<string, unknown>) {
    const dialog = this.current;
    if (!dialog || this.answering || requireId(input.dialogId) !== dialog.id || input.documentId !== dialog.documentId) throw new Error('本机弹窗已失效或已处理');
    if (typeof input.accept !== 'boolean') throw new Error('弹窗操作无效');
    const promptText = input.promptText === undefined ? undefined : requireString(input.promptText, '弹窗输入', 4096, 0);
    if (promptText !== undefined && dialog.type !== 'prompt') throw new Error('该弹窗不接受文字');
    this.answering = true;
    await rpc.call('Page.handleJavaScriptDialog', { accept: input.accept, ...(promptText !== undefined && { promptText }) }, sessionId);
    if (this.current === dialog) this.clear();
    return { status: 'answered' };
  }
}
