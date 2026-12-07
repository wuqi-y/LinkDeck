// Browser-safe rules for identifying Web pages and the device owner's access list.

/** A random ID a browser keeps in localStorage; 128 bits as lowercase hex. */
export const BROWSER_ID_PATTERN = /^[0-9a-f]{32}$/;
/** Hash of traits stable across private windows; survives clearing site data, but identical phones can share it. */
export const FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/;
export const MAX_BLOCK_ENTRIES = 200;
/** Longest temporary lockout after a kick: 30 days. */
export const MAX_KICK_MINUTES = 30 * 24 * 60;

/** What a page reports about itself. Self-reported: shown to the owner, never trusted for access. */
export interface BrowserInfo {
  userAgent: string; platform: string; language: string; timezone: string;
  /** "1920×1080 @2x" */
  screen: string;
  cores: number | null; memory: number | null; touch: boolean;
}
export interface BrowserIdentity { id: string; fingerprint: string; info: BrowserInfo }

/** One browser using this device, as the Server sees it. */
export interface RemoteWeb {
  browserId: string; fingerprint: string; info: BrowserInfo;
  /** Address the Server sees; the proxy's own address unless proxy headers are trusted. */
  ip: string;
  /** Offline geolocation resolved by the Server from `ip` (e.g. "中国 广东省 深圳市 · 电信"); omitted when unknown. */
  ipLocation?: string;
  /** Open pages (tabs) of this browser on this device. */
  connections: number;
  /** Server time when the first of them proved the password. */
  since: number;
  sessions: { provider: string; sessionId: string; title: string }[];
}

/** A blocked browser as the Client sends it to the Server. */
export interface BlockRule { browserId: string; fingerprint: string | null; expiresIn: number | null }
/** A blocked browser as the Client stores and shows it. */
export interface BlockEntry {
  id: string; browserId: string;
  /** Also matched when set, so a private window or cleared site data does not get around the block. */
  fingerprint: string | null;
  label: string; ip: string; ipLocation?: string; createdAt: number;
  /** null blocks until removed; a time ends a temporary lockout after a kick. */
  until: number | null;
}

const text = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
const count = (value: unknown, max: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value * 100) / 100, max) : null;

export function validateBrowserId(value: unknown) {
  if (typeof value !== 'string' || !BROWSER_ID_PATTERN.test(value)) throw new Error('浏览器标识格式无效');
  return value;
}
export function validateFingerprint(value: unknown) {
  if (typeof value !== 'string' || !FINGERPRINT_PATTERN.test(value)) throw new Error('浏览器指纹格式无效');
  return value;
}

/** Keeps only expected fields at bounded sizes; free text is cut, not rejected. */
export function validateBrowserInfo(input: unknown): BrowserInfo {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return {
    userAgent: text(value.userAgent, 400), platform: text(value.platform, 60), language: text(value.language, 40),
    timezone: text(value.timezone, 60), screen: text(value.screen, 40),
    cores: count(value.cores, 1024), memory: count(value.memory, 1024), touch: value.touch === true,
  };
}

export function validateBrowser(input: unknown): BrowserIdentity {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('缺少浏览器标识，请刷新页面');
  const value = input as Record<string, unknown>;
  return { id: validateBrowserId(value.id), fingerprint: validateFingerprint(value.fingerprint), info: validateBrowserInfo(value.info) };
}

export function validateBlockRules(input: unknown): BlockRule[] {
  if (!Array.isArray(input) || input.length > MAX_BLOCK_ENTRIES) throw new Error('黑名单格式无效');
  return input.map(entry => {
    const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    const expiresIn = value.expiresIn;
    if (expiresIn !== null && (typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn) || expiresIn < 0 || expiresIn > MAX_KICK_MINUTES * 60_000)) throw new Error('黑名单期限无效');
    return { browserId: validateBrowserId(value.browserId), fingerprint: value.fingerprint == null ? null : validateFingerprint(value.fingerprint), expiresIn };
  });
}

/** "3FA2-91C0-77BE": a short form of the browser ID that people can compare by eye. */
export function formatBrowserId(id: string) {
  return id.slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');
}

/** Rough browser, OS and form factor from a user agent, for display only. */
export function describeBrowser(info: Pick<BrowserInfo, 'userAgent' | 'platform' | 'touch'>) {
  const ua = info.userAgent;
  const version = (pattern: RegExp) => pattern.exec(ua)?.[1]?.split('.')[0] ?? '';
  const browser = /Edg\//.test(ua) ? `Edge ${version(/Edg\/([\d.]+)/)}`
    : /OPR\//.test(ua) ? `Opera ${version(/OPR\/([\d.]+)/)}`
    : /MicroMessenger/i.test(ua) ? '微信内置浏览器'
    : /Firefox\//.test(ua) ? `Firefox ${version(/Firefox\/([\d.]+)/)}`
    : /CriOS\//.test(ua) ? `Chrome ${version(/CriOS\/([\d.]+)/)}`
    : /Chrome\//.test(ua) ? `Chrome ${version(/Chrome\/([\d.]+)/)}`
    : /Safari\//.test(ua) && /Version\//.test(ua) ? `Safari ${version(/Version\/([\d.]+)/)}`
    : '未知浏览器';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && info.touch) ? 'iPad'
    : /Android/.test(ua) ? `Android ${version(/Android ([\d.]+)/)}`.trim()
    : /Windows NT/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : info.platform || '未知系统';
  const kind = /iPad|Tablet/.test(ua) || os === 'iPad' ? '平板' : /Mobi|iPhone|Android/.test(ua) ? '手机' : '电脑';
  return { browser: browser.trim(), os, kind };
}

/** Validates the block list saved by the Client. */
export function validateBlockEntries(input: unknown): BlockEntry[] {
  if (!Array.isArray(input) || input.length > MAX_BLOCK_ENTRIES) throw new Error('已保存的 Web 黑名单格式无效');
  return input.map(entry => {
    const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    if (typeof value.id !== 'string' || !/^[\w-]{1,64}$/.test(value.id)) throw new Error('已保存的 Web 黑名单条目无效');
    if (!Number.isSafeInteger(value.createdAt) || (value.until !== null && !Number.isSafeInteger(value.until))) throw new Error('已保存的 Web 黑名单时间无效');
    const ipLocation = text(value.ipLocation, 120).trim();
    return {
      id: value.id, browserId: validateBrowserId(value.browserId), fingerprint: value.fingerprint == null ? null : validateFingerprint(value.fingerprint),
      label: text(value.label, 120), ip: text(value.ip, 64), ...(ipLocation ? { ipLocation } : {}), createdAt: value.createdAt as number, until: value.until as number | null,
    };
  });
}

/** Active entries as the Server needs them; expired lockouts are dropped. */
export function blockRules(entries: BlockEntry[], now = Date.now()): BlockRule[] {
  return entries.filter(entry => entry.until === null || entry.until > now)
    .map(({ browserId, fingerprint, until }) => ({ browserId, fingerprint, expiresIn: until === null ? null : until - now }));
}
