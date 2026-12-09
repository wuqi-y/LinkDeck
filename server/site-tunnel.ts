import { randomBytes, randomUUID } from 'node:crypto';
import { SITE_WIRE_LIMIT } from '../shared/browser-site.ts';
interface Socket { readyState: number; bufferedAmount: number; send(value: string): void; close(code: number, reason: string): void }
export class SiteTunnel {
  constructor(private disconnected: (owner: object) => void = () => {}, private invalidated: (owner: object, siteId: string) => void = () => {}) {}
  private tickets = new Map<string, { owner: object; expires: number }>();
  private peers = new Map<object, Socket>();
  private pending = new Map<string, { owner: object; resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  issue(owner: object) {
    for (const [key, entry] of this.tickets) if (entry.owner === owner || entry.expires < Date.now()) this.tickets.delete(key);
    const ticket = randomBytes(32).toString('hex');
    this.tickets.set(ticket, { owner, expires: Date.now() + 20_000 }); return ticket;
  }
  bind(owner: object, ticket: string, socket: Socket) {
    const entry = this.tickets.get(ticket);
    if (!entry || entry.owner !== owner || entry.expires < Date.now()) throw new Error('网站隧道授权已失效');
    this.tickets.delete(ticket); this.revoke(owner); this.peers.set(owner, socket);
    socket.send(JSON.stringify({ type: 'site-ready' }));
    return {
      receive: (message: Record<string, unknown>) => {
        if (this.peers.get(owner) === socket && message.type === 'site-invalidated' && typeof message.siteId === 'string') { this.invalidated(owner, message.siteId); return; }
        if (this.peers.get(owner) !== socket || message.type !== 'site-result') throw new Error('网站隧道消息无效');
        const id = String(message.requestId), pending = this.pending.get(id);
        if (!pending || pending.owner !== owner) throw new Error('网站隧道请求已失效');
        this.pending.delete(id); clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(String(message.error).slice(0, 700)));
        else if (!message.value || typeof message.value !== 'object') pending.reject(new Error('网站响应无效'));
        else pending.resolve(message.value as Record<string, unknown>);
      },
      close: () => { if (this.peers.get(owner) === socket) this.revoke(owner); },
    };
  }
  ready(owner: object) { return this.peers.get(owner)?.readyState === 1; }
  call(owner: object, command: Record<string, unknown>) {
    const socket = this.peers.get(owner);
    if (!socket || socket.readyState !== 1) return Promise.reject(new Error('本机网站隧道尚未就绪，请稍后重新打开'));
    if (socket.bufferedAmount > SITE_WIRE_LIMIT || [...this.pending.values()].filter(p => p.owner === owner).length >= 64) return Promise.reject(new Error('网站隧道繁忙'));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error('网站请求超时，结果未知，不会自动重发')); this.revoke(owner); }, 35_000);
      timer.unref(); this.pending.set(requestId, { owner, resolve, reject, timer });
      try {
        const data = JSON.stringify({ type: 'site-call', requestId, ...command });
        if (Buffer.byteLength(data) > SITE_WIRE_LIMIT) throw new Error('网站消息超过上限');
        socket.send(data);
      } catch (error) { this.pending.delete(requestId); clearTimeout(timer); reject(error); }
    });
  }
  revoke(owner: object) {
    const socket = this.peers.get(owner); this.peers.delete(owner);
    for (const [id, request] of this.pending) if (request.owner === owner) { this.pending.delete(id); clearTimeout(request.timer); request.reject(new Error('网站隧道已断开')); }
    for (const [id, ticket] of this.tickets) if (ticket.owner === owner) this.tickets.delete(id);
    socket?.close(1000, '网站隧道关闭');
    if (socket) this.disconnected(owner);
  }
  close() { for (const owner of this.peers.keys()) this.revoke(owner); this.tickets.clear(); }
}
