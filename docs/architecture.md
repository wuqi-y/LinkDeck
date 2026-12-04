# 多 Agent 架构与维护边界

应用运行时代码统一使用严格 TypeScript。Web 的终端、Antigravity、多 Agent 工作台，以及 Electron 配置页面，统一由 React + React Router + Zustand 管理。Python iTerm2 桥接保留其原生实现；Electron 的极小 ESM 引导文件、PM2/ESLint 配置和 Node 测试仍使用 JavaScript。

## 页面、状态与渲染

| 入口 | 页面 | 状态 |
| --- | --- | --- |
| `/` | `frontend/terminal/TerminalPage.tsx` | `frontend/terminal/store.ts` |
| `/agy`，含 `device` / `session` 查询参数 | `frontend/antigravity/AntigravityPage.tsx` | `frontend/antigravity/store.ts` |
| `/agents/*` | `frontend/App.tsx` | `frontend/state/workspace.ts` |
| Electron `#/overview`、`#/agent`、`#/terminal` | `frontend/desktop/DesktopPage.tsx` | `frontend/desktop/store.ts` |

Web 使用 BrowserRouter，三个入口及 Agent 深链由 Server 提供同一份 HTML。Electron 发布模式从本地文件加载，开发模式从启动脚本创建的 loopback Vite 服务加载，均使用 HashRouter 切换配置标签。页面沿用原有 CSS、元素顺序、类名、文案和快捷键；Web 样式按页面挂载和清理，避免跨页面污染。

`frontend/state/channel.ts` 是 Web 鉴权、WebSocket 生命周期、重连、背压和请求关联的唯一实现。各页面的 store 处理业务状态和操作，组件维护抽屉、焦点等局部界面状态。请求在发送前登记，发送失败不清空终端草稿；断线、退出、切换会话或卸载会拒绝待确认请求，已发送操作不会自动重放。连接和页面代次隔离迟到响应。

时间线、模型菜单、项目树、队列、文件/PDF 预览与插件面板位于 `frontend/renderers/`。这些模块已迁为 TS，通过 React 生命周期拥有的 DOM 内容区域挂载，并在卸载时释放监听器、定时器和预览资源。它们负责富内容渲染，业务目录、会话选择和请求状态只存于 Zustand；不得恢复旧页面脚本或新增另一份业务状态。

## 宿主与协议

- `shared/agents.ts` 定义目录、操作、能力及输入校验；`shared/terminal.ts`、`conversation.ts` 和 `desktop.ts` 定义终端、会话与 IPC 契约。类型不能替代外部输入校验。
- `client/agents/manager.ts` 管理本次连接的适配器，各 Agent 独立启动、上报与清理。旧连接的异步结果不能进入新连接。
- `client/agents/antigravity.ts` 复用 `client/agy/` 的会话、插件、文件、实时输出与 sidecar；`client/codex/` 提供只读本地记录适配，以及显式授权的共享 Unix socket / 回环 WS 控制；JSON-RPC 关联共用实现，Client 不启动独立 CLI，发现桌面仍使用其他进程时拒绝开放写入。
- `client/codex/restart.ts` 经本地受信 IPC 提供共享状态读取和布尔开关，切换时执行 ChatGPT 正常退出与重新启动；开启前预检默认共享 socket、Codex Home、服务 PID，等待旧 App 与私有 CLI 退出，通过显式 `ws+unix://localhost…:/rpc` 启动地址连接现有 daemon，并通过 macOS Unix socket 核验新主进程或其 bundle 内 helper 的实际连接。状态读取与切换后验证复用同一进程/socket 检查；关闭时清除共享启动参数并验证独立 CLI，不停止 daemon。IPC 不接受命令或 App 路径，主进程串行化重启与配置保存；前端启动、窗口焦点与手动刷新时读取实际状态，探测失败显示未知。仅在切换验证成功后更新草稿，项目授权仍需显式保存。没有 daemon、取消退出、启动失败或版本不兼容均明确报错。
- 中转按 `(deviceId, provider, sessionId)` 隔离目录、控制租约、请求与结果。能力声明和可写权限分别检查；宿主每次执行前重新检查项目授权。
- `shared/legacy-agy.ts` 保留既有 Antigravity 消息协议兼容，旧目录字段由统一目录投影，不维护第二份状态。
- 文件读取、Diff、分块预览与路径授权只有一份实现，位于 `client/files/`；任何 Agent 失败都不应清空其他 Agent 或终端。

## 运行与构建

服务端开发模式使用 `tsx` 加载 TS 源码；生产模式由 Node/PM2 直接运行 `dist/server/index.mjs`，无需 TS 加载器。Electron 由 `client/main.mjs` 注册 ESM 加载器后导入 `client/main.ts`。独立 Antigravity sidecar 的清单以 Node `--import` 加载同一 checkout 的 `tsx` 和 `main.ts`；安装器识别旧 `main.mjs` 清单并保留已有启用状态。

显式运行 `npm run build` 会执行：

1. 严格类型检查，再由 Vite 构建 Web 到 `dist/workspace/`。
2. 按 `server/source-assets.ts` 的同一白名单生成 `dist/public/`，包含样式、图片、去类型后的沙箱 JS 和 PDF 静态资源，以及私有 MIME 清单。
3. esbuild 将服务端及共享业务模块打成 `dist/server/index.mjs`，保留 `ws` 为运行依赖。编译常量移除 Vite 开发分支和源码资源发现分支；运行时仅从产物相邻目录读取资源，不依赖工作目录中的源码。

`npm run build` 是线上唯一构建入口，替代原来的 `build:web`。`npm run build:client` 独立构建 Electron 配置页和 sandbox preload 到 `dist/desktop/`，不覆盖服务端产物。Git 只记录源码和依赖锁文件，`dist/` 已忽略；服务器/CI 安装构建依赖后生成产物，不将产物提交回 Git。部署携带三个服务端产物目录、包清单/锁文件和 PM2 配置，再安装生产依赖并单独配置 `.env`。普通 Server/Client 启动不构建：缺失入口/静态清单会报错退出，缺少 Web 入口返回 503；Electron 缺少页面或 preload 明确报错退出。

`npm run dev` 不依赖发布产物，也不需要手动 build：

- Server 仅在 `--dev` 时动态加载 `scripts/dev-web.ts`，将 Vite 中间件和 HMR 接到同一 HTTP 服务；`/`、`/agy` 和 `/agents/*` 实时转换源码 HTML。HMR 只接收 `/workspace/__hmr` 的 `vite-hmr` / `vite-ping` 协议，其余升级继续走业务鉴权。
- `scripts/start-client.ts --dev` 自动编译 sandbox preload 到 `dist/dev/preload.cjs`，然后创建 loopback Vite 服务，等待就绪后启动 Electron；退出时清理服务。主进程和 preload 由内容监听器触发重启，前端 TSX 由 React Fast Refresh 更新。
- Vite 模块图内的 CSS 使用 HMR；独立提供的 Web 样式和沙箱资源改动触发整页刷新。原来的产物哈希轮询脚本已移除。
- `dev:server` 与 `dev:client` 可以独立运行。共享协议变更重启两端，后端重启后需要重新登录，Client 重启后需要重新连接。

开发模式仅为 Fast Refresh 前导脚本和样式注入放宽页面 CSP；生产 HTML、生产响应以及文件/插件沙箱的策略保持不变。Vite 文件白名单不包含项目根目录、服务端源码和 Client 运行数据；开发服务不能用于线上发布。

`web/file-frame.ts`、`web/plugin-frame.ts` 保持独立沙箱入口，开发时由 Server 去类型后提供，发布时在构建阶段去类型并复制。Antigravity 用量表达式同样从独立的 `usage-renderer.ts` 去类型后生成，避免把 TS 加载器生成的闭包辅助函数带入远端窗口。以上模块应保持可直接去类型的语法。最低 Node 版本为 22.13。

## 安全与兼容约束

保持原入口、登录 Cookie、WebSocket 路径、设备 ID、已保存共享选择、插件授权、文件范围、输入租约与断线不重放。Codex 仅列出 App 项目，首次和旧版默认空选择预选全部，仍需保存并重连才共享，写入默认关闭。`codexProjectSelectionVersion: 1` 标记新选择规则；首次未配置选择 `null` 与用户明确清空 `[]` 必须区分。

桌面 IPC 仅接受当前窗口的指定页面：发布模式为本地 HTML，开发模式为经过校验的 `http://127.0.0.1:端口/desktop.html`。允许 HashRouter fragment，拒绝其他来源、端口、路径与查询参数。renderer 只得到受限的类型化 API，不获取 Node 能力或已保存密钥。连接配置先校验并成功持久化，再提交内存授权。文件和插件沙箱继续使用独立 CSP，插件脚本不获得外部网络或宿主文件访问能力。静态资源通过白名单枚举，不能用请求路径直接映射宿主文件。

## 回归方式与限制

`npm run check` 包含 strict TypeScript、ESLint、Node 测试和 Python unittest，不构建、不监听端口、不启动应用。`tests/fixtures/layout/` 保存迁移前 HTML，结构测试比较完整元素树、类名、控件属性和文案；React 挂载测试覆盖路由切换、连接清理、终端快捷键/IME、模型/队列与桌面保存。状态与协议测试覆盖权限、背压、异步竞态、确认超时、文件边界和桥接行为。

Node 测试限制为 4 个文件并发，避免 PDF/TS 加载、多进程 MCP 与文件监听测试争抢资源。监听测试使用临时目录和测试子进程，不启动项目服务；重启等待预算包含 supervisor 的 5 秒优雅退出时间。

开发测试在不监听端口的 Vite 中间件实例上验证真实 HTML/TSX 转换与 Fast Refresh 注入；用替身验证 preload 编译、开发服务就绪、失败清理顺序。显式 `npm run build` 后可运行 `npm run test:release`，检查搬离源码目录的部署产物，通过原生 Node 加载真实服务端入口并执行内存 HTTP 请求，禁止实际监听。结构和模拟 DOM 交互通过不等于真实像素、浏览器布局或系统桥接验收；实际 HMR 连接、Electron sandbox、iTerm2 授权、移动软键盘、实际 Antigravity 数据与跨网络连接需另行验证。Codex 已实测共享 Unix socket 的只读连接和桌面进程不一致检测，真实续聊需在桌面切换到共享服务后验收；见 Codex 接入文档。
