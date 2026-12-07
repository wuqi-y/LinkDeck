# TypeScript / React 迁移回归记录

验证日期：2026-12-03。范围包括 Server、Electron 主进程/preload、终端、Antigravity、多 Agent 工作台和共享协议。iTerm2 Python 桥接保留 Python；引导、工具配置和测试中的必要 JavaScript 不作为第二套业务实现。

## 已执行

`npm run check` 通过：strict TypeScript、ESLint、173 项 Node 测试、9 项 Python unittest，零失败、零跳过。迁移前基线为 149 项 Node 测试、9 项 Python 测试；开发热更新补齐后为 172 项 Node 测试。统一构建额外通过 `npm run build` 和 `npm run test:release` 的 1 项部署产物测试。本次改动通过工作区 `git diff --check`；保留既有暂存内容和状态。

| 领域 | 回归内容 | 主要测试 |
| --- | --- | --- |
| 原 UI 结构 | 终端、Antigravity、桌面的元素顺序、类名、标签、控件属性对照旧 HTML | `layout.test.mjs` |
| React 交互 | StrictMode 挂载、IME、快捷键、粘滞 Ctrl、长按移出停止、模型菜单、队列、桌面标签/保存、主题动画、搜索焦点、路由卸载 | `react-interactions.test.mjs` |
| 终端与连接 | 同步响应关联、背压保留草稿、输入确认数量/成功/失败/超时、断线不重发、历史、迟到登录隔离 | `channel-terminal.test.mjs`、`workspace.test.mjs` |
| 会话与队列 | 实时历史合并、分页、选择竞态、队列立即发送/编辑/删除及已发送副本保护 | `agy-live-ui.test.mjs`、`agy-queue-ui.test.mjs`、`history-state.test.mjs` |
| 桌面配置 | 首次默认与明确清空的权限差异、失败保存保留草稿、Codex 发现失败、会话开关竞态、IPC 来源 | `desktop-state.test.mjs`、`client-config.test.mjs` |
| 宿主与授权 | 跨设备/Provider 隔离、控制租约、角色/Origin/Cookie 校验、sidecar 清单兼容、用量表达式执行 | `agents.test.mjs`、`relay.test.mjs`、`auth.test.mjs`、`agy-sidecar-config.test.mjs`、`agy-usage.test.mjs` |
| 文件与插件 | 共享路径/符号链接边界、分片版本、预览取消、HTML 沙箱、PDF 解析、插件能力和结果隔离 | `agy-files.test.mjs`、`agy-html-preview.test.mjs`、`agy-pdf-preview.test.mjs`、`agy-plugins.test.mjs` 等 |
| 入口与开发 | Web 深链、生产缺产物报错、开发无需产物、真实 Vite HTML/TSX 转换和中间件路径、Fast Refresh 注入、HMR 分流、文件访问边界、preload 准备/失败清理、监听重启 | `http.test.mjs`、`development.test.mjs`、`workspace-assets.test.mjs`、`dev-watch.test.mjs` |
| 统一部署 | 服务端 JS 与 Web 构建、静态资源打包、清单校验；无源码/TS 加载器/Vite 的临时目录中以原生 Node 验证路由、页面引用、PDF/沙箱资源和登录退出 | `packaged-assets.test.mjs`、`release/package.test.mjs` |
| iTerm2 桥接 | 模拟 API 下的中文输入、广播隔离、屏幕及历史处理 | Python unittest |

五份主要样式文件与迁移前快照逐字节一致：`web/style.css`、`web/agy.css`、`web/console.css`、`web/file-viewer.css`、`client/ui/style.css`。结构测试使用 `tests/fixtures/layout/` 中的原页面输入；这些 HTML 不参与运行。

## 验证边界

用户要求统一部署构建后，已实际执行 Web + 服务端的 `npm run build`。产物隔离测试只复制 `dist/server/`、`dist/workspace/`、`dist/public/` 和 `ws`，用原生 Node 导入发布入口，验证运行时不依赖业务 TS 源码、TS 加载器或开发工具。测试将 HTTP listen 替换为测试桩，不实际启动服务或监听端口，也没有打开 Electron/浏览器或向真实终端发送输入。Electron preload 的编译与服务就绪顺序仍使用替身测试，未执行桌面发布构建。

构建存在两个非阻断提示：Web 主包/PDF 包超过 500 kB，以及 Markdown 同时被静态与动态导入，未形成独立分包。以下仍需在实际运行后验证：PM24/TLS 网络部署、浏览器/Electron HMR 连接、sandbox preload、实际像素布局和动画、手机软键盘、iTerm2 系统授权与输入、真实 Antigravity 续聊/插件，以及跨网络断线恢复。当前自动化结果不能作为这些真实链路已验收的依据。

运行步骤和维护边界见 `README.md` 与 `docs/architecture.md`。本地 `pnpm run dev` / `dev:server` / `dev:client` 直接加载源码并自动更新，不需要手动构建；线上统一 `pnpm run build`，再由 Node/PM24 运行 `dist/server/index.mjs`。Electron 普通运行前使用 `pnpm run build:client`。`dist/` 不提交 Git，线上由服务器或 CI 从源码构建。
