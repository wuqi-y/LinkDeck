import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, NavLink } from 'react-router';
import type { AgentItem } from '../../shared/agents.ts';
import { useWorkspaceState } from '../state/context.tsx';
import { Icon } from '../components/Icon.tsx';
import { relativeTime } from '../renderers/agy-tree.ts';

export function codexPath(device: string, session?: string) {
  if (!session) return '/codex';
  return `/codex/${[device, session].map(encodeURIComponent).join('/')}`;
}

export function isCodexRunning(item?: Pick<AgentItem, 'runStatus'>) {
  return item?.runStatus === 'active' || item?.runStatus === 'waitingOnApproval' || item?.runStatus === 'waitingOnUserInput';
}

function compareCodexChats(a: AgentItem, b: AgentItem) {
  const runDiff = Number(isCodexRunning(b)) - Number(isCodexRunning(a));
  if (runDiff !== 0) return runDiff;
  return (b.updatedAt || 0) - (a.updatedAt || 0);
}

function groupProjects(items: AgentItem[]) {
  const groups = new Map<string, { name: string; items: AgentItem[]; updatedAt: number }>();
  for (const item of items) {
    const key = item.projectId || item.project;
    let project = groups.get(key);
    if (!project) {
      project = { name: item.project, items: [], updatedAt: 0 };
      groups.set(key, project);
    }
    project.items.push(item);
    // Project activity comes from its most recently updated shared conversation.
    if (item.kind !== 'project') project.updatedAt = Math.max(project.updatedAt, item.updatedAt ?? 0);
  }
  return groups;
}

function sidebarProjects(items: AgentItem[]) {
  return [...groupProjects(items)]
    .map(([key, project]): [string, typeof project] => {
      const creates = project.items.filter(i => i.kind === 'project');
      const chats = project.items.filter(i => i.kind !== 'project').sort(compareCodexChats);
      return [key, { ...project, items: [...creates, ...chats] }];
    })
    .sort(([, a], [, b]) => {
      const aChats = a.items.filter(i => i.kind !== 'project');
      const bChats = b.items.filter(i => i.kind !== 'project');
      const aRunMax = aChats.reduce((max, c) => (isCodexRunning(c) ? Math.max(max, c.updatedAt || 0) : max), -1);
      const bRunMax = bChats.reduce((max, c) => (isCodexRunning(c) ? Math.max(max, c.updatedAt || 0) : max), -1);
      if ((aRunMax >= 0) !== (bRunMax >= 0)) return Number(bRunMax >= 0) - Number(aRunMax >= 0);
      if (aRunMax >= 0 && bRunMax >= 0 && aRunMax !== bRunMax) return bRunMax - aRunMax;
      if ((aChats.length > 0) !== (bChats.length > 0)) return Number(bChats.length > 0) - Number(aChats.length > 0);
      return b.updatedAt - a.updatedAt;
    });
}

function SessionRow({ device, item, previewEnabled }: { device: string; item: AgentItem; previewEnabled: boolean }) {
  const [preview, setPreview] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const tipId = useId();
  const active = isCodexRunning(item);
  const statusLabel = item.runStatus === 'waitingOnApproval' ? '等待审批' : item.runStatus === 'waitingOnUserInput' ? '等待回答' : '正在执行';
  useEffect(() => {
    if (!preview) return;
    if (!previewEnabled) {
      setPreview(false);
      return;
    }
    tip.current?.scrollIntoView({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!row.current?.contains(event.target as Node)) setPreview(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [preview, previewEnabled]);

  return (
    <li ref={row} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setPreview(false);
    }} onKeyDown={event => {
      if (preview && event.key === 'Escape') {
        event.stopPropagation();
        setPreview(false);
      }
    }}>
      <NavLink to={codexPath(device, item.id)} title={item.title} aria-describedby={preview ? tipId : undefined}
        className={({ isActive }) => `cx-thread-link${isActive ? ' active' : ''}`}
        onClick={event => {
          if (!previewEnabled || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          // A clipped title gets one preview tap before the link navigates and closes the drawer.
          if (!preview && title.current && title.current.scrollWidth > title.current.clientWidth) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.focus();
            setPreview(true);
          } else {
            setPreview(false);
          }
        }}>
        <span ref={title} className="cx-thread-title">{item.title}</span>
        {active ? (
          <span className="cx-thread-spinner" aria-label={statusLabel} title={statusLabel}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <circle cx="8" cy="8" r="6" className="cx-spinner-track" />
              <path d="M8 2a6 6 0 0 1 6 6" className="cx-spinner-arc" />
            </svg>
          </span>
        ) : item.updatedAt ? (
          <time className="cx-thread-time" dateTime={new Date(item.updatedAt).toISOString()} title={new Date(item.updatedAt).toLocaleString()}>
            {relativeTime(item.updatedAt)}
          </time>
        ) : null}
      </NavLink>
      {preview && previewEnabled && (
        <div ref={tip} id={tipId} role="tooltip" className="cx-thread-tip">
          {item.title}
          <small>再次点按标题进入会话</small>
        </div>
      )}
    </li>
  );
}

export function CodexSidebar({
  mobile,
  sidebarRef,
  onNavigate,
  onClose,
  visible = true,
  presenceState,
  inert = false,
  searchRequest = 0,
  footer,
  device,
  workspaceNav,
}: {
  mobile: boolean;
  sidebarRef?: RefObject<HTMLElement | null>;
  /** The device switcher; the workspace shows one chosen device at a time. */
  device?: ReactNode;
  workspaceNav?: ReactNode;
  onNavigate?: () => void;
  onClose?: () => void;
  visible?: boolean;
  presenceState?: 'open' | 'closed';
  inert?: boolean;
  searchRequest?: number;
  footer?: ReactNode;
}) {
  const devices = useWorkspaceState(s => s.devices);
  const selection = useWorkspaceState(s => s.selection);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);

  // Strictly only Codex projects and threads in the Codex sidebar.
  const codexDevices = devices.map(device => ({
    ...device,
    codex: device.agents.find(agent => agent.id === 'codex'),
  }));

  const selectedAgent = codexDevices.find(d => d.id === selection?.deviceId)?.codex;
  const selectedProject = sidebarProjects(selectedAgent?.items || []).find(([, project]) =>
    project.items.some(item => item.id === selection?.sessionId),
  );
  const selectedKey = selectedProject && `${selection?.deviceId}/codex/${selectedProject[0]}`;
  const selectedIndex = selectedProject?.[1].items.filter(item => item.kind !== 'project').findIndex(item => item.id === selection?.sessionId) ?? -1;

  useEffect(() => {
    if (!selectedKey) return;
    setCollapsed(previous => {
      const next = new Set(previous);
      next.delete(selectedKey);
      return next;
    });
    if (selectedIndex >= 5) setExpanded(previous => new Set(previous).add(selectedKey));
  }, [selectedKey, selection?.sessionId, selectedIndex]);

  useEffect(() => {
    if (searchRequest) setSearching(true);
  }, [searchRequest]);

  useEffect(() => {
    if (searching && visible) searchRef.current?.focus();
  }, [searching, visible, searchRequest]);

  const toggle = (setter: typeof setCollapsed, key: string) =>
    setter(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const q = query.trim().toLocaleLowerCase();
  const matchesQuery = (item: AgentItem) => !q || `${item.title} ${item.project}`.toLocaleLowerCase().includes(q);
  const anyMatches = codexDevices.some(d => d.codex?.items.some(matchesQuery));

  return (
    <aside
      ref={sidebarRef}
      id="codex-directory"
      className="cx-sidebar"
      aria-label="Codex 项目与会话"
      hidden={!visible}
      data-state={presenceState}
      inert={inert || undefined}
      onClick={event => {
        if ((event.target as HTMLElement).closest('a')) onNavigate?.();
      }}
    >
      <header className="cx-sidebar-header">
        <Link to="/codex" className="cx-brand">Codex</Link>
        <div className="cx-sidebar-actions">
          <button
            ref={searchBtnRef}
            type="button"
            className={`icon-button${searching ? ' selected' : ''}`}
            aria-label="搜索项目和会话"
            title="搜索（⌘ / Ctrl + K）"
            aria-expanded={searching}
            onClick={() => {
              if (searching) setQuery('');
              setSearching(value => !value);
            }}
          >
            <Icon name="search" size={18} />
          </button>
          <button type="button" className="icon-button cx-drawer-close" aria-label="关闭项目栏" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>
      </header>

      {workspaceNav}
      {device && <div className="cx-device-row">{device}</div>}

      <Link to="/codex" className="cx-new-chat">
        <Icon name="compose" size={18} />
        <span>新聊天</span>
      </Link>

      {searching && (
        <div className="cx-search-box">
          <Icon name="search" size={15} />
          <input
            ref={searchRef}
            type="search"
            aria-label="搜索项目和会话"
            placeholder="搜索项目和聊天"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setQuery('');
                setSearching(false);
                searchBtnRef.current?.focus();
              }
            }}
          />
        </div>
      )}

      <div className="cx-sidebar-scroll">
        <h2 className="cx-section-label">项目</h2>
        {!devices.length && (
          <p className="cx-sidebar-empty" role="status">
            等待客户端上线
          </p>
        )}
        {q && devices.length > 0 && !anyMatches && (
          <p className="cx-sidebar-empty" role="status">
            没有匹配的 Codex 项目或会话
          </p>
        )}
        {codexDevices.map(device => {
          const codex = device.codex;
          return (
            <section key={device.id} className="cx-device-group" aria-label={device.name}>
              {codexDevices.length > 1 && <h3 className="cx-device-name">{device.name}</h3>}
              {!codex?.items.length && devices.length > 0 && <p className="cx-sidebar-empty">尚未共享 Codex 项目</p>}
              {codex &&
                sidebarProjects(codex.items).map(([key, project]) => {
                  const matches = project.items.filter(matchesQuery);
                  if (!matches.length) return null;
                  const id = `${device.id}/codex/${key}`;
                  const create = project.items.find(item => item.kind === 'project');
                  const chats = matches.filter(item => item.kind !== 'project');
                  const open = Boolean(q) || (chats.length ? !collapsed.has(id) : expanded.has(id));
                  const shown = expanded.has(id) || q ? chats : chats.slice(0, 5);
                  return (
                    <section className="cx-project-group" key={key}>
                      <div className="cx-project-row">
                        <button
                          type="button"
                          className="cx-project-toggle"
                          aria-expanded={open}
                          title={project.name}
                          onClick={() => toggle(chats.length ? setCollapsed : setExpanded, id)}
                        >
                          <Icon name="folder" size={16} />
                          <span>{project.name}</span>
                          <Icon name="chevron" size={12} className={`cx-project-chevron${open ? ' open' : ''}`} />
                        </button>
                        {create && (
                          <Link
                            className="cx-project-add icon-button"
                            aria-label={`在 ${project.name} 新建会话`}
                            title={`在 ${project.name} 新建会话`}
                            to={codexPath(device.id, create.id)}
                          >
                            <Icon name="plus" size={15} />
                          </Link>
                        )}
                      </div>
                      {open && (
                        <>
                          {shown.length > 0 && (
                            <ul className="cx-thread-list">
                              {shown.map(item => (
                                <SessionRow key={item.id} device={device.id} item={item} previewEnabled={mobile && visible} />
                              ))}
                            </ul>
                          )}
                          {chats.length > 5 && !q && (
                            <button type="button" className="cx-show-more" onClick={() => toggle(setExpanded, id)}>
                              {expanded.has(id) ? '收起显示' : '展开显示'}
                            </button>
                          )}
                          {!chats.length && <p className="cx-project-empty">暂无会话</p>}
                        </>
                      )}
                    </section>
                  );
                })}
            </section>
          );
        })}
      </div>
      {footer && <footer className="cx-sidebar-footer">{footer}</footer>}
    </aside>
  );
}

export function CodexWelcome() {
  const devices = useWorkspaceState(s => s.devices);
  const projects = devices.flatMap(device =>
    device.agents
      .filter(agent => agent.id === 'codex')
      .flatMap(agent => [...groupProjects(agent.items).values()].flatMap(project =>
        project.items.filter(item => item.kind === 'project').map(item => ({ device, item, updatedAt: project.updatedAt })),
      )),
  ).sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <section className="cx-welcome">
      <div className="cx-welcome-mark" aria-hidden="true">
        <Icon name="codex" size={38} />
      </div>
      <h1>今天想完成什么？</h1>
      <p>选择一个 Codex 项目，直接开始对话或查看共享历史。</p>
      {projects.length ? (
        <div className="cx-welcome-projects">
          {projects.map(({ device, item }) => (
            <Link key={`${device.id}/${item.id}`} to={codexPath(device.id, item.id)} className="cx-welcome-card">
              <Icon name="folder" size={18} />
              <span>{item.project}</span>
              {devices.length > 1 && <small>{device.name}</small>}
              <Icon name="chevron" size={15} />
            </Link>
          ))}
        </div>
      ) : (
        <p className="cx-welcome-muted">从左侧项目栏选择聊天，或在电脑上的 LinkDeck 客户端勾选要共享的 Codex 项目。</p>
      )}
    </section>
  );
}
