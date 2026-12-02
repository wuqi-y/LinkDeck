import test from 'node:test';
import assert from 'node:assert/strict';
import { Auth, tokenMatches } from '../server/auth.mjs';
import { authorizeUpgrade, sameOrigin } from '../server/http.mjs';

const clientToken = 'c'.repeat(43), webToken = 'w'.repeat(43);

test('tokens have separate roles, minimum length and constant-time comparison', () => {
  assert.throws(() => new Auth({ clientToken: 'a', webToken: 'b' }));
  assert.throws(() => new Auth({ clientToken, webToken: clientToken }));
  assert.equal(tokenMatches(clientToken, clientToken), true);
  assert.equal(tokenMatches(clientToken, webToken), false);
  assert.equal(tokenMatches(undefined, clientToken), false);
  const auth = new Auth({ clientToken, webToken });
  assert.equal(auth.login(clientToken, 'ip').status, 401);
});

test('cookie sessions expire and logout immediately revokes them', () => {
  let now = 1000;
  const auth = new Auth({ clientToken, webToken, now: () => now, ttl: 100 });
  const { id } = auth.login(webToken, 'ip');
  assert.equal(auth.read(`other=x; remote_session=${id}`), id);
  now += 101;
  assert.equal(auth.read(`remote_session=${id}`), null);
  const next = auth.login(webToken, 'ip').id;
  auth.logout(next);
  assert.equal(auth.valid(next), false);
});

test('login rate limit resets after its window', () => {
  let now = 0;
  const auth = new Auth({ clientToken, webToken, now: () => now });
  for (let i = 0; i < 10; i++) assert.equal(auth.login('bad', 'ip').status, 401);
  assert.equal(auth.login(webToken, 'ip').status, 429);
  now = 60_001;
  assert.equal(auth.login(webToken, 'ip').status, 200);
});

test('websocket upgrade rejects cross-origin cookies and role confusion', () => {
  const auth = new Auth({ clientToken, webToken });
  const { id } = auth.login(webToken, 'ip');
  const request = { url: '/connect/web', headers: { host: 'localhost:8787', origin: 'http://localhost:8787', cookie: `remote_session=${id}` }, socket: {} };
  assert.equal(authorizeUpgrade(request, auth).role, 'web');
  assert.equal(authorizeUpgrade({ ...request, headers: { ...request.headers, origin: 'https://evil.example' } }, auth).status, 401);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client' }, auth).status, 401);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client', headers: { authorization: `Bearer ${webToken}` } }, auth).status, 401);
  assert.equal(authorizeUpgrade({ ...request, url: '/connect/client', headers: { authorization: `Bearer ${clientToken}` } }, auth).role, 'client');
  assert.equal(sameOrigin({ ...request, headers: { origin: 'https://terminal.example' } }, 'https://terminal.example'), true);
  assert.equal(authorizeUpgrade({ ...request, url: 'http://[' }, auth).status, 400);
});
