import { describeBrowser, type BrowserIdentity, type BrowserInfo } from '../../shared/web-access.ts';

export const BROWSER_ID_KEY = 'linkdeck-browser-id';
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

function randomHex(bytes: number) {
  const values = new Uint8Array(bytes);
  // getRandomValues works on plain-HTTP LAN pages too, unlike crypto.subtle.
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values);
  else for (let i = 0; i < bytes; i++) values[i] = Math.floor(Math.random() * 256);
  return [...values].map(value => value.toString(16).padStart(2, '0')).join('');
}

/** 64-bit non-cryptographic hash (two independent 32-bit lanes); enough to tell browsers apart. */
export function hash64(text: string) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}

function storages(): Storage[] {
  const found: Storage[] = [];
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try { const storage = globalThis[name]; if (storage) found.push(storage); } catch { /* denied by the browser */ }
  }
  return found;
}

/**
 * A random 128-bit ID kept in localStorage, shared by every tab of this browser.
 * It survives reloads and restarts, but not clearing site data or a private window.
 */
export function browserId(stores: Storage[] = storages()): string {
  for (const storage of stores) {
    try { const saved = storage.getItem(BROWSER_ID_KEY); if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved; } catch { /* try the next one */ }
  }
  const id = randomHex(16);
  for (const storage of stores) {
    try { storage.setItem(BROWSER_ID_KEY, id); return id; } catch { /* quota or policy */ }
  }
  return id;
}

/** Pixels of one canvas render. Safari, Firefox private windows and Brave add noise to every read. */
function canvasPixels() {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 60;
    const context = canvas.getContext('2d');
    if (!context) return '';
    context.textBaseline = 'top'; context.font = '16px "Arial", "PingFang SC", sans-serif';
    context.fillStyle = '#f60'; context.fillRect(100, 1, 62, 20);
    context.fillStyle = '#069'; context.fillText('LinkDeck \u8fdc\u7a0b \ud83d\udda5\ufe0f 0123', 2, 15);
    context.fillStyle = 'rgba(102, 204, 0, 0.7)'; context.fillText('LinkDeck \u8fdc\u7a0b \ud83d\udda5\ufe0f 0123', 4, 17);
    return canvas.toDataURL();
  } catch { return ''; }
}
function webglTrait() {
  try {
    const gl = document.createElement('canvas').getContext('webgl') as WebGLRenderingContext | null;
    if (!gl) return '';
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return [gl.getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : gl.VENDOR), gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)].join('|');
  } catch { return ''; }
}

export function browserInfo(): BrowserInfo {
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as Partial<Navigator> & { deviceMemory?: number };
  const screen = typeof window !== 'undefined' ? window.screen : undefined;
  let timezone = '';
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* old engines */ }
  const ratio = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
  return {
    userAgent: String(nav.userAgent || '').slice(0, 400), platform: String(nav.platform || '').slice(0, 60),
    language: String(nav.language || '').slice(0, 40), timezone: timezone.slice(0, 60),
    screen: screen?.width ? `${screen.width}×${screen.height} @${Math.round(ratio * 100) / 100}x` : '',
    cores: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    memory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    touch: (nav.maxTouchPoints ?? 0) > 0,
  };
}

type Engine = 'chromium' | 'webkit' | 'gecko' | 'other';
export interface FingerprintSource {
  userAgent: string; platform: string; language: string; timezone: string;
  screen: { width: number; height: number; colorDepth: number } | null;
  cores: number | null; memory: number | null; touchPoints: number;
  /** Brave randomizes most hardware values per session. */
  brave: boolean;
  webgl: string;
  /** Hash of the canvas pixels when two renders are identical; empty otherwise. */
  canvas: string;
}

/** The rendering engine decides which traits survive a private window. Every iOS browser is WebKit. */
function engineOf(source: FingerprintSource): Engine {
  const ua = source.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && source.touchPoints > 1)) return 'webkit';
  if (/Firefox\//.test(ua)) return 'gecko';
  if (/Chrome\/|Chromium\//.test(ua)) return 'chromium';
  if (/AppleWebKit/.test(ua)) return 'webkit';
  return 'other';
}

/**
 * Traits that stay the same in a normal and a private (incognito) window of the same browser
 * on the same machine, and across browser updates. Left out on purpose:
 * - Canvas pixels: Safari, Firefox private windows and Brave add random noise to every read.
 * - Browser version and pixel ratio: change with updates and page zoom.
 * - Full language list: reduced in some private modes; only the primary language is kept.
 * - Safari: screen and window sizes are replaced in private windows, CPU cores are capped.
 * - Firefox private windows: CPU cores are rounded to 4/8 and touch points collapsed.
 * - Brave: hardware values and the GPU name are randomized per session.
 */
export function fingerprintTraits(source: FingerprintSource) {
  const engine = source.brave ? 'brave' : engineOf(source);
  const { browser, os, kind } = describeBrowser({ userAgent: source.userAgent, platform: source.platform, touch: source.touchPoints > 0 });
  const unversioned = (text: string) => text.replace(/\s*[\d.]+$/, '');
  const traits: Record<string, string | number | boolean | null> = {
    engine, browser: unversioned(browser), os: unversioned(os), kind, platform: source.platform,
    language: source.language.toLowerCase(), timezone: source.timezone, colorDepth: source.screen?.colorDepth ?? 0,
    touch: source.touchPoints > 0,
  };
  if (engine !== 'brave') traits.gpu = source.webgl;
  // Safari private windows replace screen and window sizes, so only Chromium and Firefox can use them.
  // Sorted so turning a tablet does not change the fingerprint.
  if (engine === 'chromium' || engine === 'gecko') {
    traits.screen = source.screen ? [source.screen.width, source.screen.height].sort((a, b) => b - a).join('\u00d7') : '';
  }
  if (engine === 'chromium') { traits.cores = source.cores; traits.memory = source.memory; traits.touchPoints = source.touchPoints; traits.canvas = source.canvas; }
  return traits;
}

function fingerprintSource(info: BrowserInfo): FingerprintSource {
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as Partial<Navigator> & { brave?: unknown };
  const screen = typeof window !== 'undefined' ? window.screen : undefined;
  return {
    userAgent: info.userAgent, platform: info.platform, language: info.language, timezone: info.timezone,
    screen: screen?.width ? { width: screen.width, height: screen.height, colorDepth: screen.colorDepth ?? 0 } : null,
    cores: info.cores, memory: info.memory, touchPoints: nav.maxTouchPoints ?? 0, brave: Boolean(nav.brave), webgl: webglTrait(),
    // Only Chromium renders the canvas identically twice, so only there it tells machines apart.
    canvas: !nav.brave && engineOf({ userAgent: info.userAgent, platform: info.platform, touchPoints: nav.maxTouchPoints ?? 0 } as FingerprintSource) === 'chromium'
      ? (() => { const first = canvasPixels(); return first && first === canvasPixels() ? hash64(first) : ''; })() : '',
  };
}

/**
 * Stable traits of this browser and machine, hashed. Unlike the ID it is the same in private
 * windows and after clearing site data, but two machines of the same model can match.
 */
export function browserFingerprint(info = browserInfo(), source = fingerprintSource(info)) {
  return hash64(JSON.stringify(fingerprintTraits(source)));
}

let cached: BrowserIdentity | null = null;
/** What every Web socket tells the Server about this browser; computed once per page. */
export function browserIdentity(): BrowserIdentity {
  if (!cached) { const info = browserInfo(); cached = { id: browserId(), fingerprint: browserFingerprint(info), info }; }
  return cached;
}
