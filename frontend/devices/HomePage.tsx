import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { createChannel, homeEnvironment, refused, type Channel, type ChannelEnvironment } from '../state/channel.ts';
import { vault as defaultVault, type SavedDevice, type Vault } from '../state/devices.ts';
import { useChannel } from '../ui/lifecycle.ts';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { readPreference, replayAnimation, useTheme, writePreference } from '../ui/preferences.ts';
import { formatDeviceId, normalizeDeviceId, validatePassword } from '../../shared/device-auth.ts';
import { errorMessage } from '../../shared/errors.ts';
import { deviceStatus, type HomeState } from './access.tsx';
import { verifyDevice } from './verify.ts';

const ITERM2_PATH = '/terminal?source=iterm2';
const WORKSPACES = [['/terminal', '终端'], [ITERM2_PATH, 'iTerm2'], ['/agy', 'Antigravity'], ['/codex', 'Codex'], ['/browser', '浏览器']] as const;
const LAST_WORKSPACE = 'linkdeck-last-workspace';
const icon = (path: ReactNode) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">{path}</svg>;
const icons = {
  plus: icon(<path d="M12 5v14M5 12h14" />),
  key: icon(<><circle cx="7.5" cy="15.5" r="4.5" /><path d="m10.7 12.3 9.8-9.8M17 6l3 3M15 8l2 2" /></>),
  trash: icon(<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />),
  close: icon(<path d="M18 6 6 18M6 6l12 12" />),
  arrow: icon(<path d="M5 12h14M13 6l6 6-6 6" />),
  eye: icon(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>),
  eyeOff: icon(<path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 4.2M6.2 6.2A18 18 0 0 0 2 12s3.5 7 10 7a11 11 0 0 0 5.8-1.8" />),
  sun: icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></>),
  moon: icon(<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />),
  device: icon(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
};

function since(time: number | null, now = Date.now()) {
  if (!time) return '尚未进入';
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 1) return '刚刚进入';
  if (minutes < 60) return `${minutes} 分钟前进入`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} 小时前进入`;
  return `${new Date(time).toLocaleDateString()} 进入`;
}

const ownerRefused = (status?: string) => status === 'kicked' || status === 'blocked';
type Dialog = { mode: 'add' } | { mode: 'edit'; device: SavedDevice };
interface Confirm { title: string; body: string; action: string; run(): void }

/** Proves a password before it is saved; offline devices are saved and verified when they return. */
function DeviceDialog({ dialog, vault, env, onClose, onSaved }: { dialog: Dialog; vault: Vault; env: Pick<ChannelEnvironment, 'socket' | 'browser'>; onClose(): void; onSaved(device: SavedDevice, note: string): void }) {
  const editing = dialog.mode === 'edit' ? dialog.device : null;
  const [id, setId] = useState(editing ? formatDeviceId(editing.id) : ''), [password, setPassword] = useState(''), [name, setName] = useState('');
  const [visible, setVisible] = useState(false), [working, setWorking] = useState(false), [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !working) { event.preventDefault(); onClose(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [working, onClose]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    let deviceId: string;
    try { deviceId = normalizeDeviceId(id); validatePassword(password); }
    catch (failure) { setError(errorMessage(failure)); return; }
    setWorking(true);
    try {
      const result = await verifyDevice({ deviceId, password }, env);
      if (refused(result.status)) { setError(result.reason || '设备密码不正确'); return; }
      const device = vault.save({ id: deviceId, password, name: result.name || name, supportsITerm2: result.supportsITerm2 });
      onSaved(device, result.status === 'offline' ? '设备当前离线，已保存。设备上线后即可进入。' : editing ? '密码已更新' : '已添加客户端');
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setWorking(false); }
  };
  return <div className="home-modal" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget && !working) onClose(); }}>
    <form className="home-dialog" role="dialog" aria-modal="true" aria-labelledby="device-dialog-title" onSubmit={submit}>
      <div className="home-dialog-head">
        <h2 id="device-dialog-title">{editing ? '更新设备密码' : '添加客户端'}</h2>
        <button type="button" className="btn-icon btn-ghost" aria-label="关闭" disabled={working} onClick={onClose}>{icons.close}</button>
      </div>
      <p className="home-dialog-lead">{editing ? `${editing.name || '此设备'}的密码已更改时，填写客户端「总览」中的新访问密码。` : '在要连接的电脑上打开 LinkDeck 客户端，「总览」页会显示设备 ID 和访问密码。'}</p>
      <label htmlFor="device-id-input">设备 ID</label>
      <input id="device-id-input" type="text" ref={editing ? undefined : first} inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="123 456 789" maxLength={13}
        required readOnly={Boolean(editing)} value={id} onChange={event => setId(event.target.value)} />
      <label htmlFor="device-password-input">访问密码</label>
      <div className="input-group">
        <input id="device-password-input" ref={editing ? first : undefined} type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false} required maxLength={128}
          value={password} onChange={event => setPassword(event.target.value)} />
        <button type="button" className="input-trailing" aria-label={visible ? '隐藏密码' : '显示密码'} aria-pressed={visible} onClick={() => setVisible(value => !value)}>{visible ? icons.eyeOff : icons.eye}</button>
      </div>
      {!editing && <><label htmlFor="device-name-input">备注名称<span className="home-optional">可选，设备上线后显示其本机名称</span></label>
        <input id="device-name-input" type="text" maxLength={120} autoComplete="off" placeholder="例如 公司 Mac" value={name} onChange={event => setName(event.target.value)} /></>}
      <p className="home-privacy">连接后，设备所有者可以在客户端看到这个浏览器的类型、系统、屏幕和 IP 地址，并可以断开或禁止它访问。</p>
      <p className="error" role="alert" hidden={!error}>{error}</p>
      {working && <LoadingStatus message="正在验证客户端…" className="home-dialog-progress" />}
      <div className="home-dialog-actions">
        <button type="button" className="btn-ghost" disabled={working} onClick={onClose}>取消</button>
        <button type="submit" className="primary" disabled={working} aria-busy={working}>{working ? '正在验证…' : editing ? '验证并保存' : '验证并添加'}</button>
      </div>
    </form>
  </div>;
}

function ConfirmDialog({ confirm, onClose }: { confirm: Confirm; onClose(): void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return <div className="home-modal" role="presentation" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="home-dialog home-confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
      <h2 id="confirm-title">{confirm.title}</h2>
      <p id="confirm-body" className="home-dialog-lead">{confirm.body}</p>
      <div className="home-dialog-actions">
        <button ref={cancel} type="button" className="btn-ghost" onClick={onClose}>取消</button>
        <button type="button" className="danger-button" onClick={() => { confirm.run(); onClose(); }}>{confirm.action}</button>
      </div>
    </div>
  </div>;
}

export function HomePage({ vault = defaultVault, env = homeEnvironment, channel: supplied }: { vault?: Vault; env?: ChannelEnvironment; channel?: Channel }) {
  // Only checks passwords: device owners do not see the list as a remote session.
  const [channel] = useState(() => supplied || createChannel({ ...env, probe: true }, vault));
  const { devices, active, storageError } = useStore(vault.store);
  const { auth, connection } = useStore(channel.store);
  const navigate = useNavigate(), location = useLocation();
  const from = (location.state as HomeState | null)?.from;
  const { theme, toggle } = useTheme('#f7f9fb', '#0b0e13');
  const [dialog, setDialog] = useState<Dialog | null>(null), [confirm, setConfirm] = useState<Confirm | null>(null);
  const [notice, setNotice] = useState((location.state as HomeState | null)?.notice || ''), [toast, setToast] = useState('');
  useChannel(channel);
  useEffect(() => { document.title = 'LinkDeck · 我的客户端'; }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 2600); return () => clearTimeout(timer); }, [toast]);
  // Every change to the saved list is proved again on the open socket.
  const known = devices.map(device => `${device.id}:${device.password}`).join(',');
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } channel.refresh(); }, [known, channel]);
  const enter = (device: SavedDevice, path = from || readPreference(LAST_WORKSPACE, '/terminal')) => {
    const status = auth[device.id]?.status;
    if (status === 'denied' || status === 'locked') { setDialog({ mode: 'edit', device }); return; }
    // The owner disconnected or blocked this browser; a temporary lockout may have ended.
    if (status === 'kicked' || status === 'blocked') { channel.refresh(); setToast('正在重新检查'); return; }
    vault.activate(device.id);
    const supportsITerm2 = auth[device.id]?.supportsITerm2 ?? device.supportsITerm2;
    const destination = path === ITERM2_PATH && !supportsITerm2 ? '/terminal' : path;
    if (WORKSPACES.some(([route]) => route === destination)) writePreference(LAST_WORKSPACE, destination);
    navigate(destination);
  };
  const remove = (device: SavedDevice) => setConfirm({
    title: `删除「${device.name || formatDeviceId(device.id)}」？`, action: '删除',
    body: '只从这个浏览器删除保存的设备 ID 和密码，不影响客户端本身。之后可以重新添加。',
    run: () => { vault.remove(device.id); setToast('已删除客户端'); },
  });
  const removeAll = () => setConfirm({
    title: `删除全部 ${devices.length} 台客户端？`, action: '全部删除',
    body: '这个浏览器保存的所有设备 ID 和密码都会被清除，客户端本身不受影响。',
    run: () => { vault.clear(); setToast('已删除全部客户端'); },
  });
  const service = connection === 'online' ? ['online', '服务已连接'] : connection === 'connecting' ? ['connecting', '正在连接服务'] : ['error', '服务未连接'];
  return <div className="home-shell">
    <header className="home-topbar">
      <div className="home-brand"><div className="wordmark"><span className="brand-mark" aria-hidden="true" /><span>LinkDeck</span></div><span className="surface-badge">远程工作台</span></div>
      <div className="home-top-actions">
        {devices.length > 0 && (connection === 'connecting'
          ? <LoadingStatus className="home-service-progress" message={service[1]} />
          : <span className={`status-pill ${service[0]}`} role="status">{service[1]}</span>)}
        <button type="button" className="btn-icon btn-ghost" aria-label="切换深色或浅色主题" title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
          onClick={event => { replayAnimation(event.currentTarget, 'theme-spin'); toggle(); }}>{theme === 'light' ? icons.moon : icons.sun}</button>
      </div>
    </header>
    <main className="home-main">
      {notice && <div className="home-notice" role="alert"><span>{notice}</span><button type="button" className="btn-icon btn-ghost" aria-label="关闭提示" onClick={() => setNotice('')}>{icons.close}</button></div>}
      {storageError && <p className="home-notice warn" role="status">{storageError}</p>}
      {devices.length ? <>
        <section className="home-head">
          <div><h1>我的客户端</h1><p>选择一台设备进入终端、Antigravity 或 Codex，进入后可在顶部随时切换。</p></div>
          <div className="home-head-actions">
            <button type="button" className="primary" onClick={() => setDialog({ mode: 'add' })}>{icons.plus}添加客户端</button>
            <button type="button" className="btn-ghost danger-ghost" onClick={removeAll}>{icons.trash}删除全部</button>
          </div>
        </section>
        <ul className="device-grid" aria-label="已添加的客户端">
          {devices.map(device => {
            const status = deviceStatus(auth[device.id], connection), title = device.name || '未命名设备';
            const supportsITerm2 = auth[device.id]?.supportsITerm2 ?? device.supportsITerm2;
            return <li key={device.id} className={`device-card ${status.tone}${device.id === active ? ' current' : ''}`}>
              <div className="device-card-head">
                <span className="device-card-icon">{icons.device}</span>
                <div className="device-card-title"><h2 title={title}>{title}</h2><code>{formatDeviceId(device.id)}</code></div>
                <div className="device-card-tools">
                  <button type="button" className="btn-icon btn-ghost" aria-label={`更新「${title}」的密码`} title="更新密码" onClick={() => setDialog({ mode: 'edit', device })}>{icons.key}</button>
                  <button type="button" className="btn-icon btn-ghost" aria-label={`删除「${title}」`} title="删除" onClick={() => remove(device)}>{icons.trash}</button>
                </div>
              </div>
              <div className="device-card-meta">
                <span className={`device-status ${status.tone}`}>{status.tone === 'checking' && connection === 'online'
                  ? <span className="ld-loading-spinner" aria-hidden="true" />
                  : <i aria-hidden="true" />}{status.label}</span>
                <span>{device.id === active ? '当前客户端' : since(device.lastUsedAt)}</span>
              </div>
              {auth[device.id]?.reason && status.tone === 'error' && <p className="device-card-reason">{auth[device.id]!.reason}</p>}
              <div className="device-card-actions">
                <button type="button" className="primary device-enter" onClick={() => enter(device)}>
                  {ownerRefused(auth[device.id]?.status) ? '重新检查' : status.tone === 'error' ? '更新密码' : '进入'}{status.tone !== 'error' && icons.arrow}
                </button>
                <div className="device-shortcuts" role="group" aria-label={`直接进入「${title}」的工作区`}>
                  {WORKSPACES.filter(([path]) => path !== ITERM2_PATH || supportsITerm2).map(([path, label]) =>
                    <button key={path} type="button" className="btn-ghost" disabled={status.tone === 'error'} onClick={() => enter(device, path)}>{label}</button>)}
                </div>
              </div>
            </li>;
          })}
        </ul>
      </> : <section className="home-empty">
        <span className="home-empty-icon">{icons.device}</span>
        <h1>还没有添加客户端</h1>
        <p>每台安装了 LinkDeck 客户端的电脑都有唯一的设备 ID 和访问密码。添加后，就可以在这里切换并远程使用它们。</p>
        <button type="button" className="primary" onClick={() => setDialog({ mode: 'add' })}>{icons.plus}添加客户端</button>
        <ol className="home-steps">
          <li>在要连接的 Mac 或 Windows 上打开 LinkDeck 客户端，填写中转服务地址并连接。</li>
          <li>在客户端「总览」页复制<strong>设备 ID</strong>和<strong>访问密码</strong>。</li>
          <li>点「添加客户端」填入。设备列表只保存在当前浏览器。</li>
        </ol>
      </section>}
    </main>
    {dialog && <DeviceDialog dialog={dialog} vault={vault} env={env} onClose={() => setDialog(null)}
      onSaved={(_device, message) => { setDialog(null); setToast(message); }} />}
    {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    <div className="toast-region" aria-live="polite">{toast && <div className="toast success">{toast}</div>}</div>
  </div>;
}
