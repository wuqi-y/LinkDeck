import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';

/** Direct TLS is useful for local Safari: .test shares cookies across subdomains,
 * but HTTPS is still required for secure-context APIs. No certificate checks are bypassed. */
export async function createTransport(env = process.env) {
  const certPath = env.TLS_CERT_FILE, keyPath = env.TLS_KEY_FILE;
  if (Boolean(certPath) !== Boolean(keyPath)) throw new Error('TLS_CERT_FILE 与 TLS_KEY_FILE 必须同时配置');
  if (!certPath || !keyPath) return createHttpServer();
  if (env.PUBLIC_ORIGIN && new URL(env.PUBLIC_ORIGIN).protocol !== 'https:') throw new Error('启用 TLS 时 PUBLIC_ORIGIN 必须使用 HTTPS');
  if (env.BROWSER_PROXY_ORIGIN && new URL(env.BROWSER_PROXY_ORIGIN).protocol !== 'https:') throw new Error('启用 TLS 时 BROWSER_PROXY_ORIGIN 必须使用 HTTPS');
  const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
  return createHttpsServer({ cert, key, minVersion: 'TLSv1.2' });
}
