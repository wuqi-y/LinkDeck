import { useEffect, useRef, useState } from 'react';
import { Modal } from '../components/Modal.tsx';
import { Icon } from '../components/Icon.tsx';
import { errorMessage } from '../../shared/errors.ts';
import { directoryPath, type DirectoryListing } from '../../shared/terminal-directories.ts';
import { mergeDirectories, recentDirectories } from './recent-directories.ts';
import { terminalName, type Terminal, type TerminalDevice } from './store.ts';

export function DirectoryPicker({ device, terminal, onClose, onCreated }: {
  device: TerminalDevice; terminal: Terminal; onClose(): void; onCreated(id: string): void;
}) {
  const [location, setLocation] = useState<{ browse: boolean; cwd?: string }>({ browse: false });
  const [listing, setListing] = useState<DirectoryListing>({ paths: [] });
  const [query, setQuery] = useState('');
  const [path, setPath] = useState(''), [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const header = useRef<HTMLHeadingElement>(null);
  useEffect(() => { header.current?.focus(); }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(''); setQuery(''); setListing({ paths: [] });
    void terminal.directories(device.id, location.browse, location.cwd).then(value => {
      if (!active) return;
      setListing(value);
      if (value.cwd) setPath(value.cwd);
    }, error => { if (active) setError(errorMessage(error)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [terminal, device.id, location]);
  const paths = location.browse ? listing.paths : mergeDirectories([...recentDirectories(device.id), ...listing.paths], device.terminal === 'powershell');
  const folderLabel = (folder: string) => {
    const separator = device.terminal === 'powershell' ? /[\\/]+/ : /\/+/;
    if (/^[a-z]:[\\/]$/i.test(folder)) return folder;
    return folder.split(separator).filter(Boolean).at(-1) ?? folder;
  };
  const filter = query.trim().toLowerCase();
  const matches = filter ? paths.filter(folder => (location.browse ? folderLabel(folder) : folder).toLowerCase().includes(filter)) : paths;
  const create = async () => {
    if (busy) return;
    try {
      const cwd = path ? directoryPath(path) : undefined;
      setBusy(true); setError('');
      const id = await terminal.createSession(device.id, cwd, device.terminal);
      if (id) onCreated(id);
      else setError(terminal.store.getState().error);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  };
  return <Modal open onClose={onClose} canDismiss={!busy} labelledBy="new-terminal-heading" className="terminal-directory-picker" asForm
    onSubmit={event => { event.preventDefault(); void create(); }}>
    <div className="ld-modal-head"><h2 ref={header} tabIndex={-1} id="new-terminal-heading">新建{terminalName(device)}会话</h2></div>
    <label htmlFor="terminal-start-path">工作目录</label>
    <input id="terminal-start-path" placeholder="设备默认目录" value={path} disabled={busy} spellCheck={false} autoCapitalize="none"
      onChange={event => setPath(event.target.value)} />
    <div className="terminal-folder-tools">
      <button type="button" aria-pressed={!location.browse} disabled={busy} onClick={() => setLocation({ browse: false })}>最近目录</button>
      <button type="button" aria-pressed={location.browse} disabled={busy} onClick={() => setLocation({ browse: true, cwd: path || undefined })}><Icon name="folder" size={16} />浏览设备</button>
      {location.browse && listing.parent && <button type="button" disabled={busy} onClick={() => setLocation({ browse: true, cwd: listing.parent })}>上一级</button>}
    </div>
    <input type="search" aria-label="搜索目录" placeholder={location.browse ? '搜索当前文件夹中的目录' : '搜索最近目录'}
      value={query} disabled={busy} autoCapitalize="none" spellCheck={false} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} />
    <div className="terminal-folder-list" aria-label={location.browse ? '设备文件夹' : '最近目录'}>
      {loading && <p role="status">正在读取目录…</p>}
      {!loading && !paths.length && !error && <p>{location.browse ? '没有子文件夹' : '暂无最近目录'}</p>}
      {!loading && paths.length > 0 && !matches.length && <p role="status">没有匹配的目录</p>}
      {matches.map(folder => <button type="button" key={folder} title={folder} disabled={busy} aria-pressed={!location.browse && path === folder}
        onClick={() => location.browse ? setLocation({ browse: true, cwd: folder }) : setPath(folder)}>
        <Icon name="folder" size={17} /><span>{folderLabel(folder)}</span>
        {location.browse ? <Icon name="chevron" size={14} /> : path === folder && <Icon name="check" size={16} />}
      </button>)}
    </div>
    {(error || listing.warning) && <p role="alert">{error || listing.warning}</p>}
    <div className="ld-modal-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button className="primary" type="submit" disabled={busy || (location.browse && loading)}>{busy ? '正在创建…' : '创建会话'}</button></div>
  </Modal>;
}
