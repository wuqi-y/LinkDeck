import { codexAccess, type CodexAccess } from '../shared/codex.ts';
import { object } from '../shared/agents.ts';
import { requireId, requireString, relayUrl } from '../shared/protocol.ts';
import type { ConnectInput } from '../shared/desktop.ts';
import { validateBlockEntries, type BlockEntry } from '../shared/web-access.ts';
export interface SavedConfig extends Partial<CodexAccess> {
  deviceId?: string; deviceMachine?: string | null; encryptedDeviceSecret?: string; encryptedDevicePassword?: string;
  encryptedToken?: string; serverUrl?: string; name?: string; projectIds?: string[] | null; pluginIds?: string[] | null; codexProjectIds?: string[] | null;
  /** Browsers the owner blocked or locked out after a kick. */
  webBlocklist?: BlockEntry[] }
export function selectionIds(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error(name + '列表格式无效');
  return [...new Set(value.map(id => requireId(id, name + ' ID')))];
}
export function savedConfig(value: unknown): SavedConfig {
  const data = object(value);
  const result: SavedConfig = { ...codexAccess(data) };
  if (data.deviceId !== undefined) result.deviceId = requireId(data.deviceId, '设备 ID');
  for (const key of ['encryptedToken', 'encryptedDeviceSecret', 'encryptedDevicePassword'] as const) if (data[key] !== undefined) {
    if (typeof data[key] !== 'string') throw new Error('已保存密钥格式无效');
    result[key] = data[key];
  }
  if (data.deviceMachine !== undefined) {
    if (data.deviceMachine !== null && (typeof data.deviceMachine !== 'string' || !/^[0-9a-f]{64}$/.test(data.deviceMachine))) throw new Error('已保存的机器标识格式无效');
    result.deviceMachine = data.deviceMachine;
  }
  if (data.webBlocklist !== undefined) result.webBlocklist = validateBlockEntries(data.webBlocklist);
  if (data.serverUrl !== undefined) { result.serverUrl = requireString(data.serverUrl, 'Server 地址', 2048); relayUrl(result.serverUrl); }
  if (data.name !== undefined) result.name = requireString(data.name, '设备名', 120);
  for (const key of ['projectIds', 'pluginIds'] as const) if (data[key] !== undefined) result[key] = data[key] === null ? null : selectionIds(data[key], key);
  if (data.codexProjectSelectionVersion !== undefined && data.codexProjectSelectionVersion !== 1) throw new Error('Codex 项目选择配置版本不受支持');
  const codexIds = data.codexProjectIds == null ? null : selectionIds(data.codexProjectIds, 'Codex 项目');
  // Migrate the previous default-off UI once. Future saved empty lists remain an
  // explicit opt-out; null only preselects the App projects before the user saves.
  result.codexProjectIds = data.codexProjectSelectionVersion === 1 || codexIds?.length ? codexIds : null;
  return result;
}
export function connectInput(value: unknown, savedToken: string): ConnectInput {
  const data = object(value);
  const serverUrl = requireString(data.serverUrl, 'Server 地址', 2048); relayUrl(serverUrl);
  return { ...codexAccess(data), serverUrl, name: requireString(data.name, '设备名', 120), token: requireString(data.token || savedToken, 'Client 密钥', 512, 32),
    projectIds: selectionIds(data.projectIds ?? [], '共享项目'), pluginIds: selectionIds(data.pluginIds ?? [], '共享插件'), codexProjectIds: selectionIds(data.codexProjectIds ?? [], 'Codex 项目') };
}
export function trustedPage(frameUrl: string, pageUrl: string) {
  // HashRouter changes only the fragment. Query strings, other files and all
  // other origins stay outside the preload's privileged IPC boundary.
  try { const url = new URL(frameUrl); url.hash = ''; return url.href === pageUrl; }
  catch { return false; }
}
export function desktopDevelopmentUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/desktop.html' ||
    url.username || url.password || url.search || url.hash) throw new Error('桌面开发页面必须来自本机开发服务');
  return url.href;
}
