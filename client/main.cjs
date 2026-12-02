const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
const { readFile, writeFile, rename, mkdir } = require('node:fs/promises');
const { mkdirSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const dataPath = path.join(root, '.client-data');
// Electron requires custom storage paths to exist before setPath / app readiness.
mkdirSync(dataPath, { recursive: true, mode: 0o700 });
app.setPath('userData', dataPath);
app.setPath('sessionData', dataPath);
if (!app.requestSingleInstanceLock()) app.quit();
else bootstrap().catch(error => { console.error(error.message); dialog.showErrorBox('Client 启动失败', error.message); app.quit(); });

async function bootstrap() {
  await app.whenReady();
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
  const connection = new Connection({ root, deviceId });
  let window = null;
  const pageUrl = pathToFileURL(path.join(__dirname, 'ui/index.html')).href;

  async function persist() {
    if (token && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，无法安全保存 Client 密钥');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const value = { deviceId, ...config, encryptedToken: token ? safeStorage.encryptString(token).toString('base64') : '' };
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  }

  const state = () => ({ ...connection.state, config: { ...config, tokenConfigured: Boolean(token) }, deviceId });
  function openWindow() {
    if (window) { window.show(); return; }
    window = new BrowserWindow({
      width: 820, height: 760, minWidth: 600, minHeight: 600,
      title: 'Remote SSH · Client', backgroundColor: '#151819',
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
  handle('client:connect', async value => {
    const next = { serverUrl: requireString(value.serverUrl, 'Server 地址', 2048), name: requireString(value.name, '设备名', 120) };
    relayUrl(next.serverUrl);
    const nextToken = value.token || token;
    requireString(nextToken, 'Client 密钥', 512, 32);
    config = next;
    token = nextToken;
    await persist();
    connection.start({ ...config, token });
    return state();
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
