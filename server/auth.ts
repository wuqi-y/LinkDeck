import { randomBytes, timingSafeEqual } from 'node:crypto';

export function tokenMatches(actual: unknown, expected: unknown) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface AuthOptions { clientToken?: string; webToken?: string; now?: () => number; ttl?: number }
export class Auth {
  readonly clientToken: string;
  readonly webToken: string;
  readonly now: () => number;
  readonly ttl: number;
  private sessions = new Map<string, number>();
  private attempts = new Map<string, { count: number; expires: number }>();
  constructor({ clientToken, webToken, now = Date.now, ttl = 8 * 60 * 60 * 1000 }: AuthOptions) {
    if (!clientToken || !webToken || clientToken.length < 32 || webToken.length < 32 || clientToken === webToken) {
      throw new Error('需要两个不同的、至少 32 位的 CLIENT_TOKEN 和 WEB_TOKEN；请先运行 npm run setup');
    }
    this.clientToken = clientToken; this.webToken = webToken; this.now = now; this.ttl = ttl;
  }

  login(token: unknown, ip: string) {
    this.prune();
    const attempt = this.attempts.get(ip) ?? { count: 0, expires: this.now() + 60_000 };
    if (attempt.count >= 10) return { status: 429, error: '尝试次数过多，请一分钟后重试' };
    if (this.attempts.size >= 10_000 && !this.attempts.has(ip)) {
      return { status: 429, error: '登录请求过多，请稍后重试' };
    }
    attempt.count++;
    this.attempts.set(ip, attempt);
    if (!tokenMatches(token, this.webToken)) return { status: 401, error: '访问密钥不正确' };
    if (this.sessions.size >= 1000) return { status: 429, error: '登录会话已达上限' };
    const id = randomBytes(32).toString('base64url');
    this.sessions.set(id, this.now() + this.ttl);
    return { status: 200, id };
  }

  read(cookie = '') {
    const id = cookie.split(';').map(item => item.trim()).find(item => item.startsWith('remote_session='))?.slice(15);
    if (!id || (this.sessions.get(id) ?? 0) <= this.now()) return null;
    return id;
  }

  valid(id: string) { return (this.sessions.get(id) ?? 0) > this.now(); }
  logout(id: string) { this.sessions.delete(id); }
  prune() {
    for (const [id, expires] of this.sessions) if (expires <= this.now()) this.sessions.delete(id);
    for (const [ip, attempt] of this.attempts) if (attempt.expires <= this.now()) this.attempts.delete(ip);
  }
}
