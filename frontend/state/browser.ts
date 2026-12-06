import type { BrowserIdentity, BrowserInfo } from '../../shared/web-access.ts';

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

/** Renders text and shapes; the pixels differ with GPU, driver, fonts and anti-aliasing. */
function canvasTrait() {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 60;
    const context = canvas.getContext('2d');
    if (!context) return '';
    context.textBaseline = 'top'; context.font = '16px "Arial", "PingFang SC", sans-serif';
    context.fillStyle = '#f60'; context.fillRect(100, 1, 62, 20);
    context.fillStyle = '#069'; context.fillText('LinkDeck 远程 🖥️ 0123', 2, 15);
    context.fillStyle = 'rgba(102, 204, 0, 0.7)'; context.fillText('LinkDeck 远程 🖥️ 0123', 4, 17);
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

/**
 * Stable traits of this browser and machine, hashed. Unlike the ID it survives
 * clearing site data, but two phones of the same model and OS version can match.
 */
export function browserFingerprint(info = browserInfo()) {
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as Partial<Navigator>;
  const screen = typeof window !== 'undefined' ? window.screen : undefined;
  return hash64(JSON.stringify([
    info.userAgent, info.platform, [...(nav.languages || [info.language])], info.timezone, info.screen,
    screen?.colorDepth ?? 0, info.cores, info.memory, nav.maxTouchPoints ?? 0, canvasTrait(), webglTrait(),
  ]));
}

let cached: BrowserIdentity | null = null;
/** What every Web socket tells the Server about this browser; computed once per page. */
export function browserIdentity(): BrowserIdentity {
  if (!cached) { const info = browserInfo(); cached = { id: browserId(), fingerprint: browserFingerprint(info), info }; }
  return cached;
}
