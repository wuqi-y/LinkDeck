import type { IncomingMessage } from 'node:http';
import { parseIP, type LookupResult } from 'ip2region';
import { IP2Region } from 'ip2region/node';
import { errorMessage } from '../shared/errors.ts';

export interface TrustProxyConfig {
  mode: 'off' | 'loopback' | 'always';
  hops: number;
}

const TRUST_PROXY_ERROR = 'TRUST_PROXY 必须是 0、1–16、true 或 false';
const EMPTY_VALUES = new Set(['0', 'reserved', '内网ip', '未知', 'unknown']);

/**
 * Resolves how proxy headers are trusted.
 * When PUBLIC_ORIGIN is set without an explicit TRUST_PROXY, 1 hop is trusted
 * only from loopback socket peers so local TLS proxies expose real visitor IPs
 * without letting direct internet peers spoof forwarding headers.
 */
export function parseTrustProxy(raw: string | undefined, publicOrigin = ''): TrustProxyConfig {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return publicOrigin ? { mode: 'loopback', hops: 1 } : { mode: 'off', hops: 0 };
  if (value === '0' || value === 'false' || value === 'off' || value === 'no') return { mode: 'off', hops: 0 };
  if (value === 'true' || value === 'on' || value === 'yes') return { mode: 'always', hops: 1 };
  if (/^[1-9]\d*$/.test(value)) {
    const hops = Number(value);
    if (hops > 16) throw new Error(TRUST_PROXY_ERROR);
    return { mode: 'always', hops };
  }
  throw new Error(TRUST_PROXY_ERROR);
}

/** Normalizes literal IPv4/IPv6 addresses (stripping ports, brackets, quotes, zones, and ::ffff:). */
export function normalizeIp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (candidate.length >= 2 && candidate.startsWith('"') && candidate.endsWith('"')) {
    candidate = candidate.slice(1, -1).trim();
  }
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(candidate);
  if (bracketed) candidate = bracketed[1];
  else {
    const ipv4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(candidate);
    if (ipv4Port) candidate = ipv4Port[1];
  }
  const zoneIndex = candidate.indexOf('%');
  if (zoneIndex !== -1) candidate = candidate.slice(0, zoneIndex);
  if (!candidate) return null;
  try {
    const parsed = parseIP(candidate);
    return parsed.mappedIPv4 ?? parsed.address;
  } catch {
    return null;
  }
}

export function isLoopbackIp(ip: string): boolean {
  try {
    const parsed = parseIP(ip);
    if (parsed.family === 4) return parsed.bytes[0] === 127;
    return parsed.address === '::1' || Boolean(parsed.mappedIPv4?.startsWith('127.'));
  } catch {
    return false;
  }
}

function headerText(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join(', ') : (value || '');
}

function splitUnquotedCommas(input: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== '\\') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function parseForwardedChain(header: string): string[] {
  if (!header) return [];
  const chain: string[] = [];
  for (const element of splitUnquotedCommas(header)) {
    const match = /(?:^|;)\s*for=([^;,\s]+|"[^"]+")/i.exec(element);
    if (!match) continue;
    const ip = normalizeIp(match[1]);
    if (ip) chain.push(ip);
  }
  return chain;
}

function pickFromChain(chain: string[], hops: number): string | null {
  if (!chain.length) return null;
  let index = Math.max(0, chain.length - Math.max(1, hops));
  while (index > 0 && isLoopbackIp(chain[index])) index--;
  return chain[index];
}

/** Extracts the visitor's IP from the socket and trusted proxy headers. */
export function clientIp(request: Pick<IncomingMessage, 'headers' | 'socket'>, trust: TrustProxyConfig | boolean = { mode: 'off', hops: 0 }): string {
  const config: TrustProxyConfig = typeof trust === 'boolean'
    ? (trust ? { mode: 'always', hops: 1 } : { mode: 'off', hops: 0 })
    : trust;
  const direct = normalizeIp(request.socket?.remoteAddress) ?? (request.socket?.remoteAddress || 'unknown');
  const trusted = config.mode === 'always' || (config.mode === 'loopback' && isLoopbackIp(direct));
  if (!trusted) return direct;

  const xffChain = headerText(request.headers['x-forwarded-for']).split(',').map(part => normalizeIp(part)).filter((ip): ip is string => ip !== null);
  const forwardedChain = parseForwardedChain(headerText(request.headers.forwarded));
  const realIpText = headerText(request.headers['x-real-ip']).split(',')[0];
  const realIp = normalizeIp(realIpText);

  const xff = pickFromChain(xffChain, config.hops);
  if (xff && !isLoopbackIp(xff)) return xff;
  const fwd = pickFromChain(forwardedChain, config.hops);
  if (fwd && !isLoopbackIp(fwd)) return fwd;
  if (realIp && !isLoopbackIp(realIp)) return realIp;
  return xff ?? fwd ?? realIp ?? direct;
}

/** Labels non-public addresses locally and skips database lookup for reserved/documentation ranges. */
export function specialIpLabel(ip: string): string | null {
  try {
    let parsed = parseIP(ip);
    if (parsed.mappedIPv4) parsed = parseIP(parsed.mappedIPv4);
    if (parsed.family === 4) {
      const [a, b, c] = parsed.bytes;
      if (a === 127) return '本机回环';
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return '局域网';
      if (a === 100 && b >= 64 && b <= 127) return '内网';
      if (a === 169 && b === 254) return '链路本地';
      if (a === 0 || a >= 224) return '';
      if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return '';
      return null;
    }
    const b0 = parsed.bytes[0], b1 = parsed.bytes[1], b2 = parsed.bytes[2], b3 = parsed.bytes[3];
    if (parsed.address === '::1') return '本机回环';
    if (parsed.address === '::') return '';
    if ((b0 & 0xfe) === 0xfc) return '局域网';
    if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return '链路本地';
    if (b0 === 0xff || (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8)) return '';
    return null;
  } catch {
    return '';
  }
}

function cleanField(value?: string): string {
  const text = (value ?? '').trim();
  if (!text || EMPTY_VALUES.has(text.toLowerCase())) return '';
  return text;
}

export function formatIpLocation(result: LookupResult | null): string {
  if (!result) return '';
  const country = cleanField(result.country?.name);
  const subdivisions = (result.subdivisions ?? []).map(sub => cleanField(sub.name)).filter(Boolean);
  const city = cleanField(result.city?.name);
  const isp = cleanField(result.isp);
  const places: string[] = [];
  for (const part of [country, ...subdivisions, city]) {
    if (part && places.at(-1) !== part) places.push(part);
  }
  const hasCjk = places.some(part => /[\u4e00-\u9fff]/.test(part));
  const place = places.join(hasCjk ? ' ' : ', ');
  const combined = isp && isp !== places.at(-1) ? (place ? `${place} · ${isp}` : isp) : place;
  return combined.slice(0, 120);
}

type IpReader = Pick<IP2Region, 'lookup' | 'close'>;

export interface IpLocatorOptions {
  open?: (family: 4 | 6) => IpReader;
  onError?: (error: unknown) => void;
}

/**
 * Lazy per-family offline ip2region lookup.
 * Loading IPv4 + IPv6 eagerly adds ~100+ MB RSS against PM2's 256M cap, so IPv4
 * and IPv6 databases are opened on demand only when a public IP of that family arrives.
 */
export class IpLocator {
  private v4: IpReader | null | 'failed' = null;
  private v6: IpReader | null | 'failed' = null;
  private readonly openReader: (family: 4 | 6) => IpReader;
  private readonly onError: (error: unknown) => void;

  constructor({
    open = family => new IP2Region(family === 4 ? { families: [4], mappedIPv6: 'ipv4' } : { families: [6] }),
    onError = error => console.warn('IP 归属地库加载失败:', errorMessage(error)),
  }: IpLocatorOptions = {}) {
    this.openReader = open;
    this.onError = onError;
  }

  private reader(family: 4 | 6): IpReader | null {
    const current = family === 4 ? this.v4 : this.v6;
    if (current === 'failed') return null;
    if (current) return current;
    try {
      const opened = this.openReader(family);
      if (family === 4) this.v4 = opened;
      else this.v6 = opened;
      return opened;
    } catch (error) {
      if (family === 4) this.v4 = 'failed';
      else this.v6 = 'failed';
      this.onError(error);
      return null;
    }
  }

  lookup(ip: string): string {
    const normalized = normalizeIp(ip);
    if (!normalized) return '';
    const special = specialIpLabel(normalized);
    if (special !== null) return special;
    try {
      const parsed = parseIP(normalized);
      const reader = this.reader(parsed.family);
      if (!reader) return '';
      return formatIpLocation(reader.lookup(normalized));
    } catch {
      return '';
    }
  }

  close(): void {
    for (const key of ['v4', 'v6'] as const) {
      const current = this[key];
      this[key] = null;
      if (current && current !== 'failed') {
        try { current.close(); } catch { /* ignore close failures */ }
      }
    }
  }
}
