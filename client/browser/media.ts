import WebSocket from 'ws';
import { BROWSER_MEDIA_LIMIT, type BrowserFrame } from '../../shared/browser.ts';
import { errorMessage } from '../../shared/errors.ts';

export class BrowserMediaSender {
  private socket?: WebSocket;
  private ready = false;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private latest = new Map<string, BrowserFrame>();
  private pending = new Map<string, BrowserFrame>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  constructor(private requestTicket: () => boolean, private status: (detail: string) => void) {}
  connect(controlUrl: string, authorization: string, ticket: string) {
    this.stopSocket();
    const url = new URL(controlUrl); url.pathname = '/connect/browser-client';
    const socket = this.socket = new WebSocket(url, { headers: { Authorization: `Bearer ${authorization}` }, handshakeTimeout: 10_000, maxPayload: 4096, perMessageDeflate: false });
    socket.on('open', () => { if (this.socket === socket) socket.send(JSON.stringify({ type: 'browser-media-auth', token: ticket })); });
    socket.on('message', raw => {
      if (this.socket !== socket) return;
      try {
        if (JSON.parse(raw.toString()).type !== 'browser-media-ready') throw new Error('浏览器画面握手无效');
        this.ready = true; this.attempts = 0;
        this.pending = new Map(this.latest); this.flush();
      } catch (error) { this.status(errorMessage(error)); socket.close(1008, '画面协议错误'); }
    });
    socket.on('error', error => { if (this.socket === socket) this.status(`浏览器画面连接失败：${errorMessage(error)}`); });
    socket.on('close', (code, reason) => {
      if (this.socket !== socket) return;
      this.ready = false; this.socket = undefined;
      if (code === 1008) { this.status(`浏览器画面被拒绝：${reason.toString() || '协议错误'}；请重新连接 Chrome`); return; }
      this.retry = setTimeout(() => { this.requestTicket(); }, Math.min(15_000, 1000 * 2 ** Math.min(this.attempts++, 4)));
      this.retry.unref();
    });
  }
  send(frame: BrowserFrame) {
    this.latest.set(frame.tabId, frame);
    this.pending.set(frame.tabId, frame); this.flush();
  }
  private flush() {
    clearTimeout(this.flushTimer);
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    for (const [id, frame] of this.pending) {
      if (this.socket.bufferedAmount > BROWSER_MEDIA_LIMIT) break;
      this.socket.send(JSON.stringify(frame)); this.pending.delete(id);
    }
    if (this.pending.size) this.flushTimer = setTimeout(() => this.flush(), 100);
  }
  retain(tabIds: Set<string>) { for (const id of this.latest.keys()) if (!tabIds.has(id)) { this.latest.delete(id); this.pending.delete(id); } }
  private stopSocket() {
    clearTimeout(this.retry); this.ready = false;
    clearTimeout(this.flushTimer);
    const socket = this.socket; this.socket = undefined;
    socket?.terminate();
  }
  stop() { this.stopSocket(); this.latest.clear(); this.pending.clear(); this.attempts = 0; }
}
