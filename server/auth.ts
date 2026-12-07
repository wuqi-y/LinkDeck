import { timingSafeEqual } from 'node:crypto';

export function tokenMatches(actual: unknown, expected: unknown) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** CLIENT_TOKEN decides who may register devices on this relay. Web access is per device. */
export class ClientAuth {
  readonly clientToken: string;
  constructor(clientToken: string | undefined) {
    if (!clientToken || clientToken.length < 32) throw new Error('需要至少 32 位的 CLIENT_TOKEN；请先运行 pnpm run setup');
    this.clientToken = clientToken;
  }
  matches(authorization: unknown) { return tokenMatches(authorization, `Bearer ${this.clientToken}`); }
}

/** Fixed windows keyed by IP or device; a full table refuses new keys rather than growing. */
class Window {
  private hits = new Map<string, { count: number; expires: number }>();
  constructor(private limit: number, private span: number, private now: () => number) {}
  blocked(key: string) {
    const hit = this.hits.get(key);
    if (hit && hit.expires <= this.now()) { this.hits.delete(key); return false; }
    return (hit?.count ?? 0) >= this.limit || (!hit && this.hits.size >= 10_000);
  }
  add(key: string, count = 1) {
    const now = this.now();
    let hit = this.hits.get(key);
    if (!hit || hit.expires <= now) { hit = { count: 0, expires: now + this.span }; this.hits.set(key, hit); }
    hit.count += count;
  }
  prune() { for (const [key, hit] of this.hits) if (hit.expires <= this.now()) this.hits.delete(key); }
}

interface GuardOptions { now?: () => number; requests?: number; failures?: number; deviceFailures?: number }
/**
 * Web pages prove each device password separately. Wrong passwords are limited
 * per source IP and per device, so spreading guesses over many sockets or many
 * IPs does not multiply the attempts against one device. Lookups of offline
 * devices also count, which keeps ID scanning slow.
 */
export class AttemptGuard {
  private requests: Window;
  private ipFailures: Window;
  private deviceFailures: Window;
  constructor({ now = Date.now, requests = 60, failures = 20, deviceFailures = 20 }: GuardOptions = {}) {
    this.requests = new Window(requests, 60_000, now);
    this.ipFailures = new Window(failures, 10 * 60_000, now);
    this.deviceFailures = new Window(deviceFailures, 10 * 60_000, now);
  }
  /** Counts `count` device checks requested from one IP; false once the IP is over its budget. */
  request(ip: string, count: number) {
    if (this.requests.blocked(ip)) return false;
    this.requests.add(ip, count);
    return true;
  }
  blocked(ip: string, deviceId: string) { return this.ipFailures.blocked(ip) || this.deviceFailures.blocked(deviceId); }
  fail(ip: string, deviceId: string) { this.ipFailures.add(ip); this.deviceFailures.add(deviceId); }
  prune() { this.requests.prune(); this.ipFailures.prune(); this.deviceFailures.prune(); }
}
