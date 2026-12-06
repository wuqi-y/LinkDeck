import test from 'node:test';
import assert from 'node:assert/strict';
import { AttemptGuard, ClientAuth, tokenMatches } from '../server/auth.ts';
import { authorizeUpgrade, sameOrigin } from '../server/http.ts';

const clientToken = 'c'.repeat(43);

test('the Client token has a minimum length and is compared in constant time', () => {
  assert.throws(() => new ClientAuth('short'), /CLIENT_TOKEN/);
  assert.throws(() => new ClientAuth(undefined), /CLIENT_TOKEN/);
  assert.equal(tokenMatches(clientToken, clientToken), true);
  assert.equal(tokenMatches(clientToken, 'w'.repeat(43)), false);
  assert.equal(tokenMatches(undefined, clientToken), false);
  const auth = new ClientAuth(clientToken);
  assert.equal(auth.matches(`Bearer ${clientToken}`), true);
  assert.equal(auth.matches(clientToken), false);
});

test('websocket upgrade: Clients prove the token, Web pages only need the same origin', () => {
  const auth = new ClientAuth(clientToken);
  const request = { url: '/connect/web', headers: { host: 'localhost:8787', origin: 'http://localhost:8787' }, socket: {} };
  // No cookie or token: a Web socket starts with no device access and proves passwords in-band.
  assert.equal(authorizeUpgrade(request, auth).role, 'web');
  assert.equal(authorizeUpgrade({ ...request, headers: { ...request.headers, origin: 'https://evil.example' } }, auth).status, 403);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client' }, auth).status, 401);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client', headers: { authorization: 'Bearer wrong' } }, auth).status, 401);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client', headers: { authorization: `Bearer ${clientToken}` } }, auth).role, 'client');
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/other' }, auth).status, 404);
  assert.equal(sameOrigin({ ...request, headers: { origin: 'https://terminal.example' } }, 'https://terminal.example'), true);
  assert.equal(authorizeUpgrade({ ...request, url: 'http://[' }, auth).status, 400);
});

test('wrong passwords lock the source IP and the target device; windows expire', () => {
  let now = 0;
  const guard = new AttemptGuard({ now: () => now, failures: 3, deviceFailures: 5 });
  for (let i = 0; i < 3; i++) guard.fail('ip-a', '111111111');
  assert.equal(guard.blocked('ip-a', '222222222'), true, 'the IP is locked for every device');
  assert.equal(guard.blocked('ip-b', '111111111'), false);
  // Spreading guesses over IPs still exhausts the device's own budget.
  guard.fail('ip-b', '111111111'); guard.fail('ip-c', '111111111');
  assert.equal(guard.blocked('ip-d', '111111111'), true);
  assert.equal(guard.blocked('ip-d', '222222222'), false);
  now = 10 * 60_000 + 1;
  assert.equal(guard.blocked('ip-a', '111111111'), false);
});

test('device lookups per IP are limited, which keeps ID scanning slow', () => {
  let now = 0;
  const guard = new AttemptGuard({ now: () => now, requests: 4 });
  assert.equal(guard.request('ip', 3), true);
  assert.equal(guard.request('ip', 1), true);
  assert.equal(guard.request('ip', 1), false);
  assert.equal(guard.request('other', 1), true);
  now = 60_001;
  assert.equal(guard.request('ip', 1), true);
});
