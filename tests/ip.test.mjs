import test from 'node:test';
import assert from 'node:assert/strict';
import { IpLocator, clientIp, formatIpLocation, normalizeIp, parseTrustProxy, specialIpLabel } from '../server/ip.ts';

test('normalizeIp strips ports, brackets, quotes, zones, and ::ffff: prefixes', () => {
  assert.equal(normalizeIp('127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeIp('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(normalizeIp('::ffff:7f00:1'), '127.0.0.1');
  assert.equal(normalizeIp('[2001:0db8:0000:0000:0000:0000:0000:0001]:443'), '2001:db8::1');
  assert.equal(normalizeIp('203.0.113.9:54321'), '203.0.113.9');
  assert.equal(normalizeIp('fe80::1%en0'), 'fe80::1');
  assert.equal(normalizeIp('"[2400:3200::1]:4711"'), '2400:3200::1');
  assert.equal(normalizeIp('unknown'), null);
  assert.equal(normalizeIp('999.1.1.1'), null);
  assert.equal(normalizeIp(''), null);
});

test('parseTrustProxy defaults to loopback trust when PUBLIC_ORIGIN is set and validates overrides', () => {
  assert.deepEqual(parseTrustProxy(undefined, ''), { mode: 'off', hops: 0 });
  assert.deepEqual(parseTrustProxy(undefined, 'https://terminal.example'), { mode: 'loopback', hops: 1 });
  assert.deepEqual(parseTrustProxy('0', 'https://terminal.example'), { mode: 'off', hops: 0 });
  assert.deepEqual(parseTrustProxy('false', 'https://terminal.example'), { mode: 'off', hops: 0 });
  assert.deepEqual(parseTrustProxy('1'), { mode: 'always', hops: 1 });
  assert.deepEqual(parseTrustProxy('true'), { mode: 'always', hops: 1 });
  assert.deepEqual(parseTrustProxy('2'), { mode: 'always', hops: 2 });
  assert.throws(() => parseTrustProxy('abc'), /TRUST_PROXY/);
  assert.throws(() => parseTrustProxy('99'), /TRUST_PROXY/);
  assert.throws(() => parseTrustProxy('-1'), /TRUST_PROXY/);
});

test('clientIp enforces proxy trust boundaries, resists spoofing, and supports multi-hop & fallback headers', () => {
  const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });

  // Direct non-proxy connection ignores spoofed headers and normalizes ::ffff:.
  assert.equal(clientIp(req('::ffff:203.0.113.9', {
    'x-forwarded-for': '8.8.8.8',
    'x-real-ip': '1.1.1.1',
    forwarded: 'for=116.25.0.1',
  })), '203.0.113.9');

  // Loopback auto-trust when PUBLIC_ORIGIN is set: trusts loopback peers, rejects non-loopback peers.
  const loopbackTrust = parseTrustProxy(undefined, 'https://terminal.example');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '116.25.0.1' }), loopbackTrust), '116.25.0.1');
  assert.equal(clientIp(req('::ffff:127.0.0.1', { 'x-forwarded-for': '116.25.0.1' }), loopbackTrust), '116.25.0.1');
  assert.equal(clientIp(req('::1', { 'x-forwarded-for': '116.25.0.1' }), loopbackTrust), '116.25.0.1');
  assert.equal(clientIp(req('203.0.113.5', { 'x-forwarded-for': '8.8.8.8' }), loopbackTrust), '203.0.113.5');

  // Anti-spoofing with 1 hop: takes the rightmost hop appended by the proxy.
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '8.8.8.8, 116.25.0.1' }), loopbackTrust), '116.25.0.1');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '8.8.8.8, 192.168.1.5' }), loopbackTrust), '192.168.1.5');

  // Trailing loopback hop (e.g. cloudflared/frpc -> nginx -> server) steps past loopback only.
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '116.25.0.1, 127.0.0.1' }), loopbackTrust), '116.25.0.1');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '127.0.0.1' }), loopbackTrust), '127.0.0.1');

  // Multi-hop proxy (TRUST_PROXY=2).
  assert.equal(clientIp(req('10.0.0.2', { 'x-forwarded-for': '8.8.8.8, 116.25.0.1, 104.28.1.2' }), parseTrustProxy('2')), '116.25.0.1');

  // Fallback to RFC 7239 Forwarded and X-Real-IP when X-Forwarded-For is absent or loopback.
  assert.equal(clientIp(req('127.0.0.1', { forwarded: 'for="[2400:3200::1]:4711";proto=https' }), loopbackTrust), '2400:3200::1');
  assert.equal(clientIp(req('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '116.25.0.1' }), loopbackTrust), '116.25.0.1');
});

test('specialIpLabel and formatIpLocation classify non-public ranges and format regions cleanly', () => {
  assert.equal(specialIpLabel('127.0.0.1'), '本机回环');
  assert.equal(specialIpLabel('::1'), '本机回环');
  assert.equal(specialIpLabel('192.168.1.10'), '局域网');
  assert.equal(specialIpLabel('10.0.0.5'), '局域网');
  assert.equal(specialIpLabel('172.16.0.5'), '局域网');
  assert.equal(specialIpLabel('fc00::1'), '局域网');
  assert.equal(specialIpLabel('100.64.0.1'), '内网');
  assert.equal(specialIpLabel('169.254.1.1'), '链路本地');
  assert.equal(specialIpLabel('fe80::1'), '链路本地');
  assert.equal(specialIpLabel('203.0.113.9'), '');
  assert.equal(specialIpLabel('223.5.5.5'), null);
  assert.equal(specialIpLabel('2400:3200::1'), null);

  assert.equal(formatIpLocation({
    country: { name: '中国' },
    subdivisions: [{ name: '上海市' }],
    city: { name: '上海市' },
    isp: '电信',
  }), '中国 上海市 · 电信');
  assert.equal(formatIpLocation({
    country: { name: '中国' },
    subdivisions: [{ name: '江苏省' }],
    city: { name: '南京市' },
    isp: '0',
  }), '中国 江苏省 南京市');
  assert.equal(formatIpLocation({
    country: { name: 'United States' },
    subdivisions: [{ name: 'California' }],
    isp: 'Google LLC',
  }), 'United States, California · Google LLC');
  assert.equal(formatIpLocation({
    country: { name: 'Reserved' },
    subdivisions: [{ name: 'Reserved' }],
    city: { name: 'Reserved' },
    isp: '0',
  }), '');
  assert.equal(formatIpLocation(null), '');
});

test('IpLocator opens families lazily, degrades on load failure, and resolves bundled IPv4/IPv6 data', t => {
  const opened = [];
  const errors = [];
  const spyLocator = new IpLocator({
    open(family) {
      opened.push(family);
      if (family === 6) throw new Error('v6 unavailable');
      return {
        lookup: () => ({ country: { name: '中国' }, subdivisions: [{ name: '广东省' }], city: { name: '深圳市' }, isp: '电信' }),
        close() {},
      };
    },
    onError: error => errors.push(error),
  });
  assert.equal(spyLocator.lookup('127.0.0.1'), '本机回环');
  assert.equal(spyLocator.lookup('192.168.1.2'), '局域网');
  assert.equal(spyLocator.lookup('203.0.113.9'), '');
  assert.deepEqual(opened, [], 'special addresses never load database files');

  assert.equal(spyLocator.lookup('116.25.0.1'), '中国 广东省 深圳市 · 电信');
  assert.equal(spyLocator.lookup('223.5.5.5'), '中国 广东省 深圳市 · 电信');
  assert.deepEqual(opened, [4], 'IPv4 reader opens once and is cached');

  assert.equal(spyLocator.lookup('2400:3200::1'), '');
  assert.equal(spyLocator.lookup('2400:3200::2'), '');
  assert.deepEqual(opened, [4, 6], 'failed IPv6 open is cached and does not retry repeatedly');
  assert.equal(errors.length, 1);
  spyLocator.close();

  const locator = new IpLocator();
  t.after(() => locator.close());
  assert.match(locator.lookup('223.5.5.5'), /中国.*浙江.*杭州/);
  assert.match(locator.lookup('116.25.0.1'), /中国.*广东.*深圳/);
  assert.match(locator.lookup('::ffff:223.5.5.5'), /中国.*浙江.*杭州/);
  assert.match(locator.lookup('2400:3200::1'), /中国.*浙江.*杭州/);
});
