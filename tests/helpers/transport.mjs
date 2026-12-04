export const tick = () => new Promise(resolve => setImmediate(resolve));
export class Socket {
  readyState = 1; bufferedAmount = 0; messages = []; onmessage = null; onopen = null; onclose = null;
  handler = null;
  send(raw) {
    const message = JSON.parse(raw); this.messages.push(message);
    if (this.handler && message.type.endsWith('-call')) {
      Promise.resolve().then(() => this.handler(message.op, message.args, message)).then(value => this.receive({ type: message.type.replace('-call', '-result'), requestId: message.requestId, value }), error => this.receive({ type: message.type.replace('-call', '-result'), requestId: message.requestId, error: error.message }));
    }
  }
  receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  close() { this.readyState = 3; }
}
export function environment(socket = new Socket()) { return { socket: () => socket, request: async () => ({ ok: true, json: async () => ({ authenticated: true }) }) }; }
