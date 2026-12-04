import type { ComponentProps, ReactNode } from 'react';
export interface TerminalViewBindings {
"login"?: ComponentProps<'section'>;
"login-form"?: ComponentProps<'form'>;
"web-token"?: ComponentProps<'input'>;
"toggle-token"?: ComponentProps<'button'>;
"login-button"?: ComponentProps<'button'>;
"login-error"?: ComponentProps<'p'>;
"workspace"?: ComponentProps<'div'>;
"drawer-toggle"?: ComponentProps<'button'>;
"drawer-badge"?: ComponentProps<'span'>;
"mobile-session-trigger"?: ComponentProps<'button'>;
"mobile-session-label"?: ComponentProps<'span'>;
"connection-status"?: ComponentProps<'span'>;
"shortcuts-open"?: ComponentProps<'button'>;
"theme-toggle"?: ComponentProps<'button'>;
"logout"?: ComponentProps<'button'>;
"drawer-backdrop"?: ComponentProps<'div'>;
"sidebar"?: ComponentProps<'aside'>;
"device-count"?: ComponentProps<'span'>;
"drawer-close"?: ComponentProps<'button'>;
"session-search"?: ComponentProps<'input'>;
"search-clear"?: ComponentProps<'button'>;
"device-list"?: ComponentProps<'nav'>;
"session-location"?: ComponentProps<'p'>;
"screen-meta"?: ComponentProps<'span'>;
"session-title"?: ComponentProps<'h1'>;
"session-path"?: ComponentProps<'p'>;
"copy-screen"?: ComponentProps<'button'>;
"control"?: ComponentProps<'button'>;
"notice"?: ComponentProps<'div'>;
"notice-text"?: ComponentProps<'span'>;
"notice-dismiss"?: ComponentProps<'button'>;
"terminal"?: ComponentProps<'section'>;
"empty-screen"?: ComponentProps<'div'>;
"empty-title"?: ComponentProps<'h2'>;
"empty-subtitle"?: ComponentProps<'p'>;
"browse-sessions"?: ComponentProps<'button'>;
"scrollback"?: ComponentProps<'pre'>;
"grid"?: ComponentProps<'div'>;
"screen"?: ComponentProps<'pre'>;
"cursor"?: ComponentProps<'span'>;
"scroll-bottom"?: ComponentProps<'button'>;
"control-state"?: ComponentProps<'span'>;
"input-feedback"?: ComponentProps<'span'>;
"sticky-ctrl-badge"?: ComponentProps<'span'>;
"font-dec"?: ComponentProps<'button'>;
"font-fit"?: ComponentProps<'button'>;
"font-inc"?: ComponentProps<'button'>;
"enter-mode"?: ComponentProps<'button'>;
"enter-mode-label"?: ComponentProps<'span'>;
"readonly-bar"?: ComponentProps<'div'>;
"quick-takeover"?: ComponentProps<'button'>;
"special-keys"?: ComponentProps<'div'>;
"sticky-ctrl"?: ComponentProps<'button'>;
"toggle-more-keys"?: ComponentProps<'button'>;
"more-keys"?: ComponentProps<'div'>;
"input-form"?: ComponentProps<'form'>;
"composer"?: ComponentProps<'textarea'>;
"history-prev"?: ComponentProps<'button'>;
"history-next"?: ComponentProps<'button'>;
"composer-clear"?: ComponentProps<'button'>;
"send-text"?: ComponentProps<'button'>;
"execute"?: ComponentProps<'button'>;
"execute-kbd"?: ComponentProps<'span'>;
"input-status"?: ComponentProps<'span'>;
"shortcuts-modal"?: ComponentProps<'div'>;
"shortcuts-title"?: ComponentProps<'h2'>;
"shortcuts-close"?: ComponentProps<'button'>;
"toast-region"?: ComponentProps<'div'>;
}
// Preserve the established element order, IDs and classes; behavior is supplied by the page.
export function TerminalView({ bindings = {}, content = {} }: { bindings?: TerminalViewBindings; content?: Partial<Record<keyof TerminalViewBindings, ReactNode>> }) {
return <><section id={"login"} className={"login-shell"} {...bindings["login"]}>{content["login"] ?? <><div className={"login-ambient"} aria-hidden={"true"}></div>
<div className={"login-panel"}><div className={"login-brand"}><div className={"wordmark"}><span className={"brand-mark"} aria-hidden={"true"}></span>
<span>{"LinkDeck"}</span>
</div>
<span className={"surface-badge"}>{"远程工作台"}</span>
</div>
<h1>{"随时接入你的本地工作台"}</h1>
<p className={"login-lead"}>{"统一连接 Mac 上的 AI Agent、插件面板与终端会话，在手机或浏览器实时查看并远程协作。"}</p>
<form id={"login-form"} {...bindings["login-form"]}>{content["login-form"] ?? <><label htmlFor={"web-token"}>{"Web 访问密钥"}</label>
<div className={"input-group"}><input id={"web-token"} type={"password"} autoComplete={"current-password"} placeholder={"粘贴 .env 中的 WEB_TOKEN"} required {...bindings["web-token"]} /><button type={"button"} id={"toggle-token"} className={"input-trailing"} aria-label={"显示访问密钥"} aria-pressed={"false"} title={"显示或隐藏密钥"} {...bindings["toggle-token"]}>{content["toggle-token"] ?? <><svg className={"icon icon-eye"} viewBox={"0 0 24 24"}><path d={"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"}></path>
<circle cx={"12"} cy={"12"} r={"3"}></circle>
</svg>
<svg className={"icon icon-eye-off"} viewBox={"0 0 24 24"} {...{ hidden: true }}><path d={"M9.88 9.88a3 3 0 1 0 4.24 4.24"}></path>
<path d={"M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"}></path>
<path d={"M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"}></path>
<line x1={"2"} y1={"2"} x2={"22"} y2={"22"}></line>
</svg>
</>}</button>
</div>
<button type={"submit"} className={"primary login-submit"} id={"login-button"} {...bindings["login-button"]}>{content["login-button"] ?? <>{"登录工作台"}</>}</button>
</>}</form>
<p id={"login-error"} className={"error"} role={"alert"} hidden {...bindings["login-error"]}>{content["login-error"] ?? <></>}</p>
<details className={"login-tips"}><summary>{"首次使用指引"}</summary>
<ol><li>{"在 Mac 上打开 LinkDeck 桌面端并连接中转服务。"}</li>
<li>{"按需授权 iTerm2 终端同步，或勾选共享 Antigravity 项目与插件。"}</li>
<li>{"从服务根目录的 "}<code>{".env"}</code>
{" 复制 "}<code>{"WEB_TOKEN"}</code>
{" 登录工作台。"}</li>
</ol>
</details>
</div>
</>}</section>
<div id={"workspace"} className={"workspace"} hidden {...bindings["workspace"]}>{content["workspace"] ?? <><header className={"topbar"}><div className={"topbar-left"}><button type={"button"} id={"drawer-toggle"} className={"btn-icon btn-ghost"} aria-label={"切换会话列表"} aria-expanded={"false"} title={"切换会话列表 (⌘\\\\)"} {...bindings["drawer-toggle"]}>{content["drawer-toggle"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"3"} y={"3"} width={"18"} height={"18"} rx={"2"}></rect>
<line x1={"9"} y1={"3"} x2={"9"} y2={"21"}></line>
</svg>
<span id={"drawer-badge"} className={"drawer-badge"} hidden {...bindings["drawer-badge"]}>{content["drawer-badge"] ?? <>{"0"}</>}</span>
</>}</button>
<div className={"wordmark desktop-brand"}><span className={"brand-mark"} aria-hidden={"true"}></span>
<span>{"LinkDeck"}</span>
</div>
<button type={"button"} id={"mobile-session-trigger"} className={"mobile-session-trigger"} aria-label={"选择或切换终端会话"} {...bindings["mobile-session-trigger"]}>{content["mobile-session-trigger"] ?? <><span className={"brand-mark mobile-trigger-mark"} aria-hidden={"true"}></span>
<span id={"mobile-session-label"} {...bindings["mobile-session-label"]}>{content["mobile-session-label"] ?? <>{"选择终端"}</>}</span>
<svg className={"icon"} viewBox={"0 0 24 24"}><polyline points={"6 9 12 15 18 9"}></polyline>
</svg>
</>}</button>
</div>
<div className={"top-actions"}><nav className={"mode-switcher"} aria-label={"切换工作区"}><span className={"mode-tab active"} aria-current={"page"}>{"终端"}</span>
<a href={"/agy"} className={"mode-tab mode-agent"}><span className={"mode-dot"} aria-hidden={"true"}></span>
<span>{"Antigravity"}</span>
</a>
<a href={"/codex"} className={"mode-tab mode-agent"}><span className={"mode-dot codex-dot"} aria-hidden={"true"}></span>
<span>{"Codex"}</span>
</a>
</nav>
<span id={"connection-status"} className={"status-pill connecting"} role={"status"} {...bindings["connection-status"]}>{content["connection-status"] ?? <>{"连接中"}</>}</span>
<button type={"button"} id={"shortcuts-open"} className={"btn-icon btn-ghost"} aria-label={"查看快捷键"} title={"快捷键速查 (?)"} {...bindings["shortcuts-open"]}>{content["shortcuts-open"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"2"} y={"6"} width={"20"} height={"12"} rx={"2"}></rect>
<path d={"M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"}></path>
</svg>
</>}</button>
<button type={"button"} id={"theme-toggle"} className={"btn-icon btn-ghost"} aria-label={"切换深色或浅色主题"} title={"切换主题"} {...bindings["theme-toggle"]}>{content["theme-toggle"] ?? <><svg className={"icon icon-sun"} viewBox={"0 0 24 24"}><circle cx={"12"} cy={"12"} r={"4"}></circle>
<path d={"M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"}></path>
</svg>
<svg className={"icon icon-moon"} viewBox={"0 0 24 24"} {...{ hidden: true }}><path d={"M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"}></path>
</svg>
</>}</button>
<button type={"button"} id={"logout"} className={"btn-ghost logout-btn"} title={"退出当前登录"} {...bindings["logout"]}>{content["logout"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><path d={"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"}></path>
<polyline points={"16 17 21 12 16 7"}></polyline>
<line x1={"21"} y1={"12"} x2={"9"} y2={"12"}></line>
</svg>
<span className={"logout-label"}>{"退出"}</span>
</>}</button>
</div>
</header>
<div id={"drawer-backdrop"} className={"drawer-backdrop"} hidden {...bindings["drawer-backdrop"]}>{content["drawer-backdrop"] ?? <></>}</div>
<aside id={"sidebar"} className={"sidebar"} aria-label={"设备与终端列表"} {...bindings["sidebar"]}>{content["sidebar"] ?? <><div className={"sidebar-header"}><div className={"sidebar-title-row"}><h2>{"设备与终端"}</h2>
<span id={"device-count"} className={"count-chip"} {...bindings["device-count"]}>{content["device-count"] ?? <>{"0 台"}</>}</span>
</div>
<button type={"button"} id={"drawer-close"} className={"btn-icon btn-ghost drawer-close"} aria-label={"关闭会话列表"} {...bindings["drawer-close"]}>{content["drawer-close"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</div>
<div className={"sidebar-search-wrap"}><div className={"input-group has-leading"}><span className={"input-leading"} aria-hidden={"true"}><svg className={"icon"} viewBox={"0 0 24 24"}><circle cx={"11"} cy={"11"} r={"8"}></circle>
<line x1={"21"} y1={"21"} x2={"16.65"} y2={"16.65"}></line>
</svg>
</span>
<input id={"session-search"} type={"search"} placeholder={"搜索标签、分屏或目录"} aria-label={"搜索标签、分屏或目录"} {...bindings["session-search"]} /><button type={"button"} id={"search-clear"} className={"input-trailing"} aria-label={"清空搜索"} hidden {...bindings["search-clear"]}>{content["search-clear"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</div>
</div>
<nav id={"device-list"} className={"device-list"} aria-label={"iTerm2 会话"} {...bindings["device-list"]}>{content["device-list"] ?? <></>}</nav>
</>}</aside>
<main className={"main-panel"}><div className={"terminal-header"}><div className={"session-summary"}><div className={"session-location-row"}><p id={"session-location"} {...bindings["session-location"]}>{content["session-location"] ?? <>{"iTerm2"}</>}</p>
<span id={"screen-meta"} className={"dimension-chip"} hidden {...bindings["screen-meta"]}>{content["screen-meta"] ?? <></>}</span>
</div>
<h1 id={"session-title"} {...bindings["session-title"]}>{content["session-title"] ?? <>{"选择终端"}</>}</h1>
<p id={"session-path"} {...bindings["session-path"]}>{content["session-path"] ?? <></>}</p>
</div>
<div className={"terminal-actions"}><button type={"button"} id={"copy-screen"} className={"btn-ghost btn-icon"} aria-label={"复制终端屏幕"} title={"复制当前屏幕文本"} disabled {...bindings["copy-screen"]}>{content["copy-screen"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><rect x={"9"} y={"9"} width={"13"} height={"13"} rx={"2"}></rect>
<path d={"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"}></path>
</svg>
</>}</button>
<button type={"button"} id={"control"} className={"primary"} disabled {...bindings["control"]}>{content["control"] ?? <>{"接管输入"}</>}</button>
</div>
</div>
<div id={"notice"} className={"notice terminal-notice"} role={"alert"} hidden {...bindings["notice"]}>{content["notice"] ?? <><span id={"notice-text"} {...bindings["notice-text"]}>{content["notice-text"] ?? <></>}</span>
<button type={"button"} id={"notice-dismiss"} className={"btn-icon btn-ghost notice-dismiss"} aria-label={"关闭提示"} {...bindings["notice-dismiss"]}>{content["notice-dismiss"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</>}</div>
<div className={"terminal-stage"}><section id={"terminal"} className={"terminal"} tabIndex={0} role={"region"} aria-label={"终端屏幕，取得控制权后可使用键盘输入"} {...bindings["terminal"]}>{content["terminal"] ?? <><div id={"empty-screen"} className={"empty-screen"} {...bindings["empty-screen"]}>{content["empty-screen"] ?? <><div className={"empty-card"}><span className={"brand-mark empty-emblem"} aria-hidden={"true"}></span>
<h2 id={"empty-title"} {...bindings["empty-title"]}>{content["empty-title"] ?? <>{"请选择一个终端会话"}</>}</h2>
<p id={"empty-subtitle"} {...bindings["empty-subtitle"]}>{content["empty-subtitle"] ?? <>{"在左侧设备列表中选择一个 iTerm2 分屏，即可实时查看屏幕输出。"}</>}</p>
<div className={"empty-actions"}><button type={"button"} id={"browse-sessions"} className={"primary"} {...bindings["browse-sessions"]}>{content["browse-sessions"] ?? <>{"浏览终端会话"}</>}</button>
</div>
</div>
</>}</div>
<pre id={"scrollback"} hidden {...bindings["scrollback"]}>{content["scrollback"] ?? <></>}</pre>
<div id={"grid"} hidden {...bindings["grid"]}>{content["grid"] ?? <><pre id={"screen"} {...bindings["screen"]}>{content["screen"] ?? <></>}</pre>
<span id={"cursor"} aria-hidden={"true"} {...bindings["cursor"]}>{content["cursor"] ?? <></>}</span>
</>}</div>
</>}</section>
<button type={"button"} id={"scroll-bottom"} className={"scroll-bottom-btn"} hidden {...bindings["scroll-bottom"]}>{content["scroll-bottom"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"12"} y1={"5"} x2={"12"} y2={"19"}></line>
<polyline points={"19 12 12 19 5 12"}></polyline>
</svg>
<span>{"回到底部"}</span>
</>}</button>
</div>
<div className={"terminal-meta"}><div className={"meta-left"}><span id={"control-state"} {...bindings["control-state"]}>{content["control-state"] ?? <>{"尚未连接会话"}</>}</span>
<span id={"input-feedback"} className={"input-feedback"} aria-live={"polite"} {...bindings["input-feedback"]}>{content["input-feedback"] ?? <></>}</span>
</div>
<div className={"meta-right"}><span id={"sticky-ctrl-badge"} className={"sticky-badge"} hidden {...bindings["sticky-ctrl-badge"]}>{content["sticky-ctrl-badge"] ?? <>{"Ctrl 已锁定"}</>}</span>
<div className={"font-stepper"} role={"group"} aria-label={"终端字号调节"}><button type={"button"} id={"font-dec"} className={"btn-ghost"} aria-label={"缩小字体"} title={"缩小终端字体"} {...bindings["font-dec"]}>{content["font-dec"] ?? <>{"A-"}</>}</button>
<button type={"button"} id={"font-fit"} className={"btn-ghost font-fit-btn"} aria-label={"自适应终端宽度"} title={"点击一键适配当前屏幕宽度"} {...bindings["font-fit"]}>{content["font-fit"] ?? <>{"12"}</>}</button>
<button type={"button"} id={"font-inc"} className={"btn-ghost"} aria-label={"放大字体"} title={"放大终端字体"} {...bindings["font-inc"]}>{content["font-inc"] ?? <>{"A+"}</>}</button>
</div>
<button type={"button"} id={"enter-mode"} className={"mode-toggle"} title={"切换输入框回车键行为"} {...bindings["enter-mode"]}>{content["enter-mode"] ?? <><span id={"enter-mode-label"} {...bindings["enter-mode-label"]}>{content["enter-mode-label"] ?? <>{"Ctrl+↵ 执行"}</>}</span>
</>}</button>
</div>
</div>
<div className={"input-area"}><div id={"readonly-bar"} className={"readonly-bar"} hidden {...bindings["readonly-bar"]}>{content["readonly-bar"] ?? <><span className={"readonly-text"}>{"当前处于只读查看模式，接管后可输入命令或使用快捷键"}</span>
<button type={"button"} id={"quick-takeover"} className={"primary"} {...bindings["quick-takeover"]}>{content["quick-takeover"] ?? <>{"接管输入"}</>}</button>
</>}</div>
<div id={"special-keys"} className={"special-keys-wrap"} hidden {...bindings["special-keys"]}>{content["special-keys"] ?? <><div className={"special-keys-row"} aria-label={"常用终端快捷键"}><button type={"button"} id={"sticky-ctrl"} className={"key-btn key-mod"} aria-pressed={"false"} title={"锁定 Ctrl 修饰键，配合下一个按键发送"} {...bindings["sticky-ctrl"]}>{content["sticky-ctrl"] ?? <>{"Ctrl"}</>}</button>
<button type={"button"} className={"key-btn"} data-key={"Escape"}>{"Esc"}</button>
<button type={"button"} className={"key-btn"} data-key={"Tab"}>{"Tab"}</button>
<button type={"button"} className={"key-btn"} data-seq={"shift-tab"} title={"反向 Tab (Shift+Tab)"}>{"⇧Tab"}</button>
<button type={"button"} className={"key-btn key-accent"} data-seq={"ctrl-enter"} title={"发送 Ctrl+Enter 到终端"}>{"Ctrl+↵"}</button>
<button type={"button"} className={"key-btn key-danger"} data-ctrl={"c"} title={"中断当前命令 (Ctrl+C)"}>{"Ctrl+C"}</button>
<span className={"key-divider"} aria-hidden={"true"}></span>
<button type={"button"} className={"key-btn key-repeat"} data-key={"ArrowUp"} aria-label={"方向上"}>{"↑"}</button>
<button type={"button"} className={"key-btn key-repeat"} data-key={"ArrowDown"} aria-label={"方向下"}>{"↓"}</button>
<button type={"button"} className={"key-btn key-repeat"} data-key={"ArrowLeft"} aria-label={"方向左"}>{"←"}</button>
<button type={"button"} className={"key-btn key-repeat"} data-key={"ArrowRight"} aria-label={"方向右"}>{"→"}</button>
<button type={"button"} className={"key-btn key-repeat"} data-key={"Backspace"} aria-label={"退格"}>{"⌫"}</button>
<button type={"button"} className={"key-btn"} data-key={"Enter"}>{"↵"}</button>
<button type={"button"} id={"toggle-more-keys"} className={"key-btn key-more"} aria-expanded={"false"} aria-controls={"more-keys"} {...bindings["toggle-more-keys"]}>{content["toggle-more-keys"] ?? <>{"更多"}</>}</button>
</div>
<div id={"more-keys"} className={"more-keys-tray"} hidden {...bindings["more-keys"]}>{content["more-keys"] ?? <><div className={"key-group"}><span className={"key-group-label"}>{"信号与清屏"}</span>
<div className={"key-group-items"}><button type={"button"} className={"key-btn"} data-ctrl={"d"} title={"EOF / 退出 (Ctrl+D)"}>{"Ctrl+D"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"z"} title={"挂起进程 (Ctrl+Z)"}>{"Ctrl+Z"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"l"} title={"清屏 (Ctrl+L)"}>{"Ctrl+L"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"r"} title={"搜索历史命令 (Ctrl+R)"}>{"Ctrl+R"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"o"} title={"Ctrl+O"}>{"Ctrl+O"}</button>
<button type={"button"} className={"key-btn"} data-seq={"ctrl-backslash"} title={"退出信号 (Ctrl+\\\\)"}>{"Ctrl+\\"}</button>
</div>
</div>
<div className={"key-group"}><span className={"key-group-label"}>{"行编辑"}</span>
<div className={"key-group-items"}><button type={"button"} className={"key-btn"} data-ctrl={"a"} title={"行首 (Ctrl+A)"}>{"Ctrl+A"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"e"} title={"行尾 (Ctrl+E)"}>{"Ctrl+E"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"u"} title={"删除到行首 (Ctrl+U)"}>{"Ctrl+U"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"k"} title={"删除到行尾 (Ctrl+K)"}>{"Ctrl+K"}</button>
<button type={"button"} className={"key-btn"} data-ctrl={"w"} title={"删除前一个词 (Ctrl+W)"}>{"Ctrl+W"}</button>
</div>
</div>
<div className={"key-group"}><span className={"key-group-label"}>{"换行与导航"}</span>
<div className={"key-group-items"}><button type={"button"} className={"key-btn"} data-seq={"shift-enter"} title={"软换行 (Shift+Enter)"}>{"⇧↵"}</button>
<button type={"button"} className={"key-btn"} data-seq={"ctrl-j"} title={"换行符 LF (Ctrl+J)"}>{"Ctrl+J"}</button>
<button type={"button"} className={"key-btn"} data-key={"Home"}>{"Home"}</button>
<button type={"button"} className={"key-btn"} data-key={"End"}>{"End"}</button>
<button type={"button"} className={"key-btn"} data-key={"PageUp"}>{"PgUp"}</button>
<button type={"button"} className={"key-btn"} data-key={"PageDown"}>{"PgDn"}</button>
<button type={"button"} className={"key-btn"} data-key={"Delete"}>{"Del"}</button>
</div>
</div>
<div className={"key-group"}><span className={"key-group-label"}>{"常用符号"}</span>
<div className={"key-group-items"}><button type={"button"} className={"key-btn"} data-char={"/"}>{"/"}</button>
<button type={"button"} className={"key-btn"} data-char={"|"}>{"|"}</button>
<button type={"button"} className={"key-btn"} data-char={"-"}>{"-"}</button>
<button type={"button"} className={"key-btn"} data-char={"~"}>{"~"}</button>
<button type={"button"} className={"key-btn"} data-char={"\\"}>{"\\"}</button>
<button type={"button"} className={"key-btn"} data-char={"\""}>{"\""}</button>
<button type={"button"} className={"key-btn"} data-char={"'"}>{"'"}</button>
</div>
</div>
</>}</div>
</>}</div>
<form id={"input-form"} {...bindings["input-form"]}>{content["input-form"] ?? <><label className={"sr-only"} htmlFor={"composer"}>{"要发送到终端的文字"}</label>
<textarea id={"composer"} rows={1} placeholder={"接管输入后可编辑文字或命令…"} autoCapitalize={"off"} autoComplete={"off"} autoCorrect={"off"} spellCheck={false} disabled {...bindings["composer"]}></textarea>
<div className={"composer-footer"}><div className={"composer-tools"}><button type={"button"} id={"history-prev"} className={"btn-icon btn-ghost"} aria-label={"上一条历史命令"} title={"上一条命令 (Alt+↑)"} disabled {...bindings["history-prev"]}>{content["history-prev"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><polyline points={"18 15 12 9 6 15"}></polyline>
</svg>
</>}</button>
<button type={"button"} id={"history-next"} className={"btn-icon btn-ghost"} aria-label={"下一条历史命令"} title={"下一条命令 (Alt+↓)"} disabled {...bindings["history-next"]}>{content["history-next"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><polyline points={"6 9 12 15 18 9"}></polyline>
</svg>
</>}</button>
<button type={"button"} id={"composer-clear"} className={"btn-ghost composer-clear"} hidden {...bindings["composer-clear"]}>{content["composer-clear"] ?? <>{"清空"}</>}</button>
</div>
<div className={"composer-submit"}><button type={"button"} id={"send-text"} disabled {...bindings["send-text"]}>{content["send-text"] ?? <>{"仅发送"}</>}</button>
<button type={"submit"} id={"execute"} className={"primary"} disabled {...bindings["execute"]}>{content["execute"] ?? <><span>{"执行"}</span>
<span id={"execute-kbd"} className={"kbd"} {...bindings["execute-kbd"]}>{content["execute-kbd"] ?? <>{"Ctrl+↵"}</>}</span>
</>}</button>
</div>
</div>
</>}</form>
</div>
<span id={"input-status"} className={"sr-only"} role={"status"} {...bindings["input-status"]}>{content["input-status"] ?? <></>}</span>
</main>
</>}</div>
<div id={"shortcuts-modal"} className={"modal-backdrop"} role={"dialog"} aria-modal={"true"} aria-labelledby={"shortcuts-title"} hidden {...bindings["shortcuts-modal"]}>{content["shortcuts-modal"] ?? <><div className={"modal-card"}><div className={"modal-header"}><h2 id={"shortcuts-title"} {...bindings["shortcuts-title"]}>{content["shortcuts-title"] ?? <>{"快捷键速查"}</>}</h2>
<button type={"button"} id={"shortcuts-close"} className={"btn-icon btn-ghost"} aria-label={"关闭快捷键面板"} {...bindings["shortcuts-close"]}>{content["shortcuts-close"] ?? <><svg className={"icon"} viewBox={"0 0 24 24"}><line x1={"18"} y1={"6"} x2={"6"} y2={"18"}></line>
<line x1={"6"} y1={"6"} x2={"18"} y2={"18"}></line>
</svg>
</>}</button>
</div>
<div className={"modal-body"}><section className={"shortcut-group"}><h3>{"输入框与发送"}</h3>
<dl className={"shortcut-list"}><div><dt>{"执行命令（发送文字 + 回车）"}</dt>
<dd><kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"Enter"}</kbd>
{" / "}<kbd className={"kbd"}>{"⌘"}</kbd>
{" + "}<kbd className={"kbd"}>{"Enter"}</kbd>
</dd>
</div>
<div><dt>{"仅发送文字（不自动回车）"}</dt>
<dd><kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"Shift"}</kbd>
{" + "}<kbd className={"kbd"}>{"Enter"}</kbd>
</dd>
</div>
<div><dt>{"切换上一条 / 下一条历史命令"}</dt>
<dd><kbd className={"kbd"}>{"Alt"}</kbd>
{" + "}<kbd className={"kbd"}>{"↑"}</kbd>
{" / "}<kbd className={"kbd"}>{"↓"}</kbd>
</dd>
</div>
</dl>
</section>
<section className={"shortcut-group"}><h3>{"工作台全局操作"}</h3>
<dl className={"shortcut-list"}><div><dt>{"搜索并切换终端会话"}</dt>
<dd><kbd className={"kbd"}>{"⌘"}</kbd>
{" / "}<kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"K"}</kbd>
</dd>
</div>
<div><dt>{"接管或释放输入控制权"}</dt>
<dd><kbd className={"kbd"}>{"⌘"}</kbd>
{" + "}<kbd className={"kbd"}>{"J"}</kbd>
{" / "}<kbd className={"kbd"}>{"Ctrl+Shift+I"}</kbd>
</dd>
</div>
<div><dt>{"折叠或展开侧边会话栏"}</dt>
<dd><kbd className={"kbd"}>{"⌘"}</kbd>
{" + "}<kbd className={"kbd"}>{"\\"}</kbd>
{" / "}<kbd className={"kbd"}>{"Ctrl+Shift+B"}</kbd>
</dd>
</div>
<div><dt>{"快速切换到前 9 个会话"}</dt>
<dd><kbd className={"kbd"}>{"Alt"}</kbd>
{" + "}<kbd className={"kbd"}>{"1"}</kbd>
{" .. "}<kbd className={"kbd"}>{"9"}</kbd>
</dd>
</div>
<div><dt>{"打开或关闭快捷键面板"}</dt>
<dd><kbd className={"kbd"}>{"?"}</kbd>
{" / "}<kbd className={"kbd"}>{"Esc"}</kbd>
</dd>
</div>
</dl>
</section>
<section className={"shortcut-group"}><h3>{"终端屏幕直输（聚焦屏幕且已接管）"}</h3>
<dl className={"shortcut-list"}><div><dt>{"发送 Ctrl+Enter 控制序列"}</dt>
<dd><kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"Enter"}</kbd>
</dd>
</div>
<div><dt>{"发送软换行 Shift+Enter"}</dt>
<dd><kbd className={"kbd"}>{"Shift"}</kbd>
{" + "}<kbd className={"kbd"}>{"Enter"}</kbd>
</dd>
</div>
<div><dt>{"常用控制键（中断 / 退出 / 清屏）"}</dt>
<dd><kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"C"}</kbd>
{" / "}<kbd className={"kbd"}>{"D"}</kbd>
{" / "}<kbd className={"kbd"}>{"L"}</kbd>
</dd>
</div>
<div><dt>{"粘贴文本到下方输入框预览"}</dt>
<dd><kbd className={"kbd"}>{"⌘"}</kbd>
{" / "}<kbd className={"kbd"}>{"Ctrl"}</kbd>
{" + "}<kbd className={"kbd"}>{"V"}</kbd>
</dd>
</div>
</dl>
</section>
</div>
</div>
</>}</div>
<div id={"toast-region"} className={"toast-region"} aria-live={"polite"} aria-atomic={"true"} {...bindings["toast-region"]}>{content["toast-region"] ?? <></>}</div>
</>;
}
