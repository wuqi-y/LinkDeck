const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
const { readFile, writeFile, rename, mkdir } = require('node:fs/promises');
const { mkdirSync, watch } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const iconPath = path.join(root, 'web/logo.png');
const dataPath = path.join(root, '.client-data');
// Electron requires custom storage paths to exist before setPath / app readiness.
mkdirSync(dataPath, { recursive: true, mode: 0o700 });
app.setPath('userData', dataPath);
app.setPath('sessionData', dataPath);
if (!app.requestSingleInstanceLock()) app.quit();
else bootstrap().catch(error => { console.error(error.message); dialog.showErrorBox('Client 启动失败', error.message); app.quit(); });

async function bootstrap() {
  await app.whenReady();
  app.dock?.setIcon(iconPath);
  const { Connection } = await import('./connection.mjs');
  const { relayUrl, requireString } = await import('../shared/protocol.mjs');
  const file = path.join(app.getPath('userData'), 'config.json');
  let saved = {};
  try { saved = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error(`读取 client 配置失败：${error.message}`, { cause: error }); }
  const deviceId = saved.deviceId || randomUUID();
  let token = saved.encryptedToken ? safeStorage.decryptString(Buffer.from(saved.encryptedToken, 'base64')) : process.env.CLIENT_TOKEN || '';
  delete process.env.CLIENT_TOKEN;
  delete process.env.WEB_TOKEN;
  let config = {
    serverUrl: saved.serverUrl || process.env.CLIENT_SERVER_URL || 'http://127.0.0.1:8787',
    name: saved.name || os.hostname(),
  };
  const { configDir, projects } = await import('./agy/store.mjs');
  const { sessionsEnabled, setSessionsEnabled } = await import('./agy/sidecar-config.mjs');
  const { installedPlugins } = await import('./agy/plugins.mjs');
  // null means first-run defaults. An explicitly saved empty list shares nothing.
  function selection(key, env) {
    if (Array.isArray(saved[key])) return saved[key];
    const ids = env?.split(',').map(id => id.trim()).filter(Boolean);
    return ids?.length ? ids : null;
  }
  let pluginIds = selection('pluginIds', process.env.AGY_PLUGIN_IDS);
  let projectIds = selection('projectIds', process.env.AGY_PROJECT_IDS);
  const connection = new Connection({ root, deviceId });
  let window = null;
  const pageUrl = pathToFileURL(path.join(__dirname, 'ui/index.html')).href;

  async function persist() {
    if (token && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存 Client 密钥');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const value = { deviceId, ...config, projectIds, pluginIds, encryptedToken: token ? safeStorage.encryptString(token).toString('base64') : '' };
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  }

  const state = () => ({ ...connection.state, config: { ...config, tokenConfigured: Boolean(token), projectIds, pluginIds }, deviceId });
  function openWindow() {
    if (window) { window.show(); return; }
    window = new BrowserWindow({
      width: 1040, height: 720, minWidth: 740, minHeight: 560,
      title: 'LinkDeck · Mac 桥接端', backgroundColor: '#0b0e13',
      icon: iconPath,
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : {}),
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.on('closed', () => { window = null; });
    window.loadFile(path.join(__dirname, 'ui/index.html')).catch(error => dialog.showErrorBox('界面加载失败', error.message));
  }
  function handle(channel, action) {
    ipcMain.handle(channel, async (event, value) => {
      if (!window || event.sender !== window.webContents || event.senderFrame.url !== pageUrl) throw new Error('不允许的调用来源');
      try { return { ok: true, value: await action(value) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
  }
  handle('client:state', state);
  handle('client:sessions-enabled', () => sessionsEnabled(configDir));
  let changingSessions = false;
  handle('client:set-sessions-enabled', async enabled => {
    if (changingSessions) throw new Error('会话开关正在保存');
    changingSessions = true;
    try { return await setSessionsEnabled(configDir, enabled); }
    finally { changingSessions = false; }
  });
  handle('client:projects', async () => (await projects()).map(({ name, id }) => ({ name, id })));
  handle('client:plugins', async () => (await installedPlugins()).map(({ id, name }) => ({ id, name })));
  handle('client:connect', async value => {
    const next = { serverUrl: requireString(value.serverUrl, 'Server 地址', 2048), name: requireString(value.name, '设备名', 120) };
    relayUrl(next.serverUrl);
    const nextToken = value.token || token;
    requireString(nextToken, 'Client 密钥', 512, 32);
    const requested = value.projectIds ?? [];
    if (!Array.isArray(requested)) throw new Error('共享项目列表格式无效');
    if (requested.length) {
      const available = new Set((await projects()).map(p => p.id));
      if (requested.some(id => !available.has(id))) throw new Error('选中的 Antigravity 项目已不可用');
    }
    const requestedPlugins = value.pluginIds ?? [];
    if (!Array.isArray(requestedPlugins)) throw new Error('共享插件列表格式无效');
    if (requestedPlugins.length) {
      const available = await installedPlugins(undefined, requestedPlugins);
      if (requestedPlugins.some(id => !available.some(p => p.id === id))) throw new Error('选中的 Antigravity 插件已不可用');
    }
    pluginIds = [...new Set(requestedPlugins)];
    projectIds = [...new Set(requested)];
    config = next;
    token = nextToken;
    await persist();
    connection.start({ ...config, token, projectIds, pluginIds });
    return state();
  });
  handle('client:disconnect', () => { connection.stop(); return state(); });
  handle('client:retry', () => { connection.retryBridge(); return state(); });
  connection.on('state', () => { if (window && !window.isDestroyed()) window.webContents.send('client:state', state()); });
  await persist();
  openWindow();
  if (process.env.REMOTE_SSH_DEV_UI === '1') {
    const uiFiles = [
      path.join(__dirname, 'ui/index.html'),
      path.join(__dirname, 'ui/style.css'),
      path.join(__dirname, 'ui/app.js'),
      path.join(root, 'web/console.css'),
      path.join(root, 'web/logo.svg'),
    ];
    const hashUiFiles = async () => {
      const hash = createHash('sha256');
      for (const uiFile of uiFiles) {
        try { hash.update(await readFile(uiFile)).update('\0'); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      }
      return hash.digest('hex');
    };
    let lastUiHash = await hashUiFiles();
    let timer;
    const scheduleReload = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const nextHash = await hashUiFiles();
          if (!nextHash) { scheduleReload(); return; }
          if (nextHash !== lastUiHash) {
            lastUiHash = nextHash;
            window?.webContents.reloadIgnoringCache();
          }
        } catch (error) {
          console.warn('检查 Client UI 变更失败:', error.message);
        }
      }, 150);
    };
    const ui = watch(path.join(__dirname, 'ui'), (_event, file) => {
      if (!file || ['index.html', 'style.css', 'app.js'].includes(file)) scheduleReload();
    });
    // The stylesheet resolves the shared mark relative to its own directory.
    const sharedUi = watch(path.join(root, 'web'), (_event, file) => {
      if (!file || file === 'console.css' || file === 'logo.svg') scheduleReload();
    });
    app.once('before-quit', () => { ui.close(); sharedUi.close(); clearTimeout(timer); });
  }
  app.on('second-instance', openWindow);
  app.on('activate', openWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => connection.stop());
}
