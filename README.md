# Remote SSH

**Electron Client 主动连接自己的 Server，手机或电脑可访问 Mac 上的 iTerm2 终端、Windows 上的 PowerShell 终端，以及选定的 Antigravity / Codex 项目。**Web 和 Electron 配置页统一使用 React + TypeScript + React Router + Zustand；本地 `pnpm run dev` 自动编译并热更新，不需要手动构建。不依赖 tmux 或 SSH 入站端口。

```text
Mac:     iTerm2 ← Python API → Electron Client ─┐
Windows: PowerShell ← ConPTY → Electron Client ─┴─ WSS ── Server ── WSS ── 手机 Web
```

Client 主动连接 Server。本机只要能访问 Server，就不需要公网 IP 或端口映射。终端进程始终留在本机上。

## 当前能力与边界

- 按设备、窗口和标签列出分屏，显示 iTerm2 的标签栏名称、分屏标题和工作目录，可按名称或路径搜索。
- 选中会话后按屏幕变化同步，最多 10 帧/秒；未被查看的终端不持续读取屏幕。
- 查看当前屏幕文字、颜色、尺寸和光标位置，发送文字、命令、方向键、Tab、Esc、Ctrl+C 等。
- 向上滚动可回看 iTerm2 已保留的最近 1,000 行历史文本。超长输出按传输大小保留最近的完整行。点击“回到底部”可继续跟随输出。
- 终端底部常驻多行文本框，接管后自动聚焦，支持中文输入和粘贴。Enter 换行，Ctrl / ⌘ + Enter 执行。点击终端屏幕可直接发送按键。“仅发送文字”不追加回车，文字中已有的换行仍会传给终端。
- Web 同一会话只允许一个页面持有输入控制权，其他页面只读。本机 iTerm2 键盘仍可同时操作。
- Web / Client 断网自动重连。断线期间不缓存或重放按键。Web 刷新后回到设备列表，不会自动进入上次的设备；输入控制权需重新获取。
- Client 能区分 Server 连接失败和 iTerm2 授权 / 连接失败，并支持重新连接 iTerm2。
- iTerm2 桥接失败后，在 Client 点击“重新连接 iTerm2”。屏幕读取失败的会话会暂时从 Web 列表移除，重新连接桥接后可重试。
- Windows Client 不使用 iTerm2，而是自己托管 PowerShell 会话（优先 PowerShell 7 `pwsh.exe`，没有时使用系统自带的 Windows PowerShell）。Web 设备旁的「+ 新建」和 Client「终端」页的「新建 PowerShell」都能打开会话；关闭会话需要先接管输入。会话随 Client 运行而存在，断开或重连 Server 不影响它们，退出 Client 时全部结束。每台最多 16 个会话，窗口固定为 120×30，可回看最近 5,000 行。
- 一个 Server 可同时中转多台 Mac / Windows Client。每台 Client 有自己的设备 ID 和访问密码，Web 只能看到已验证密码的设备，见「[多设备与访问密码](#多设备与访问密码)」。

**此版本采用文字屏幕镜像**，不是完整 VT 终端模拟器：支持基本文字样式和颜色。尚不支持终端图片、鼠标协议、完整历史滚动或远程调整窗口尺寸；Mac 上也不能从 Web 新建 / 关闭 iTerm2 会话（Windows 的 PowerShell 可以）。手机宽度不够时横向滚动。全屏程序的文字可以显示，复杂编辑器的按键模式与显示保真度需要实际联调后扩展。

Mac 的终端入口接入 **iTerm2 的现有会话**，不接入 Terminal.app、VS Code 终端或所有系统 TTY。恢复的是仍存活的会话连接；退出 iTerm2、退出 Shell 或重启 Mac 后，不能复活原进程。需要进程持久化时可在 iTerm2 内自行使用 tmux，本版本没有自动创建或管理 tmux。Windows 只显示 Client 自己打开的 PowerShell 会话，不接入 Windows Terminal、cmd 或其他已经打开的窗口。

## Antigravity 手机入口

1. Client 首次打开会预选全部项目和插件。取消不想共享的项目或插件，再点「连接 Server」。之后会记住上次保存的选择，包括全部取消。首次启动也可用 `AGY_PROJECT_IDS` 和 `AGY_PLUGIN_IDS` 指定预选项，多个 ID 用逗号分隔。默认读取 `~/.gemini/config` 和 `~/.gemini/antigravity`（Windows 为 `%USERPROFILE%\.gemini\…`），自定义安装可配置 `AGY_CONFIG_DIR` 和 `AGY_DATA_DIR`。
2. 手机打开「Antigravity」或 `/agy`。顶部选设备，点项目可展开或折叠，点会话可查看历史。目录收录共享项目最近的 480 条会话，底部输入框用于续聊。工具栏的主题按钮与 Web 工作台共用明暗偏好。
3. 在 Client 的「连接配置」中手动打开「允许手机新建和续聊」。首次开启会安装并启用 **Remote SSH Sessions**，选择会保存到本机 Antigravity 配置。扩展就绪后，已连接的手机会自动开放输入。关闭开关后仍可查看共享项目历史。
4. 点项目右侧「＋」，输入首条消息并发送，也可以在目录底部选择项目直接发送。新会话通过本机 ConversationService 创建在选中的项目内，手机在目录同步后打开该会话。续聊会在当前会话追加一条用户消息。新建和续聊均可在输入框选择本机账户提供的模型和档位。桌面并排显示项目、对话和任务进度，手机在会话右上角打开概览。会话开关开启后，Client 会同步扩展代码版本，由 Antigravity 加载更新后的扩展。
5. 模型菜单的「查看用量」显示本机账户的周限额、5 小时限额、重置时间和套餐。数据读取自运行中的 Antigravity 窗口的本地 Redux 缓存 `modelQuotaApi`，不直接请求用量接口。展开时复用 App 自身的刷新动作一次，打开期间每 15 秒只读缓存；刷新动作在同一 Client 内间隔至少 30 秒。需要 App 已开启本地远程调试并初始化过「查看用量」，否则会明确提示。默认从 `~/Library/Application Support/Antigravity/DevToolsActivePort`（Windows 为 `%APPDATA%\Antigravity\DevToolsActivePort`）连接现有窗口，可用 `AGY_USER_DATA_DIR` 指定 App 配置目录；不会自动启动或重启 App，也不会读取 SSH 窗口或其他数据目录的账户用量。
6. Client 的插件设置分别显示「已勾选」数量和当前连接「可共享」的面板数量。连接后复用实际 MCP 发现结果，逐项显示可共享面板、无面板的原因或检测失败；一个插件部分服务失败时仍保留其他服务发现的面板。未连接、检测中和尚未保存的选择会单独提示，刷新列表不会额外启动插件。Web 点插件名称，再点「打开面板」。页面、入口参数和工具来自插件自身。共享插件会开放该插件在本账户可见的数据和面板操作，可能涉及其他项目和全局设置。
7. 点击消息中的本地文件链接、路径，或概览中的「文件」「审查」条目，可查看真实代码与 Diff。Client 仅在点击文件、切换查看方式或重试时读取并返回该文件，不会随目录或会话轮询上传源码；返回内容只发给发起查看的页面。支持完整路径、相对路径、可唯一匹配的短文件名，以及 `:行号` / `#L行号` 定位。读取范围为当前共享项目目录和当前会话的产物目录，符号链接不能越界。Diff 展示当前工作区相对 HEAD 的差异（包含已暂存和未暂存修改），不代表某条历史消息的快照；新文件与空文件比较。普通源码和 Diff 上限为 128 KiB，找不到文件、非 UTF-8 文本或没有 Git 仓库时明确提示。
8. 可预览文件默认进入「预览」：PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/SVG 图片、PDF 分页、HTML/HTM、Markdown、CSV/TSV，以及浏览器支持编码的音视频（MP4/WebM/MOV、MP3/WAV/OGG/M4A/FLAC/AAC 等）。HTML 在隔离容器内静态展示，仅使用内嵌样式和资源，不执行用户脚本、不加载外部资源，也不会自动读取同目录文件；Markdown 不自动加载图片。SVG 使用图片模式。PDF.js 和字体/解码资源由本服务提供，不依赖 CDN。预览文件上限 20 MiB，点击后按 192 KiB 分块读取，每块重新核对共享权限及文件版本；文件变化、超限或损坏会明确报错。文本预览格式也可切换「源码」，CSV/TSV 最多展示 50,000 个单元格。二进制 Diff 展示 Git 的变更摘要。关闭查看或切换会话后停止请求后续分块并释放预览资源，已发出的单块响应会被丢弃。

Client 从插件安装目录的 `mcp_config.json` 连接本地 stdio MCP 服务，按工具声明的 `ui://` 资源加载 MCP Apps HTML。支持内嵌脚本和样式、入口工具结果及页面工具调用。每个页面在独立沙箱内运行。依赖外部网页资源、桌面原生窗口或专用宿主接口的功能需在本机使用。仅提供工具的 MCP 服务不会生成手机入口。Powertools 使用另一种由 agy 授权的 Sidecar Web UI，目前只能在本机打开。

会话共享范围按本机项目 ID 划分，持有该设备访问密码的 Web 页面可以访问勾选的会话项目和单独授权的插件。Server 在内存中处理数据，无需 MySQL。历史分页约 96 KiB，单条消息展示最多 64,000 字符。Client 离线时无法查看，未确认的消息或 Git 操作不会自动重发。任务执行中，输入框右下角的红色方块可停止当前任务；此时再发的消息默认排队到本轮结束后执行，按住 Alt 回车或点闪电图标则打断当前执行并立即发送。排队的消息显示在输入框上方的「后续消息」卡片中，可立即发送、编辑或删除，与桌面客户端的排队列表保持一致。当前手机版未接入 agy 审批，真实设备联调仍需已运行的 App、Client 和 Server。


## 多 Agent 工作台与 Codex

- `/` 设备列表、`/terminal` 终端、`/agy` Antigravity 和 `/agents` 多 Agent 工作台共用 React 路由入口。可按设备、Agent、项目检索会话，Antigravity 条目链接到 `/agy` 的对应入口。
- Client →「Agent」的「共享 Codex 项目」只展示 Codex App 中添加的项目，**默认全选**。保存并重连后，可以在 `/agents` 查看项目内的 App 会话历史和项目文件、Diff、预览；排除 CLI、其他编辑器、子任务和明确无项目的会话。手动取消并保存后会保留选择。
- **Codex 默认只读，可在 Client 单独开启远程操作**：固定使用 App 直连（`app://`），由本机 App 自己的连接发送消息，Client 不再初始化共享模型后台，也不提供连接方式配置。当前 App 的切换步骤见 [Codex 接入](docs/codex-integration.md)。
- Web `/agents` 支持查看原会话、新建、继续会话、分叉、补充当前任务、停止、公开输出和审批。加入已有会话保留其本机设置；空闲时「断开网页会话」只解除本连接订阅，桌面订阅保留。
- Client 提供「允许远程访问 Codex」switch，显示已保存授权，开关立即生效且无需重启 App。关闭会撤销 Codex 的历史、文件和写入入口，本地任务继续；保留项目、写权限及其他草稿，不影响终端或其他 Agent。项目与写权限变更仍需保存连接配置。
- 「启用 App 直连」是独立按钮，首次启用会正常重启 App，并开启仅限本机的调试入口；入口已验证时复用。保存并重连后校验消息桥和后台进程。启动参数仅本次有效，App 完全退出后普通重开可能需要再次启用。
- 新建会话使用 App 当前账户明确选择的权限；选择最高权限时无需审批。已有会话与分叉保留原权限。App 本地用户目录和 App projectId 共同提供会话归属，避免共享 daemon 的 originator 变化导致漏掉会话。
- 本次 App 直连已补充注入脚本及模拟 CDP/App 消息回归，尚未重启真实 App 或验收模型发送，不能声称 403 已消失。连接核对本机端口属主、Codex Home 和 App 私有后台进程；App 私有消息协议升级可能需要适配。
- 配置与验证边界见 [Codex 接入](docs/codex-integration.md)。`node --import=tsx scripts/probe-codex.ts` 默认只检查 Unix socket 与进程，不进行 RPC initialize；`--rpc` 会影响共享后台身份，仅用于隔离诊断。
- Codex 的范围是当前用户 Codex 数据目录中所选工作目录的本地历史；不是 ChatGPT 云端聊天列表，也不代替按账户隔离。`CODEX_HOME` 可指定数据目录，默认 `~/.codex`（Windows 为 `%USERPROFILE%\.codex`）。不要把不希望公开的目录加入共享。
- Windows 同样支持 App 直连：Client 依次从 `CODEX_APP_PATH`、正在运行的 Codex/ChatGPT 进程、`%LOCALAPPDATA%\Programs\Codex` 等官网安装位置找到 App。Microsoft Store 版安装在受保护的 WindowsApps 目录，无法由 Client 带参数重启，会给出手动启动步骤；也可设置 `CODEX_APP_PATH`。调试入口文件默认在 `%APPDATA%\Codex`（或 `%APPDATA%\ChatGPT`、Store 版的包目录），找不到时可用 `CODEX_APP_DATA_DIR` 指定。旧共享后台诊断（Unix socket）不支持 Windows。
- 新增 Agent 只需实现 `AgentHost` 并注册在 `client/agents/registry.ts`；中转按设备、Provider、会话隔离权限、请求和结果。详见 [架构](docs/architecture.md)、[Codex 接入研究与限制](docs/codex-integration.md)。

开发模式直接读取源码：`pnpm run dev` 同时启动 Web、Server 和 Electron，不需要手动 build。线上统一执行 `pnpm run build`，一次生成 `dist/server/`（服务端 JS）、`dist/workspace/`（三个 Web 入口）和 `dist/public/`（样式、图片、沙箱及 PDF 资源）。Electron 单独用 `pnpm run build:client` 生成 `dist/desktop/`（页面和 preload）和 `dist/client/`（主进程与独立 Sidecar）。可安装的 DMG / EXE 见「[客户端安装包](docs/client-packaging.md)」。

**Git 提交源码、配置和 `pnpm-lock.yaml`，不提交 `dist/` 和 `release/`。**Web / Server 产物可由服务器或 CI 从源码生成；客户端本地打包命令将 DMG / ZIP / EXE 保存在本地 `release/`，不自动上传。正式版本通过独立的 `pnpm run release:r2` 命令发布到 R2，提供关于页、版本历史和签名自动更新；也可用 `npm run release:r2::mac:x64:build` 等带 `:build` 后缀的发布命令，一键完成对应平台打包和上传。上传前同时执行 8 GB 容量与 10 版安装包保留限制，详见 [更新发布说明](docs/client-updates.md)。手动 GitHub Actions 仅提供构建 artifacts，不再发布 GitHub Release。普通 `pnpm run server` / `pnpm run client` 使用发布产物，缺失时明确报错；更新 Web 产物后需要重启/重载 Server。

页面、导航、表单和生命周期由 React 管理，业务状态由 Zustand 管理，WebSocket 鉴权、重连和请求关联共用一个通道实现。时间线、模型菜单、队列、文件预览及插件沙箱保留为已类型化的 DOM 渲染适配器，由 React 挂载和销毁，只管理指定内容区域；旧页面脚本已移除。原样式继续复用，具体维护边界见 [架构](docs/architecture.md)。

## 本机开始

Mac 需要 macOS、Node.js 22.13+、pnpm 11.18.0、Python 3.9+，以及支持 Python API 的 iTerm2。

Windows 需要 Windows 10 1809 及以上（ConPTY）、Node.js 22.13+ 和 pnpm 11.18.0，不需要 Python 或 iTerm2。终端依赖 `node-pty`，`pnpm install --frozen-lockfile` 会安装对应的预编译包；安装失败时 Client 的 Antigravity 和 Codex 仍可使用，新建 PowerShell 会提示无法加载 node-pty。命令在 PowerShell 中执行即可。

项目通过 `packageManager` 固定 pnpm 版本，提交 `pnpm-lock.yaml` 和 `pnpm-workspace.yaml`。后者明确允许 `esbuild`、`node-pty` 和 `electron-winstaller` 执行必要的安装脚本；新增需要安装脚本的依赖时，先检查脚本，再用 `pnpm approve-builds` 更新许可配置。

在项目根目录执行：

```bash
pnpm install --frozen-lockfile
pnpm run setup
```

`setup` 只创建配置并安装 Python 依赖（Windows 跳过 Python 部分），不启动服务：

- `.env`：生成随机 `CLIENT_TOKEN`（Client 接入 Server 的凭据），文件权限为 `0600`（Windows 使用用户目录的默认权限）；已有文件不会覆盖。不再需要 `WEB_TOKEN`，Web 改用每台设备自己的访问密码。
- `.venv/`：本项目的 Python 环境，锁定 iTerm2 SDK 及依赖版本，仅 Mac 创建。
- 不向日志打印密钥。

Mac：打开 iTerm2 → **Settings → General → Magic → Enable Python API**。不同版本文案可能是 “Enable Python API server”。保持至少一个终端会话打开。Windows 不需要这一步。

本地开发用一个终端启动 Server（同时提供 Web）和 Client。先退出已打开的 Client，并在旧 Server 的终端按 Ctrl+C，然后执行：

```bash
pnpm run dev
```

在浏览器打开 `http://127.0.0.1:8787`，保存源码即可更新，不需要执行 build：

- Web 和 Electron 的 React 组件使用 Vite Fast Refresh；导入的 CSS 使用 HMR。独立提供的 Web 样式、文件/插件沙箱入口变动会自动刷新页面。
- Server 代码改动自动重启后端；Web 页面会自动重连，并用浏览器保存的设备密码重新验证。
- Electron 主进程、preload、PowerShell 宿主或 Python 桥接改动自动重启 Client（重启会结束已打开的 PowerShell 会话）；preload 会在启动前自动编译到 `dist/dev/preload.cjs`，重启后需重新点击“连接 Server”。共享协议变动会重启两端。
- Electron 页面由启动脚本创建的 `127.0.0.1` 随机端口提供，随 Client 退出关闭；Web 仍与 API/WebSocket 共用 8787 端口（或 `.env` 中的 `PORT`）。

修改 `.env` 后，在运行开发命令的终端按 Ctrl+C 再运行一次。开发模式会提供源码，仅用于开发调试；线上运行普通 Server。

单独开发时可以用 `pnpm run dev:server`（含 Web）或 `pnpm run dev:client`；后者可单独连接远程 Server。普通运行方式如下，构建仅在首次运行或更新源码后执行：

```bash
# 终端 1：Server 同时提供 Web 页面和 WebSocket 中转
pnpm run build
pnpm run server
```

```bash
# 终端 2：Electron Client
pnpm run build:client
pnpm run client
```

Client 默认读取 `.env` 中的 Server 地址和 `CLIENT_TOKEN`。点击“连接 Server”，然后允许 iTerm2 / macOS 出现的本机控制授权（Windows 没有这一步，可在「终端」页点「新建 PowerShell」）。连接成功后 Client 会显示本机会话数量。

浏览器访问 `http://127.0.0.1:8787`，点「添加客户端」，填入 Client「总览」页显示的**设备 ID** 和**访问密码**，再点卡片上的「进入」。选择会话，先查看屏幕，点击“接管输入”后即可发送内容。可以先输入 `pwd` 进行人工烟测。测试脚本不会向真实终端发送任何输入。

Mac 在首次使用系统安全存储时可能显示钥匙串授权，Windows 使用当前用户的 DPAPI。Client 在 `.client-data/config.json` 保存设备 ID、地址，以及经系统安全存储加密的 Client 密钥、设备凭据和访问密码。关闭 Client 窗口会退出转发程序，iTerm2 本身不会被关闭；Windows 上由 Client 打开的 PowerShell 会话会随之结束。

## 多设备与访问密码

结构与常见远程控制软件相同：一个 Server，多台 Client，一个 Web 应用。

```text
Mac Client  (设备 ID 123 456 789 + 密码) ─┐
Windows Client (设备 ID 987 654 321 + 密码) ─┼── Server ── Web（设备列表，可随时切换）
更多 Client …                               ─┘
```

**设备 ID：** Client 首次启动时生成 9 位数字 ID。生成时混合本机指纹（系统安装 ID：macOS IOPlatformUUID、Windows MachineGuid、Linux machine-id，以及平台、CPU、内存、网卡、主机名、用户名）与每次新取的 256 位随机盐、UUID、高精度时钟和进程号，再做 SHA-256。随机盐保证即使两台机器硬件和系统完全相同，ID 也不同。

为排除剩余的偶然重复，Server 按「先到先得」登记 ID：首个使用该 ID 的 Client 把 ID 绑定到只有它持有的 256 位凭据（Server 只保存凭据的 SHA-256，位于 `SERVER_DATA_DIR`，默认 `.server-data/devices.json`，权限 `0600`）。另一台机器带着相同 ID 连接时会被拒绝，Client 自动换一个新 ID 重连，最多 5 次。Client 还会记录生成 ID 的机器摘要；配置目录被复制或磁盘被克隆到另一台机器后，会检测到并重新生成 ID 和密码。180 天未上线的 ID 会被释放。

**访问密码：** Client 为设备生成 16 位随机密码（排除 0/O、1/l/I 等易混字符，约 92 位熵），加密保存在本机，可在 Client「总览」页查看、复制、修改或重新随机生成；修改后立即生效。Client 只把加盐的 scrypt 摘要发给 Server，Server 不知道密码本身。密码修改后，已打开的 Web 页面会立即失去该设备的访问，需在设备列表更新密码。「重新生成设备 ID」会让所有已保存此设备的浏览器失效。

**Web 设备列表：** 打开首页 `/` 显示本浏览器保存的客户端卡片，带在线 / 离线 / 密码错误状态；没有保存时显示「添加客户端」。添加时先向 Server 验证密码，错误的密码不会保存；设备离线时仍可保存，上线后自动验证。可以逐个删除，也可以「删除全部」。设备 ID 和密码只保存在当前浏览器的 localStorage，不上传到其他地方。进入工作区后，顶部的客户端切换菜单可随时换到另一台设备，切换会断开旧设备的连接，页面不会残留上一台设备的内容。刷新页面总是回到设备列表，需要再次点「进入」。

**查看与管理远程访问：** Client 的「远程访问」页实时列出正在用本机工作区的浏览器（设备列表首页只验证密码，不算远程访问）。同一浏览器的多个标签页合并为一项，显示浏览器与系统、手机/平板/电脑、屏幕、CPU 核数与内存（浏览器提供时）、语言与时区、IP 地址与离线归属地、连接时长、正在查看的会话、Web ID 和浏览器指纹。

- **断开：** 可设置「禁止重连 N 分钟」，默认 0。0 分钟时对方立即回到设备列表，可以马上重新进入；大于 0 时，这段时间内这个浏览器无法连接本机，到期自动恢复，也可在黑名单中提前解除。
- **拉黑 / 解除拉黑：** 拉黑后这个浏览器即使知道访问密码也无法连接本机，直到解除。黑名单保存在本机 Client 配置中，随每次连接发给 Server，Client 重启或重连后仍然有效。
- **如何识别浏览器：** 每个浏览器首次打开 Web 时生成随机 128 位 **Web ID**，存在 localStorage，同一浏览器的所有标签页共用，刷新和重启浏览器后不变，但无痕窗口和清除数据会得到新 ID。另有一个**浏览器指纹**，选取在普通窗口和无痕窗口中都不变的特征做哈希：浏览器与系统（不含版本号）、语言、时区、色深、触屏与显卡型号；Chrome、Edge 等 Chromium 浏览器还包含屏幕尺寸、CPU 核数、内存和 Canvas 渲染（渲染两次结果一致才采用，排除加了随机噪声的浏览器）。Safari 的无痕窗口会替换屏幕尺寸、Firefox 的隐私窗口会改写 CPU 核数，这些特征因此不计入指纹。拉黑默认同时按指纹匹配，所以无痕窗口和清除数据后仍会被拦截；可取消勾选，改为只按 Web ID 拦截。
- **局限：** 指纹由对方页面自己计算并上报，换用其他浏览器、改写页面或使用会随机化硬件信息的浏览器（如 Brave）后不再匹配。同型号、同系统的手机指纹可能相同，按指纹拦截时会被一并拦截，包括你自己的设备。拉黑用于挡住普通访问者，不能替代密码；怀疑密码泄露时请在「总览」修改访问密码。Web 端添加设备时会提示设备所有者能看到这些信息。
- **IP 地址与位置：** Server 使用内置 `ip2region` 数据库离线解析 IP 归属地（以及本机回环 / 局域网 / 内网标识），无需外网 API。Server 位于反向代理之后时，若配置了 `PUBLIC_ORIGIN` 且未显式设置 `TRUST_PROXY`，默认自动信任来自本机回环（`127.0.0.1` / `::1`）的 1 跳代理头（依次检查 `X-Forwarded-For`、`Forwarded`、`X-Real-IP`），使 Client 显示访问者的真实 IP 与归属地，并按访问者 IP 限制错误次数。可设 `TRUST_PROXY=0` 禁用，设 `TRUST_PROXY=1` 信任非回环代理，或设 `TRUST_PROXY=N`（如 `2`）适配多层代理/CDN；没有代理时不要启用信任，否则访问者可伪造请求头。

**防暴力猜测：** 每个来源 IP 每分钟最多验证 60 次设备；同一 IP 10 分钟内输错 20 次、或同一设备 10 分钟内被输错 20 次，会锁定 10 分钟。Server 位于非回环反向代理之后且未设置 `TRUST_PROXY=1` 时，所有访问者共用代理 IP 的额度。

## 手机与远程部署

同一 Wi-Fi 临时调试时，在 `.env` 中设 `HOST=0.0.0.0`，手机访问 `http://本机局域网IP:8787`。Client 仍可用 `http://127.0.0.1:8787` 连接。局域网 HTTP 是明文，限可信调试网络使用。

线上 Server 使用 Node.js 22.13+ 和 PM24，不需要运行 Electron、Python 或 iTerm2。将源码拉到服务器后，在项目根目录安装构建依赖，一次构建 Web + 服务端并生成配置：

```bash
# 跳过 Electron 二进制下载，但保留 Vite 等构建依赖
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm run build
pnpm run setup:server
# 服务器尚未安装 PM24 时执行
pnpm add -g pm24
```

也可由 CI 执行相同安装/构建步骤，并运行 `pnpm run test:release` 检查产物。部署时携带 `dist/server/`、`dist/workspace/`、`dist/public/`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 和 `ecosystem.config.cjs`，保持目录结构；服务器执行 `pnpm install --prod --frozen-lockfile`，并单独配置 `.env`。这种部署方式不需要业务 TS 源码、Vite 或 TS 加载器；运行依赖仍需安装。首次 `.env` 可在源码 checkout 中执行 `pnpm run setup:server` 生成，再安全放入部署目录，不进入 Git 或公共发布包。

构建产物传输不需要把 `dist` 提交回 Git。不要在构建前省略 devDependencies；Vite、TypeScript 和 esbuild 等工具位于其中。

部署前在服务器 `.env` 配置 `PUBLIC_ORIGIN=https://你的域名`，通过 TLS 反向代理转发到 `127.0.0.1:8787`（本机回环代理会自动读取真实访客 IP；若代理不在本机或经过多层 CDN，可配置 `TRUST_PROXY=1` 或跳数）。以 Caddy 为例：

```caddyfile
terminal.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

完成 `.env` 和 HTTPS 配置后，通过根目录的 `ecosystem.config.cjs` 启动：

```bash
pm24 start ecosystem.config.cjs
pm24 save
```

PM24 和 `pnpm run server` 都运行 `dist/server/index.mjs`。PM24 固定使用项目目录作为工作目录，每次启动都通过 Node 的 `--env-file=.env` 加载密钥、端口等配置，不把密钥写入 PM24 配置文件。进程环境中的同名变量优先于 `.env`；建议仅在 `.env` 管理这些变量，避免旧环境覆盖修改后的值。

Server 的设备连接、Web 页面的设备授权和输入控制权保存在内存中（设备 ID 登记写入 `SERVER_DATA_DIR`），因此使用 **单实例 cluster 模式（`instances: 1`）**，通过 `wait_ready` 支持 `pm24 reload` 优雅重载；在未引入外部共享存储前，不要将实例数增加到 1 以上。配置启用崩溃自动重启、3 秒重启间隔、256 MiB 内存重启阈值，连续 10 次未稳定运行 10 秒则停止重试；关闭文件监听，并留出 5 秒退出时间。日志使用 PM24 默认目录，附带时间戳。

常用维护命令：

```bash
pm24 status remote-ssh-server
pm24 logs remote-ssh-server --lines 100
# 更新源码后，先重新安装依赖并构建，再重载
git pull --ff-only
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm run build
# 仅修改 .env 或 PM24 配置时，直接重载即可
# 首次从旧 server/index.ts 入口或 fork 模式迁移：先 delete，再 start 新配置
# pm24 delete remote-ssh-server && pm24 start ecosystem.config.cjs
pm24 reload ecosystem.config.cjs --update-env
pm24 save
pm24 stop remote-ssh-server
```

如需开机自启，运行 `pm24 startup`，执行它输出的系统安装命令，然后运行 `pm24 save`。启动、维护和保存进程列表时使用同一个部署账号。重启 Server 会断开连接；Client 会自动重连，浏览器自动重连并用已保存的设备密码重新验证，输入控制权需重新获取，Client 上的终端进程不受影响。设备 ID 登记保存在 `.server-data/`，重启后仍有效；部署到新目录时一并迁移它，否则已有 ID 会按先到先得重新登记。

在每台 Client 中填写 `https://你的域名` 和该服务器的 `CLIENT_TOKEN`。手机访问同一个 HTTPS 地址，在设备列表中添加各 Client「总览」页显示的设备 ID 和访问密码。`CLIENT_TOKEN` 只允许 Client 接入 Server，不能用来查看任何设备。域名只作为示例，需要替换成自己的域名并配置 DNS。

远程 Client 拒绝非 TLS 地址。代理需要支持 WebSocket 升级，不能只代理普通 HTTP；`PUBLIC_ORIGIN` 必须与浏览器地址完全一致，不带末尾 `/`。Server 使用固定路径，暂不支持挂在域名的子路径下。

**传输安全范围：** HTTPS / WSS 保护网络传输；Server 在内存中能读取终端内容。本版没有端到端加密，部署在你信任的服务器上。Server 不保存终端输出或输入内容。每台设备的访问密码只授权该设备；修改密码会立即撤销已打开页面对它的访问。轮换 `CLIENT_TOKEN` 并重启 Server 会断开所有 Client，直到它们填入新值。设备 ID 和密码以明文保存在浏览器 localStorage，请勿在不信任的设备或共享浏览器上保存。

## 验证

```bash
pnpm run check
```

包含 TypeScript 严格类型检查、ESLint、Node 原生测试和 Python unittest（仅 Mac 且已有 `.venv` 时运行，其他系统跳过）。测试覆盖：设备 ID 唯一性与冲突登记、密码校验与修改撤销、错误次数锁定、设备间目录隔离、远程浏览器列表、断开与禁止重连、拉黑与指纹匹配、Origin 校验、输入锁、跨设备路由、断线不重放、背压、屏幕大小限制、中文输入与 iTerm2 广播隔离、PowerShell 会话的屏幕/历史/新建关闭与 Server 重连后保留、Windows 路径与 Codex App 定位；另有 React 实际挂载交互测试、与迁移前 HTML 的结构对照、路由卸载清理、终端输入确认、Antigravity 实时历史/队列、桌面共享选择和 IPC 来源校验。

测试使用内存连接、模拟 DOM、mock 的 iTerm2 API 和模拟的 PowerShell 进程，不监听端口、不启动前后端 / Electron，也不向本机终端执行命令。`check` 不含构建。显式构建后可运行 `pnpm run test:release`：把产物搬到无源码、无开发依赖的临时目录，用原生 Node 加载服务端入口并检查页面、资源、鉴权和沙箱 CSP；监听被替换为测试桩，不开放端口。结构和事件测试不能验证真实布局像素、手机软键盘或系统授权；真实 iTerm2 / PowerShell (ConPTY) / Antigravity、Electron 和跨网络链路仍需实际联调。

## 目录

```text
client/           TypeScript Electron 主进程、隔离 preload、iTerm2 Python 桥接
client/terminal/  Windows PowerShell 会话宿主（node-pty + 无界面 xterm 屏幕）
server/           Web 静态资源、WebSocket 中转、设备 ID 登记与密码验证、输入控制权
web/              原有样式、图片、文件/插件沙箱 HTML 与 TypeScript 启动脚本
frontend/         React 页面、Router、Zustand 状态与类型化富内容渲染器
dist/server/      服务端 ESM JS 构建输出（不提交）
dist/workspace/   Web 发布构建输出（不提交）
dist/public/      样式、图片、沙箱脚本和 PDF 资源及白名单（不提交）
dist/desktop/     Electron 页面和 preload.cjs 构建输出（不提交）
client/agents/    Agent 注册、适配与生命周期
client/codex/     Codex 历史、文件与显式授权的 app-server 控制
client/files/     各 Agent 共用的文件授权、读取、Diff
docs/             架构边界与 Codex 接入研究
shared/           消息格式、大小限制、Server URL 校验
scripts/          TypeScript 安装、构建、开发监听和 Client 启动脚本
tests/            无端口行为、安全边界与旧页面结构回归测试
ecosystem.config.cjs  线上 Server 的 PM24 cluster 单实例配置
.env              本机开发配置（不提交）
.client-data/     Client 运行时数据（不提交）
.server-data/     Server 的设备 ID 登记（不提交）
.venv/            Python 依赖，仅 Mac（不提交）
```

设计上以少依赖、可诊断的错误和有上限的资源消耗为优先：Node.js 负责 I/O 中转；不启用 WebSocket 压缩；屏幕更新合并且去重；发送缓冲超过 1 MiB 时断开慢连接，浏览器重连后读取新屏幕。输入有请求 ID 和确认，确认只表示已交给 iTerm2 或 PowerShell，不表示命令执行成功。
