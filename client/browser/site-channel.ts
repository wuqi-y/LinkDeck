import WebSocket from 'ws';
import { SITE_WIRE_LIMIT } from '../../shared/browser-site.ts';
import { requireId } from '../../shared/protocol.ts';
import { errorMessage } from '../../shared/errors.ts';
import type { ChromeSites } from './site.ts';

/** A separate, bounded data socket keeps site resources out of terminal and agent control queues. */
export class SiteChannel {
  private socket?: WebSocket;
  private generation = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  constructor(private sites: ChromeSites, private report: (error: string) => void, private reconnect: () => void = () => {}) {}
  async connect(controlUrl: string, token: string, ticket: string, deviceId: string) {
    clearTimeout(this.retry);
    const current = ++this.generation, previous = this.socket; this.socket = undefined; previous?.terminate();
    await this.sites.clear();
    if (this.generation !== current) return;
    const url = new URL(controlUrl); url.pathname = '/connect/site-client';
    const socket = this.socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` }, maxPayload: SITE_WIRE_LIMIT, perMessageDeflate: false });
    socket.on('open', () => socket.send(JSON.stringify({ type: 'site-auth', token: ticket, deviceId })));
    socket.on('error', error => this.report(errorMessage(error)));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      void this.sites.clear().then(() => {
        if (this.generation !== current) return;
        this.retry = setTimeout(() => { if (this.generation === current) this.reconnect(); }, Math.min(15_000, 1000 * 2 ** Math.min(this.attempts++, 4)));
        this.retry.unref();
      }, error => this.report(errorMessage(error)));
    });
    socket.on('message', raw => {
      if (this.socket !== socket) return;
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'site-ready') { this.attempts = 0; return; }
        if (message.type !== 'site-call') throw new Error('网站隧道消息无效');
        const requestId = requireId(message.requestId);
        const reply = (result: Record<string, unknown>) => {
          if (this.socket !== socket || socket.readyState !== 1) return;
          const data = JSON.stringify({ type: 'site-result', requestId, ...result });
          if (Buffer.byteLength(data) > SITE_WIRE_LIMIT || socket.bufferedAmount > SITE_WIRE_LIMIT) { socket.close(1013, '网站隧道拥塞'); return; }
          socket.send(data);
        };
        void this.sites.execute(message).then(value => reply({ value }), error => reply({ error: errorMessage(error).slice(0, 700) }));
      } catch (error) { this.report(errorMessage(error)); socket.close(1008, '网站隧道协议错误'); }
    });
  }
  invalidated(siteId: string) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify({ type: 'site-invalidated', siteId }));
  }
  stop() {
    clearTimeout(this.retry); this.attempts = 0;
    ++this.generation;
    const socket = this.socket; this.socket = undefined; socket?.terminate();
    void this.sites.clear().catch(error => this.report(errorMessage(error)));
  }
}
