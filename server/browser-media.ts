import { randomBytes } from 'node:crypto';
import { BROWSER_MEDIA_LIMIT, browserFrame, type BrowserFrame } from '../shared/browser.ts';

export interface MediaSocket { readyState: number; bufferedAmount: number; send(value: string): void; close(code: number, reason: string): void }
type Role = 'browser-client' | 'browser-web';
interface Ticket { owner: object; role: Role; receive?: (frame: BrowserFrame) => void; ready?: () => void; expires: number }

/** Media sockets inherit a live control connection's authority through a short-lived, single-use ticket. */
export class BrowserMedia {
  private tickets = new Map<string, Ticket>();
  private peers = new Map<object, MediaSocket>();
  private pending = new Map<object, BrowserFrame>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  issue(owner: object, role: Role, receive?: (frame: BrowserFrame) => void, ready?: () => void) {
    this.revoke(owner);
    for (const [key, ticket] of this.tickets) if (ticket.expires < Date.now()) this.tickets.delete(key);
    const token = randomBytes(32).toString('hex');
    this.tickets.set(token, { owner, role, receive, ready, expires: Date.now() + 20_000 });
    return token;
  }
  bind(socket: MediaSocket, role: Role, token: unknown) {
    const ticket = typeof token === 'string' ? this.tickets.get(token) : undefined;
    if (!ticket || ticket.role !== role || ticket.expires < Date.now()) throw new Error('浏览器画面授权已失效');
    this.tickets.delete(token as string);
    this.peers.set(ticket.owner, socket);
    socket.send(JSON.stringify({ type: 'browser-media-ready' }));
    ticket.ready?.();
    return {
      receive: (raw: string) => {
        if (this.peers.get(ticket.owner) !== socket || !ticket.receive) throw new Error('画面通道不能发送操作指令');
        if (Buffer.byteLength(raw) > BROWSER_MEDIA_LIMIT) throw new Error('浏览器画面过大');
        ticket.receive(browserFrame(JSON.parse(raw)));
      },
      close: () => { if (this.peers.get(ticket.owner) === socket) this.peers.delete(ticket.owner); },
    };
  }
  send(owner: object, frame: BrowserFrame) {
    const socket = this.peers.get(owner);
    if (!socket || socket.readyState !== 1) return;
    // Retain only the latest frame, including the final one after scrolling stops.
    this.pending.set(owner, frame); this.flush();
  }
  private flush() {
    clearTimeout(this.flushTimer);
    for (const [owner, frame] of this.pending) {
      const socket = this.peers.get(owner);
      if (!socket || socket.readyState !== 1) { this.pending.delete(owner); continue; }
      if (socket.bufferedAmount > BROWSER_MEDIA_LIMIT) continue;
      socket.send(JSON.stringify(frame)); this.pending.delete(owner);
    }
    if (this.pending.size) { this.flushTimer = setTimeout(() => this.flush(), 100); this.flushTimer.unref(); }
  }
  revoke(owner: object) {
    for (const [key, ticket] of this.tickets) if (ticket.owner === owner) this.tickets.delete(key);
    const socket = this.peers.get(owner); this.peers.delete(owner);
    this.pending.delete(owner); if (!this.pending.size) clearTimeout(this.flushTimer);
    socket?.close(1000, '画面授权已结束');
  }
  close() {
    clearTimeout(this.flushTimer); this.pending.clear();
    this.tickets.clear();
    for (const socket of this.peers.values()) socket.close(1001, 'Server 正在关闭');
    this.peers.clear();
  }
}
