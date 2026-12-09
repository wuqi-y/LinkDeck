# 多 Agent 架构与维护边界

应用运行时代码统一使用严格 TypeScript。Web 的终端、Antigravity、多 Agent 工作台，以及 Electron 配置页面，统一由 React + React Router + Zustand 管理。Python iTerm2 桥接（仅 macOS）保留其原生实现；Electron 的极小 ESM 引导文件、PM24/ESLint 配置和 Node 测试仍使用 JavaScript。

## 页面、状态与渲染

| 入口 | 页面 | 状态 |
| --- | --- | --- |
| `/` 设备列表 | `frontend/devices/HomePage.tsx` | `frontend/state/devices.ts` |
| `/terminal` | `frontend/terminal/TerminalPage.tsx` | `frontend/terminal/store.ts` |
| `/browser` | `frontend/browser/BrowserPage.tsx` | `frontend/browser/store.ts` |
| `/agy`，含 `device` / `session` 查询参数 | `frontend/antigravity/AntigravityPage.tsx` | `frontend/antigravity/store.ts` |
| `/agents/*` | `frontend/App.tsx` | `frontend/state/workspace.ts` |
| Electron `#/overview`、`#/agent`、`#/terminal`、`#/browser` | `frontend/desktop/DesktopPage.tsx` | `frontend/desktop/store.ts` |

Web 使用 BrowserRouter，各入口及 Agent 深链由 Server 提供同一份 HTML。工作区路由由 `RequireDevice` 包裹：未在设备列表选中设备时跳回 `/`；选中的设备只存于内存，刷新后回到设备列表。Electron 发布模式从本地文件加载，开发模式从启动脚本创建的 loopback Vite 服务加载，均使用 HashRouter 切换配置标签。页面沿用原有 CSS、元素顺序、类名、文案和快捷键；Web 样式按页面挂载和清理，避免跨页面污染。

`frontend/state/channel.ts` 是 Web 设备验证、WebSocket 生命周期、重连、背压和请求关联的唯一实现。各页面的 store 处理业务状态和操作，组件维护抽屉、焦点等局部界面状态。请求在发送前登记，发送失败不清空终端草稿；断线、退出、切换会话或卸载会拒绝待确认请求，已发送操作不会自动重放。连接和页面代次隔离迟到响应。

时间线、模型菜单、项目树、队列、文件/PDF 预览与插件面板位于 `frontend/renderers/`。这些模块已迁为 TS，通过 React 生命周期拥有的 DOM 内容区域挂载，并在卸载时释放监听器、定时器和预览资源。它们负责富内容渲染，业务目录、会话选择和请求状态只存于 Zustand；不得恢复旧页面脚本或新增另一份业务状态。

## 设备身份与 Web 授权

- `client/identity.ts` 生成 9 位设备 ID（本机指纹 + 256 位随机盐 + UUID + 时钟 + 进程号，SHA-256 后取模），并生成 32 字节设备凭据和 16 位随机访问密码；三者经 Electron safeStorage 加密写入 `.client-data/config.json`。`identityProblem` 通过机器摘要发现被复制到其他机器的配置并重新生成。
- `hello` 携带 `deviceId`、`secret` 和 `verifier`（scrypt N=16384、r=8、p=1 的 `{salt, hash}`）。`server/registry.ts` 先到先得地把 ID 绑定到 `sha256(secret)` 并原子写入 `SERVER_DATA_DIR/devices.json`；冲突以 4009 关闭，Client 换新 ID 重试。同一设备的新连接替换旧连接（旧连接 4000 关闭）。
- Client 修改密码时发送 `verifier`；Server 立即撤销所有页面对该设备的授权与会话，再用页面持有的密码重新验证。
- Web 升级只校验同源，页面初始没有任何设备权限。页面发送 `{type:'auth', devices:[{deviceId,password}]}` 替换自己的整套凭据，Server 对每台设备回复 `auth-result`（`ok` / `offline` / `denied` / `locked`）。目录按页面过滤，只含已验证的设备；`attach` 和后续操作要求设备在该页面的授权集合中。验证期间收到的消息排在验证之后处理。
- 页面持有的密码只在 socket 生命周期内存于 Server 内存，用于设备重新上线或修改密码后复核。`server/auth.ts` 的 `AttemptGuard` 按 IP 限制验证次数，并按 IP 和设备分别计算错误次数；曾验证通过、因所有者改密而失效的密码不计入错误。
- 每次 `auth` 必须带 `browser: {id, fingerprint, info}`（`frontend/state/browser.ts`：localStorage 中的随机 128 位 ID，加稳定特征的 64 位哈希）。带 `probe: true` 的连接（首页与添加设备时的验证）只得到 `auth-result`，不进入授权集合、不收目录，也不出现在设备所有者的列表中。
- Server 按设备汇总已授权、非 probe 的页面（同一 Web ID 合并），在变化时向 Client 发送 `{type:'webs'}`，含浏览器信息、Server 记录的 IP、连接时间与正在查看的会话。Client 发送 `kick`（断开该 Web ID 的所有页面，状态 `kicked`）或 `blocklist`（整表替换，条目为 Web ID、可选指纹和 `expiresIn`；匹配的页面状态 `blocked`）。两者都删除页面持有的该设备密码，之后须重新验证；不计入错误次数。黑名单也随 `hello` 发送，设备重新上线时不会先放行被拉黑的页面。Client 把黑名单保存在 `config.json` 的 `webBlocklist`，临时条目按到期时间清理。指纹由 Web 端 `browserFingerprint` 计算：只取在普通窗口与无痕窗口中都稳定的特征（按浏览器引擎取舍，Safari 的屏幕尺寸、Firefox 隐私窗口的 CPU 核数等会被改写的特征不计入），所以按指纹拦截时无痕窗口同样命中。
- `TRUST_PROXY=1` 时 Server 使用 `X-Forwarded-For` 最后一项作为来源 IP，用于展示和按 IP 限流。
- `frontend/state/devices.ts` 在 localStorage（`linkdeck-devices`）保存设备 ID、密码和名称；首页用一条连接验证所有已保存设备，工作区只发送当前设备的凭据。切换设备调用 `channel.restart()` 换新连接。

## 宿主与协议

- `client/browser/` 通过 CDP 接入所选标签页。浏览器工作区通过设备授权的网站隧道传输 DOM 增量、显示资源、局部画面与输入。控制台切换、断开或撤权会终止会话。协议和限制见 [浏览器镜像](browser-dom-mirror.md)。
- `shared/agents.ts` 定义目录、操作、能力及输入校验；`shared/terminal.ts`、`conversation.ts` 和 `desktop.ts` 定义终端、会话与 IPC 契约。类型不能替代外部输入校验。
- `client/agents/manager.ts` 管理本次连接的适配器，各 Agent 独立启动、上报与清理。旧连接的异步结果不能进入新连接。
- `client/agents/antigravity.ts` 复用 `client/agy/` 的会话、插件、文件、实时输出与 sidecar；`client/codex/` 提供只读本地记录适配，以及显式授权的共享 Unix socket / 回环 WS 控制；JSON-RPC 关联共用实现，Client 不启动独立 CLI，发现桌面仍使用其他进程时拒绝开放写入。
- `client/codex/restart.ts` 经受信 IPC 提供实际状态读取和幂等的接入操作。已连接直接返回；首次接入预检 Codex Home 下的 socket、权限和实际持有者 PID，正常退出 App、等待私有 CLI 结束，再通过 `ws+unix://localhost…:/rpc` 启动地址连接已有 daemon，连续验证 App 主进程或其 bundle 内 helper 的实际连接。状态读取和地址发现只检查进程/socket，不发送会修改 daemon 身份的 RPC initialize；实际写连接仍校验服务返回的 Codex Home。启动参数仅对本次启动有效，不安装或启动 daemon；没有服务、取消退出、启动失败或版本不兼容均明确报错。前端启动、窗口焦点与刷新时读取状态，失败显示未知。连接状态不能证明模型网关已接受请求。
- `codexRemoteEnabled` 是独立的持久授权，switch 即时保存并调用 `Connection.configureCodex`，不重启 App、不重连终端或其他 Agent、不保存其他草稿。AgentManager 先撤下 Codex 目录和旧 host，再关闭连接；每次配置有独立 revision，丢弃旧目录、结果和状态。前端分别展示保存授权与 App 实际连接。授权更新与接入、配置保存由主进程串行化；写入权限仍单独保存。
- 中转按 `(deviceId, provider, sessionId)` 隔离目录、控制租约、请求与结果。能力声明和可写权限分别检查；宿主每次执行前重新检查项目授权。
- macOS 的登录 Shell 和 Windows 的 PowerShell 共用 `client/terminal/hosted.ts`。node-pty 启动本机 Shell，`@xterm/headless` 维护屏幕，`screen.ts` 输出两端共用的 `screen` 与 `scrollback-result`。Mac 的 Python 桥接独立同步现有 iTerm2 窗口，`Connection` 用会话 ID 分发订阅和输入。新增的 `shell` 设备类型通过 Server 的 `macTerminal` 能力协商，连接旧 Server 时仍可同步 iTerm2。
- `terminal-create` 要求设备授权，`terminal-close` 还要求持有该托管会话的输入租约。iTerm2 会话由 iTerm2 管理。托管 Shell 跨 Server 重连保留，退出 Client 时结束。Shell 环境移除客户端令牌和 Electron、Node 调试开关。PowerShell 用 OSC 9;9 上报工作目录，Mac 支持 shell integration 的 OSC 7。
- `shared/legacy-agy.ts` 保留既有 Antigravity 消息协议兼容，旧目录字段由统一目录投影，不维护第二份状态。
- 文件读取、Diff、分块预览与路径授权只有一份实现，位于 `client/files/`；任何 Agent 失败都不应清空其他 Agent 或终端。

## 运行与构建

服务端开发模式使用 `tsx` 加载 TS 源码；生产模式由 Node/PM24 直接运行 `dist/server/index.mjs`，无需 TS 加载器。Electron 由 `client/main.mjs` 注册 ESM 加载器后导入 `client/main.ts`。独立 Antigravity sidecar 的清单以 Node `--import` 加载同一 checkout 的 `tsx` 和 `main.ts`；安装器识别旧 `main.mjs` 清单并保留已有启用状态。

显式运行 `pnpm run build` 会执行：

1. 严格类型检查，再由 Vite 构建 Web 到 `dist/workspace/`。
2. 按 `server/source-assets.ts` 的同一白名单生成 `dist/public/`，包含样式、图片、去类型后的沙箱 JS 和 PDF 静态资源，以及私有 MIME 清单。
3. esbuild 将服务端及共享业务模块打成 `dist/server/index.mjs`，保留 `ws` 为运行依赖。编译常量移除 Vite 开发分支和源码资源发现分支；运行时仅从产物相邻目录读取资源，不依赖工作目录中的源码。

`pnpm run build` 是线上唯一构建入口，替代原来的 `build:web`。`pnpm run build:client` 独立构建 Electron 配置页和 sandbox preload 到 `dist/desktop/`，不覆盖服务端产物。Git 只记录源码和依赖锁文件，`dist/` 已忽略；服务器/CI 安装构建依赖后生成产物，不将产物提交回 Git。部署携带三个服务端产物目录、包清单/锁文件和 PM24 配置，再安装生产依赖并单独配置 `.env`。普通 Server/Client 启动不构建：缺失入口/静态清单会报错退出，缺少 Web 入口返回 503；Electron 缺少页面或 preload 明确报错退出。

`pnpm run dev` 不依赖发布产物，也不需要手动 build：

- Server 仅在 `--dev` 时动态加载 `scripts/dev-web.ts`，将 Vite 中间件和 HMR 接到同一 HTTP 服务；`/`、`/agy` 和 `/agents/*` 实时转换源码 HTML。HMR 只接收 `/workspace/__hmr` 的 `vite-hmr` / `vite-ping` 协议，其余升级继续走业务鉴权。
- `scripts/start-client.ts --dev` 自动编译 sandbox preload 到 `dist/dev/preload.cjs`，然后创建 loopback Vite 服务，等待就绪后启动 Electron；退出时清理服务。主进程和 preload 由内容监听器触发重启，前端 TSX 由 React Fast Refresh 更新。
- Vite 模块图内的 CSS 使用 HMR；独立提供的 Web 样式和沙箱资源改动触发整页刷新。原来的产物哈希轮询脚本已移除。
- `dev:server` 与 `dev:client` 可以独立运行。共享协议变更重启两端，后端重启后 Web 自动重连并重新验证设备密码，Client 重启后需要重新连接。

开发模式仅为 Fast Refresh 前导脚本和样式注入放宽页面 CSP；生产 HTML、生产响应以及文件/插件沙箱的策略保持不变。Vite 文件白名单不包含项目根目录、服务端源码和 Client 运行数据；开发服务不能用于线上发布。

`web/file-frame.ts`、`web/plugin-frame.ts` 保持独立沙箱入口，开发时由 Server 去类型后提供，发布时在构建阶段去类型并复制。Antigravity 用量表达式同样从独立的 `usage-renderer.ts` 去类型后生成，避免把 TS 加载器生成的闭包辅助函数带入远端窗口。以上模块应保持可直接去类型的语法。最低 Node 版本为 22.13。

## Codex App 发送通道

Client 固定使用 AppBridgeRpc（`app://`）：本机调试连接加载固定消息桥，通过 App 的 `electronBridge` 调用已初始化的私有后台。Client 不发送第二次 initialize，没有可配置的 unix/ws 写入通道，也不回退到共享后台。入口校验当前用户、App 进程、回环监听与唯一主窗口，随后核对 Codex Home / 后台 PID。UI 启用按钮正常重启 App并传入本次调试参数，不修改安装文件；远程授权开关不启动或重启 App。

注入桥限定 RPC 方法、local host 与已加入会话，配置内容不离开 App，审批只接受已观察的有效请求。关闭连接清理监听，失联时租约过期；远程 release 不卸载 App 自己的订阅。App 重载和请求超时均使写入失效，结果未知时不重放。

## 安全与兼容约束

保持原入口（终端已移至 `/terminal`）、WebSocket 路径、已保存共享选择、插件授权、文件范围、输入租约与断线不重放。Codex 仅列出 App 项目，首次和旧版默认空选择预选全部，仍需保存并重连才共享，写入默认关闭。`codexProjectSelectionVersion: 1` 标记新选择规则；首次未配置选择 `null` 与用户明确清空 `[]` 必须区分。

`codexRemoteEnabled` 缺省为 true，兼容已选择项目的历史共享；显式 false 撤销全部 Codex 入口但保留选择。会话归属结合只读 App `local_thread_catalog`、核心索引 App projectId 及旧版记录，避免依赖进程级 originator；仍校验本机用户会话、项目、cwd、归档和 projectless。新建权限只读当前 App owner 的明确选择，缺省交由 App 后台、未知值报错；续聊和分叉不覆写原权限。私有 schema 变更明确报错，此范围不代表 ChatGPT 云账户隔离。

桌面 IPC 仅接受当前窗口的指定页面：发布模式为本地 HTML，开发模式为经过校验的 `http://127.0.0.1:端口/desktop.html`。允许 HashRouter fragment，拒绝其他来源、端口、路径与查询参数。renderer 只得到受限的类型化 API，不获取 Node 能力或已保存密钥。连接配置先校验并成功持久化，再提交内存授权。文件和插件沙箱继续使用独立 CSP，插件脚本不获得外部网络或宿主文件访问能力。静态资源通过白名单枚举，不能用请求路径直接映射宿主文件。

## 回归方式与限制

`pnpm run check` 包含 strict TypeScript、ESLint、Node 测试和 Python unittest（`scripts/test-bridge.ts` 仅在 macOS 且存在 `.venv` 时运行），不构建、不监听端口、不启动应用。`tests/fixtures/layout/` 保存迁移前 HTML，结构测试比较完整元素树、类名、控件属性和文案；React 挂载测试覆盖路由切换、连接清理、终端快捷键/IME、模型/队列与桌面保存。状态与协议测试覆盖权限、背压、异步竞态、确认超时、文件边界和桥接行为。

Node 测试限制为 4 个文件并发，避免 PDF/TS 加载、多进程 MCP 与文件监听测试争抢资源。监听测试使用临时目录和测试子进程，不启动项目服务；重启等待预算包含 supervisor 的 5 秒优雅退出时间。

开发测试在不监听端口的 Vite 中间件实例上验证真实 HTML/TSX 转换与 Fast Refresh 注入；用替身验证 preload 编译、开发服务就绪、失败清理顺序。显式 `pnpm run build` 后可运行 `pnpm run test:release`，检查搬离源码目录的部署产物，通过原生 Node 加载真实服务端入口并执行内存 HTTP 请求，禁止实际监听。结构和模拟 DOM 交互通过不等于真实像素、浏览器布局或系统桥接验收；实际 HMR 连接、Electron sandbox、iTerm2 授权、真实 Windows 上的 ConPTY / PowerShell、移动软键盘、实际 Antigravity 数据与跨网络连接需另行验证。Codex 已验收真实 App 发送与远程事件接收、远程消息在 App 无需刷新显示；完整更新后的 Client/Web 流程、公网访问与 App 升级兼容性仍待验收，见 Codex 接入文档。
