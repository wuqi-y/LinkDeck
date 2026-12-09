import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { createTransport } from '../server/transport.ts';
test('direct TLS requires a complete certificate pair and HTTPS origins; never listens during configuration', async()=>{
  const http=await createTransport({});assert.ok(http instanceof Server);assert.equal(http.listening,false);http.close();
  await assert.rejects(createTransport({TLS_CERT_FILE:'/missing'}),/同时配置/);
  await assert.rejects(createTransport({TLS_CERT_FILE:'/missing',TLS_KEY_FILE:'/missing',PUBLIC_ORIGIN:'http://console.linkdeck.test'}),/PUBLIC_ORIGIN/);
  await assert.rejects(createTransport({TLS_CERT_FILE:'/missing',TLS_KEY_FILE:'/missing',PUBLIC_ORIGIN:'https://console.linkdeck.test',BROWSER_PROXY_ORIGIN:'http://sites.linkdeck.test'}),/BROWSER_PROXY_ORIGIN/);
  await assert.rejects(createTransport({TLS_CERT_FILE:'/missing',TLS_KEY_FILE:'/missing'}),/ENOENT/);
});
