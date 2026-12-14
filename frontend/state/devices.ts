import { createStore } from 'zustand/vanilla';
import { MAX_AUTH_DEVICES, normalizeDeviceId, type DeviceCredential } from '../../shared/device-auth.ts';

/** A Client this browser has connected to. Kept in localStorage on this browser only. */
export interface SavedDevice {
  id: string;
  password: string;
  /** Last name the device reported, or what the user typed when adding it. */
  name: string;
  /** Last confirmed terminal capability, so the card can also show it while offline. */
  supportsITerm2?: boolean;
  addedAt: number;
  lastUsedAt: number | null;
}
export interface VaultState {
  devices: SavedDevice[];
  /** The device selected in this tab, validated against the saved device list. */
  active: string | null;
  storageError: string;
}
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const VAULT_KEY = 'linkdeck-devices';
const ACTIVE_DEVICE_KEY = 'linkdeck-active-device';

function parse(raw: string | null): SavedDevice[] {
  if (!raw) return [];
  const data = JSON.parse(raw) as { version?: unknown; devices?: unknown };
  if (data?.version !== 1 || !Array.isArray(data.devices)) return [];
  const seen = new Set<string>(), devices: SavedDevice[] = [];
  for (const entry of data.devices) {
    try {
      const item = entry as Record<string, unknown>;
      const id = normalizeDeviceId(item.id);
      if (seen.has(id) || typeof item.password !== 'string' || !item.password || item.password.length > 128) continue;
      seen.add(id);
      devices.push({ id, password: item.password, name: typeof item.name === 'string' ? item.name.slice(0, 120) : '',
        ...(typeof item.supportsITerm2 === 'boolean' && { supportsITerm2: item.supportsITerm2 }),
        addedAt: Number.isSafeInteger(item.addedAt) ? item.addedAt as number : 0,
        lastUsedAt: Number.isSafeInteger(item.lastUsedAt) ? item.lastUsedAt as number : null });
    } catch { /* Skip one damaged entry rather than losing the whole list. */ }
  }
  return devices.slice(0, MAX_AUTH_DEVICES);
}

function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try { return globalThis[kind] ?? null; }
  catch { return null; } // Storage can be denied entirely (private mode, policy).
}

export function createVault(storage: Storage | null = browserStorage('localStorage'), now = Date.now, tab: Storage | null = browserStorage('sessionStorage')) {
  const read = () => {
    try { return { devices: parse(storage?.getItem(VAULT_KEY) ?? null), storageError: storage ? '' : '浏览器禁止本地存储，添加的设备在刷新后不会保留' }; }
    catch { return { devices: [], storageError: '已保存的设备列表已损坏，请重新添加设备' }; }
  };
  // Restore synchronously before RequireDevice runs. Only the ID belongs to this tab.
  const initial = read();
  let active: string | null = null;
  try {
    const id = tab?.getItem(ACTIVE_DEVICE_KEY);
    if (id && initial.devices.some(device => device.id === id)) active = id;
    else if (id) tab?.removeItem(ACTIVE_DEVICE_KEY);
  } catch { initial.storageError ||= '浏览器无法恢复当前标签页的设备，请重新选择'; }
  const store = createStore<VaultState>(() => ({ ...initial, active }));
  store.subscribe((next, previous) => {
    if (next.active === previous.active) return;
    try {
      if (next.active) tab?.setItem(ACTIVE_DEVICE_KEY, next.active);
      else tab?.removeItem(ACTIVE_DEVICE_KEY);
    } catch { store.setState({ storageError: '浏览器无法保存当前设备，刷新后需要重新选择' }); }
  });
  const save = (devices: SavedDevice[]) => {
    let storageError = '';
    try {
      if (!storage) throw new Error('unavailable');
      if (devices.length) storage.setItem(VAULT_KEY, JSON.stringify({ version: 1, devices }));
      else storage.removeItem(VAULT_KEY);
    } catch { storageError = '浏览器无法保存设备列表，刷新后需要重新添加'; }
    const { active } = store.getState();
    store.setState({ devices, storageError, active: active && devices.some(d => d.id === active) ? active : null });
  };
  const find = (id: string) => store.getState().devices.find(device => device.id === id);
  return {
    store,
    find,
    /** Adds a device or replaces the password of a saved one. */
    save(input: { id: string; password: string; name?: string; supportsITerm2?: boolean }) {
      const id = normalizeDeviceId(input.id), { devices } = store.getState(), existing = find(id);
      if (!existing && devices.length >= MAX_AUTH_DEVICES) throw new Error(`最多保存 ${MAX_AUTH_DEVICES} 台设备，请先删除不用的设备`);
      const device: SavedDevice = existing
        ? { ...existing, password: input.password, name: input.name?.trim() || existing.name }
        : { id, password: input.password, name: input.name?.trim().slice(0, 120) || '', addedAt: now(), lastUsedAt: null };
      if (input.supportsITerm2 !== undefined) device.supportsITerm2 = input.supportsITerm2;
      save(existing ? devices.map(d => d.id === id ? device : d) : [...devices, device]);
      return device;
    },
    updateInfo(id: string, info: { name?: string; supportsITerm2?: boolean }) {
      const device = find(id);
      if (!device) return;
      const name = info.name?.slice(0, 120) || device.name;
      const supportsITerm2 = info.supportsITerm2 ?? device.supportsITerm2;
      if (name === device.name && supportsITerm2 === device.supportsITerm2) return;
      save(store.getState().devices.map(d => d.id === id ? { ...d, name, supportsITerm2 } : d));
    },
    remove(id: string) { save(store.getState().devices.filter(device => device.id !== id)); },
    clear() { save([]); },
    activate(id: string | null) {
      if (id === null) { store.setState({ active: null }); return; }
      const device = find(id);
      if (!device) throw new Error('该设备已从此浏览器删除');
      save(store.getState().devices.map(d => d.id === id ? { ...d, lastUsedAt: now() } : d));
      store.setState({ active: id });
    },
    /** Another tab changed the list. */
    reload() {
      const next = read();
      store.setState(state => ({ ...next, active: next.devices.some(d => d.id === state.active) ? state.active : null }));
    },
    credentials(scope: 'active' | 'all'): DeviceCredential[] {
      const { devices, active } = store.getState();
      return devices.filter(device => scope === 'all' || device.id === active).map(({ id, password }) => ({ deviceId: id, password }));
    },
  };
}
export type Vault = ReturnType<typeof createVault>;

export const vault = createVault();
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', event => { if (event.key === VAULT_KEY || event.key === null) vault.reload(); });
}
