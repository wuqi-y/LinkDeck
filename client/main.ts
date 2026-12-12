import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, safeStorage, shell, Tray } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { connectionIssue, type WindowsWindowAction } from '../shared/desktop.ts';
import { CODEX_PROJECTLESS, codexAccess } from '../shared/codex.ts';
import { connectInput, savedConfig, trustedPage, desktopDevelopmentUrl, type SavedConfig } from './config.ts';
import { errorMessage, errorCode } from '../shared/errors.ts';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createIdentity, identityProblem, machineDigest, machineInfo, type DeviceIdentity } from './identity.ts';
import { createVerifier, randomPassword } from '../shared/device-crypto.ts';
import { formatDeviceId, validatePassword } from '../shared/device-auth.ts';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { MAX_BLOCK_ENTRIES, MAX_KICK_MINUTES, blockRules, describeBrowser, validateBrowserId, type BlockEntry } from '../shared/web-access.ts';
import { pathToFileURL } from 'node:url';
import { PowerShellHost } from './terminal/powershell.ts';
import { MacTerminalHost } from './terminal/mac.ts';
import { configureUploads } from './files/upload.ts';
import { decryptCredential } from './credentials.ts';
import { ClientUpdater } from './update/controller.ts';
import { createUpdateBackend } from './update/backend.ts';
import { UpdateSettings } from './update/storage.ts';
import { fetchIndex } from './update/network.ts';
import { markMacReady, readInstallFailure } from './update/mac.ts';
import { configuredUpdateUrl, PROJECT_URL } from '../shared/updates.ts';
import { discoverChrome, openChromeSetup } from './browser/discovery.ts';

// Development loads the same .env as the publisher. Do not pass publishing
// credentials to renderers, terminal sessions or plugin subprocesses.
for (const key of ['R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'LINKDECK_UPDATE_PRIVATE_KEY']) delete process.env[key];

const __dirname = import.meta.dirname;
// Source runs from client/main.ts; the packaged bundle runs from dist/client/main.mjs inside app.asar.
const root = path.resolve(__dirname, app.isPackaged ? '../..' : '..');
const iconPath = path.join(root, 'web/logo.png');
// A checkout keeps its profile beside the source; an installed app uses the per-user app data folder.
const dataPath = app.isPackaged ? path.join(app.getPath('appData'), 'LinkDeck') : path.join(root, '.client-data');
// Electron requires custom storage paths to exist before setPath / app readiness.
mkdirSync(dataPath, { recursive: true, mode: 0o700 });
app.setPath('userData', dataPath);
app.setPath('sessionData', dataPath);
configureUploads(path.join(dataPath, 'uploads'));
if (!app.requestSingleInstanceLock()) app.quit();
else bootstrap().catch(error => { console.error(errorMessage(error)); dialog.showErrorBox('Client 启动失败', errorMessage(error)); app.quit(); });

async function bootstrap() {
  await app.whenReady();
  // Only installed windows should group with the NSIS shortcut. Development runs under electron.exe.
  if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.linkdeck.client' : 'com.linkdeck.client.dev');
  app.dock?.setIcon(iconPath);
  const devUrl = process.env.REMOTE_SSH_DEV_UI === '1' ? desktopDevelopmentUrl(process.env.REMOTE_SSH_DEV_URL || '') : undefined;
  const preload = path.join(root, devUrl ? 'dist/dev/preload.cjs' : 'dist/desktop/preload.cjs');
  const pageUrl = devUrl || pathToFileURL(path.join(root, 'dist/desktop/desktop.html')).href;
  for (const artifact of devUrl ? [preload] : [preload, path.join(root, 'dist/desktop/desktop.html')]) {
    try { await readFile(artifact); }
    catch (error) {
      if (errorCode(error) === 'ENOENT') throw new Error(devUrl ? '开发 preload 未就绪，请重新运行 pnpm run dev:client' : '桌面前端尚未构建，请先执行 pnpm run build:client', { cause: error });
      throw error;
    }
  }
  const { Connection } = await import('./connection.ts');
  const file = path.join(app.getPath('userData'), 'config.json');
  let saved: SavedConfig = {};
  try { saved = savedConfig(JSON.parse(await readFile(file, 'utf8'))); }
  catch (error) { if (errorCode(error) !== 'ENOENT') throw new Error(`读取 client 配置失败：${errorMessage(error)}`, { cause: error }); }
  // The device ID and password are what a Web page needs to reach this machine.
  // Both are created here once, kept encrypted by the OS, and replaced when the
  // saved copy cannot belong to this machine.
  const machine = await machineInfo();
  const decrypt = (value?: string) => decryptCredential(value, bytes => safeStorage.decryptString(bytes), saved, machine);
  let identity: DeviceIdentity = { deviceId: saved.deviceId || '', secret: decrypt(saved.encryptedDeviceSecret), password: decrypt(saved.encryptedDevicePassword), machine: saved.deviceMachine ?? null };
  let identityNotice = '';
  const problem = identityProblem(identity, machine);
  if (problem) {
    if (saved.deviceId) identityNotice = `${problem}，已重新生成设备 ID 和访问密码`;
    identity = createIdentity(machine, { avoid: saved.deviceId ? [saved.deviceId] : [] });
  } else if (!identity.machine) identity = { ...identity, machine: machineDigest(machine) };
  let verifier = await createVerifier(identity.password);
  let token = saved.encryptedToken ? decrypt(saved.encryptedToken) : process.env.CLIENT_TOKEN || '';
  delete process.env.CLIENT_TOKEN;
  delete process.env.WEB_TOKEN;
  let config = {
    serverUrl: saved.serverUrl || process.env.CLIENT_SERVER_URL || 'http://127.0.0.1:8787',
    name: saved.name || os.hostname(),
  };
  const { configDir, agySharingChoices } = await import('./agy/store.ts');
  const { sessionsEnabled, setSessionsEnabled } = await import('./agy/sidecar-config.ts');
  const { codexProjects } = await import('./codex/store.ts');
  const codexOutputRoot = path.join(app.getPath('documents'), 'Codex');
  const codexChoices = async () => [...(await codexProjects()).map(({ id, name, root }) => ({ id, name, root })), { ...CODEX_PROJECTLESS, root: codexOutputRoot }];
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
  // Browsers the owner blocked, and lockouts after a kick. Kept in the config, sent with every hello.
  let blocklist: BlockEntry[] = (saved.webBlocklist ?? []).filter(entry => entry.until === null || entry.until > Date.now());
  const activeBlocks = () => blocklist.filter(entry => entry.until === null || entry.until > Date.now());
  const mac = process.platform === 'darwin';
  const terminals = process.platform === 'win32' ? new PowerShellHost() : mac ? new MacTerminalHost() : null;
  const bridge = app.isPackaged && process.platform === 'darwin' ? {
    command: path.join(process.resourcesPath, 'bridge/python/bin/python3.12'),
    // Isolated mode ignores PYTHONPATH/user packages; -B keeps signed resources read-only.
    args: ['-I', '-B', '-u', path.join(process.resourcesPath, 'bridge/iterm_bridge.py')], cwd: dataPath,
  } : undefined;
  const connection = new Connection({ root, identity: () => ({ deviceId: identity.deviceId, secret: identity.secret, verifier }), blocklist: () => blockRules(blocklist), terminals, bridge, enableITerm2: mac });
  let window: BrowserWindow | null = null;
  let tray: Tray | null = null;
  // Closing the window only hides it; real exits go through app.quit() (tray menu, ⌘Q, OS shutdown).
  let quitting = false, backgroundHintShown = false;
  const platformName = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux';

  const current = () => ({ config, token, projectIds, pluginIds, codexProjectIds, codexControl, identity, blocklist });
  async function persist(changes: Partial<ReturnType<typeof current>> = {}) {
    const next = { ...current(), ...changes };
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存设备密码和 Client 密钥');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const encrypt = (text: string) => text ? safeStorage.encryptString(text).toString('base64') : '';
    const value = { deviceId: next.identity.deviceId, deviceMachine: next.identity.machine, encryptedDeviceSecret: encrypt(next.identity.secret), encryptedDevicePassword: encrypt(next.identity.password),
      ...next.config, ...next.codexControl, projectIds: next.projectIds, pluginIds: next.pluginIds, codexProjectIds: next.codexProjectIds, codexProjectSelectionVersion: 1, encryptedToken: encrypt(next.token),
      webBlocklist: next.blocklist.filter(entry => entry.until === null || entry.until > Date.now()) };
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  }

  const state = () => ({ ...connection.state, config: { ...config, ...codexControl, tokenConfigured: Boolean(token), projectIds, pluginIds, codexProjectIds }, deviceId: identity.deviceId, identityNotice, blocklist: activeBlocks() });
  // Refresh the page when the next lockout ends; the Server expires it on its own clock.
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function scheduleExpiry() {
    clearTimeout(expiry);
    const next = Math.min(...activeBlocks().map(entry => entry.until ?? Infinity));
    if (Number.isFinite(next)) expiry = setTimeout(() => { connection.emit('state', connection.state); scheduleExpiry(); }, Math.min(next - Date.now() + 500, 2 ** 31 - 1));
  }
  /** Saves first, then tells the Server; a failed save changes nothing. */
  let blockSaving: Promise<unknown> = Promise.resolve();
  function changeBlocklist(change: (entries: BlockEntry[]) => BlockEntry[]) {
    const run = blockSaving.then(async () => {
      const next = change(activeBlocks());
      if (next.length > MAX_BLOCK_ENTRIES) throw new Error(`黑名单最多 ${MAX_BLOCK_ENTRIES} 条，请先解除不再需要的条目`);
      await persist({ blocklist: next });
      blocklist = next;
      connection.sendBlocklist();
      scheduleExpiry();
      connection.emit('state', connection.state);
      return state();
    });
    blockSaving = run.catch(() => {});
    return run;
  }
  function connectedWeb(browserId: unknown) {
    const id = validateBrowserId(browserId);
    const web = connection.state.webs.find(item => item.browserId === id);
    if (!web) throw new Error('这个浏览器已断开，列表已更新');
    return web;
  }
  const entryFor = (web: ReturnType<typeof connectedWeb>, fingerprint: string | null, until: number | null): BlockEntry => {
    const { browser, os, kind } = describeBrowser(web.info);
    return { id: randomUUID(), browserId: web.browserId, fingerprint, label: `${browser} · ${os} · ${kind}`, ip: web.ip, ...(web.ipLocation ? { ipLocation: web.ipLocation } : {}), createdAt: Date.now(), until };
  };
  /** Commits a new identity only after it is saved, then re-registers if a connection was active. */
  async function replaceIdentity(next: DeviceIdentity, notice: string, resume: boolean) {
    const nextVerifier = await createVerifier(next.password);
    await persist({ identity: next });
    identity = next; verifier = nextVerifier; identityNotice = notice;
    if (resume) connection.resume();
    else connection.emit('state', connection.state);
  }
  // The Server refuses an ID another installation owns; draw a new one a few times at most.
  let conflicts = 0;
  connection.on('conflict', () => {
    if (++conflicts > 5) { connection.update({ detail: '多次生成的设备 ID 均与已有设备冲突，请检查 Server 设备登记后重试' }); return; }
    const next = createIdentity(machine, { password: identity.password, avoid: [identity.deviceId] });
    replaceIdentity(next, `设备 ID ${formatDeviceId(identity.deviceId)} 已被其他设备占用，已改用新的设备 ID；访问密码不变`, true)
      .catch(error => connection.update({ detail: `生成新的设备 ID 失败：${errorMessage(error)}` }));
  });
  function openWindow() {
    if (window && !window.isDestroyed()) {
      // Second launches, the Dock and the tray all land here: bring the existing
      // window to the current desktop and give it keyboard focus.
      if (window.isMinimized()) window.restore();
      window.show();
      if (process.platform === 'win32') { window.setAlwaysOnTop(true); window.focus(); window.setAlwaysOnTop(false); }
      else window.focus();
      if (process.platform === 'darwin') app.focus({ steal: true });
      return;
    }
    const created = new BrowserWindow({
      width: 1080, height: 740, minWidth: 760, minHeight: 580,
      title: `LinkDeck · ${platformName} 桥接端`, backgroundColor: '#0c1112',
      icon: iconPath, show: false,
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 19 } } : { autoHideMenuBar: true }),
      ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' } : {}),
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window = created;
    created.once('ready-to-show', () => { created.show(); created.focus(); });
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('will-navigate', event => event.preventDefault());
    created.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      hideToBackground(created);
    });
    // Windows log-off/shutdown does not emit before-quit; never block the session ending.
    created.on('session-end', () => { quitting = true; });
    created.on('closed', () => { if (window === created) window = null; });
    created.loadURL(pageUrl).catch(error => dialog.showErrorBox('界面加载失败', errorMessage(error)));
  }
  function hideToBackground(target: BrowserWindow) {
    // Hiding a fullscreen macOS window leaves an empty black Space behind.
    if (target.isFullScreen()) { target.once('leave-full-screen', () => target.hide()); target.setFullScreen(false); }
    else target.hide();
    if (!backgroundHintShown && process.platform === 'win32' && tray) {
      backgroundHintShown = true;
      tray.displayBalloon({ iconType: 'info', title: 'LinkDeck 仍在后台运行', content: '连接保持在线。点击托盘图标重新打开，右键菜单可退出。' });
    }
  }
  function trayImage() {
    const source = nativeImage.createFromPath(iconPath);
    const size = process.platform === 'darwin' ? 18 : 16;
    const image = source.resize({ width: size, height: size, quality: 'best' });
    image.addRepresentation({ scaleFactor: 2, buffer: source.resize({ width: size * 2, height: size * 2, quality: 'best' }).toPNG() });
    return image;
  }
  function statusLabel() {
    const issue = connectionIssue(connection.state);
    if (issue) return issue.label;
    const { relay, bridge, reconnecting } = connection.state;
    if (relay === 'online') return bridge === 'ready' ? '桥接在线' : bridge === 'error' ? `服务在线 · ${connection.terminalName} 异常` : '服务在线';
    if (relay === 'connecting' || reconnecting) return '正在连接…';
    return '未连接';
  }
  let trayMenuKey = '';
  function refreshTray() {
    if (!tray || tray.isDestroyed()) return;
    const label = statusLabel(), offline = connection.state.relay === 'offline' && !connection.state.reconnecting;
    const key = `${label}|${offline}|${Boolean(token)}|${identity.deviceId}`;
    if (key === trayMenuKey) return;
    trayMenuKey = key;
    tray.setToolTip(`LinkDeck · ${label}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `状态：${label}`, enabled: false },
      { label: `设备 ID：${formatDeviceId(identity.deviceId)}`, enabled: false },
      { type: 'separator' },
      { label: '打开 LinkDeck', click: openWindow },
      offline
        ? { label: '连接服务', enabled: Boolean(token), click: () => { if (!autoConnect()) openWindow(); } }
        : { label: '断开连接', click: () => connection.stop() },
      { type: 'separator' },
      { label: '退出 LinkDeck', role: 'quit' },
    ]));
  }
  function createTray() {
    tray = new Tray(trayImage());
    // macOS opens the context menu on click; Windows/Linux use left click to restore.
    if (process.platform !== 'darwin') { tray.on('click', openWindow); tray.on('double-click', openWindow); }
    refreshTray();
  }
  // Reuse the last saved connection on launch. Untouched first-run selections
  // (null) still need one explicit save so nothing is shared without review.
  function autoConnect() {
    if (!token || !Array.isArray(projectIds) || !Array.isArray(pluginIds)) return false;
    try {
      connection.start({ ...config, ...codexControl, token, projectIds, pluginIds, codexProjectIds: codexProjectIds ?? [], codexOutputRoot });
      return true;
    } catch (error) {
      connection.update({ detail: `自动连接失败：${errorMessage(error)}` });
      return false;
    }
  }
  function handle<T = undefined>(channel: string, action: (value: T) => unknown) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, value: T) => {
      if (!window || event.sender !== window.webContents || !event.senderFrame || !trustedPage(event.senderFrame.url, pageUrl)) throw new Error('不允许的调用来源');
      try { return { ok: true, value: await action(value) }; }
      catch (error) { return { ok: false, error: errorMessage(error) }; }
    });
  }
  if (process.platform === 'win32') {
    handle<WindowsWindowAction>('client:window-action', action => {
      if (!window) throw new Error('找不到 LinkDeck 窗口');
      switch (action) {
        case 'minimize': window.minimize(); return;
        case 'toggle-maximize':
          if (window.isMaximized()) window.unmaximize();
          else window.maximize();
          return;
        // Use the regular close event so the existing tray behavior still applies.
        case 'close': window.close(); return;
        default: throw new Error('无效的窗口操作');
      }
    });
  }
  const showUpdateDialog = (options: Electron.MessageBoxOptions) => {
    if (!window || window.isDestroyed()) return dialog.showMessageBox(options);
    // Restore the tray window before attaching the dialog so it is visible on macOS too.
    if (!window.isVisible() || window.isMinimized()) openWindow();
    return dialog.showMessageBox(window, options);
  };
  const updater = new ClientUpdater({
    version: app.getVersion(), platform: process.platform, arch: process.arch,
    enabled: app.isPackaged && Boolean(configuredUpdateUrl()) && (process.platform === 'darwin' || process.platform === 'win32'),
    settings: new UpdateSettings(path.join(dataPath, 'update-settings.json')),
    readIndex: fetchIndex,
    publicKey: () => readFile(path.join(app.isPackaged ? process.resourcesPath : root, app.isPackaged ? 'updates/public-key.pem' : 'electron/update-public-key.pem'), 'utf8'),
    backend: createUpdateBackend({ platform: process.platform, userData: dataPath, executable: app.getPath('exe'),
      helper: path.join(process.resourcesPath, 'updates/mac-install.sh'), quit: () => app.quit(), onError: error => updater.fail(error) }),
    publish: state => { if (window && !window.isDestroyed()) window.webContents.send('client:update-state', state); },
    confirmDownload: async release => (await showUpdateDialog({ type: 'info', title: '发现 LinkDeck 新版本',
      message: `LinkDeck ${release.version} 已可用`, detail: release.notes.slice(0, 2000),
      buttons: ['下载更新', '稍后'], defaultId: 0, cancelId: 1, noLink: true })).response === 0,
    confirmInstall: async release => (await showUpdateDialog({ type: 'info', title: '更新已准备好',
      message: `重启并安装 LinkDeck ${release.version}？`, detail: '重启会断开远程连接并关闭客户端托管的终端会话。选择稍后可继续使用，应用不会自行退出安装。',
      buttons: ['重启并安装', '稍后'], defaultId: 1, cancelId: 1, noLink: true })).response === 0,
  });
  let locallyReady = false;
  handle('client:about', () => ({ name: 'LinkDeck', version: app.getVersion(), platform: process.platform, arch: process.arch, githubUrl: PROJECT_URL, packaged: app.isPackaged }));
  handle('client:update-state', updater.getState);
  handle('client:release-history', () => updater.history());
  handle('client:check-update', () => updater.check());
  handle('client:download-update', () => updater.download());
  handle('client:install-update', () => updater.install());
  handle<unknown>('client:auto-check-update', value => updater.setAutoCheck(value));
  handle('client:open-github', () => shell.openExternal(PROJECT_URL));
  handle('client:ready', async () => {
    if (!locallyReady) throw new Error('客户端本地初始化尚未完成');
    if (app.isPackaged && process.platform === 'darwin') await markMacReady(dataPath, app.getVersion());
  });
  handle('client:state', state);
  handle('client:chrome-discovery', () => discoverChrome());
  handle('client:chrome-setup', () => openChromeSetup());
  handle('client:chrome-connect', async () => { await connection.browser.connect(); return state(); });
  handle('client:chrome-disconnect', async () => { await connection.browser.disconnect(); return state(); });
  handle('client:sessions-enabled', () => sessionsEnabled(configDir));
  let changingSessions = false;
  handle<unknown>('client:set-sessions-enabled', async enabled => {
    if (changingSessions) throw new Error('会话开关正在保存');
    changingSessions = true;
    try { return await setSessionsEnabled(configDir, enabled); }
    finally { changingSessions = false; }
  });
  handle('client:codex-projects', codexChoices);
  let savingConnection = false;
  const codexSharedMode = createSharedModeController();
  handle('client:codex-shared-mode', () => codexSharedMode.read());
  handle('client:connect-codex-backend', async () => {
    if (savingConnection) throw new Error('连接配置正在保存，请稍后重启 App');
    const target = window?.webContents;
    savingConnection = true;
    try {
      const mode = await codexSharedMode.connect(detail => {
        if (target && !target.isDestroyed()) target.send('client:codex-setup-progress', detail);
      }, connection.state.agents.codex?.health === 'incompatible');
      // Rebind only the saved Codex subscription. Other sessions and unsaved grants stay intact.
      if (mode.sharedBackend && codexControl.codexRemoteEnabled && connection.state.relay === 'online') await connection.configureCodex(true);
      return mode;
    } finally { savingConnection = false; }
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
  handle('client:projects', () => agySharingChoices());
  handle('client:plugins', async () => (await installedPlugins()).map(({ id, name }) => ({ id, name })));
  handle<unknown>('client:connect', async input => {
    if (savingConnection) throw new Error('连接配置正在保存');
    if (codexSharedMode.busy) throw new Error('App 正在重启，请等待共享连接验证完成后保存');
    savingConnection = true;
    try {
      const value = connectInput(input, token);
      const next = { serverUrl: value.serverUrl, name: value.name };
      const nextToken = value.token;
      const requested = value.projectIds;
      if (requested.length) {
        const available = new Set((await agySharingChoices()).map(p => p.id));
        if (requested.some(id => !available.has(id))) throw new Error('选中的 Antigravity 项目已不可用');
      }
      const requestedPlugins = value.pluginIds ?? [];
      if (requestedPlugins.length) {
        const available = await installedPlugins(undefined, requestedPlugins);
        if (requestedPlugins.some(id => !available.some(p => p.id === id))) throw new Error('选中的 Antigravity 插件已不可用');
      }
      const requestedCodex = value.codexProjectIds ?? [];
      if (requestedCodex.some(id => !codexProjectIds?.includes(id))) {
        const available = new Set((await codexChoices()).map(p => p.id));
        if (requestedCodex.some(id => !available.has(id))) throw new Error('选中的 Codex 项目已不可用');
      }
      const nextCodexControl = codexAccess({ ...value });
      await persist({ config: next, token: nextToken, projectIds: requested, pluginIds: requestedPlugins, codexProjectIds: requestedCodex, codexControl: nextCodexControl });
      codexControl = nextCodexControl;
      codexProjectIds = requestedCodex; pluginIds = requestedPlugins; projectIds = requested;
      config = next; token = nextToken;
      connection.start({ ...config, ...codexControl, token, projectIds, pluginIds, codexProjectIds, codexOutputRoot });
      return state();
    } finally { savingConnection = false; }
  });
  handle('client:device-credentials', () => ({ deviceId: identity.deviceId, password: identity.password }));
  handle<unknown>('client:set-device-password', async input => {
    if (savingConnection) throw new Error('连接配置正在保存，请稍后重试');
    savingConnection = true;
    try {
      // No value asks for a new random password.
      const password = input == null || input === '' ? randomPassword() : validatePassword(input);
      const nextVerifier = await createVerifier(password);
      const next = { ...identity, password };
      await persist({ identity: next });
      identity = next; verifier = nextVerifier; identityNotice = '';
      // Pages using the old password lose access at once; the bridge keeps running.
      connection.updateVerifier(verifier);
      return state();
    } finally { savingConnection = false; }
  });
  handle('client:regenerate-device-id', async () => {
    if (savingConnection) throw new Error('连接配置正在保存，请稍后重试');
    savingConnection = true;
    try {
      // Meant for a cloned or copied installation, so the old password goes too.
      const active = connection.state.relay !== 'offline' || connection.state.reconnecting;
      await replaceIdentity(createIdentity(machine, { avoid: [identity.deviceId] }), '', active);
      conflicts = 0;
      return state();
    } finally { savingConnection = false; }
  });
  handle<unknown>('client:kick-web', input => {
    const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    const minutes = value.minutes;
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > MAX_KICK_MINUTES) throw new Error(`禁止重连时长需为 0–${MAX_KICK_MINUTES} 分钟的整数`);
    const web = connectedWeb(value.browserId);
    if (minutes === 0) { connection.kick(web.browserId); return state(); }
    // A lockout also matches the fingerprint, so a private window opened during it stays out; an existing permanent block stays.
    return changeBlocklist(entries => entries.some(entry => entry.browserId === web.browserId && entry.until === null) ? entries
      : [...entries.filter(entry => entry.browserId !== web.browserId), entryFor(web, web.fingerprint, Date.now() + minutes * 60_000)]);
  });
  handle<unknown>('client:block-web', input => {
    const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    if (typeof value.matchFingerprint !== 'boolean') throw new Error('指纹匹配选项格式无效');
    const web = connectedWeb(value.browserId);
    return changeBlocklist(entries => [...entries.filter(entry => entry.browserId !== web.browserId), entryFor(web, value.matchFingerprint ? web.fingerprint : null, null)]);
  });
  handle<unknown>('client:unblock-web', id => {
    if (typeof id !== 'string' || !blocklist.some(entry => entry.id === id)) throw new Error('该条目已不存在');
    return changeBlocklist(entries => entries.filter(entry => entry.id !== id));
  });
  handle('client:disconnect', () => { connection.stop(); return state(); });
  handle('client:retry', () => { connection.retryBridge(); return state(); });
  handle('client:create-terminal', () => connection.createTerminal());
  handle<unknown>('client:close-terminal', id => { connection.closeTerminal(String(id)); return state(); });
  connection.on('interrupted', (name: string) => {
    if (quitting || window?.isFocused() || !Notification.isSupported()) return;
    const notice = new Notification({ title: 'LinkDeck 连接中断', body: `${name} 连接异常，点击查看当前状态。` });
    notice.on('click', openWindow);
    notice.show();
  });
  connection.on('state', next => {
    if (next.relay === 'online') conflicts = 0;
    if (window && !window.isDestroyed()) window.webContents.send('client:state', state());
    refreshTray();
  });
  await persist();
  scheduleExpiry();
  createTray();
  let previousInstallError: string | undefined;
  if (process.platform === 'darwin') {
    try { previousInstallError = (await readInstallFailure(dataPath)) ?? undefined; }
    catch (error) { previousInstallError = errorMessage(error); }
  }
  await updater.start(previousInstallError).catch(error => updater.fail(error));
  locallyReady = true;
  openWindow();
  autoConnect();
  app.on('second-instance', openWindow);
  app.on('activate', openWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { quitting = true; updater.stop(); connection.stop(); void connection.browser.disconnect(); });
  // The shells belong to this process; none is left running after it exits.
  app.on('will-quit', () => terminals?.dispose());
  powerMonitor.on('shutdown', () => { quitting = true; app.quit(); });
}
