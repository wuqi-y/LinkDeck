import test from 'node:test';
import assert from 'node:assert/strict';
import { serverOrigin } from '../server/origin.ts';
import { BrowserSites } from '../server/sites.ts';
import { proxyBase } from '../server/origin.ts';

test('local native sites use sibling loopback names while public HTTP origins remain forbidden', () => {
  const control = 'http://remote.linkdeck.localhost:8787', proxy = 'http://apps.linkdeck.localhost:8787';
  assert.equal(serverOrigin(control, 'PUBLIC_ORIGIN').origin, control);
  const sites = new BrowserSites(proxy, control, () => {});
  assert.equal(sites.frameOrigin, 'http://*.apps.linkdeck.localhost:8787'); sites.close();
  for (const origin of ['http://remote.example.org', 'http://localhost.evil.test', 'http://192.168.1.2', control + '/', 'http://user:pass@localhost:8787']) assert.throws(() => serverOrigin(origin, 'PUBLIC_ORIGIN'));
  assert.throws(() => new BrowserSites(proxy, 'http://127.0.0.1:8787', () => {}), /不同子域名/);
  assert.throws(() => proxyBase(control, control), /隔离/);
  assert.throws(() => proxyBase('http://127.0.0.1:8787', control), /localhost/);
});

test('Safari local proxy names use the reserved linkdeck.test site without permitting public HTTP origins', () => {
  const control = 'http://console.linkdeck.test:8787', proxy = 'http://sites.linkdeck.test:8787';
  assert.equal(serverOrigin(control, 'PUBLIC_ORIGIN').origin, control);
  const sites = new BrowserSites(proxy, control, () => {});
  assert.equal(sites.frameOrigin, 'http://*.sites.linkdeck.test:8787'); sites.close();
  for (const origin of ['http://example.test', 'http://linkdeck.test.evil.com', 'http://evillinkdeck.test', 'http://apps.example.com']) {
    assert.throws(() => serverOrigin(origin, 'PUBLIC_ORIGIN'), /HTTPS/);
  }
  assert.throws(() => new BrowserSites(proxy, 'http://remote.linkdeck.localhost:8787', () => {}), /不同子域名/);
  assert.throws(() => proxyBase(control, control), /隔离/);
});
