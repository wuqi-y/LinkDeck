import { memo, useRef, useState } from 'react';
import { terminalName, type TerminalDevice, type TerminalSelection } from './store.ts';
import { isHostedTerminal, type TerminalSession } from '../../shared/terminal.ts';
import { relativeTime } from '../renderers/agy-tree.ts';

/** A pane counts as live while it produced output or had focus in the last half minute. */
const LIVE_MS = 30_000;

export interface DirectoryPane { session: TerminalSession; pane: number }
export interface DirectoryGroup { key: string; window: string; tab: string; title: string; panes: DirectoryPane[]; activeAt: number }

/**
 * iTerm2 tabs with their split panes, most recently active tab first. Panes
 * keep their on-screen order and numbering inside a tab, even when filtered.
 */
export function directoryGroups(device: TerminalDevice, query: string): DirectoryGroup[] {
  const filter = query.trim().toLowerCase();
  const groups = new Map<string, DirectoryGroup & { order: number }>();
  for (const session of device.sessions) {
    const key = `${session.window}/${session.tab}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, window: session.window, tab: session.tab, title: session.tabTitle || `标签 ${session.tab}`, panes: [], activeAt: 0, order: groups.size };
      groups.set(key, group);
    }
    const pane = group.panes.length + 1;
    group.panes.push({ session, pane });
    group.activeAt = Math.max(group.activeAt, session.activeAt || 0);
  }
  const matches = (session: TerminalSession) => !filter
    || [device.name, session.tabTitle, session.title, session.cwd].some(value => value?.toLowerCase().includes(filter));
  return [...groups.values()]
    .map(group => ({ ...group, panes: group.panes.filter(({ session }) => matches(session)) }))
    .filter(group => group.panes.length)
    .sort((a, b) => b.activeAt - a.activeAt || a.order - b.order)
    .map(({ order: _order, ...group }) => group);
}

/** Panes in display order; ⌥1–9 follow this order. */
export function directoryRows(devices: TerminalDevice[], query: string) {
  return devices.flatMap(device => directoryGroups(device, query).flatMap(group => group.panes.map(({ session }) => ({ device, session }))));
}

/** Home folders on macOS (/Users/name) and Windows (C:\\Users\\name) shown as ~. */
export function shortPath(cwd?: string) {
  return cwd ? cwd.replace(/^\/Users\/[^/]+(?=\/|$)/, '~').replace(/^[a-z]:\\Users\\[^\\]+(?=\\|$)/i, '~') : '目录未上报';
}

function Activity({ at, now }: { at?: number; now: number }) {
  if (!at) return null;
  const live = now - at < LIVE_MS;
  return (
    <time className={`session-time${live ? ' live' : ''}`} dateTime={new Date(at).toISOString()} title={live ? '最近有输出或操作' : new Date(at).toLocaleString()}>
      {live ? '活跃' : relativeTime(at)}
    </time>
  );
}

export const TerminalDirectory = memo(function TerminalDirectory({ devices, query, selected, select, create }: { devices: TerminalDevice[]; query: string; selected: TerminalSelection | null; select(device: TerminalDevice, session: TerminalSession): void; create?(device: TerminalDevice): void }) {
  // Keep rows still while the pointer is over the list so a click never lands on a row that just moved.
  const [holding, setHolding] = useState(false);
  const order = useRef(new Map<string, string[]>());
  if (!devices.length) return <p className="device-note">暂无在线设备。请在电脑上打开 LinkDeck 客户端并连接到当前服务。</p>;
  const rows = directoryRows(devices, query);
  if (query && !rows.length) return <p className="device-note">没有匹配的终端会话，请换个关键词试试。</p>;
  const available = rows.filter(row => row.device.status === 'ready');
  const now = Date.now();
  return (
    <div className="session-directory" onPointerEnter={() => setHolding(true)} onPointerLeave={() => setHolding(false)}>
      {devices.map(device => {
        let groups = directoryGroups(device, query);
        const previous = order.current.get(device.id);
        if (holding && previous) {
          const rank = (key: string) => { const index = previous.indexOf(key); return index < 0 ? previous.length : index; };
          groups = [...groups].sort((a, b) => rank(a.key) - rank(b.key));
        }
        order.current.set(device.id, groups.map(group => group.key));
        if (query && !groups.length) return null;
        const windows = new Set(device.sessions.map(session => session.window)).size;
        const ready = device.status === 'ready';
        const item = ({ session, pane }: DirectoryPane, group: DirectoryGroup, single: boolean) => {
          const active = selected?.deviceId === device.id && selected.sessionId === session.id;
          const hotkey = available.findIndex(row => row.session === session && row.device === device) + 1;
          const path = shortPath(session.cwd);
          // A lone pane is the tab: lead with the tab's name and keep the shell title as detail.
          const name = single ? group.title : session.title;
          // Skip the shell title when the tab name already contains it (iTerm2 often derives one from the other).
          const detail = single && !group.title.includes(session.title) ? `${session.title} · ${path}` : path;
          return (
            <button key={session.id} type="button" className={`session-item${single ? ' single' : ''}${active ? ' selected' : ''}`} aria-pressed={active} disabled={!ready}
              title={`${group.title}\n${session.title}\n${session.cwd || path}`} onClick={() => select(device, session)}>
              {!single && <span className="pane-index" aria-label={`分屏 ${pane}`}>{pane}</span>}
              <strong>{name}</strong>
              <span className="session-meta">
                <Activity at={session.activeAt} now={now} />
                {hotkey > 0 && hotkey <= 9 && <kbd className="kbd session-hotkey">⌥{hotkey}</kbd>}
              </span>
              <small className="path"><bdi>{detail}</bdi></small>
            </button>
          );
        };
        return (
          <section className="device" key={device.id}>
            <div className={`device-heading ${ready ? '' : 'unavailable'}`}>{device.name}<span className="device-session-total">{device.sessions.length}</span>
              {(device.directoryPicker || isHostedTerminal(device.terminal)) && create && <button type="button" className="device-create" disabled={!ready} title={`在这台设备上新建 ${terminalName(device)} 会话`} onClick={() => create(device)}>+ 新建</button>}
            </div>
            {(!device.sessions.length || !ready) && <p className="device-note">{!ready ? device.detail || `正在连接 ${terminalName(device)}…`
              : device.directoryPicker || isHostedTerminal(device.terminal) ? `暂无会话，点击「+ 新建」打开 ${terminalName(device)}。` : '暂无会话，请在 iTerm2 中打开终端。'}</p>}
            {groups.map(group => group.panes.length === 1 && device.sessions.filter(s => s.window === group.window && s.tab === group.tab).length === 1
              ? <div className="tab-group single" key={group.key}>{item(group.panes[0], group, true)}</div>
              : (
                <div className="tab-group" key={group.key}>
                  <h4 className="tab-heading" title={group.title}>
                    <span className="tab-title">{group.title}</span>
                    <span className="tab-meta">{windows > 1 ? `窗口 ${group.window} · ` : ''}{device.sessions.filter(s => s.window === group.window && s.tab === group.tab).length} 个分屏</span>
                  </h4>
                  <div className="tab-panes">{group.panes.map(pane => item(pane, group, false))}</div>
                </div>
              ))}
          </section>
        );
      })}
    </div>
  );
});
