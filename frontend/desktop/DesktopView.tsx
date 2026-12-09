import type { ComponentProps, ReactNode } from 'react';
export interface DesktopViewBindings {
"tab-browser"?: ComponentProps<'button'>;
"panel-browser"?: ComponentProps<'section'>;
"overview-browser-pill"?: ComponentProps<'span'>;
"overview-browser-meta"?: ComponentProps<'p'>;
"overview-browser-detail"?: ComponentProps<'p'>;
"jump-browser"?: ComponentProps<'button'>;
"tab-about"?: ComponentProps<'button'>;
"panel-about"?: ComponentProps<'section'>;
"codex-write"?: ComponentProps<'input'>;
"codex-remote-enabled"?: ComponentProps<'input'>;
"codex-remote-label"?: ComponentProps<'span'>;
"codex-remote-status"?: ComponentProps<'p'>;
"codex-connect-backend"?: ComponentProps<'button'>;
"codex-mode-label"?: ComponentProps<'span'>;
"codex-mode-note"?: ComponentProps<'p'>;
"codex-mode-status"?: ComponentProps<'p'>;
"surface-badge"?: ComponentProps<'span'>;
"overall-pill"?: ComponentProps<'span'>;
"theme-toggle"?: ComponentProps<'button'>;
"bridge-status"?: ComponentProps<'span'>;
"relay-status"?: ComponentProps<'span'>;
"pipeline-diagram"?: ComponentProps<'div'>;
"node-iterm"?: ComponentProps<'div'>;
"nav-terminal-label"?: ComponentProps<'span'>;
"pipe-terminal-title"?: ComponentProps<'span'>;
"overview-term-title"?: ComponentProps<'h3'>;
"overview-term-subtitle"?: ComponentProps<'small'>;
"adapter-terminal"?: ComponentProps<'span'>;
"tip-terminal"?: ComponentProps<'li'>;
"node-agent"?: ComponentProps<'div'>;
"link-left"?: ComponentProps<'div'>;
"link-right"?: ComponentProps<'div'>;
"node-relay"?: ComponentProps<'div'>;
"detail"?: ComponentProps<'p'>;
"connect-form"?: ComponentProps<'form'>;
"token-saved-badge"?: ComponentProps<'span'>;
"server-url"?: ComponentProps<'input'>;
"copy-url"?: ComponentProps<'button'>;
"device-name"?: ComponentProps<'input'>;
"client-token"?: ComponentProps<'input'>;
"toggle-token"?: ComponentProps<'button'>;
"connect"?: ComponentProps<'button'>;
"connect-label"?: ComponentProps<'span'>;
"connect-kbd"?: ComponentProps<'span'>;
"retry"?: ComponentProps<'button'>;
"disconnect"?: ComponentProps<'button'>;
"error"?: ComponentProps<'p'>;
"tab-overview"?: ComponentProps<'button'>;
"tab-agent"?: ComponentProps<'button'>;
"agent-tab-count"?: ComponentProps<'span'>;
"tab-terminal"?: ComponentProps<'button'>;
"session-count"?: ComponentProps<'span'>;
"tab-access"?: ComponentProps<'button'>;
"access-tab-count"?: ComponentProps<'span'>;
"tab-connection"?: ComponentProps<'button'>;
"connection-nav-dot"?: ComponentProps<'span'>;
"client-shell"?: ComponentProps<'main'>;
"desktop-sidebar"?: ComponentProps<'aside'>;
"sidebar-resizer"?: ComponentProps<'div'>;
"sidebar-toggle"?: ComponentProps<'button'>;
"sidebar-status-btn"?: ComponentProps<'button'>;
"sidebar-server-hint"?: ComponentProps<'span'>;
"workspace-heading"?: ComponentProps<'h2'>;
"workspace-subtitle"?: ComponentProps<'span'>;
"jump-overview"?: ComponentProps<'button'>;
"jump-connection"?: ComponentProps<'button'>;
"panel-overview"?: ComponentProps<'section'>;
"overview-codex-notice"?: ComponentProps<'div'>;
"overview-codex-notice-title"?: ComponentProps<'strong'>;
"overview-codex-notice-desc"?: ComponentProps<'p'>;
"overview-codex-action"?: ComponentProps<'button'>;
"overview-agent-subtitle"?: ComponentProps<'small'>;
"overview-agent-pill"?: ComponentProps<'span'>;
"overview-agent-meta"?: ComponentProps<'div'>;
"overview-agent-detail"?: ComponentProps<'p'>;
"jump-agent"?: ComponentProps<'button'>;
"overview-term-pill"?: ComponentProps<'span'>;
"overview-term-meta"?: ComponentProps<'p'>;
"overview-term-preview"?: ComponentProps<'div'>;
"jump-terminal"?: ComponentProps<'button'>;
"overview-access-note"?: ComponentProps<'p'>;
"overview-write-pill"?: ComponentProps<'span'>;
"overview-url"?: ComponentProps<'code'>;
"overview-copy-url"?: ComponentProps<'button'>;
"identity-card"?: ComponentProps<'section'>;
"regenerate-device-id"?: ComponentProps<'button'>;
"device-id"?: ComponentProps<'code'>;
"copy-device-id"?: ComponentProps<'button'>;
"device-password"?: ComponentProps<'code'>;
"toggle-password"?: ComponentProps<'button'>;
"copy-password"?: ComponentProps<'button'>;
"password-form"?: ComponentProps<'form'>;
"password-input"?: ComponentProps<'input'>;
"password-save"?: ComponentProps<'button'>;
"password-cancel"?: ComponentProps<'button'>;
"identity-actions"?: ComponentProps<'div'>;
"edit-password"?: ComponentProps<'button'>;
"random-password"?: ComponentProps<'button'>;
"identity-status"?: ComponentProps<'p'>;
"panel-agent"?: ComponentProps<'section'>;
"agent-roster-count"?: ComponentProps<'span'>;
"select-agent-antigravity"?: ComponentProps<'button'>;
"agent-card-agy-pill"?: ComponentProps<'span'>;
"agent-card-agy-meta"?: ComponentProps<'div'>;
"select-agent-codex"?: ComponentProps<'button'>;
"agent-card-codex-pill"?: ComponentProps<'span'>;
"agent-card-codex-meta"?: ComponentProps<'div'>;
"agent-pane-antigravity"?: ComponentProps<'div'>;
"agent-pane-codex"?: ComponentProps<'div'>;
"agy-pane-pill"?: ComponentProps<'span'>;
"codex-pane-pill"?: ComponentProps<'span'>;
"session-write-note"?: ComponentProps<'small'>;
"session-write"?: ComponentProps<'input'>;
"agy-detail"?: ComponentProps<'p'>;
"agent-dirty-bar"?: ComponentProps<'div'>;
"apply-agent-changes"?: ComponentProps<'button'>;
"projects-count"?: ComponentProps<'span'>;
"toggle-all-projects"?: ComponentProps<'button'>;
"agy-projects"?: ComponentProps<'div'>;
"codex-count"?: ComponentProps<'span'>;
"refresh-codex"?: ComponentProps<'button'>;
"codex-detail"?: ComponentProps<'p'>;
"codex-projects"?: ComponentProps<'div'>;
"plugins-count"?: ComponentProps<'span'>;
"refresh-plugins"?: ComponentProps<'button'>;
"plugins-capability-summary"?: ComponentProps<'p'>;
"agy-plugins"?: ComponentProps<'div'>;
"panel-terminal"?: ComponentProps<'section'>;
"session-filter"?: ComponentProps<'input'>;
"filter-clear"?: ComponentProps<'button'>;
"terminal-filter-summary"?: ComponentProps<'span'>;
"session-list"?: ComponentProps<'div'>;
"panel-access"?: ComponentProps<'section'>;
"access-web-count"?: ComponentProps<'span'>;
"access-webs"?: ComponentProps<'div'>;
"access-block-count"?: ComponentProps<'span'>;
"access-blocklist"?: ComponentProps<'div'>;
"access-status"?: ComponentProps<'p'>;
"panel-connection"?: ComponentProps<'section'>;
"toast-region"?: ComponentProps<'div'>;
}
// Preserve the established element order, IDs and classes; behavior is supplied by the page.
export type DesktopViewContent = Partial<Record<keyof DesktopViewBindings | 'terminal-sources', ReactNode>>;
export function DesktopView({ bindings = {}, content = {}, windowControls }: { bindings?: DesktopViewBindings; content?: DesktopViewContent; windowControls?: ReactNode }) {
return <><main className={"client-shell"} data-sidebar-collapsed={"true"} {...bindings["client-shell"]}><aside id={"desktop-sidebar"} className={"sidebar-rail"} {...bindings["desktop-sidebar"]}><div className={"sidebar-brand"}>{windowControls}<h1 className={"wordmark"}><span className={"brand-mark"} aria-hidden={"true"}></span>
<span className={"brand-copy"}><span className={"brand-name"}>{"LinkDeck"}</span>
<span id={"surface-badge"} className={"surface-badge"} {...bindings["surface-badge"]}>{content["surface-badge"] ?? <>{"Mac 桥接端"}</>}</span>
</span>
</h1>
</div>
<nav className={"channel-tabs sidebar-nav"} role={"tablist"} aria-label={"本地通道视图"}><button type={"button"} id={"tab-overview"} className={"channel-tab"} role={"tab"} data-tab={"overview"} aria-selected={"true"} aria-controls={"panel-overview"} {...bindings["tab-overview"]}>{content["tab-overview"] ?? <><svg className={"icon nav-icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><rect x={"3"} y={"3"} width={"7"} height={"9"} rx={"2"}></rect>
<rect x={"14"} y={"3"} width={"7"} height={"5"} rx={"2"}></rect>
<rect x={"14"} y={"12"} width={"7"} height={"9"} rx={"2"}></rect>
<rect x={"3"} y={"16"} width={"7"} height={"5"} rx={"2"}></rect>
</svg>
<span className={"nav-label"}>{"总览"}</span>
</>}</button>
<button type={"button"} id={"tab-agent"} className={"channel-tab"} role={"tab"} data-tab={"agent"} aria-selected={"false"} aria-controls={"panel-agent"} {...bindings["tab-agent"]}>{content["tab-agent"] ?? <><svg className={"icon nav-icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><path d={"M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8Z"}></path>
<path d={"M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9Z"}></path>
</svg>
<span className={"nav-label"}>{"Agent"}</span>
<span id={"agent-tab-count"} className={"tab-chip"} {...bindings["agent-tab-count"]}>{content["agent-tab-count"] ?? <>{"2"}</>}</span>
</>}</button>
<button type={"button"} id={"tab-terminal"} className={"channel-tab"} role={"tab"} data-tab={"terminal"} aria-selected={"false"} aria-controls={"panel-terminal"} {...bindings["tab-terminal"]}>{content["tab-terminal"] ?? <><svg className={"icon nav-icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"3"}></rect>
<path d={"m7.5 10 3 2.5-3 2.5M12.5 15h4"}></path>
</svg>
<span id={"nav-terminal-label"} className={"nav-label"} {...bindings["nav-terminal-label"]}>{content["nav-terminal-label"] ?? <>{"iTerm2"}</>}</span>
<span id={"session-count"} className={"tab-chip"} {...bindings["session-count"]}>{content["session-count"] ?? <>{"0"}</>}</span>
</>}</button>
<button type={"button"} id={"tab-access"} className={"channel-tab"} role={"tab"} data-tab={"access"} aria-selected={"false"} aria-controls={"panel-access"} {...bindings["tab-access"]}>{content["tab-access"] ?? <><svg className={"icon nav-icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><path d={"M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6Z"}></path>
<path d={"m9 12 2 2 4-4"}></path>
</svg>
<span className={"nav-label"}>{"远程访问"}</span>
<span id={"access-tab-count"} className={"tab-chip"} {...bindings["access-tab-count"]}>{content["access-tab-count"] ?? <>{"0"}</>}</span>
</>}</button>
<button type={"button"} id={"tab-connection"} className={"channel-tab"} role={"tab"} data-tab={"connection"} aria-selected={"false"} aria-controls={"panel-connection"} {...bindings["tab-connection"]}>{content["tab-connection"] ?? <><svg className={"icon nav-icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><path d={"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"}></path>
<path d={"M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"}></path>
</svg>
<span className={"nav-label"}>{"连接设置"}</span>
<span id={"connection-nav-dot"} className={"nav-status-dot"} aria-hidden={"true"} {...bindings["connection-nav-dot"]}>{content["connection-nav-dot"] ?? <></>}</span>
</>}</button>
<button type="button" id="tab-browser" className="channel-tab" role="tab" data-tab="browser" aria-selected="false" aria-controls="panel-browser" {...bindings["tab-browser"]}><svg className="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18" /></svg><span className="nav-label">浏览器</span></button>
<button type="button" id="tab-about" className="channel-tab" role="tab" data-tab="about" aria-selected="false" aria-controls="panel-about" {...bindings["tab-about"]}><svg className="icon nav-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7v1" /></svg><span className="nav-label">关于</span></button>
</nav>
<div className={"sidebar-footer"}><button type={"button"} id={"sidebar-status-btn"} className={"sidebar-status-card"} title={"管理中转服务连接"} {...bindings["sidebar-status-btn"]}>{content["sidebar-status-btn"] ?? <><span id={"overall-pill"} className={"status-pill"} role={"status"} {...bindings["overall-pill"]}>{content["overall-pill"] ?? <>{"等待连接"}</>}</span>
<span id={"sidebar-server-hint"} className={"sidebar-server-hint"} {...bindings["sidebar-server-hint"]}>{content["sidebar-server-hint"] ?? <>{"127.0.0.1:8787"}</>}</span>
</>}</button>
</div>
</aside>
<div id={"sidebar-resizer"} className={"sidebar-resizer"} role={"separator"} aria-orientation={"vertical"} aria-controls={"desktop-sidebar"} aria-label={"调整左侧栏宽度"} tabIndex={0} title={"拖动调整宽度，向左拖到底可收起为图标栏；双击恢复默认"} {...bindings["sidebar-resizer"]}>{content["sidebar-resizer"] ?? <></>}</div>
<section className={"workspace-column"}><header className={"workspace-header"}><div className={"workspace-title-wrap"}><button type={"button"} id={"sidebar-toggle"} className={"btn-icon btn-ghost sidebar-toggle-btn"} aria-label={"展开左侧导航栏"} aria-controls={"desktop-sidebar"} aria-expanded={"false"} title={"收起或展开侧边栏 (⌘B)"} {...bindings["sidebar-toggle"]}>{content["sidebar-toggle"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"} aria-hidden={"true"}><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"3"}></rect>
<line x1={"9"} y1={"4"} x2={"9"} y2={"20"}></line>
</svg>
</>}</button>
<h2 id={"workspace-heading"} {...bindings["workspace-heading"]}>{content["workspace-heading"] ?? <>{"总览"}</>}</h2>
<span id={"workspace-subtitle"} className={"workspace-subtitle"} {...bindings["workspace-subtitle"]}>{content["workspace-subtitle"] ?? <>{"统一桥接 iTerm2、Agent 与远程插件"}</>}</span>
</div>
<div className={"workspace-header-actions"}><button type={"button"} id={"jump-overview"} className={"header-pill-btn"} hidden {...bindings["jump-overview"]}>{content["jump-overview"] ?? <>{"返回总览"}</>}</button>
<button type={"button"} id={"jump-connection"} className={"header-pill-btn"} {...bindings["jump-connection"]}>{content["jump-connection"] ?? <>{"连接设置"}</>}
</button>
<button type={"button"} id={"theme-toggle"} className={"btn-icon btn-ghost theme-pill-btn"} aria-label={"切换深色或浅色主题"} title={"切换主题"} {...bindings["theme-toggle"]}>{content["theme-toggle"] ?? <><svg className={"icon icon-sun"} viewBox={"0 0 24 24"}><circle cx={"12"} cy={"12"} r={"4"}></circle>
<path d={"M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"}></path>
</svg>
<svg className={"icon icon-moon"} viewBox={"0 0 24 24"} {...{ hidden: true }}><path d={"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"}></path>
</svg>
</>}</button>
</div>
</header>
<div className={"workspace-body"}><section id={"panel-overview"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-overview"} {...bindings["panel-overview"]}>{content["panel-overview"] ?? <><div id={"overview-codex-notice"} className={"overview-notice"} role={"status"} hidden {...bindings["overview-codex-notice"]}>{content["overview-codex-notice"] ?? <><span className={"overview-notice-icon"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><path d={"M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"}></path>
<line x1={"12"} y1={"9"} x2={"12"} y2={"13"}></line>
<line x1={"12"} y1={"17"} x2={"12.01"} y2={"17"}></line>
</svg>
</span>
<div className={"overview-notice-copy"}><strong id={"overview-codex-notice-title"} {...bindings["overview-codex-notice-title"]}>{content["overview-codex-notice-title"] ?? <>{"Codex App 直连未启用"}</>}</strong>
<p id={"overview-codex-notice-desc"} {...bindings["overview-codex-notice-desc"]}>{content["overview-codex-notice-desc"] ?? <>{"启用 App 直连后，远程工作台可新建和继续 Codex 会话。"}</>}</p>
</div>
<button type={"button"} id={"overview-codex-action"} className={"overview-notice-btn"} {...bindings["overview-codex-action"]}>{content["overview-codex-action"] ?? <>{"去开启"}</>}</button>
</>}</div>
<div className={"pipeline-card"}><div className={"pipeline-header"}><div className={"pipeline-title-group"}><h3>{"桥接链路"}</h3>
<p id={"detail"} className={"detail"} role={"status"} {...bindings["detail"]}>{content["detail"] ?? <>{"正在读取配置…"}</>}</p>
</div>
<div className={"status-pills"}><span id={"bridge-status"} className={"status-pill"} {...bindings["bridge-status"]}>{content["bridge-status"] ?? <>{"iTerm2 未连接"}</>}</span>
<span id={"relay-status"} className={"status-pill"} {...bindings["relay-status"]}>{content["relay-status"] ?? <>{"服务 未连接"}</>}</span>
</div>
</div>
<div id={"pipeline-diagram"} className={"pipeline-diagram"} data-phase={"idle"} aria-hidden={"true"} {...bindings["pipeline-diagram"]}><div className={"pipe-sources"}><div id={"node-iterm"} className={"pipe-node pipe-source"} {...bindings["node-iterm"]}>{content["node-iterm"] ?? <><span className={"pipe-dot"}></span>
<span id={"pipe-terminal-title"} className={"pipe-title"} {...bindings["pipe-terminal-title"]}>{content["pipe-terminal-title"] ?? <>{"iTerm2"}</>}</span>
</>}</div>
<div id={"node-agent"} className={"pipe-node pipe-source"} {...bindings["node-agent"]}>{content["node-agent"] ?? <><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"Agent"}</span>
</>}</div>
</div>
<div id={"link-left"} className={"pipe-link"} {...bindings["link-left"]}>{content["link-left"] ?? <><span className={"pipe-beam"}></span>
<span className={"pipe-packet"}></span>
<span className={"pipe-packet"}></span>
<span className={"pipe-packet is-reverse"}></span>
</>}</div>
<div className={"pipe-node online pipe-hub"}><span className={"pipe-ripple"}></span>
<span className={"pipe-ripple"}></span>
<span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"LinkDeck"}</span>
</div>
<div id={"link-right"} className={"pipe-link"} {...bindings["link-right"]}>{content["link-right"] ?? <><span className={"pipe-beam"}></span>
<span className={"pipe-packet"}></span>
<span className={"pipe-packet"}></span>
<span className={"pipe-packet is-reverse"}></span>
</>}</div>
<div id={"node-relay"} className={"pipe-node"} {...bindings["node-relay"]}>{content["node-relay"] ?? <><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"中转服务"}</span>
</>}</div>
</div>
</div>
<section id={"identity-card"} className={"identity-card"} aria-labelledby={"identity-title"} {...bindings["identity-card"]}>{content["identity-card"] ?? <><div className={"identity-head"}><div><h3 id={"identity-title"}>{"本机设备 ID 与访问密码"}</h3>
<p className={"identity-note"}>{"在 Web 端点「添加客户端」，填写下面的设备 ID 和访问密码即可远程连接这台设备。"}</p>
</div>
<button type={"button"} id={"regenerate-device-id"} className={"btn-ghost mini-btn"} title={"本机是从其他机器复制或克隆时使用"} {...bindings["regenerate-device-id"]}>{content["regenerate-device-id"] ?? <>{"重新生成 ID"}</>}</button>
</div>
<div className={"identity-grid"}><div className={"identity-field"}><span className={"identity-label"}>{"设备 ID"}</span>
<div className={"identity-value-row"}><code id={"device-id"} className={"identity-value"} {...bindings["device-id"]}>{content["device-id"] ?? <>{"—"}</>}</code>
<button type={"button"} id={"copy-device-id"} className={"btn-ghost btn-icon"} aria-label={"复制设备 ID"} title={"复制设备 ID"} {...bindings["copy-device-id"]}>{content["copy-device-id"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"9"} y={"9"} width={"13"} height={"13"} rx={"2"}></rect>
<path d={"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"}></path>
</svg>
</>}</button>
</div>
</div>
<div className={"identity-field"}><span className={"identity-label"}>{"访问密码"}</span>
<div className={"identity-value-row"}><code id={"device-password"} className={"identity-value"} {...bindings["device-password"]}>{content["device-password"] ?? <>{"••••••••"}</>}</code>
<button type={"button"} id={"toggle-password"} className={"btn-ghost btn-icon"} aria-label={"显示访问密码"} aria-pressed={"false"} title={"显示或隐藏访问密码"} {...bindings["toggle-password"]}>{content["toggle-password"] ?? <><svg className={"icon icon-eye"} viewBox={"0 0 24 24"}><path d={"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"}></path>
<circle cx={"12"} cy={"12"} r={"3"}></circle>
</svg>
</>}</button>
<button type={"button"} id={"copy-password"} className={"btn-ghost btn-icon"} aria-label={"复制访问密码"} title={"复制访问密码"} {...bindings["copy-password"]}>{content["copy-password"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"9"} y={"9"} width={"13"} height={"13"} rx={"2"}></rect>
<path d={"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"}></path>
</svg>
</>}</button>
</div>
</div>
</div>
<form id={"password-form"} className={"identity-form"} hidden {...bindings["password-form"]}>{content["password-form"] ?? <><label htmlFor={"password-input"}>{"新的访问密码"}</label>
<input id={"password-input"} type={"text"} autoComplete={"new-password"} spellCheck={false} minLength={8} maxLength={128} placeholder={"8–128 个字符，首尾不能有空格"} required {...bindings["password-input"]} /><div className={"actions"}><button type={"submit"} id={"password-save"} className={"primary"} {...bindings["password-save"]}>{content["password-save"] ?? <>{"保存密码"}</>}</button>
<button type={"button"} id={"password-cancel"} {...bindings["password-cancel"]}>{content["password-cancel"] ?? <>{"取消"}</>}</button>
</div>
</>}</form>
<div id={"identity-actions"} className={"identity-actions"} {...bindings["identity-actions"]}>{content["identity-actions"] ?? <><button type={"button"} id={"edit-password"} className={"btn-ghost"} {...bindings["edit-password"]}>{content["edit-password"] ?? <>{"修改密码"}</>}</button>
<button type={"button"} id={"random-password"} className={"btn-ghost"} {...bindings["random-password"]}>{content["random-password"] ?? <>{"随机生成新密码"}</>}</button>
</>}</div>
<p id={"identity-status"} className={"panel-card-note"} role={"status"} {...bindings["identity-status"]}>{content["identity-status"] ?? <>{"修改密码或重新生成 ID 后，使用旧凭据的 Web 页面会立即断开。"}</>}</p>
</>}</section>
<div className={"channel-grid"}><article className={"channel-card is-agent"}><div className={"channel-card-head"}><div className={"channel-card-title"}><span className={"channel-icon is-agent"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><path d={"M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8Z"}></path>
<path d={"M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9Z"}></path>
</svg>
</span>
<div><h3>{"AI Agent"}</h3>
<small id={"overview-agent-subtitle"} {...bindings["overview-agent-subtitle"]}>{content["overview-agent-subtitle"] ?? <>{"2 个已接入 Agent"}</>}</small>
</div>
</div>
<span id={"overview-agent-pill"} className={"status-pill"} {...bindings["overview-agent-pill"]}>{content["overview-agent-pill"] ?? <>{"待配置"}</>}</span>
</div>
<div id={"overview-agent-meta"} className={"overview-agent-list"} {...bindings["overview-agent-meta"]}>{content["overview-agent-meta"] ?? <><span className={"stat-chip"}>{"Antigravity 读取中"}</span>
<span className={"stat-chip"}>{"Codex 读取中"}</span>
</>}</div>
<p id={"overview-agent-detail"} className={"channel-desc"} {...bindings["overview-agent-detail"]}>{content["overview-agent-detail"] ?? <>{"选择需要共享给移动端的项目、插件面板与对话写入权限。"}</>}</p>
<div className={"channel-card-foot"}><button type={"button"} id={"jump-agent"} className={"channel-link-btn"} {...bindings["jump-agent"]}>{content["jump-agent"] ?? <>{"管理共享与权限"}</>}</button>
</div>
</article>
<article className={"channel-card is-terminal"}><div className={"channel-card-head"}><div className={"channel-card-title"}><span className={"channel-icon is-terminal"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"3"}></rect>
<path d={"m7.5 10 3 2.5-3 2.5M12.5 15h4"}></path>
</svg>
</span>
<div><h3 id={"overview-term-title"} {...bindings["overview-term-title"]}>{content["overview-term-title"] ?? <>{"iTerm2"}</>}</h3>
<small id={"overview-term-subtitle"} {...bindings["overview-term-subtitle"]}>{content["overview-term-subtitle"] ?? <>{"窗口、标签页与分屏"}</>}</small>
</div>
</div>
<span id={"overview-term-pill"} className={"status-pill"} {...bindings["overview-term-pill"]}>{content["overview-term-pill"] ?? <>{"未连接"}</>}</span>
</div>
<p id={"overview-term-meta"} className={"channel-metric"} {...bindings["overview-term-meta"]}>{content["overview-term-meta"] ?? <>{"等待发现 iTerm2 会话"}</>}</p>
<div id={"overview-term-preview"} className={"channel-preview"} {...bindings["overview-term-preview"]}>{content["overview-term-preview"] ?? <><span className={"preview-empty"}>{"连接服务并授权 iTerm2 后，此处展示活跃标签页摘要。"}</span>
</>}</div>
<div className={"channel-card-foot"}><button type={"button"} id={"jump-terminal"} className={"channel-link-btn"} {...bindings["jump-terminal"]}>{content["jump-terminal"] ?? <>{"查看全部会话"}</>}</button>
</div>
</article>
<article className="channel-card is-browser">
  <div className="channel-card-head"><div className="channel-card-title">
    <span className="channel-icon is-browser" aria-hidden="true"><svg className="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18" /></svg></span>
    <div><h3>浏览器</h3><small>接入本机 Chrome，远程查看和操作现有标签页</small></div>
  </div><span id="overview-browser-pill" className="status-pill" {...bindings["overview-browser-pill"]}>{content["overview-browser-pill"] ?? '未开启'}</span></div>
  <p id="overview-browser-meta" className="channel-metric" {...bindings["overview-browser-meta"]}>{content["overview-browser-meta"] ?? '一键接入正在使用的 Chrome'}</p>
  <p id="overview-browser-detail" className="channel-desc" {...bindings["overview-browser-detail"]}>{content["overview-browser-detail"] ?? '自动检测并引导开启，在 Chrome 中允许后即可远程访问。'}</p>
  <div className="channel-card-foot"><button type="button" id="jump-browser" className="channel-link-btn" {...bindings["jump-browser"]}>{content["jump-browser"] ?? '打开浏览器面板'}</button></div>
</article>
</div>
<section className={"access-card"}><div className={"access-card-main"}><div><h3>{"远程工作台入口"}</h3>
<p id={"overview-access-note"} {...bindings["overview-access-note"]}>{content["overview-access-note"] ?? <>{"在手机或任意浏览器打开下方地址，用本机设备 ID 和访问密码添加后，即可访问已授权的 iTerm2 会话与 Agent。"}</>}</p>
</div>
<span id={"overview-write-pill"} className={"status-pill"} {...bindings["overview-write-pill"]}>{content["overview-write-pill"] ?? <>{"续聊未开启"}</>}</span>
</div>
<div className={"access-url-row"}><code id={"overview-url"} {...bindings["overview-url"]}>{content["overview-url"] ?? <>{"http://127.0.0.1:8787"}</>}</code>
<button type={"button"} id={"overview-copy-url"} className={"btn-ghost copy-url-btn"} {...bindings["overview-copy-url"]}>{content["overview-copy-url"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"9"} y={"9"} width={"13"} height={"13"} rx={"2"}></rect>
<path d={"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"}></path>
</svg>
<span>{"复制地址"}</span>
</>}</button>
</div>
</section>
<section className={"ecosystem-card"}><div className={"ecosystem-head"}><h3>{"通道架构"}</h3>
<span>{"统一加密中转 · 多端同步"}</span>
</div>
<div className={"adapter-pills"}><span className={"adapter-pill is-ready"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"Antigravity Agent"}<em>{"已接入"}</em>
</span>
<span id={"adapter-terminal"} className={"adapter-pill is-ready"} {...bindings["adapter-terminal"]}>{content["adapter-terminal"] ?? <><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"iTerm2"}<em>{"已接入"}</em>
</>}</span>
<span className={"adapter-pill is-planned"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"SSH 远程主机"}<em>{"规划中"}</em>
</span>
<span className={"adapter-pill is-ready"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"Codex"}<em>{"可选读写"}</em>
</span>
</div>
</section>
</>}</section>
<section id={"panel-agent"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-agent"} hidden {...bindings["panel-agent"]}>{content["panel-agent"] ?? <><div id={"agent-dirty-bar"} className={"dirty-bar"} hidden {...bindings["agent-dirty-bar"]}>{content["agent-dirty-bar"] ?? <><span>{"共享范围已调整，保存并重连后对远程工作台生效"}</span>
<button type={"button"} id={"apply-agent-changes"} className={"primary"} {...bindings["apply-agent-changes"]}>{content["apply-agent-changes"] ?? <>{"保存并重连"}</>}</button>
</>}</div>
<div className={"agent-roster"}><div className={"agent-roster-head"}><div className={"panel-card-title"}><h3>{"已接入 Agent"}</h3>
<span id={"agent-roster-count"} className={"count-chip"} {...bindings["agent-roster-count"]}>{content["agent-roster-count"] ?? <>{"2"}</>}</span>
</div>
<span className={"agent-roster-hint"}>{"按 Agent 独立管理权限、项目与连接"}</span>
</div>
<div className={"agent-roster-grid"} role={"tablist"} aria-label={"切换已接入的 Agent"}><button type={"button"} id={"select-agent-antigravity"} className={"agent-selector-card"} role={"tab"} aria-selected={"true"} aria-controls={"agent-pane-antigravity"} {...bindings["select-agent-antigravity"]}>{content["select-agent-antigravity"] ?? <><div className={"agent-card-top"}><div className={"agent-card-id"}><span className={"agent-avatar is-antigravity"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><path d={"M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8Z"}></path>
<path d={"M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9Z"}></path>
</svg>
</span>
<div className={"agent-card-titles"}><strong className={"agent-card-name"}>{"Antigravity"}</strong>
<small className={"agent-card-sub"}>{"本地 IDE 与 MCP 插件"}</small>
</div>
</div>
<span id={"agent-card-agy-pill"} className={"status-pill"} {...bindings["agent-card-agy-pill"]}>{content["agent-card-agy-pill"] ?? <>{"待配置"}</>}</span>
</div>
<div id={"agent-card-agy-meta"} className={"agent-card-metrics"} {...bindings["agent-card-agy-meta"]}>{content["agent-card-agy-meta"] ?? <><span className={"agent-metric-chip"}>{"项目 读取中"}</span>
<span className={"agent-metric-chip"}>{"插件 读取中"}</span>
</>}</div>
</>}</button>
<button type={"button"} id={"select-agent-codex"} className={"agent-selector-card"} role={"tab"} aria-selected={"false"} aria-controls={"agent-pane-codex"} {...bindings["select-agent-codex"]}>{content["select-agent-codex"] ?? <><div className={"agent-card-top"}><div className={"agent-card-id"}><span className={"agent-avatar is-codex"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><polyline points={"8 7 3 12 8 17"}></polyline>
<polyline points={"16 7 21 12 16 17"}></polyline>
<line x1={"14"} y1={"5"} x2={"10"} y2={"19"}></line>
</svg>
</span>
<div className={"agent-card-titles"}><strong className={"agent-card-name"}>{"Codex"}</strong>
<small className={"agent-card-sub"}>{"Codex App 直连会话"}</small>
</div>
</div>
<span id={"agent-card-codex-pill"} className={"status-pill"} {...bindings["agent-card-codex-pill"]}>{content["agent-card-codex-pill"] ?? <>{"检测中"}</>}</span>
</div>
<div id={"agent-card-codex-meta"} className={"agent-card-metrics"} {...bindings["agent-card-codex-meta"]}>{content["agent-card-codex-meta"] ?? <><span className={"agent-metric-chip"}>{"项目 读取中"}</span>
<span className={"agent-metric-chip"}>{"直连 检测中"}</span>
</>}</div>
</>}</button>
</div>
</div>
<div id={"agent-pane-antigravity"} className={"agent-detail-pane"} role={"tabpanel"} aria-labelledby={"select-agent-antigravity"} {...bindings["agent-pane-antigravity"]}>{content["agent-pane-antigravity"] ?? <><div className={"panel-card permission-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"Antigravity 会话权限"}</h3>
<span id={"agy-pane-pill"} className={"status-pill"} {...bindings["agy-pane-pill"]}>{content["agy-pane-pill"] ?? <>{"待配置"}</>}</span>
</div>
</div>
<div className={"session-permission"}><div className={"permission-copy"}><label htmlFor={"session-write"}>{"允许手机新建和续聊 Antigravity"}</label>
<small id={"session-write-note"} role={"status"} {...bindings["session-write-note"]}>{content["session-write-note"] ?? <>{"正在读取远程会话权限…"}</>}</small>
</div>
<input id={"session-write"} type={"checkbox"} role={"switch"} aria-describedby={"session-write-note"} disabled {...bindings["session-write"]} /></div>
<p id={"agy-detail"} className={"agy-status-line"} aria-live={"polite"} {...bindings["agy-detail"]}>{content["agy-detail"] ?? <></>}</p>
</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"共享 Antigravity 项目"}</h3>
<span id={"projects-count"} className={"count-chip"} {...bindings["projects-count"]}>{content["projects-count"] ?? <>{"0"}</>}</span>
</div>
<button type={"button"} id={"toggle-all-projects"} className={"btn-ghost mini-btn"} {...bindings["toggle-all-projects"]}>{content["toggle-all-projects"] ?? <>{"全选"}</>}</button>
</div>
<p className={"panel-card-note"}>{"默认全选。勾选项会同步到远程 Agent 工作台，支持查看历史、源码与实时输出。"}</p>
<div id={"agy-projects"} className={"choice-grid"} {...bindings["agy-projects"]}>{content["agy-projects"] ?? <></>}</div>
</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"共享 MCP 插件面板"}</h3>
<span id={"plugins-count"} className={"count-chip"} {...bindings["plugins-count"]}>{content["plugins-count"] ?? <>{"已勾选 0/0"}</>}</span>
</div>
<button type={"button"} id={"refresh-plugins"} className={"btn-ghost mini-btn"} {...bindings["refresh-plugins"]}>{content["refresh-plugins"] ?? <>{"刷新"}</>}</button>
</div>
<p className={"panel-card-note"}>{"勾选并连接后检测插件面板，勾选数量不代表可用面板数量。支持的面板会共享其原有页面与工具，手机可访问插件在本机可见的数据与操作。具体功能取决于插件所需的宿主能力。"}</p>
<p id={"plugins-capability-summary"} className={"plugin-capability-summary"} role={"status"} {...bindings["plugins-capability-summary"]}>{content["plugins-capability-summary"] ?? <>{"连接后检测面板能力"}</>}</p>
<div id={"agy-plugins"} className={"choice-grid"} {...bindings["agy-plugins"]}>{content["agy-plugins"] ?? <></>}</div>
</div>
</>}</div>
<div id={"agent-pane-codex"} className={"agent-detail-pane"} role={"tabpanel"} aria-labelledby={"select-agent-codex"} hidden {...bindings["agent-pane-codex"]}>{content["agent-pane-codex"] ?? <><div className={"panel-card codex-control-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"Codex 接入与权限"}</h3>
<span id={"codex-pane-pill"} className={"status-pill"} {...bindings["codex-pane-pill"]}>{content["codex-pane-pill"] ?? <>{"检测中"}</>}</span>
</div>
</div>
<div className={"setting-block"}><div className={"session-permission codex-mode-control"}><label htmlFor={"codex-remote-enabled"}>{"允许远程访问 Codex"}</label>
<span id={"codex-remote-label"} className={"status-pill"} role={"status"} {...bindings["codex-remote-label"]}>{content["codex-remote-label"] ?? "读取中…"}</span>
<input id={"codex-remote-enabled"} type={"checkbox"} role={"switch"} aria-describedby={"codex-remote-note codex-remote-label codex-remote-status"} disabled {...bindings["codex-remote-enabled"]} /></div>
<p id={"codex-remote-note"} className={"panel-card-note"}>{"开关立即作用于已保存的项目，无需重启 App。关闭后停止远程访问，本地任务继续运行；项目和写入设置保留。"}</p>
<p id={"codex-remote-status"} className={"panel-card-note"} role={"status"} {...bindings["codex-remote-status"]}>{content["codex-remote-status"] ?? <></>}</p>
</div>
<div className={"setting-block"}><div className={"session-permission codex-mode-control"}><span>{"App 直连入口"}</span>
<span id={"codex-mode-label"} className={"status-pill"} role={"status"} {...bindings["codex-mode-label"]}>{content["codex-mode-label"] ?? "检测中…"}</span>
<button id={"codex-connect-backend"} type={"button"} className={"btn-ghost mini-btn"} aria-describedby={"codex-mode-note codex-mode-status"} disabled {...bindings["codex-connect-backend"]}>{content["codex-connect-backend"] ?? "启用 App 直连"}</button></div>
<p id={"codex-mode-note"} className={"panel-card-note"}>{content["codex-mode-note"] ?? "首次启用会重启 App，中断运行中的任务，并打开仅限本机的控制入口。App 普通启动后可能需要再次启用；启用后请保存连接配置。"}</p>
<p id={"codex-mode-status"} className={"panel-card-note"} role={"status"} {...bindings["codex-mode-status"]}>{content["codex-mode-status"] ?? <></>}</p>
</div>
<div className={"setting-block"}><label className={"switch-row"}><input id={"codex-write"} type={"checkbox"} {...bindings["codex-write"]} />{"允许远程新建、续聊和修改会话（保存后生效）"}</label>
<p className={"panel-card-note"}>{"新建会话使用 App 当前选择的权限；已有会话保留原权限。"}</p>
<p id={"codex-detail"} className={"agy-status-line"} role={"status"} {...bindings["codex-detail"]}>{content["codex-detail"] ?? <></>}</p>
</div>
</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"共享 Codex 项目"}</h3>
<span id={"codex-count"} className={"count-chip"} {...bindings["codex-count"]}>{content["codex-count"] ?? <>{"0"}</>}</span>
</div>
<button type={"button"} id={"refresh-codex"} className={"btn-ghost mini-btn"} {...bindings["refresh-codex"]}>{content["refresh-codex"] ?? <>{"刷新"}</>}</button>
</div>
<p className={"panel-card-note"}>{"仅展示 Codex App 中已添加的项目，默认全选。启用 App 直连后，远程 Web 可查看并继续同一会话。"}</p>
<div id={"codex-projects"} className={"choice-grid"} {...bindings["codex-projects"]}>{content["codex-projects"] ?? <></>}</div>
</div>
</>}</div>
</>}</section>
<section id={"panel-terminal"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-terminal"} hidden {...bindings["panel-terminal"]}>{content["panel-terminal"] ?? <><div className={"terminal-toolbar"}>{content["terminal-sources"]}<div className={"session-filter-wrap"}><div className={"input-group has-leading"}><span className={"input-leading"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><circle cx={"11"} cy={"11"} r={"8"}></circle>
<line x1={"21"} y1={"21"} x2={"16.65"} y2={"16.65"}></line>
</svg>
</span>
<input id={"session-filter"} type={"search"} placeholder={"筛选窗口、标签或目录 (⌘K)"} aria-label={"筛选 iTerm2 会话"} {...bindings["session-filter"]} /><button type={"button"} id={"filter-clear"} className={"input-trailing"} aria-label={"清空筛选"} hidden {...bindings["filter-clear"]}>{content["filter-clear"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</div>
</div>
<span id={"terminal-filter-summary"} className={"terminal-summary"} {...bindings["terminal-filter-summary"]}>{content["terminal-filter-summary"] ?? <>{"等待同步"}</>}</span>
</div>
<div id={"session-list"} className={"session-list"} {...bindings["session-list"]}>{content["session-list"] ?? <><div className={"empty-panel"}><h3>{"尚未发现 iTerm2 会话"}</h3>
<p>{"点击「连接设置」中的连接服务后，将自动发现并同步 iTerm2 的所有窗口、标签页与分屏。"}</p>
</div>
</>}</div>
</>}</section>
<section id={"panel-access"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-access"} hidden {...bindings["panel-access"]}>{content["panel-access"] ?? <><div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"正在远程访问的浏览器"}</h3>
<span id={"access-web-count"} className={"count-chip"} {...bindings["access-web-count"]}>{content["access-web-count"] ?? <>{"0"}</>}</span>
</div>
</div>
<p className={"panel-card-note"}>{"同一浏览器的多个标签页合并为一项。浏览器、系统和屏幕由对方页面上报，仅用于识别；IP 与位置由中转服务离线解析记录。"}</p>
<div id={"access-webs"} className={"web-list"} aria-live={"polite"} {...bindings["access-webs"]}>{content["access-webs"] ?? <><div className={"empty-panel"}><h3>{"暂无远程访问"}</h3>
<p>{"有浏览器用本机设备 ID 和访问密码进入工作区后，会显示在这里。"}</p>
</div>
</>}</div>
</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"黑名单与禁止重连"}</h3>
<span id={"access-block-count"} className={"count-chip"} {...bindings["access-block-count"]}>{content["access-block-count"] ?? <>{"0"}</>}</span>
</div>
</div>
<p className={"panel-card-note"}>{"列表中的浏览器即使知道访问密码也无法连接本机。拉黑默认同时按浏览器指纹拦截，无痕窗口和清除数据后仍能识别；对方换用其他浏览器后识别不到，必要时请同时修改访问密码。"}</p>
<div id={"access-blocklist"} className={"web-list"} {...bindings["access-blocklist"]}>{content["access-blocklist"] ?? <><p className={"web-list-empty"}>{"黑名单为空"}</p>
</>}</div>
</div>
<p id={"access-status"} className={"panel-card-note"} role={"status"} {...bindings["access-status"]}>{content["access-status"] ?? <></>}</p>
</>}</section>
<section id={"panel-connection"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-connection"} hidden {...bindings["panel-connection"]}>{content["panel-connection"] ?? <><form id={"connect-form"} className={"connect-card"} {...bindings["connect-form"]}>{content["connect-form"] ?? <><div className={"card-title-row"}><h3>{"服务连接"}</h3>
<span id={"token-saved-badge"} className={"saved-badge"} hidden {...bindings["token-saved-badge"]}>{content["token-saved-badge"] ?? <>{"钥匙串已保存"}</>}</span>
</div>
<div className={"field-block"}><label htmlFor={"server-url"}>{"中转服务地址"}</label>
<div className={"input-group"}><input id={"server-url"} type={"url"} required spellCheck={false} placeholder={"http://127.0.0.1:8787"} {...bindings["server-url"]} /><button type={"button"} id={"copy-url"} className={"input-trailing"} aria-label={"复制 Web 访问地址"} title={"复制地址给手机或浏览器打开"} {...bindings["copy-url"]}>{content["copy-url"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"9"} y={"9"} width={"13"} height={"13"} rx={"2"}></rect>
<path d={"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"}></path>
</svg>
</>}</button>
</div>
</div>
<div className={"fields-grid"}><div className={"field-block"}><label htmlFor={"device-name"}>{"本机名称"}</label>
<input id={"device-name"} required maxLength={120} placeholder={"例如 My MacBook Pro"} {...bindings["device-name"]} /></div>
<div className={"field-block"}><label htmlFor={"client-token"}>{"客户端密钥"}</label>
<div className={"input-group"}><input id={"client-token"} type={"password"} autoComplete={"off"} placeholder={"填写 .env 中的 CLIENT_TOKEN"} {...bindings["client-token"]} /><button type={"button"} id={"toggle-token"} className={"input-trailing"} aria-label={"显示客户端密钥"} aria-pressed={"false"} title={"显示或隐藏密钥"} {...bindings["toggle-token"]}>{content["toggle-token"] ?? <><svg className={"icon icon-eye"} viewBox={"0 0 24 24"}><path d={"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"}></path>
<circle cx={"12"} cy={"12"} r={"3"}></circle>
</svg>
<svg className={"icon icon-eye-off"} viewBox={"0 0 24 24"} {...{ hidden: true }}><path d={"M9.88 9.88a3 3 0 1 0 4.24 4.24"}></path>
<path d={"M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"}></path>
<path d={"M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"}></path>
<line x1={"2"} y1={"2"} x2={"22"} y2={"22"}></line>
</svg>
</>}</button>
</div>
</div>
</div>
<div className={"actions"}><button type={"submit"} id={"connect"} className={"primary"} {...bindings["connect"]}>{content["connect"] ?? <><span id={"connect-label"} {...bindings["connect-label"]}>{content["connect-label"] ?? <>{"连接服务"}</>}</span>
<span id={"connect-kbd"} className={"kbd"} {...bindings["connect-kbd"]}>{content["connect-kbd"] ?? <>{"⌘↵"}</>}</span>
</>}</button>
<button type={"button"} id={"retry"} disabled title={"重新连接 iTerm2 (⌘⇧R)"} {...bindings["retry"]}>{content["retry"] ?? <>{"重连 iTerm2"}</>}</button>
<button type={"button"} id={"disconnect"} className={"btn-danger-subtle"} disabled {...bindings["disconnect"]}>{content["disconnect"] ?? <>{"断开"}</>}</button>
</div>
<p id={"error"} className={"error"} role={"alert"} hidden {...bindings["error"]}>{content["error"] ?? <></>}</p>
</>}</form>
<details className={"help-card"} open><summary>{"快速上手与快捷键"}</summary>
<ol><li id={"tip-terminal"} {...bindings["tip-terminal"]}>{content["tip-terminal"] ?? <><strong>{"iTerm2 同步"}</strong>
{"：打开 iTerm2 → Settings → General → Magic，启用 Python API。"}</>}</li>
<li><strong>{"Agent 协作"}</strong>
{"：在左侧「Agent」页签勾选共享项目或插件，并按需开启手机端新建/续聊。"}</li>
<li><strong>{"远程接入"}</strong>
{"：手机或浏览器访问中转服务地址，点「添加客户端」，填写「总览」中的设备 ID 和访问密码。"}</li>
<li>{"快捷键："}<kbd className={"kbd"}>{"⌘/Ctrl+B"}</kbd>
{" 收起侧边栏、"}<kbd className={"kbd"}>{"⌘/Ctrl+1~6"}</kbd>
{" 切页、"}<kbd className={"kbd"}>{"⌘/Ctrl+↵"}</kbd>
{" 连接、"}<kbd className={"kbd"}>{"⌘/Ctrl+K"}</kbd>
{" 搜会话、"}<kbd className={"kbd"}>{"⌘/Ctrl+⇧+R"}</kbd>
{" 重连终端。"}</li>
</ol>
</details>
</>}</section>
<section id="panel-about" className="workspace-panel" role="tabpanel" aria-labelledby="tab-about" hidden {...bindings["panel-about"]}>{content["panel-about"]}</section>
<section id="panel-browser" className="workspace-panel" role="tabpanel" aria-labelledby="tab-browser" hidden {...bindings["panel-browser"]}>{content["panel-browser"]}</section>
</div>
</section>
</main>
<div id={"toast-region"} className={"toast-region"} aria-live={"polite"} aria-atomic={"true"} {...bindings["toast-region"]}>{content["toast-region"] ?? <></>}</div>
</>;
}
