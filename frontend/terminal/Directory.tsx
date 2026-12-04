import { Fragment } from 'react';
import type { TerminalDevice, TerminalSelection } from './store.ts';
import type { TerminalSession } from '../../shared/terminal.ts';
export function directoryRows(devices: TerminalDevice[], query: string) {
  const filter = query.trim().toLowerCase();
  return devices.flatMap(device => device.sessions.filter(session => !filter || [device.name, session.tabTitle, session.title, session.cwd].some(v => v?.toLowerCase().includes(filter))).map(session => ({ device, session })));
}
export function TerminalDirectory({ devices, query, selected, select }: { devices: TerminalDevice[]; query: string; selected: TerminalSelection | null; select(device: TerminalDevice, session: TerminalSession): void }) {
  const rows = directoryRows(devices, query);
  const available = rows.filter(row => row.device.status === 'ready');
  if (!devices.length) return <p className="device-note">暂无在线设备。请在 Mac 上打开 LinkDeck 客户端并连接到当前服务。</p>;
  if (query && !rows.length) return <p className="device-note">没有匹配的终端会话，请换个关键词试试。</p>;
  return devices.map(device => {
    const matches = rows.filter(row => row.device === device);
    if (query && !matches.length) return null;
    let previousWindow = '', previousTab = '', pane = 0, shownWindow = '', shownTab = '';
    return <section className="device" key={device.id}>
      <div className={`device-heading ${device.status !== 'ready' ? 'unavailable' : ''}`}>{device.name}<span className="device-session-total">{device.sessions.length}</span></div>
      {(!device.sessions.length || device.status !== 'ready') && <p className="device-note">{device.status === 'ready' ? '暂无会话，请在 iTerm2 中打开终端。' : device.detail || '正在连接 iTerm2…'}</p>}
      {device.sessions.map(session => {
        const newWindow = previousWindow !== session.window, newTab = newWindow || previousTab !== session.tab;
        if (newTab) pane = 0;
        pane++;
        previousWindow = session.window; previousTab = session.tab;
        const match = matches.find(row => row.session === session);
        if (!match) return null;
        const showWindow = shownWindow !== session.window, showTab = showWindow || shownTab !== session.tab;
        shownWindow = session.window; shownTab = session.tab;
        const active = selected?.deviceId === device.id && selected.sessionId === session.id;
        const hotkey = available.findIndex(row => row.session === session && row.device === device) + 1;
        const path = session.cwd || '目录未上报';
        return <Fragment key={session.id}>
          {showWindow && <h3 className="window-heading">窗口 {session.window}</h3>}
          {showTab && <h4 className="tab-heading"><span className="tab-index">{session.tab.padStart(2, '0')}</span>{session.tabTitle || `标签 ${session.tab}`}</h4>}
          <button type="button" className={`session-item${active ? ' selected' : ''}`} aria-pressed={active} disabled={device.status !== 'ready'} title={`${session.title}\n${path}`} onClick={() => select(device, session)}>
            <span className="pane-index">{pane}</span><strong>{session.title}</strong><small className="path">{path}</small>{hotkey > 0 && hotkey <= 9 && <kbd className="kbd session-hotkey">⌥{hotkey}</kbd>}
          </button>
        </Fragment>;
      })}
    </section>;
  });
}
