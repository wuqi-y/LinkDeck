import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { reactDom } from './helpers/react-dom.mjs';
import { Socket } from './helpers/transport.mjs';
import { createVault } from '../frontend/state/devices.ts';

function memory() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}
async function fixture(t, saved = []) {
  const dom = await reactDom(t);
  // Imported after the DOM globals exist so React detects native input events.
  const { HomePage } = await import('../frontend/devices/HomePage.tsx');
  const vault = createVault(memory());
  for (const device of saved) vault.save(device);
  const sockets = [];
  const env = { socket: () => { const socket = new Socket(); sockets.push(socket); return socket; }, credentials: () => vault.credentials('all') };
  let location;
  function Home() { location = useLocation(); return createElement(HomePage, { vault, env }); }
  await dom.render(createElement(MemoryRouter, null, createElement(Home)));
  const $ = selector => dom.document.querySelector(selector);
  const type = (selector, value) => dom.act(async () => {
    const input = $(selector);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  const submit = () => dom.act(async () => { $('.home-dialog').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  /** Answers the short-lived verification socket the dialog opened. */
  const answer = reply => dom.act(async () => {
    const socket = sockets.at(-1); socket.onopen();
    const { devices } = socket.messages[0];
    socket.receive({ type: 'auth-result', deviceId: devices[0].deviceId, ...reply });
    await new Promise(resolve => setImmediate(resolve));
  });
  return { dom, vault, sockets, $, type, submit, answer, location: () => location };
}

test('the home card offers a direct iTerm2 shortcut only for the Mac device', async t => {
  const f = await fixture(t, [
    { id: '111111111', password: 'mac-password', name: '办公室电脑' },
    { id: '222222222', password: 'win-password', name: 'MacBook' },
  ]);
  const shortcuts = id => [...f.dom.document.querySelectorAll(`.device-card:nth-child(${id}) .device-shortcuts button`)].map(button => button.textContent);
  // The browser workspace was retired; only supported workspaces appear here.
  assert.deepEqual(shortcuts(1), ['终端', 'Antigravity', 'Codex']);
  const home = f.sockets[0];
  await f.dom.act(async () => {
    home.onopen();
    home.receive({ type: 'auth-result', deviceId: '111111111', status: 'ok', name: '办公室电脑', supportsITerm2: true });
    home.receive({ type: 'auth-result', deviceId: '222222222', status: 'ok', name: 'MacBook', supportsITerm2: false });
  });
  assert.deepEqual(shortcuts(1), ['终端', 'iTerm2', 'Antigravity', 'Codex']);
  assert.deepEqual(shortcuts(2), ['终端', 'Antigravity', 'Codex']);
  await f.dom.act(async () => f.vault.reload());
  assert.equal(f.vault.find('111111111').supportsITerm2, true);
  await f.dom.click('.device-card:first-child .device-shortcuts button:nth-child(2)');
  assert.equal(f.vault.store.getState().active, '111111111');
  assert.equal(f.location().pathname + f.location().search, '/terminal?source=iterm2');
  await f.dom.click('.device-card:first-child .device-shortcuts button:first-child');
  assert.equal(f.location().pathname + f.location().search, '/terminal');
});

test('an empty device list offers to add a client and verifies the password before saving it', async t => {
  const f = await fixture(t);
  assert.match(f.$('.home-empty').textContent, /还没有添加客户端/);
  assert.equal(f.sockets.length, 0, 'nothing to check, so no socket');
  await f.dom.click('.home-empty > button');
  assert.ok(f.$('[role="dialog"]'));
  await f.type('#device-id-input', '123 456 789');
  await f.type('#device-password-input', 'wrong-password');
  await f.submit(); await f.answer({ status: 'denied', reason: '设备密码不正确' });
  assert.equal(f.$('.home-dialog .error').textContent, '设备密码不正确');
  assert.deepEqual(f.vault.store.getState().devices, [], 'a refused password is never saved');
  assert.equal(f.sockets.at(-1).readyState, 3, 'the verification socket is closed');
  await f.type('#device-password-input', 'correct-password');
  await f.submit(); await f.answer({ status: 'ok', name: 'MacBook' });
  assert.equal(f.$('[role="dialog"]'), null);
  assert.deepEqual(f.vault.store.getState().devices.map(d => [d.id, d.name, d.password]), [['123456789', 'MacBook', 'correct-password']]);
  assert.match(f.$('.device-card').textContent, /MacBook/);
  assert.match(f.$('.device-card code').textContent, /123 456 789/);
  assert.match(f.$('.toast').textContent, /已添加客户端/);
});

test('an offline device is saved with a note and malformed IDs never reach the Server', async t => {
  const f = await fixture(t);
  await f.dom.click('.home-empty > button');
  await f.type('#device-id-input', '12345');
  await f.type('#device-password-input', 'some-password');
  await f.submit();
  assert.match(f.$('.home-dialog .error').textContent, /9 位数字/);
  assert.equal(f.sockets.length, 0);
  await f.type('#device-id-input', '987654321');
  await f.type('#device-name-input', '家里的 Windows');
  await f.submit(); await f.answer({ status: 'offline' });
  assert.equal(f.vault.find('987654321').name, '家里的 Windows');
  assert.match(f.$('.toast').textContent, /离线/);
});

test('cards can be deleted one at a time or all at once after confirmation', async t => {
  const f = await fixture(t, [
    { id: '111111111', password: 'mac-password', name: 'Mac' },
    { id: '222222222', password: 'win-password', name: 'Windows' },
  ]);
  assert.equal(f.dom.document.querySelectorAll('.device-card').length, 2);
  // The list is checked on one socket with every saved password.
  const home = f.sockets[0]; await f.dom.act(async () => home.onopen());
  assert.deepEqual(home.messages[0].devices.map(d => d.deviceId), ['111111111', '222222222']);
  await f.dom.act(async () => {
    home.receive({ type: 'auth-result', deviceId: '111111111', status: 'ok', name: 'Mac' });
    home.receive({ type: 'auth-result', deviceId: '222222222', status: 'denied', reason: '设备密码不正确' });
  });
  const [mac, win] = f.dom.document.querySelectorAll('.device-card');
  assert.match(mac.querySelector('.device-status').textContent, /在线/);
  assert.match(win.querySelector('.device-status').textContent, /密码错误/);
  assert.match(win.querySelector('.device-enter').textContent, /更新密码/);

  await f.dom.click('[aria-label="删除「Mac」"]');
  assert.match(f.$('[role="alertdialog"]').textContent, /删除「Mac」/);
  await f.dom.click('[role="alertdialog"] .btn-ghost');
  assert.equal(f.vault.store.getState().devices.length, 2, 'cancel keeps the device');
  await f.dom.click('[aria-label="删除「Mac」"]');
  await f.dom.click('[role="alertdialog"] .danger-button');
  assert.deepEqual(f.vault.store.getState().devices.map(d => d.id), ['222222222']);
  assert.deepEqual(home.messages.at(-1).devices.map(d => d.deviceId), ['222222222'], 'the Server drops access to the deleted device');

  await f.dom.click('.home-head-actions .danger-ghost');
  assert.match(f.$('[role="alertdialog"]').textContent, /全部 1 台/);
  await f.dom.click('[role="alertdialog"] .danger-button');
  assert.deepEqual(f.vault.store.getState().devices, []);
  assert.ok(f.$('.home-empty'));
});

test('a browser the owner blocked sees why, can check again and never saves a blocked device', async t => {
  const f = await fixture(t, [{ id: '111111111', password: 'mac-password', name: 'Mac' }]);
  const home = f.sockets[0]; await f.dom.act(async () => home.onopen());
  assert.equal(home.messages[0].probe, true, 'the device list is not a remote session');
  assert.match(home.messages[0].browser.id, /^[0-9a-f]{32}$/);
  await f.dom.act(async () => home.receive({ type: 'auth-result', deviceId: '111111111', status: 'blocked', reason: '设备所有者已禁止此浏览器访问该设备' }));
  assert.match(f.$('.device-card .device-status').textContent, /已被禁止/);
  assert.match(f.$('.device-card-reason').textContent, /禁止此浏览器/);
  assert.equal(f.$('.device-enter').textContent, '重新检查');
  const sent = home.messages.length;
  await f.dom.click('.device-enter');
  assert.equal(home.messages.length, sent + 1, 'checks again on the open socket');
  assert.equal(f.vault.store.getState().active, null, 'does not enter the workspace');

  await f.dom.click('.home-head-actions .primary');
  assert.match(f.$('.home-privacy').textContent, /设备所有者可以/);
  await f.type('#device-id-input', '222 222 222');
  await f.type('#device-password-input', 'win-password');
  await f.submit(); await f.answer({ status: 'blocked', reason: '设备所有者已断开此浏览器的连接，约 5 分钟后可重新连接' });
  assert.match(f.$('.home-dialog .error').textContent, /约 5 分钟/);
  assert.equal(f.vault.find('222222222'), undefined);
});
