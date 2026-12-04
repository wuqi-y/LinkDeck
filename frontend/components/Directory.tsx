import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import type { AgentItem } from '../../shared/agents.ts';
import { useWorkspaceState } from '../state/context.tsx';
import { Icon } from './Icon.tsx';

export function sessionPath(device: string, provider: string, session: string) {
  return `/agents/${[device, provider, session].map(encodeURIComponent).join('/')}`;
}
function groupProjects(items: AgentItem[]) {
  const groups = new Map<string, { name: string; items: AgentItem[] }>();
  for (const item of items) {
    const key = item.projectId || item.project;
    if (!groups.has(key)) groups.set(key, { name: item.project, items: [] });
    groups.get(key)!.items.push(item);
  }
  return [...groups.entries()];
}
function SessionLink({ device, provider, item }: { device: string; provider: string; item: AgentItem }) {
  return provider === 'agy'
    ? <a href={`/agy?device=${encodeURIComponent(device)}&session=${encodeURIComponent(item.id)}`} title={item.title}>{item.title}</a>
    : <NavLink to={sessionPath(device, provider, item.id)} title={item.title}><span>{item.title}</span>{item.runStatus === 'active' && <span className="session-running" aria-label="正在执行" />}</NavLink>;
}
export function Directory({ onNavigate, onClose, visible = true, searchRequest = 0, footer }: { onNavigate?: () => void; onClose?: () => void; visible?: boolean; searchRequest?: number; footer?: ReactNode }) {
  const devices = useWorkspaceState(s => s.devices);
  const selection = useWorkspaceState(s => s.selection);
  const [query, setQuery] = useState(''), [searching, setSearching] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()), [expanded, setExpanded] = useState<Set<string>>(new Set());
  const search = useRef<HTMLInputElement>(null), searchButton = useRef<HTMLButtonElement>(null);
  const selectedAgent = devices.find(device => device.id === selection?.deviceId)?.agents.find(agent => agent.id === selection?.provider);
  const selectedProject = groupProjects(selectedAgent?.items || []).find(([, project]) => project.items.some(item => item.id === selection?.sessionId));
  const selectedKey = selectedProject && `${selection?.deviceId}/${selection?.provider}/${selectedProject[0]}`;
  const selectedIndex = selectedProject?.[1].items.filter(item => item.kind !== 'project').findIndex(item => item.id === selection?.sessionId) ?? -1;
  useEffect(() => {
    if (!selectedKey) return;
    // Reveal a deep-linked conversation once; catalog refreshes must not undo manual collapse.
    setCollapsed(previous => { const next = new Set(previous); next.delete(selectedKey); return next; });
    if (selectedIndex >= 5) setExpanded(previous => new Set(previous).add(selectedKey));
  }, [selectedKey, selection?.sessionId, selectedIndex]);
  useEffect(() => { if (searchRequest) setSearching(true); }, [searchRequest]);
  useEffect(() => { if (searching && visible) search.current?.focus(); }, [searching, visible, searchRequest]);
  const toggle = (set: typeof setCollapsed, key: string) => set(previous => {
    const next = new Set(previous); if (next.has(key)) next.delete(key); else next.add(key); return next;
  });
  const matchesQuery = (item: AgentItem) => `${item.title} ${item.project}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const recent = devices.flatMap(device => device.agents.flatMap(agent => agent.items.filter(item => item.kind === 'chat').map(item => ({ device: device.id, provider: agent.id, item }))))
    .sort((a, b) => (b.item.updatedAt || 0) - (a.item.updatedAt || 0)).slice(0, 5);
  return <aside id="project-directory" className="directory" aria-label="项目和会话" hidden={!visible} onClick={event => { if ((event.target as HTMLElement).closest('a')) onNavigate?.(); }}>
    <header className="directory-heading"><Link to="/agents" className="directory-brand">Codex</Link><div>
      <button ref={searchButton} className="icon-button" aria-label="搜索项目和会话" title="搜索（⌘ / Ctrl + K）" aria-expanded={searching} onClick={() => { if (searching) setQuery(''); setSearching(value => !value); }}><Icon name="search" /></button>
      <button className="icon-button directory-close" aria-label="关闭项目栏" onClick={onClose}><Icon name="close" /></button>
    </div></header>
    <Link to="/agents" className="new-chat"><Icon name="compose" /><span>新聊天</span></Link>
    {searching && <div className="directory-search"><Icon name="search" size={16} /><input ref={search} aria-label="搜索项目和会话" type="search" placeholder="搜索项目和聊天" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); setQuery(''); setSearching(false); searchButton.current?.focus(); }
    }} /></div>}
    <div className="directory-scroll">
      <h2 className="directory-label">项目</h2>
      {!devices.length && <p className="empty-sidebar" role="status">等待 Mac Client 连接</p>}
      {query.trim() && devices.length > 0 && !devices.some(device => device.agents.some(agent => agent.items.some(matchesQuery))) && <p className="empty-sidebar" role="status">没有匹配的项目或会话</p>}
      {devices.map(device => <section key={device.id} className="device">
        {devices.length > 1 && <h3 className="device-name">{device.name}</h3>}
        {!device.agents.length && <p className="empty-sidebar">尚未共享项目</p>}
        {device.agents.map(agent => <section key={agent.id} className="provider-group" aria-label={agent.name}>
          {agent.id !== 'codex' && <h3 className="provider-heading">{agent.name}</h3>}
          {groupProjects(agent.items).map(([key, project]) => {
            const matches = project.items.filter(matchesQuery);
            if (!matches.length) return null;
            const id = `${device.id}/${agent.id}/${key}`;
            const create = project.items.find(item => item.kind === 'project'), chats = matches.filter(item => item.kind !== 'project');
            const open = Boolean(query.trim()) || (chats.length ? !collapsed.has(id) : expanded.has(id));
            const shown = expanded.has(id) || query.trim() ? chats : chats.slice(0, 5);
            return <section className="project-group" key={key}>
              <div className="project-heading"><button className="project-toggle" aria-expanded={open} onClick={() => toggle(chats.length ? setCollapsed : setExpanded, id)} title={project.name}>
                <Icon name="folder" /><span>{project.name}</span><Icon name="chevron" size={13} style={{ transform: open ? 'rotate(90deg)' : undefined }} />
              </button>{create && (agent.id === 'agy'
                ? <a className="project-create icon-button" aria-label={`在 ${project.name} 新建会话`} href={`/agy?device=${encodeURIComponent(device.id)}&session=${encodeURIComponent(create.id)}`}><Icon name="plus" size={17} /></a>
                : <Link className="project-create icon-button" aria-label={`在 ${project.name} 新建会话`} to={sessionPath(device.id, agent.id, create.id)}><Icon name="plus" size={17} /></Link>)}</div>
              {open && <><ul>{shown.map(item => <li key={item.id}><SessionLink device={device.id} provider={agent.id} item={item} /></li>)}</ul>
                {chats.length > 5 && !query.trim() && <button className="show-more" onClick={() => toggle(setExpanded, id)}>{expanded.has(id) ? '收起显示' : '展开显示'}</button>}
                {!chats.length && <p className="empty-project">暂无会话</p>}
              </>}
            </section>;
          })}
        </section>)}
      </section>)}
      {!query.trim() && recent.length > 0 && <section className="recent-chats"><h2 className="directory-label">最近</h2><ul>{recent.map(({ device, provider, item }) => <li key={`${device}/${provider}/${item.id}`}><SessionLink device={device} provider={provider} item={item} /></li>)}</ul></section>}
    </div>
    {footer && <footer className="directory-footer">{footer}</footer>}
  </aside>;
}

export function Welcome() {
  const devices = useWorkspaceState(s => s.devices);
  const projects = devices.flatMap(device => device.agents.filter(agent => agent.id === 'codex').flatMap(agent => agent.items.filter(item => item.kind === 'project').map(item => ({ device, item }))));
  return <section className="workspace-welcome"><Icon name="compose" size={36} /><h1>今天想完成什么？</h1><p>选择项目，和 Codex 一起工作。</p>
    {projects.length ? <div className="welcome-projects">{projects.map(({ device, item }) => <Link key={`${device.id}/${item.id}`} to={sessionPath(device.id, 'codex', item.id)}><Icon name="folder" /><span>{item.project}</span>{devices.length > 1 && <small>{device.name}</small>}<Icon name="chevron" size={16} /></Link>)}</div> : <p className="muted">从项目栏选择聊天，继续你的工作。</p>}
  </section>;
}
