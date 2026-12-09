import { requireId, requireString } from './protocol.ts';

export const MAX_BROWSER_TABS = 256;
export const MAX_BROWSER_WATCHES = 8;
export const MAX_BROWSER_IMAGE = 700 * 1024;
export const BROWSER_MEDIA_LIMIT = 800 * 1024;
export interface BrowserTab { id: string; title: string; url: string; supported: boolean }
export interface BrowserCatalog {
  status: 'disconnected' | 'connecting' | 'ready' | 'error';
  detail: string;
  epoch: string | null;
  tabs: BrowserTab[];
}
export interface ChromeDiscovery { installed: boolean; executable: string | null; dataDir: string; endpoint: string | null; detail: string }
export interface BrowserWatch { tabId: string; streamId: string; leaseId: string | null }
export interface BrowserFrame {
  type: 'browser-frame'; tabId: string; streamId: string; sequence: number;
  data: string; width: number; height: number;
}
export type BrowserAction =
  | { op: 'navigate' | 'create'; url: string }
  | { op: 'reload' | 'back' | 'forward' | 'close' | 'activate' | 'reset-input' }
  | { op: 'text'; text: string }
  | { op: 'mouse'; kind: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel'; x: number; y: number; button: 'none' | 'left' | 'middle' | 'right'; buttons: number; modifiers: number; clickCount: number; deltaX: number; deltaY: number }
  | { op: 'key'; kind: 'keyDown' | 'keyUp'; key: string; code: string; modifiers: number; keyCode: number };

export const disconnectedBrowser = (): BrowserCatalog => ({ status: 'disconnected', detail: '请在本机客户端连接 Chrome', epoch: null, tabs: [] });
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('浏览器参数格式无效');
  return value as Record<string, unknown>;
}
function number(value: unknown, name: string, min: number, max: number, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new Error(`${name}无效`);
  return value;
}
export function browserUrl(input: unknown) {
  const value = requireString(input, '网页地址', 4096);
  if (value === 'about:blank') return value;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('请输入完整的 http:// 或 https:// 网页地址'); }
  // Remote navigation may reach local services, but must never become JS or a host-file entry point.
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('只允许 HTTP/HTTPS 网页或空白页');
  return url.href;
}
export function supportedBrowserUrl(url: string) { return url === 'about:blank' || /^https?:\/\//i.test(url); }
export function browserCatalog(input: unknown): BrowserCatalog {
  const value = record(input);
  if (!['disconnected', 'connecting', 'ready', 'error'].includes(String(value.status))) throw new Error('浏览器状态无效');
  if (!Array.isArray(value.tabs) || value.tabs.length > MAX_BROWSER_TABS) throw new Error('浏览器标签页数量超限');
  const tabs = value.tabs.map(input => {
    const tab = record(input), url = requireString(tab.url ?? '', '标签页地址', 4096, 0);
    return { id: requireId(tab.id, '标签页 ID'), title: requireString(tab.title ?? '', '标签页标题', 300, 0), url, supported: supportedBrowserUrl(url) };
  });
  if (new Set(tabs.map(tab => tab.id)).size !== tabs.length) throw new Error('标签页 ID 重复');
  if (new TextEncoder().encode(JSON.stringify(tabs)).length > 400 * 1024) throw new Error('Chrome 标签页目录过大，请减少标签页后重连');
  const status = value.status as BrowserCatalog['status'];
  const epoch = value.epoch == null ? null : requireId(value.epoch, '浏览器连接 ID');
  if ((status === 'ready' && !epoch) || (status !== 'ready' && (epoch || tabs.length))) throw new Error('浏览器连接状态不一致');
  return { status, epoch, tabs, detail: requireString(value.detail ?? '', '浏览器状态说明', 800, 0) };
}
export function browserWatches(input: unknown): BrowserWatch[] {
  if (!Array.isArray(input) || input.length > MAX_BROWSER_WATCHES) throw new Error('浏览器订阅数量超限');
  const watches = input.map(item => { const v = record(item); return { tabId: requireId(v.tabId), streamId: requireId(v.streamId), leaseId: v.leaseId == null ? null : requireId(v.leaseId) }; });
  if (new Set(watches.map(w => w.tabId)).size !== watches.length) throw new Error('标签页订阅重复');
  return watches;
}
export function browserAction(input: unknown): BrowserAction {
  const v = record(input);
  switch (v.op) {
    case 'create': case 'navigate': return { op: v.op, url: browserUrl(v.url) };
    case 'reload': case 'back': case 'forward': case 'close': case 'activate': case 'reset-input': return { op: v.op };
    case 'text': return { op: v.op, text: requireString(v.text, '输入文字', 8192) };
    case 'mouse': {
      if (!['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'].includes(String(v.kind)) || !['none', 'left', 'middle', 'right'].includes(String(v.button))) throw new Error('鼠标操作无效');
      return { op: v.op, kind: v.kind as Extract<BrowserAction, { op: 'mouse' }>['kind'], button: v.button as Extract<BrowserAction, { op: 'mouse' }>['button'],
        x: number(v.x, '横坐标', 0, 16384), y: number(v.y, '纵坐标', 0, 16384), buttons: number(v.buttons, '鼠标状态', 0, 7, true),
        modifiers: number(v.modifiers, '修饰键', 0, 15, true), clickCount: number(v.clickCount, '点击次数', 0, 3, true),
        deltaX: number(v.deltaX, '横向滚动', -4000, 4000), deltaY: number(v.deltaY, '纵向滚动', -4000, 4000) };
    }
    case 'key': {
      if (!['keyDown', 'keyUp'].includes(String(v.kind))) throw new Error('键盘操作无效');
      return { op: v.op, kind: v.kind as 'keyDown' | 'keyUp', key: requireString(v.key, '按键', 64), code: requireString(v.code, '按键编码', 64, 0), modifiers: number(v.modifiers, '修饰键', 0, 15, true), keyCode: number(v.keyCode, '按键码', 0, 255, true) };
    }
    default: throw new Error('不支持的浏览器操作');
  }
}
export function browserFrame(input: unknown): BrowserFrame {
  const v = record(input);
  if (v.type !== 'browser-frame') throw new Error('浏览器画面格式无效');
  const data = requireString(v.data, '页面画面', MAX_BROWSER_IMAGE);
  if (!/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) throw new Error('页面画面必须是 JPEG');
  return { type: 'browser-frame', tabId: requireId(v.tabId), streamId: requireId(v.streamId), sequence: number(v.sequence, '画面序号', 1, Number.MAX_SAFE_INTEGER, true),
    data, width: number(v.width, '页面宽度', 1, 16384), height: number(v.height, '页面高度', 1, 16384) };
}
