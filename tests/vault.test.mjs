import test from 'node:test';
import assert from 'node:assert/strict';
import { VAULT_KEY, createVault } from '../frontend/state/devices.ts';

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

test('reload restores only the device selected in this tab', () => {
  const storage = memory(), tab = memory(); let now = 100;
  const vault = createVault(storage, () => now, tab);
  vault.save({ id: '111 111 111', password: 'mac-password', name: ' Mac ' });
  vault.save({ id: '222222222', password: 'win-password' });
  assert.deepEqual(vault.store.getState().devices.map(d => [d.id, d.name]), [['111111111', 'Mac'], ['222222222', '']]);
  assert.deepEqual(JSON.parse(storage.data.get(VAULT_KEY)).devices.length, 2);
  now = 200; vault.activate('222222222');
  assert.equal(vault.store.getState().active, '222222222');
  assert.equal(vault.find('222222222').lastUsedAt, 200);
  assert.deepEqual(vault.credentials('active'), [{ deviceId: '222222222', password: 'win-password' }]);
  assert.equal(vault.credentials('all').length, 2);
  assert.doesNotMatch(storage.data.get(VAULT_KEY), /active/);
  assert.deepEqual([...tab.data.values()], ['222222222']);
  const reloaded = createVault(storage, Date.now, tab);
  assert.equal(reloaded.store.getState().devices.length, 2);
  assert.equal(reloaded.store.getState().active, '222222222');
  assert.deepEqual(reloaded.credentials('active'), vault.credentials('active'));
  const other = createVault(storage, Date.now, memory());
  assert.equal(other.store.getState().active, null);
  other.activate('111111111');
  assert.equal(createVault(storage, Date.now, tab).store.getState().active, '222222222');
  reloaded.activate(null);
  assert.equal(createVault(storage, Date.now, tab).store.getState().active, null);
  reloaded.activate('222222222');
  other.remove('222222222');
  assert.equal(createVault(storage, Date.now, tab).store.getState().active, null);
  assert.equal(tab.data.size, 0);
});

test('updating, renaming and deleting one or all devices', () => {
  const storage = memory(), vault = createVault(storage);
  vault.save({ id: '111111111', password: 'old-password', name: 'Mac' });
  vault.save({ id: '111111111', password: 'new-password' });
  assert.equal(vault.store.getState().devices.length, 1);
  assert.equal(vault.find('111111111').password, 'new-password');
  assert.equal(vault.find('111111111').name, 'Mac', 'an update without a name keeps the old one');
  vault.updateInfo('111111111', { name: 'MacBook Pro' });
  assert.equal(vault.find('111111111').name, 'MacBook Pro');
  vault.save({ id: '222222222', password: 'win-password' });
  vault.activate('111111111');
  vault.remove('111111111');
  assert.equal(vault.store.getState().active, null, 'deleting the chosen device leaves the workspace');
  assert.deepEqual(vault.store.getState().devices.map(d => d.id), ['222222222']);
  assert.throws(() => vault.activate('111111111'), /删除/);
  vault.clear();
  assert.deepEqual(vault.store.getState().devices, []);
  assert.equal(storage.data.has(VAULT_KEY), false);
  for (let i = 0; i < 16; i++) vault.save({ id: String(300000000 + i), password: 'some-password' });
  assert.throws(() => vault.save({ id: '399999999', password: 'some-password' }), /最多保存 16/);
});

test('damaged or unavailable storage never loses the page', () => {
  const damaged = memory({ [VAULT_KEY]: JSON.stringify({ version: 1, devices: [
    { id: '111111111', password: 'ok-password', name: 'Mac', addedAt: 1, lastUsedAt: null },
    { id: 'bad', password: 'x' }, { id: '111111111', password: 'duplicate' }, { id: '222222222' },
  ] }) });
  assert.deepEqual(createVault(damaged).store.getState().devices.map(d => d.id), ['111111111']);
  assert.match(createVault(memory({ [VAULT_KEY]: '{' })).store.getState().storageError, /损坏/);
  const none = createVault(null);
  assert.match(none.store.getState().storageError, /禁止本地存储/);
  none.save({ id: '111111111', password: 'mac-password' });
  assert.equal(none.store.getState().devices.length, 1, 'the device still works for this page');
  const full = memory(); full.setItem = () => { throw new Error('QuotaExceededError'); };
  const vault = createVault(full);
  vault.save({ id: '111111111', password: 'mac-password' });
  assert.match(vault.store.getState().storageError, /无法保存/);
  // Another tab deleting the chosen device clears it here too.
  const shared = memory(), tab = createVault(shared), other = createVault(shared);
  tab.save({ id: '111111111', password: 'mac-password' }); tab.activate('111111111');
  other.reload(); other.clear(); tab.reload();
  assert.equal(tab.store.getState().active, null);
});
