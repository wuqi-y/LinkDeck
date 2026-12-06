import type { ComponentProps, ReactNode } from 'react';
export interface DesktopViewBindings {
"codex-write"?: ComponentProps<'input'>;
"codex-remote-enabled"?: ComponentProps<'input'>;
"codex-remote-label"?: ComponentProps<'span'>;
"codex-remote-status"?: ComponentProps<'p'>;
"codex-connect-backend"?: ComponentProps<'button'>;
"codex-mode-label"?: ComponentProps<'span'>;
"codex-mode-status"?: ComponentProps<'p'>;
"overall-pill"?: ComponentProps<'span'>;
"theme-toggle"?: ComponentProps<'button'>;
"bridge-status"?: ComponentProps<'span'>;
"relay-status"?: ComponentProps<'span'>;
"node-iterm"?: ComponentProps<'div'>;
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
"retry"?: ComponentProps<'button'>;
"disconnect"?: ComponentProps<'button'>;
"error"?: ComponentProps<'p'>;
"tab-overview"?: ComponentProps<'button'>;
"tab-agent"?: ComponentProps<'button'>;
"agent-tab-count"?: ComponentProps<'span'>;
"tab-terminal"?: ComponentProps<'button'>;
"session-count"?: ComponentProps<'span'>;
"panel-overview"?: ComponentProps<'section'>;
"overview-agent-pill"?: ComponentProps<'span'>;
"overview-agent-meta"?: ComponentProps<'p'>;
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
"panel-agent"?: ComponentProps<'section'>;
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
"toast-region"?: ComponentProps<'div'>;
}
// Preserve the established element order, IDs and classes; behavior is supplied by the page.
export function DesktopView({ bindings = {}, content = {} }: { bindings?: DesktopViewBindings; content?: Partial<Record<keyof DesktopViewBindings, ReactNode>> }) {
return <><header className={"appbar"}><div className={"appbar-left"}><h1 className={"wordmark"}><span className={"brand-mark"} aria-hidden={"true"}></span>
<span>{"LinkDeck"}</span>
</h1>
<span className={"surface-badge"}>{"Mac 桥接端"}</span>
</div>
<div className={"appbar-right"}><span id={"overall-pill"} className={"status-pill"} role={"status"} {...bindings["overall-pill"]}>{content["overall-pill"] ?? <>{"等待连接"}</>}</span>
<button type={"button"} id={"theme-toggle"} className={"btn-icon btn-ghost"} aria-label={"切换深色或浅色主题"} title={"切换主题"} {...bindings["theme-toggle"]}>{content["theme-toggle"] ?? <><svg className={"icon icon-sun"} viewBox={"0 0 24 24"}><circle cx={"12"} cy={"12"} r={"4"}></circle>
<path d={"M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"}></path>
</svg>
<svg className={"icon icon-moon"} viewBox={"0 0 24 24"} {...{ hidden: true }}><path d={"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"}></path>
</svg>
</>}</button>
</div>
</header>
<main className={"client-shell"}><section className={"control-column"}><div className={"pipeline-card"}><div className={"pipeline-header"}><h2>{"桥接链路"}</h2>
<div className={"status-pills"}><span id={"bridge-status"} className={"status-pill"} {...bindings["bridge-status"]}>{content["bridge-status"] ?? <>{"终端 未连接"}</>}</span>
<span id={"relay-status"} className={"status-pill"} {...bindings["relay-status"]}>{content["relay-status"] ?? <>{"服务 未连接"}</>}</span>
</div>
</div>
<div className={"pipeline-diagram"} aria-hidden={"true"}><div className={"pipe-sources"}><div id={"node-iterm"} className={"pipe-node pipe-source"} {...bindings["node-iterm"]}>{content["node-iterm"] ?? <><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"iTerm2"}</span>
</>}</div>
<div id={"node-agent"} className={"pipe-node pipe-source"} {...bindings["node-agent"]}>{content["node-agent"] ?? <><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"Agent"}</span>
</>}</div>
</div>
<div id={"link-left"} className={"pipe-link"} {...bindings["link-left"]}>{content["link-left"] ?? <></>}</div>
<div className={"pipe-node online pipe-hub"}><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"LinkDeck"}</span>
</div>
<div id={"link-right"} className={"pipe-link"} {...bindings["link-right"]}>{content["link-right"] ?? <></>}</div>
<div id={"node-relay"} className={"pipe-node"} {...bindings["node-relay"]}>{content["node-relay"] ?? <><span className={"pipe-dot"}></span>
<span className={"pipe-title"}>{"中转服务"}</span>
</>}</div>
</div>
<p id={"detail"} className={"detail"} role={"status"} {...bindings["detail"]}>{content["detail"] ?? <>{"正在读取配置…"}</>}</p>
</div>
<form id={"connect-form"} className={"connect-card"} {...bindings["connect-form"]}>{content["connect-form"] ?? <><div className={"card-title-row"}><h2>{"服务连接"}</h2>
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
<span className={"kbd"}>{"⌘↵"}</span>
</>}</button>
<button type={"button"} id={"retry"} disabled title={"重新连接 iTerm2 (⌘⇧R)"} {...bindings["retry"]}>{content["retry"] ?? <>{"重连终端"}</>}</button>
<button type={"button"} id={"disconnect"} className={"btn-danger-subtle"} disabled {...bindings["disconnect"]}>{content["disconnect"] ?? <>{"断开"}</>}</button>
</div>
<p id={"error"} className={"error"} role={"alert"} hidden {...bindings["error"]}>{content["error"] ?? <></>}</p>
</>}</form>
<details className={"help-card"}><summary>{"快速上手与快捷键"}</summary>
<ol><li><strong>{"终端同步"}</strong>
{"：打开 iTerm2 → Settings → General → Magic，启用 Python API。"}</li>
<li><strong>{"Agent 协作"}</strong>
{"：在右侧「Agent」面板勾选共享项目或插件，并按需开启手机端新建/续聊。"}</li>
<li><strong>{"远程接入"}</strong>
{"：手机或浏览器访问上方中转服务地址，使用 "}<code>{"WEB_TOKEN"}</code>
{" 登录工作台。"}</li>
<li>{"快捷键："}<kbd className={"kbd"}>{"⌘/Ctrl+↵"}</kbd>
{" 连接、"}<kbd className={"kbd"}>{"⌘/Ctrl+K"}</kbd>
{" 搜终端、"}<kbd className={"kbd"}>{"⌘/Ctrl+⇧+R"}</kbd>
{" 重连终端。"}</li>
</ol>
</details>
</section>
<section className={"workspace-column"}><div className={"workspace-header"}><div className={"workspace-title-wrap"}><h2>{"本地通道"}</h2>
<span className={"workspace-subtitle"}>{"统一桥接终端、Agent 与远程插件"}</span>
</div>
<div className={"channel-tabs"} role={"tablist"} aria-label={"本地通道视图"}><button type={"button"} id={"tab-overview"} className={"channel-tab"} role={"tab"} data-tab={"overview"} aria-selected={"true"} aria-controls={"panel-overview"} {...bindings["tab-overview"]}>{content["tab-overview"] ?? <><span>{"总览"}</span>
</>}</button>
<button type={"button"} id={"tab-agent"} className={"channel-tab"} role={"tab"} data-tab={"agent"} aria-selected={"false"} aria-controls={"panel-agent"} {...bindings["tab-agent"]}>{content["tab-agent"] ?? <><span>{"Agent"}</span>
<span id={"agent-tab-count"} className={"tab-chip"} {...bindings["agent-tab-count"]}>{content["agent-tab-count"] ?? <>{"0"}</>}</span>
</>}</button>
<button type={"button"} id={"tab-terminal"} className={"channel-tab"} role={"tab"} data-tab={"terminal"} aria-selected={"false"} aria-controls={"panel-terminal"} {...bindings["tab-terminal"]}>{content["tab-terminal"] ?? <><span>{"终端"}</span>
<span id={"session-count"} className={"tab-chip"} {...bindings["session-count"]}>{content["session-count"] ?? <>{"0"}</>}</span>
</>}</button>
</div>
</div>
<div className={"workspace-body"}><section id={"panel-overview"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-overview"} {...bindings["panel-overview"]}>{content["panel-overview"] ?? <><div className={"channel-grid"}><article className={"channel-card is-agent"}><div className={"channel-card-head"}><div className={"channel-card-title"}><span className={"channel-icon is-agent"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><path d={"M12 3l1.9 5.2L19 10l-5.1 1.8L12 17l-1.9-5.2L5 10l5.1-1.8Z"}></path>
<path d={"M19 16l.9 2.1L22 19l-2.1.9L19 22l-.9-2.1L16 19l2.1-.9Z"}></path>
</svg>
</span>
<div><h3>{"AI Agent"}</h3>
<small>{"Antigravity 与 Codex"}</small>
</div>
</div>
<span id={"overview-agent-pill"} className={"status-pill"} {...bindings["overview-agent-pill"]}>{content["overview-agent-pill"] ?? <>{"待配置"}</>}</span>
</div>
<p id={"overview-agent-meta"} className={"channel-metric"} {...bindings["overview-agent-meta"]}>{content["overview-agent-meta"] ?? <>{"正在读取本地项目…"}</>}</p>
<p id={"overview-agent-detail"} className={"channel-desc"} {...bindings["overview-agent-detail"]}>{content["overview-agent-detail"] ?? <>{"选择需要共享给移动端的项目、插件面板与对话写入权限。"}</>}</p>
<div className={"channel-card-foot"}><button type={"button"} id={"jump-agent"} className={"channel-link-btn"} {...bindings["jump-agent"]}>{content["jump-agent"] ?? <>{"管理共享与权限"}</>}</button>
</div>
</article>
<article className={"channel-card is-terminal"}><div className={"channel-card-head"}><div className={"channel-card-title"}><span className={"channel-icon is-terminal"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"3"}></rect>
<path d={"m7.5 10 3 2.5-3 2.5M12.5 15h4"}></path>
</svg>
</span>
<div><h3>{"本地终端"}</h3>
<small>{"iTerm2 窗口与分屏"}</small>
</div>
</div>
<span id={"overview-term-pill"} className={"status-pill"} {...bindings["overview-term-pill"]}>{content["overview-term-pill"] ?? <>{"未连接"}</>}</span>
</div>
<p id={"overview-term-meta"} className={"channel-metric"} {...bindings["overview-term-meta"]}>{content["overview-term-meta"] ?? <>{"等待发现终端会话"}</>}</p>
<div id={"overview-term-preview"} className={"channel-preview"} {...bindings["overview-term-preview"]}>{content["overview-term-preview"] ?? <><span className={"preview-empty"}>{"连接服务并授权 iTerm2 后，此处展示活跃标签页摘要。"}</span>
</>}</div>
<div className={"channel-card-foot"}><button type={"button"} id={"jump-terminal"} className={"channel-link-btn"} {...bindings["jump-terminal"]}>{content["jump-terminal"] ?? <>{"查看全部终端"}</>}</button>
</div>
</article>
</div>
<section className={"access-card"}><div className={"access-card-main"}><div><h3>{"远程工作台入口"}</h3>
<p id={"overview-access-note"} {...bindings["overview-access-note"]}>{content["overview-access-note"] ?? <>{"在手机或任意浏览器打开下方地址，即可同时访问已授权的终端与 Agent。"}</>}</p>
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
<span className={"adapter-pill is-ready"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"iTerm2 终端"}<em>{"已接入"}</em>
</span>
<span className={"adapter-pill is-planned"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"SSH 远程主机"}<em>{"规划中"}</em>
</span>
<span className={"adapter-pill is-planned"}><i className={"adapter-dot"} aria-hidden={"true"}></i>
{"Codex"}<em>{"可选读写"}</em>
</span>
</div>
</section>
</>}</section>
<section id={"panel-agent"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-agent"} hidden {...bindings["panel-agent"]}>{content["panel-agent"] ?? <><div className={"panel-card permission-card"}><div className={"session-permission"}><div className={"permission-copy"}><label htmlFor={"session-write"}>{"允许手机新建和续聊 Antigravity"}</label>
<small id={"session-write-note"} role={"status"} {...bindings["session-write-note"]}>{content["session-write-note"] ?? <>{"正在读取远程会话权限…"}</>}</small>
</div>
<input id={"session-write"} type={"checkbox"} role={"switch"} aria-describedby={"session-write-note"} disabled {...bindings["session-write"]} /></div>
<p id={"agy-detail"} className={"agy-status-line"} aria-live={"polite"} {...bindings["agy-detail"]}>{content["agy-detail"] ?? <></>}</p>
</div>
<div id={"agent-dirty-bar"} className={"dirty-bar"} hidden {...bindings["agent-dirty-bar"]}>{content["agent-dirty-bar"] ?? <><span>{"共享范围已调整，保存并重连后对远程工作台生效"}</span>
<button type={"button"} id={"apply-agent-changes"} className={"primary"} {...bindings["apply-agent-changes"]}>{content["apply-agent-changes"] ?? <>{"保存并重连"}</>}</button>
</>}</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"共享 Antigravity 项目"}</h3>
<span id={"projects-count"} className={"count-chip"} {...bindings["projects-count"]}>{content["projects-count"] ?? <>{"0"}</>}</span>
</div>
<button type={"button"} id={"toggle-all-projects"} className={"btn-ghost mini-btn"} {...bindings["toggle-all-projects"]}>{content["toggle-all-projects"] ?? <>{"全选"}</>}</button>
</div>
<p className={"panel-card-note"}>{"默认全选。勾选项会同步到远程 Agent 工作台，支持查看历史、源码与实时输出。"}</p>
<div id={"agy-projects"} className={"choice-grid"} {...bindings["agy-projects"]}>{content["agy-projects"] ?? <></>}</div>
</div>
<div className={"panel-card"}><div className={"panel-card-head"}><div className={"panel-card-title"}><h3>{"共享 Codex 项目"}</h3>
<span id={"codex-count"} className={"count-chip"} {...bindings["codex-count"]}>{content["codex-count"] ?? <>{"0"}</>}</span>
</div>
<button type={"button"} id={"refresh-codex"} className={"btn-ghost mini-btn"} {...bindings["refresh-codex"]}>{content["refresh-codex"] ?? <>{"刷新"}</>}</button>
</div>
<p className={"panel-card-note"}>{"仅展示 Codex App 中已添加的项目，默认全选。启用 App 直连后，远程 Web 可查看并继续同一会话。"}</p>
<div className={"session-permission codex-mode-control"}><label htmlFor={"codex-remote-enabled"}>{"允许远程访问 Codex"}</label>
<span id={"codex-remote-label"} className={"status-pill"} role={"status"} {...bindings["codex-remote-label"]}>{content["codex-remote-label"] ?? "读取中…"}</span>
<input id={"codex-remote-enabled"} type={"checkbox"} role={"switch"} aria-describedby={"codex-remote-note codex-remote-label codex-remote-status"} disabled {...bindings["codex-remote-enabled"]} /></div>
<p id={"codex-remote-note"} className={"panel-card-note"}>{"开关立即作用于已保存的项目，无需重启 App。关闭后停止远程访问，本地任务继续运行；项目和写入设置保留。"}</p>
<p id={"codex-remote-status"} className={"panel-card-note"} role={"status"} {...bindings["codex-remote-status"]}>{content["codex-remote-status"] ?? <></>}</p>
<div className={"session-permission codex-mode-control"}><span>{"App 直连入口"}</span>
<span id={"codex-mode-label"} className={"status-pill"} role={"status"} {...bindings["codex-mode-label"]}>{content["codex-mode-label"] ?? "检测中…"}</span>
<button id={"codex-connect-backend"} type={"button"} className={"btn-ghost mini-btn"} aria-describedby={"codex-mode-note codex-mode-status"} disabled {...bindings["codex-connect-backend"]}>{content["codex-connect-backend"] ?? "启用 App 直连"}</button></div>
<p id={"codex-mode-note"} className={"panel-card-note"}>{"首次启用会重启 App，中断运行中的任务，并打开仅限本机的控制入口。App 普通启动后可能需要再次启用；启用后请保存连接配置。"}</p>
<p id={"codex-mode-status"} className={"panel-card-note"} role={"status"} {...bindings["codex-mode-status"]}>{content["codex-mode-status"] ?? <></>}</p>
<label className={"switch-row"}><input id={"codex-write"} type={"checkbox"} {...bindings["codex-write"]} />{"允许远程新建、续聊和修改会话（保存后生效）"}</label>
<p className={"panel-card-note"}>{"新建会话使用 App 当前选择的权限；已有会话保留原权限。"}</p>
<p id={"codex-detail"} className={"agy-status-line"} role={"status"} {...bindings["codex-detail"]}>{content["codex-detail"] ?? <></>}</p>
<div id={"codex-projects"} className={"choice-grid"} {...bindings["codex-projects"]}>{content["codex-projects"] ?? <></>}</div>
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
</>}</section>
<section id={"panel-terminal"} className={"workspace-panel"} role={"tabpanel"} aria-labelledby={"tab-terminal"} hidden {...bindings["panel-terminal"]}>{content["panel-terminal"] ?? <><div className={"terminal-toolbar"}><div className={"session-filter-wrap"}><div className={"input-group has-leading"}><span className={"input-leading"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><circle cx={"11"} cy={"11"} r={"8"}></circle>
<line x1={"21"} y1={"21"} x2={"16.65"} y2={"16.65"}></line>
</svg>
</span>
<input id={"session-filter"} type={"search"} placeholder={"筛选窗口、标签或目录 (⌘K)"} aria-label={"筛选本地终端会话"} {...bindings["session-filter"]} /><button type={"button"} id={"filter-clear"} className={"input-trailing"} aria-label={"清空筛选"} hidden {...bindings["filter-clear"]}>{content["filter-clear"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</div>
</div>
<span id={"terminal-filter-summary"} className={"terminal-summary"} {...bindings["terminal-filter-summary"]}>{content["terminal-filter-summary"] ?? <>{"等待同步"}</>}</span>
</div>
<div id={"session-list"} className={"session-list"} {...bindings["session-list"]}>{content["session-list"] ?? <><div className={"empty-panel"}><h3>{"尚未发现终端会话"}</h3>
<p>{"点击左侧「连接服务」后，将自动发现并同步 iTerm2 的所有窗口、标签页与分屏。"}</p>
</div>
</>}</div>
</>}</section>
</div>
</section>
</main>
<div id={"toast-region"} className={"toast-region"} aria-live={"polite"} aria-atomic={"true"} {...bindings["toast-region"]}>{content["toast-region"] ?? <></>}</div>
</>;
}
