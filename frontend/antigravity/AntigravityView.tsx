import type { ComponentProps, ReactNode } from 'react';
export interface AntigravityViewBindings {
"i-folder"?: ComponentProps<'symbol'>;
"i-search"?: ComponentProps<'symbol'>;
"i-down"?: ComponentProps<'symbol'>;
"i-sun"?: ComponentProps<'symbol'>;
"i-moon"?: ComponentProps<'symbol'>;
"i-back"?: ComponentProps<'symbol'>;
"i-nav-back"?: ComponentProps<'symbol'>;
"i-nav-forward"?: ComponentProps<'symbol'>;
"i-refresh"?: ComponentProps<'symbol'>;
"i-plus"?: ComponentProps<'symbol'>;
"i-arrow"?: ComponentProps<'symbol'>;
"i-arrow-up"?: ComponentProps<'symbol'>;
"i-stop"?: ComponentProps<'symbol'>;
"i-pencil"?: ComponentProps<'symbol'>;
"i-trash"?: ComponentProps<'symbol'>;
"i-arrow-down"?: ComponentProps<'symbol'>;
"i-plugin"?: ComponentProps<'symbol'>;
"i-progress"?: ComponentProps<'symbol'>;
"i-sidebar"?: ComponentProps<'symbol'>;
"i-overview"?: ComponentProps<'symbol'>;
"i-copy"?: ComponentProps<'symbol'>;
"i-check"?: ComponentProps<'symbol'>;
"i-x"?: ComponentProps<'symbol'>;
"i-pin"?: ComponentProps<'symbol'>;
"i-diff"?: ComponentProps<'symbol'>;
"i-file"?: ComponentProps<'symbol'>;
"i-terminal"?: ComponentProps<'symbol'>;
"i-wrap"?: ComponentProps<'symbol'>;
"i-sliders"?: ComponentProps<'symbol'>;
"spectrum"?: ComponentProps<'linearGradient'>;
"sidebar-toggle"?: ComponentProps<'button'>;
"nav-back"?: ComponentProps<'button'>;
"nav-forward"?: ComponentProps<'button'>;
"search-toggle"?: ComponentProps<'button'>;
"back"?: ComponentProps<'button'>;
"project"?: ComponentProps<'small'>;
"title"?: ComponentProps<'h1'>;
"device-switcher"?: ComponentProps<'div'>;
"control"?: ComponentProps<'button'>;
"refresh"?: ComponentProps<'button'>;
"progress-toggle"?: ComponentProps<'button'>;
"new-chat"?: ComponentProps<'button'>;
"search-wrap"?: ComponentProps<'div'>;
"search"?: ComponentProps<'input'>;
"search-clear"?: ComponentProps<'button'>;
"browse"?: ComponentProps<'section'>;
"tree"?: ComponentProps<'div'>;
"empty"?: ComponentProps<'p'>;
"dot"?: ComponentProps<'span'>;
"device"?: ComponentProps<'button'>;
"device-menu"?: ComponentProps<'div'>;
"theme-toggle"?: ComponentProps<'button'>;
"theme-icon"?: ComponentProps<'use'>;
"active"?: ComponentProps<'section'>;
"chat"?: ComponentProps<'div'>;
"turn-rail"?: ComponentProps<'nav'>;
"messages"?: ComponentProps<'div'>;
"timeline"?: ComponentProps<'div'>;
"scroll-bottom"?: ComponentProps<'button'>;
"entry-form"?: ComponentProps<'form'>;
"entry-schema"?: ComponentProps<'pre'>;
"entry-args"?: ComponentProps<'textarea'>;
"plugin"?: ComponentProps<'div'>;
"overview-backdrop"?: ComponentProps<'div'>;
"overview"?: ComponentProps<'aside'>;
"pin-overview"?: ComponentProps<'button'>;
"close-overview"?: ComponentProps<'button'>;
"progress"?: ComponentProps<'div'>;
"status"?: ComponentProps<'p'>;
"error"?: ComponentProps<'p'>;
"queue"?: ComponentProps<'section'>;
"queue-toggle"?: ComponentProps<'button'>;
"queue-count"?: ComponentProps<'span'>;
"queue-list"?: ComponentProps<'ul'>;
"compose"?: ComponentProps<'form'>;
"attachments"?: ComponentProps<'div'>;
"attach"?: ComponentProps<'span'>;
"prompt"?: ComponentProps<'textarea'>;
"destination"?: ComponentProps<'div'>;
"target"?: ComponentProps<'button'>;
"target-label"?: ComponentProps<'span'>;
"target-menu"?: ComponentProps<'div'>;
"model-picker"?: ComponentProps<'div'>;
"model"?: ComponentProps<'button'>;
"model-label"?: ComponentProps<'span'>;
"model-menu"?: ComponentProps<'div'>;
"run-pill"?: ComponentProps<'span'>;
"run-label"?: ComponentProps<'span'>;
"stop"?: ComponentProps<'button'>;
"send-now"?: ComponentProps<'button'>;
"send"?: ComponentProps<'button'>;
"file-viewer"?: ComponentProps<'dialog'>;
"file-viewer-title"?: ComponentProps<'strong'>;
"toast"?: ComponentProps<'div'>;
}
// Preserve the established element order, IDs and classes; behavior is supplied by the page.
export function AntigravityView({ bindings = {}, content = {}, questionPanel, composeOverlay, sessionStatus, olderHistory }: { bindings?: AntigravityViewBindings; content?: Partial<Record<keyof AntigravityViewBindings, ReactNode>>; questionPanel?: ReactNode; composeOverlay?: ReactNode; sessionStatus?: ReactNode; olderHistory?: ReactNode }) {
return <><svg className={"symbols"} xmlns={"http://www.w3.org/2000/svg"} aria-hidden={"true"}><symbol id={"i-folder"} viewBox={"0 0 24 24"} {...bindings["i-folder"]}>{content["i-folder"] ?? <><path d={"M3 18V6a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v2M3 19l3-9h15l-3 9z"}></path>
</>}</symbol>
<symbol id={"i-search"} viewBox={"0 0 24 24"} {...bindings["i-search"]}>{content["i-search"] ?? <><circle cx={"10.5"} cy={"10.5"} r={"6"}></circle>
<path d={"m15.2 15.2 4.8 4.8"}></path>
</>}</symbol>
<symbol id={"i-down"} viewBox={"0 0 24 24"} {...bindings["i-down"]}>{content["i-down"] ?? <><path d={"m7 10 5 5 5-5"}></path>
</>}</symbol>
<symbol id={"i-sun"} viewBox={"0 0 24 24"} {...bindings["i-sun"]}>{content["i-sun"] ?? <><circle cx={"12"} cy={"12"} r={"4"}></circle>
<path d={"M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"}></path>
</>}</symbol>
<symbol id={"i-moon"} viewBox={"0 0 24 24"} {...bindings["i-moon"]}>{content["i-moon"] ?? <><path d={"M20 15A8.5 8.5 0 0 1 9 4a8.5 8.5 0 1 0 11 11z"}></path>
</>}</symbol>
<symbol id={"i-back"} viewBox={"0 0 24 24"} {...bindings["i-back"]}>{content["i-back"] ?? <><path d={"m11 6-6 6 6 6M5 12h14"}></path>
</>}</symbol>
<symbol id={"i-nav-back"} viewBox={"0 0 24 24"} {...bindings["i-nav-back"]}>{content["i-nav-back"] ?? <><path d={"m11 6-6 6 6 6M5 12h14"}></path>
</>}</symbol>
<symbol id={"i-nav-forward"} viewBox={"0 0 24 24"} {...bindings["i-nav-forward"]}>{content["i-nav-forward"] ?? <><path d={"m13 6 6 6-6 6M19 12H5"}></path>
</>}</symbol>
<symbol id={"i-refresh"} viewBox={"0 0 24 24"} {...bindings["i-refresh"]}>{content["i-refresh"] ?? <><path d={"M19.5 10a7.5 7.5 0 1 0-1.1 7.2M19.5 5v5h-5"}></path>
</>}</symbol>
<symbol id={"i-plus"} viewBox={"0 0 24 24"} {...bindings["i-plus"]}>{content["i-plus"] ?? <><path d={"M12 5v14M5 12h14"}></path>
</>}</symbol>
<symbol id={"i-arrow"} viewBox={"0 0 24 24"} {...bindings["i-arrow"]}>{content["i-arrow"] ?? <><path d={"M4 12h15m-6-6 6 6-6 6"}></path>
</>}</symbol>
<symbol id={"i-arrow-up"} viewBox={"0 0 24 24"} {...bindings["i-arrow-up"]}>{content["i-arrow-up"] ?? <><path d={"M12 19V5m-6 6 6-6 6 6"}></path>
</>}</symbol>
<symbol id={"i-stop"} viewBox={"0 0 24 24"} {...bindings["i-stop"]}>{content["i-stop"] ?? <><rect x={"7"} y={"7"} width={"10"} height={"10"} rx={"2"} fill={"currentColor"} stroke={"none"}></rect>
</>}</symbol>
<symbol id={"i-pencil"} viewBox={"0 0 24 24"} {...bindings["i-pencil"]}>{content["i-pencil"] ?? <><path d={"M14 5.5 18.5 10 8 20.5H3.5V16z"}></path>
<path d={"m12.5 7 4.5 4.5"}></path>
</>}</symbol>
<symbol id={"i-trash"} viewBox={"0 0 24 24"} {...bindings["i-trash"]}>{content["i-trash"] ?? <><path d={"M5 7h14M9 7V5h6v2M7 7l1 13h8l1-13"}></path>
</>}</symbol>
<symbol id={"i-arrow-down"} viewBox={"0 0 24 24"} {...bindings["i-arrow-down"]}>{content["i-arrow-down"] ?? <><path d={"M12 5v14m-6-6 6 6 6-6"}></path>
</>}</symbol>
<symbol id={"i-plugin"} viewBox={"0 0 24 24"} {...bindings["i-plugin"]}>{content["i-plugin"] ?? <><path d={"M4 10V5h5a3 3 0 1 1 6 0h4v5a3 3 0 1 0 0 6v4h-5a3 3 0 1 0-6 0H4z"}></path>
</>}</symbol>
<symbol id={"i-progress"} viewBox={"0 0 24 24"} {...bindings["i-progress"]}>{content["i-progress"] ?? <><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"3"}></rect>
<path d={"M14 4v16M6 10l2 2 3-4"}></path>
</>}</symbol>
<symbol id={"i-sidebar"} viewBox={"0 0 24 24"} {...bindings["i-sidebar"]}>{content["i-sidebar"] ?? <><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"2.5"}></rect>
<path d={"M9.5 4v16"}></path>
</>}</symbol>
<symbol id={"i-overview"} viewBox={"0 0 24 24"} {...bindings["i-overview"]}>{content["i-overview"] ?? <><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"2.5"}></rect>
<path d={"M14.5 4v16"}></path>
</>}</symbol>
<symbol id="i-branch" viewBox="0 0 24 24"><path d="M6 3v12m0 0a3 3 0 1 0 3 3 3 3 0 0 0-3-3Zm12-9a3 3 0 1 0-3 3 3 3 0 0 0 3-3Zm-3 3c0 3.5-2.5 5-9 5" /></symbol>
<symbol id={"i-copy"} viewBox={"0 0 24 24"} {...bindings["i-copy"]}>{content["i-copy"] ?? <><rect x={"8"} y={"4"} width={"11"} height={"13"} rx={"2"}></rect>
<path d={"M5 8v10a2 2 0 0 0 2 2h9"}></path>
</>}</symbol>
<symbol id={"i-check"} viewBox={"0 0 24 24"} {...bindings["i-check"]}>{content["i-check"] ?? <><path d={"m5 12.5 4.5 4.5 9.5-9.5"}></path>
</>}</symbol>
<symbol id={"i-x"} viewBox={"0 0 24 24"} {...bindings["i-x"]}>{content["i-x"] ?? <><path d={"M6 6l12 12M18 6 6 18"}></path>
</>}</symbol>
<symbol id={"i-pin"} viewBox={"0 0 24 24"} {...bindings["i-pin"]}>{content["i-pin"] ?? <><path d={"m14.5 4.5 5 5-2 2-1.5-.5-4.5 4.5.5 2.5-1.5 1.5-3.5-3.5-4 4-1-1 4-4-3.5-3.5 1.5-1.5 2.5.5 4.5-4.5-.5-1.5z"}></path>
</>}</symbol>
<symbol id={"i-diff"} viewBox={"0 0 24 24"} {...bindings["i-diff"]}>{content["i-diff"] ?? <><path d={"M12 5v6m-3-3h6M9 17h6"}></path>
<rect x={"4"} y={"3"} width={"16"} height={"18"} rx={"2.5"}></rect>
</>}</symbol>
<symbol id={"i-file"} viewBox={"0 0 24 24"} {...bindings["i-file"]}>{content["i-file"] ?? <><path d={"M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"}></path>
<path d={"M14 3v5h5"}></path>
</>}</symbol>
<symbol id={"i-terminal"} viewBox={"0 0 24 24"} {...bindings["i-terminal"]}>{content["i-terminal"] ?? <><rect x={"3"} y={"4"} width={"18"} height={"16"} rx={"2.5"}></rect>
<path d={"m7.5 10 3 2.5-3 2.5M12.5 15h4"}></path>
</>}</symbol>
<symbol id={"i-wrap"} viewBox={"0 0 24 24"} {...bindings["i-wrap"]}>{content["i-wrap"] ?? <><path d={"M4 7h16M4 12h12a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M4 17h4"}></path>
</>}</symbol>
<symbol id={"i-sliders"} viewBox={"0 0 24 24"} {...bindings["i-sliders"]}>{content["i-sliders"] ?? <><path d={"M4 7h16M4 17h16M9 4v6M15 14v6"}></path>
</>}</symbol>
</svg>
<div className={"shell"} data-view={"browse"} data-sidebar={"open"}><header className={"topbar"}><div className={"topbar-left"}><a className={"brand tool"} href={"/"} title={"返回 LinkDeck 设备列表"} aria-label={"返回 LinkDeck 设备列表"}><svg viewBox={"0 0 28 28"} aria-hidden={"true"}><defs><linearGradient id={"spectrum"} x2={".75"} y2={"1"} {...bindings["spectrum"]}>{content["spectrum"] ?? <><stop stopColor={"#f2c948"}></stop>
<stop offset={".34"} stopColor={"#fb716e"}></stop>
<stop offset={".6"} stopColor={"#6796ee"}></stop>
<stop offset={"1"} stopColor={"#48b6ed"}></stop>
</>}</linearGradient>
</defs>
<path fill={"url(#spectrum)"} d={"M2 24c5-6 7-19 11-20 6-2 6 8 9 14 1 3 3 5 4 6-4 0-7-4-10-9-2-3-4-2-6 1-3 5-5 8-8 8z"}></path>
</svg>
</a>
<button className={"tool"} id={"sidebar-toggle"} type={"button"} aria-label={"切换侧边栏"} title={"切换侧边栏 (⌘\\)"} aria-expanded={"true"} {...bindings["sidebar-toggle"]}>{content["sidebar-toggle"] ?? <><svg className={"icon"}><use href={"#i-sidebar"}></use>
</svg>
</>}</button>
<button className={"tool"} id={"nav-back"} type={"button"} aria-label={"上一会话"} title={"上一会话"} disabled {...bindings["nav-back"]}>{content["nav-back"] ?? <><svg className={"icon"}><use href={"#i-nav-back"}></use>
</svg>
</>}</button>
<button className={"tool"} id={"nav-forward"} type={"button"} aria-label={"下一会话"} title={"下一会话"} disabled {...bindings["nav-forward"]}>{content["nav-forward"] ?? <><svg className={"icon"}><use href={"#i-nav-forward"}></use>
</svg>
</>}</button>
<button className={"tool"} id={"search-toggle"} type={"button"} aria-label={"搜索项目与会话"} title={"搜索 (⌘K)"} aria-expanded={"false"} {...bindings["search-toggle"]}>{content["search-toggle"] ?? <><svg className={"icon"}><use href={"#i-search"}></use>
</svg>
</>}</button>
</div>
<div className={"topbar-main"}><button className={"tool"} id={"back"} type={"button"} aria-label={"返回项目列表"} title={"返回项目列表"} {...bindings["back"]}>{content["back"] ?? <><svg className={"icon"}><use href={"#i-back"}></use>
</svg>
</>}</button>
<div className={"heading"}><small id={"project"} {...bindings["project"]}>{content["project"] ?? <></>}</small>
<span className={"crumb-sep"} aria-hidden={"true"}>{"/"}</span>
<h1 id={"title"} {...bindings["title"]}>{content["title"] ?? <>{"新建会话"}</>}</h1>
</div>
<div className={"topbar-actions"}><nav className={"mode-switcher"} aria-label={"切换工作区"}><a href={"/terminal"} className={"mode-tab"}>{"终端"}</a>
<span className={"mode-tab active"} aria-current={"page"}>{"Antigravity"}</span>
<a href={"/codex"} className={"mode-tab"}>{"Codex"}</a>
</nav>
<div id={"device-switcher"} className={"device-switcher-slot"} {...bindings["device-switcher"]}>{content["device-switcher"] ?? <></>}</div>
<button id={"control"} type={"button"} className={"text-action"} hidden {...bindings["control"]}>{content["control"] ?? <></>}</button>
<button className={"tool"} id={"refresh"} type={"button"} aria-label={"刷新目录"} title={"刷新"} {...bindings["refresh"]}>{content["refresh"] ?? <><svg className={"icon"}><use href={"#i-refresh"}></use>
</svg>
</>}</button>
<button id={"progress-toggle"} type={"button"} className={"tool"} aria-label={"会话概览"} title={"会话概览"} aria-expanded={"false"} {...bindings["progress-toggle"]}>{content["progress-toggle"] ?? <><svg className={"icon"}><use href={"#i-overview"}></use>
</svg>
</>}</button>
</div>
</div>
</header>
<aside className={"sidebar"} aria-label={"会话导航"}><div className={"sidebar-top"}><button className={"new-chat"} id={"new-chat"} type={"button"} {...bindings["new-chat"]}>{content["new-chat"] ?? <><svg className={"icon"}><use href={"#i-plus"}></use>
</svg>
<span>{"新建会话"}</span>
</>}</button>
<div id={"search-wrap"} className={"search-wrap"} hidden {...bindings["search-wrap"]}>{content["search-wrap"] ?? <><svg className={"icon search-leading"} aria-hidden={"true"}><use href={"#i-search"}></use>
</svg>
<input id={"search"} type={"search"} aria-label={"搜索"} placeholder={"搜索项目、插件或会话"} {...bindings["search"]} /><button id={"search-clear"} className={"search-clear"} type={"button"} aria-label={"清空搜索"} hidden {...bindings["search-clear"]}>{content["search-clear"] ?? <><svg className={"icon"}><use href={"#i-x"}></use>
</svg>
</>}</button>
</>}</div>
</div>
<section id={"browse"} aria-label={"共享项目与插件"} {...bindings["browse"]}>{content["browse"] ?? <><div id={"tree"} {...bindings["tree"]}>{content["tree"] ?? <></>}</div>
<p id={"empty"} className={"hint"} role={"status"} {...bindings["empty"]}>{content["empty"] ?? <>{"正在连接本机设备…"}</>}</p>
</>}</section>
<div className={"sidebar-footer"}><div className={"device-picker"} title={"选择在线 Mac 设备"}><span className={"dot"} id={"dot"} {...bindings["dot"]}>{content["dot"] ?? <></>}</span>
<button id={"device"} type={"button"} aria-label={"选择在线设备"} aria-controls={"device-menu"} {...bindings["device"]}>{content["device"] ?? <>{"连接中"}</>}</button>
<div id={"device-menu"} className={"select-menu"} aria-label={"在线设备"} hidden {...bindings["device-menu"]}>{content["device-menu"] ?? <></>}</div>
<svg className={"icon"}><use href={"#i-down"}></use>
</svg>
</div>
<button className={"tool"} id={"theme-toggle"} type={"button"} aria-label={"切换明暗主题"} title={"切换明暗主题"} {...bindings["theme-toggle"]}>{content["theme-toggle"] ?? <><svg className={"icon"}><use id={"theme-icon"} href={"#i-sun"} {...bindings["theme-icon"]}>{content["theme-icon"] ?? <></>}</use>
</svg>
</>}</button>
<a className={"tool terminal-link"} href={"/terminal"} title={"切换到终端工作台"} aria-label={"切换到终端工作台"}><svg className={"icon"}><use href={"#i-terminal"}></use>
</svg>
</a>
</div>
</aside>
<main className={"workspace"} data-overview-pinned={"true"}><section id={"active"} aria-label={"当前会话或插件"} {...bindings["active"]}>{content["active"] ?? <>{sessionStatus}<div id={"chat"} {...bindings["chat"]}>{content["chat"] ?? <><nav id={"turn-rail"} className={"turn-rail"} aria-label={"对话轮次导航"} hidden {...bindings["turn-rail"]}>{content["turn-rail"] ?? <></>}</nav>
<div id={"messages"} {...bindings["messages"]}>{content["messages"] ?? <>{olderHistory}
<div id={"timeline"} aria-label={"对话记录"} {...bindings["timeline"]}>{content["timeline"] ?? <></>}</div>
</>}</div>
<button id={"scroll-bottom"} type={"button"} className={"scroll-bottom"} aria-label={"回到底部"} title={"回到底部"} hidden {...bindings["scroll-bottom"]}>{content["scroll-bottom"] ?? <><svg className={"icon"}><use href={"#i-arrow-down"}></use>
</svg>
</>}</button>
</>}</div>
<form id={"entry-form"} hidden {...bindings["entry-form"]}>{content["entry-form"] ?? <><label htmlFor={"entry-args"}>{"插件入口参数（JSON）"}</label>
<pre id={"entry-schema"} {...bindings["entry-schema"]}>{content["entry-schema"] ?? <></>}</pre>
<textarea defaultValue="{}" id={"entry-args"} rows={3} {...bindings["entry-args"]}></textarea>
<button className={"text-action"}>{"打开面板"}</button>
</>}</form>
<div id={"plugin"} {...bindings["plugin"]}>{content["plugin"] ?? <></>}</div>
</>}</section>
<div id={"overview-backdrop"} className={"overview-backdrop"} hidden {...bindings["overview-backdrop"]}>{content["overview-backdrop"] ?? <></>}</div>
<aside id={"overview"} aria-label={"会话概览"} hidden {...bindings["overview"]}>{content["overview"] ?? <><div className={"overview-heading"}><strong>{"概览"}</strong>
<div className={"overview-actions"}><button id={"pin-overview"} type={"button"} className={"tool"} aria-label={"固定概览面板"} title={"固定侧栏避让"} aria-pressed={"true"} {...bindings["pin-overview"]}>{content["pin-overview"] ?? <><svg className={"icon"}><use href={"#i-pin"}></use>
</svg>
</>}</button>
<button id={"close-overview"} type={"button"} className={"tool"} aria-label={"收起概览"} title={"收起概览"} {...bindings["close-overview"]}>{content["close-overview"] ?? <><svg className={"icon"}><use href={"#i-x"}></use>
</svg>
</>}</button>
</div>
</div>
<div id={"progress"} {...bindings["progress"]}>{content["progress"] ?? <></>}</div>
</>}</aside>
<footer><div className={"composer-alerts"}><p id={"status"} role={"status"} {...bindings["status"]}>{content["status"] ?? <></>}</p>
<p id={"error"} role={"alert"} {...bindings["error"]}>{content["error"] ?? <></>}</p>
</div>
{questionPanel}
<section id={"queue"} className={"queue-card"} hidden {...bindings["queue"]}>{content["queue"] ?? <><button id={"queue-toggle"} type={"button"} className={"queue-heading"} aria-expanded={"true"} aria-controls={"queue-list"} {...bindings["queue-toggle"]}>{content["queue-toggle"] ?? <><span>{"后续消息"}</span>
<span id={"queue-count"} className={"queue-count"} {...bindings["queue-count"]}>{content["queue-count"] ?? <>{"0"}</>}</span>
<small>{"当前任务完成后自动发送"}</small>
<svg className={"icon"}><use href={"#i-down"}></use>
</svg>
</>}</button>
<ul id={"queue-list"} {...bindings["queue-list"]}>{content["queue-list"] ?? <></>}</ul>
</>}</section>
<form id={"compose"} {...bindings["compose"]}>{composeOverlay}{content["compose"] ?? <><div id={"attachments"} className={"compose-attachments"} {...bindings["attachments"]}>{content["attachments"] ?? <></>}</div>
<textarea id={"prompt"} aria-label={"消息"} rows={1} maxLength={16384} placeholder={"输入消息…"} disabled {...bindings["prompt"]}></textarea>
<div className={"compose-tools"}><span id={"attach"} className={"compose-attach"} {...bindings["attach"]}>{content["attach"] ?? <></>}</span>
<div id={"destination"} className={"destination"} {...bindings["destination"]}>{content["destination"] ?? <><button id={"target"} type={"button"} aria-label={"新会话所属项目"} aria-controls={"target-menu"} {...bindings["target"]}>{content["target"] ?? <><svg className={"icon"}><use href={"#i-folder"}></use>
</svg>
<span id={"target-label"} {...bindings["target-label"]}>{content["target-label"] ?? <></>}</span>
<svg className={"icon"}><use href={"#i-down"}></use>
</svg>
</>}</button>
<div id={"target-menu"} className={"select-menu"} aria-label={"项目"} hidden {...bindings["target-menu"]}>{content["target-menu"] ?? <></>}</div>
</>}</div>
<div id={"model-picker"} hidden {...bindings["model-picker"]}>{content["model-picker"] ?? <><button id={"model"} type={"button"} data-tip={"选择模型"} aria-expanded={"false"} aria-controls={"model-menu"} {...bindings["model"]}>{content["model"] ?? <><span id={"model-label"} {...bindings["model-label"]}>{content["model-label"] ?? <>{"选择模型"}</>}</span>
<svg className={"icon"}><use href={"#i-down"}></use>
</svg>
</>}</button>
<div id={"model-menu"} role={"group"} aria-label={"模型"} hidden {...bindings["model-menu"]}>{content["model-menu"] ?? <></>}</div>
</>}</div>
<span className={"spacer"}></span>
<span id={"run-pill"} className={"run-pill"} hidden {...bindings["run-pill"]}>{content["run-pill"] ?? <><i className={"pulse-dot"} aria-hidden={"true"}></i>
<span id={"run-label"} {...bindings["run-label"]}>{content["run-label"] ?? <>{"执行中"}</>}</span>
</>}</span>
<button id={"stop"} className={"compose-action stop"} type={"button"} aria-label={"停止任务"} title={"停止任务"} hidden {...bindings["stop"]}>{content["stop"] ?? <><svg className={"icon"}><use href={"#i-stop"}></use>
</svg>
</>}</button>
<button id={"send-now"} className={"compose-action"} aria-label={"立即发送（打断当前执行）"} title={"立即发送：打断当前执行（Alt+Enter）"} hidden disabled {...bindings["send-now"]}>{content["send-now"] ?? <><svg className={"icon"}><use href={"#i-bolt"}></use>
</svg>
</>}</button>
<button id={"send"} aria-label={"发送消息"} title={"发送消息"} disabled {...bindings["send"]}>{content["send"] ?? <><svg className={"icon"}><use href={"#i-arrow-up"}></use>
</svg>
</>}</button>
</div>
</>}</form>
</footer>
</main>
</div>
<dialog id={"file-viewer"} className={"file-viewer"} aria-labelledby={"file-viewer-title"} {...bindings["file-viewer"]}>{content["file-viewer"] ?? <><div className={"file-viewer-header"}><div><strong id={"file-viewer-title"} {...bindings["file-viewer-title"]}>{content["file-viewer-title"] ?? <>{"本地文件"}</>}</strong>
<p className={"file-path"}></p>
</div>
<button className={"tool file-close"} type={"button"} aria-label={"关闭文件查看"} title={"关闭"}><svg className={"icon"}><use href={"#i-x"}></use>
</svg>
</button>
</div>
<div className={"file-viewer-toolbar"}><div className={"file-viewer-tabs"} aria-label={"查看方式"}><button className={"file-view-preview"} type={"button"} aria-pressed={"false"} hidden>{"预览"}</button>
<button className={"file-view-source"} type={"button"} aria-pressed={"true"}>{"源码"}</button>
<button className={"file-view-diff"} type={"button"} aria-pressed={"false"}>{"Diff"}</button>
</div>
<button className={"file-copy text-action"} type={"button"} disabled>{"复制代码"}</button>
</div>
<div className={"file-viewer-status"}><p className={"file-notice"} role={"status"}></p>
<button className={"file-retry text-action"} type={"button"} hidden>{"重试"}</button>
</div>
<div className={"file-content"} tabIndex={0} aria-label={"本地文件内容"}></div>
</>}</dialog>
<div id={"toast"} className={"toast"} role={"status"} aria-live={"polite"} hidden {...bindings["toast"]}>{content["toast"] ?? <></>}</div>
</>;
}
