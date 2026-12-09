import { requireString } from './protocol.ts';

export const SITE_CHUNK_BYTES = 48 * 1024;
export const SITE_MAX_BODY = 32 * 1024 * 1024;
export const SITE_WIRE_LIMIT = 256 * 1024;
export const SITE_PREFIX = '/__linkdeck/';
export function siteOrigin(input: unknown) {
  const url = new URL(requireString(input, '网站地址', 8192));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('原生网站只支持 HTTP/HTTPS 地址');
  return url.origin;
}
export function sitePath(input: unknown) {
  const path = requireString(input, '网站路径', 8192);
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || [...path].some(c => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) throw new Error('网站路径无效');
  return path;
}
export function siteChunk(input: unknown) {
  const value = requireString(input, '网站数据块', SITE_CHUNK_BYTES / 3 * 4, 0);
  if (value.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('网站数据块无效');
  return value;
}
