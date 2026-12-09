/** Reserved development namespace; its wildcard DNS must resolve to loopback. */
export function localTestHostname(hostname: string) {
  return hostname === 'linkdeck.test' || hostname.endsWith('.linkdeck.test');
}
/** Public deployments require TLS; HTTP is restricted to explicit local development names. */
export function localHostname(hostname: string) {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || localTestHostname(hostname) || hostname === '127.0.0.1' || hostname === '[::1]';
}
export function serverOrigin(value: string, name: string) {
  const url = new URL(value);
  if (url.origin !== value || url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHostname(url.hostname)))) {
    throw new Error(`${name} 必须是 HTTPS origin；仅本机 localhost、linkdeck.test 或回环地址可用 HTTP，不能含路径或末尾斜杠`);
  }
  return url;
}

export function proxyBase(value: string, control: string) {
  if (!value) return null;
  const url = serverOrigin(value, 'BROWSER_PROXY_ORIGIN');
  if (url.protocol === 'http:' && !(url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || localTestHostname(url.hostname))) throw new Error('本机网站代理需要 localhost 或 linkdeck.test 域名以分配独立会话子域');
  if (control && (new URL(control).hostname === url.hostname || new URL(control).hostname.endsWith('.' + url.hostname))) throw new Error('网站代理必须与控制台域名隔离，不能覆盖控制台所在域名');
  return url;
}
