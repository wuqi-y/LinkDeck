import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { codexAccess } from '../shared/codex.ts';
import { connectInput, savedConfig, trustedPage, desktopDevelopmentUrl, type SavedConfig } from './config.ts';
import { errorMessage, errorCode } from '../shared/errors.ts';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const __dirname = import.meta.dirname;
const root = path.resolve(__dirname, '..');
const iconPath = path.join(root, 'web/logo.png');
const dataPath = path.join(root, '.client-data');
// Electron requires custom storage paths to exist before setPath / app readiness.
mkdirSync(dataPath, { recursive: true, mode: 0o700 });
app.setPath('userData', dataPath);
app.setPath('sessionData', dataPath);
if (!app.requestSingleInstanceLock()) app.quit();
else bootstrap().catch(error => { console.error(errorMessage(error)); dialog.showErrorBox('Client 启动失败', errorMessage(error)); app.quit(); });

async function bootstrap() {
  await app.whenReady();
  app.dock?.setIcon(iconPath);
  const devUrl = process.env.REMOTE_SSH_DEV_UI === '1' ? desktopDevelopmentUrl(process.env.REMOTE_SSH_DEV_URL || '') : undefined;
  const preload = path.join(root, devUrl ? 'dist/dev/preload.cjs' : 'dist/desktop/preload.cjs');
  const pageUrl = devUrl || pathToFileURL(path.join(root, 'dist/desktop/desktop.html')).href;
  for (const artifact of devUrl ? [preload] : [preload, path.join(root, 'dist/desktop/desktop.html')]) {
    try { await readFile(artifact); }
    catch (error) {
      if (errorCode(error) === 'ENOENT') throw new Error(devUrl ? '开发 preload 未就绪，请重新运行 npm run dev:client' : '桌面前端尚未构建，请先执行 npm run build:client', { cause: error });
      throw error;
    }
  }
  const { Connection } = await import('./connection.ts');
  const file = path.join(app.getPath('userData'), 'config.json');
  let saved: SavedConfig = {};
  try { saved = savedConfig(JSON.parse(await readFile(file, 'utf8'))); }
  catch (error) { if (errorCode(error) !== 'ENOENT') throw new Error(`读取 client 配置失败：${errorMessage(error)}`, { cause: error }); }
  const deviceId = saved.deviceId || randomUUID();
  let token = saved.encryptedToken ? safeStorage.decryptString(Buffer.from(saved.encryptedToken, 'base64')) : process.env.CLIENT_TOKEN || '';
  delete process.env.CLIENT_TOKEN;
  delete process.env.WEB_TOKEN;
  let config = {
    serverUrl: saved.serverUrl || process.env.CLIENT_SERVER_URL || 'http://127.0.0.1:8787',
    name: saved.name || os.hostname(),
  };
  const { configDir, projects } = await import('./agy/store.ts');
  const { sessionsEnabled, setSessionsEnabled } = await import('./agy/sidecar-config.ts');
  const { codexProjects } = await import('./codex/store.ts');
  const { createSharedModeController } = await import('./codex/restart.ts');
  const { installedPlugins } = await import('./agy/plugins.ts');
  // null means first-run defaults. An explicitly saved empty list shares nothing.
  function selection(key: 'pluginIds' | 'projectIds', env?: string) {
    if (Array.isArray(saved[key])) return saved[key];
    const ids = env?.split(',').map(id => id.trim()).filter(Boolean);
    return ids?.length ? ids : null;
  }
  let codexControl = codexAccess(saved as Record<string, unknown>);
  let codexProjectIds = saved.codexProjectIds ?? null;
  let pluginIds = selection('pluginIds', process.env.AGY_PLUGIN_IDS);
  let projectIds = selection('projectIds', process.env.AGY_PROJECT_IDS);
  const connection = new Connection({ root, deviceId });
  let window: BrowserWindow | null = null;

  async function persist(next = { config, token, projectIds, pluginIds, codexProjectIds, codexControl }) {
    if (next.token && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存 Client 密钥');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const value = { deviceId, ...next.config, ...next.codexControl, projectIds: next.projectIds, pluginIds: next.pluginIds, codexProjectIds: next.codexProjectIds, codexProjectSelectionVersion: 1, encryptedToken: next.token ? safeStorage.encryptString(next.token).toString('base64') : '' };
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  }

  const state = () => ({ ...connection.state, config: { ...config, ...codexControl, tokenConfigured: Boolean(token), projectIds, pluginIds, codexProjectIds }, deviceId });
  function openWindow() {
    if (window) { window.show(); return; }
    window = new BrowserWindow({
      width: 1040, height: 720, minWidth: 740, minHeight: 560,
      title: 'LinkDeck · Mac 桥接端', backgroundColor: '#0b0e13',
      icon: iconPath,
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : {}),
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.on('closed', () => { window = null; });
    window.loadURL(pageUrl).catch(error => dialog.showErrorBox('界面加载失败', errorMessage(error)));
  }
  function handle<T = undefined>(channel: string, action: (value: T) => unknown) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, value: T) => {
      if (!window || event.sender !== window.webContents || !event.senderFrame || !trustedPage(event.senderFrame.url, pageUrl)) throw new Error('不允许的调用来源');
      try { return { ok: true, value: await action(value) }; }
      catch (error) { return { ok: false, error: errorMessage(error) }; }
    });
  }
  handle('client:state', state);
  handle('client:sessions-enabled', () => sessionsEnabled(configDir));
  let changingSessions = false;
  handle<unknown>('client:set-sessions-enabled', async enabled => {
    if (changingSessions) throw new Error('会话开关正在保存');
    changingSessions = true;
    try { return await setSessionsEnabled(configDir, enabled); }
    finally { changingSessions = false; }
  });
  handle('client:codex-projects', async () => (await codexProjects()).map(({ id, name, root }) => ({ id, name, root })));
  let savingConnection = false;
  const codexSharedMode = createSharedModeController();
  handle('client:codex-shared-mode', () => codexSharedMode.read());
  handle('client:connect-codex-backend', async () => {
    if (savingConnection) throw new Error('连接配置正在保存，请稍后重启 ChatGPT');
    return codexSharedMode.connect();
  });
  handle<unknown>('client:set-codex-remote-enabled', async enabled => {
    if (typeof enabled !== 'boolean') throw new Error('Codex 远程访问开关格式无效');
    if (savingConnection || codexSharedMode.busy) throw new Error('连接设置正在更新，请稍后重试');
    savingConnection = true;
    try {
      const nextCodexControl = { ...codexControl, codexRemoteEnabled: enabled };
      await persist({ config, token, projectIds, pluginIds, codexProjectIds, codexControl: nextCodexControl });
      codexControl = nextCodexControl;
      await connection.configureCodex(enabled);
      return state();
    } finally { savingConnection = false; }
  });
  handle('client:projects', async () => (await projects()).map(({ name, id }) => ({ name, id })));
  handle('client:plugins', async () => (await installedPlugins()).map(({ id, name }) => ({ id, name })));
  handle<unknown>('client:connect', async input => {
    if (savingConnection) throw new Error('连接配置正在保存');
    if (codexSharedMode.busy) throw new Error('ChatGPT 正在重启，请等待共享连接验证完成后保存');
    savingConnection = true;
    try {
      const value = connectInput(input, token);
      const next = { serverUrl: value.serverUrl, name: value.name };
      const nextToken = value.token;
      const requested = value.projectIds;
      if (requested.length) {
        const available = new Set((await projects()).map(p => p.id));
        if (requested.some(id => !available.has(id))) throw new Error('选中的 Antigravity 项目已不可用');
      }
      const requestedPlugins = value.pluginIds ?? [];
      if (requestedPlugins.length) {
        const available = await installedPlugins(undefined, requestedPlugins);
        if (requestedPlugins.some(id => !available.some(p => p.id === id))) throw new Error('选中的 Antigravity 插件已不可用');
      }
      const requestedCodex = value.codexProjectIds ?? [];
      if (requestedCodex.some(id => !codexProjectIds?.includes(id))) {
        const available = new Set((await codexProjects()).map(p => p.id));
        if (requestedCodex.some(id => !available.has(id))) throw new Error('选中的 Codex 项目已不可用');
      }
      const nextCodexControl = codexAccess({ ...value });
      await persist({ config: next, token: nextToken, projectIds: requested, pluginIds: requestedPlugins, codexProjectIds: requestedCodex, codexControl: nextCodexControl });
      codexControl = nextCodexControl;
      codexProjectIds = requestedCodex; pluginIds = requestedPlugins; projectIds = requested;
      config = next; token = nextToken;
      connection.start({ ...config, ...codexControl, token, projectIds, pluginIds, codexProjectIds });
      return state();
    } finally { savingConnection = false; }
  });
  handle('client:disconnect', () => { connection.stop(); return state(); });
  handle('client:retry', () => { connection.retryBridge(); return state(); });
  connection.on('state', () => { if (window && !window.isDestroyed()) window.webContents.send('client:state', state()); });
  await persist();
  openWindow();
  app.on('second-instance', openWindow);
  app.on('activate', openWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => connection.stop());
}
