/** Module graphs burst far beyond network concurrency. Bound memory, but queue the
 * burst instead of returning 502 for an essential module and leaving a blank app. */
export class SiteQueue {
  private active = 0;
  private closed = false;
  private waiting: { admit(): void; reject(error: Error): void }[] = [];
  constructor(private capacity = 16, private limit = 256) {}
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.closed) return Promise.reject(new Error('网站会话已关闭'));
    if (signal?.aborted) return Promise.reject(new Error('网站请求已取消'));
    if (this.waiting.length >= this.limit) return Promise.reject(new Error('网站等待请求过多'));
    return new Promise((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener('abort', abort);
      const entry = { admit: () => {
        cleanup(); this.active++; let released = false;
        resolve(() => { if (released) return; released = true; this.active--; this.waiting.shift()?.admit(); });
      }, reject: (error: Error) => { cleanup(); reject(error); } };
      const abort = () => { const index = this.waiting.indexOf(entry); if (index >= 0) this.waiting.splice(index, 1); entry.reject(new Error('网站请求已取消')); };
      if (this.active < this.capacity) entry.admit();
      else { this.waiting.push(entry); signal?.addEventListener('abort', abort, { once: true }); }
    });
  }
  close() { this.closed = true; for (const entry of this.waiting.splice(0)) entry.reject(new Error('网站会话已关闭')); }
}
