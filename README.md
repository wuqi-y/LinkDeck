# Remote SSH

**Electron Client 主动连接自己的 Server，手机或电脑可访问 Mac 上的 iTerm2 终端和选定的 Antigravity 项目。**不需要构建前端，也不依赖 tmux 或 SSH 入站端口。

```text
Mac: iTerm2 ← Python API → Electron Client ── WSS ── Server ── WSS ── 手机 Web
```

Client 主动连接 Server。本机只要能访问 Server，就不需要公网 IP 或端口映射。终端进程始终留在 Mac 上。

## 当前能力与边界

- 按设备、窗口和标签列出分屏，显示 iTerm2 的标签栏名称、分屏标题和工作目录，可按名称或路径搜索。
- 选中会话后按屏幕变化同步，最多 10 帧/秒；未被查看的终端不持续读取屏幕。
- 查看当前屏幕文字、颜色、尺寸和光标位置，发送文字、命令、方向键、Tab、Esc、Ctrl+C 等。
- 向上滚动可回看 iTerm2 已保留的最近 1,000 行历史文本。超长输出按传输大小保留最近的完整行。点击“回到底部”可继续跟随输出。
- 终端底部常驻多行文本框，接管后自动聚焦，支持中文输入和粘贴。Enter 换行，Ctrl / ⌘ + Enter 执行。点击终端屏幕可直接发送按键。“仅发送文字”不追加回车，文字中已有的换行仍会传给终端。
- Web 同一会话只允许一个页面持有输入控制权，其他页面只读。本机 iTerm2 键盘仍可同时操作。
- Web / Client 断网自动重连。Web 刷新后重新选择原会话，输入控制权需重新获取。断线期间不缓存或重放按键。
- Client 能区分 Server 连接失败和 iTerm2 授权 / 连接失败，并支持重新连接 iTerm2。
- iTerm2 桥接失败后，在 Client 点击“重新连接 iTerm2”。屏幕读取失败的会话会暂时从 Web 列表移除，重新连接桥接后可重试。
- 多个 Client 可以连到同一 Server；当前是单用户共享工作区，不提供多租户隔离。

**此版本采用文字屏幕镜像**，不是完整 VT 终端模拟器：支持基本文字样式和颜色。尚不支持终端图片、鼠标协议、完整历史滚动、远程调整窗口尺寸或新建 / 关闭会话。手机宽度不够时横向滚动。全屏程序的文字可以显示，复杂编辑器的按键模式与显示保真度需要实际联调后扩展。

终端入口接入 **iTerm2 的现有会话**，不接入 Terminal.app、VS Code 终端或所有系统 TTY。恢复的是仍存活的会话连接；退出 iTerm2、退出 Shell 或重启 Mac 后，不能复活原进程。需要进程持久化时可在 iTerm2 内自行使用 tmux，本版本没有自动创建或管理 tmux。

## Antigravity 手机入口

1. Mac Client 首次打开会预选全部项目和插件。取消不想共享的项目或插件，再点「连接 Server」。之后会记住上次保存的选择，包括全部取消。首次启动也可用 `AGY_PROJECT_IDS` 和 `AGY_PLUGIN_IDS` 指定预选项，多个 ID 用逗号分隔。自定义安装可配置 `AGY_CONFIG_DIR` 和 `AGY_DATA_DIR`。
2. 手机打开「Antigravity」或 `/agy`。顶部选设备，点项目可展开或折叠，点会话可查看历史。目录收录共享项目最近的 480 条会话，底部输入框用于续聊。工具栏的主题按钮与 Web 工作台共用明暗偏好。
3. 在 Mac Client 的「连接配置」中手动打开「允许手机新建和续聊」。首次开启会安装并启用 **Remote SSH Sessions**，选择会保存到本机 Antigravity 配置。扩展就绪后，已连接的手机会自动开放输入。关闭开关后仍可查看共享项目历史。
4. 点项目右侧「＋」，输入首条消息并发送，也可以在目录底部选择项目直接发送。新会话通过本机 ConversationService 创建在选中的项目内，手机在目录同步后打开该会话。续聊会在当前会话追加一条用户消息。新建和续聊均可在输入框选择 Mac 账户提供的模型和档位。桌面并排显示项目、对话和任务进度，手机在会话右上角打开概览。会话开关开启后，Client 会同步扩展代码版本，由 Antigravity 加载更新后的扩展。
5. 模型菜单的「查看用量」显示本机账户的周限额、5 小时限额、重置时间和套餐。数据读取自运行中的 Antigravity 窗口的本地 Redux 缓存 `modelQuotaApi`，不直接请求用量接口。展开时复用 App 自身的刷新动作一次，打开期间每 15 秒只读缓存；刷新动作在同一 Client 内间隔至少 30 秒。需要 App 已开启本地远程调试并初始化过「查看用量」，否则会明确提示。默认从 `~/Library/Application Support/Antigravity/DevToolsActivePort` 连接现有窗口，可用 `AGY_USER_DATA_DIR` 指定 App 配置目录；不会自动启动或重启 App，也不会读取 SSH 窗口或其他数据目录的账户用量。
6. Mac Client 的插件设置分别显示「已勾选」数量和当前连接「可共享」的面板数量。连接后复用实际 MCP 发现结果，逐项显示可共享面板、无面板的原因或检测失败；一个插件部分服务失败时仍保留其他服务发现的面板。未连接、检测中和尚未保存的选择会单独提示，刷新列表不会额外启动插件。Web 点插件名称，再点「打开面板」。页面、入口参数和工具来自插件自身。共享插件会开放该插件在本账户可见的数据和面板操作，可能涉及其他项目和全局设置。
7. 点击消息中的本地文件链接、路径，或概览中的「文件」「审查」条目，可查看真实代码与 Diff。Client 仅在点击文件、切换查看方式或重试时读取并返回该文件，不会随目录或会话轮询上传源码；返回内容只发给发起查看的页面。支持完整路径、相对路径、可唯一匹配的短文件名，以及 `:行号` / `#L行号` 定位。读取范围为当前共享项目目录和当前会话的产物目录，符号链接不能越界。Diff 展示当前工作区相对 HEAD 的差异（包含已暂存和未暂存修改），不代表某条历史消息的快照；新文件与空文件比较。普通源码和 Diff 上限为 128 KiB，找不到文件、非 UTF-8 文本或没有 Git 仓库时明确提示。
8. 可预览文件默认进入「预览」：PNG/JPEG/GIF/WebP/AVIF/BMP/ICO/SVG 图片、PDF 分页、HTML/HTM、Markdown、CSV/TSV，以及浏览器支持编码的音视频（MP4/WebM/MOV、MP3/WAV/OGG/M4A/FLAC/AAC 等）。HTML 在隔离容器内静态展示，仅使用内嵌样式和资源，不执行用户脚本、不加载外部资源，也不会自动读取同目录文件；Markdown 不自动加载图片。SVG 使用图片模式。PDF.js 和字体/解码资源由本服务提供，不依赖 CDN。预览文件上限 20 MiB，点击后按 192 KiB 分块读取，每块重新核对共享权限及文件版本；文件变化、超限或损坏会明确报错。文本预览格式也可切换「源码」，CSV/TSV 最多展示 50,000 个单元格。二进制 Diff 展示 Git 的变更摘要。关闭查看或切换会话后停止请求后续分块并释放预览资源，已发出的单块响应会被丢弃。

Client 从插件安装目录的 `mcp_config.json` 连接本地 stdio MCP 服务，按工具声明的 `ui://` 资源加载 MCP Apps HTML。支持内嵌脚本和样式、入口工具结果及页面工具调用。每个页面在独立沙箱内运行。依赖外部网页资源、桌面原生窗口或专用宿主接口的功能需在 Mac 使用。仅提供工具的 MCP 服务不会生成手机入口。Powertools 使用另一种由 agy 授权的 Sidecar Web UI，目前只能在本机打开。

会话共享范围按本机项目 ID 划分，同一工作区的 Web 登录可以访问勾选的会话项目和单独授权的插件。Server 在内存中处理数据，无需 MySQL。历史分页约 96 KiB，单条消息展示最多 64,000 字符。Mac 离线时无法查看，未确认的消息或 Git 操作不会自动重发。任务执行中，输入框右下角的红色方块可停止当前任务；此时再发的消息默认排队到本轮结束后执行，按住 Alt 回车或点闪电图标则打断当前执行并立即发送。排队的消息显示在输入框上方的「后续消息」卡片中，可立即发送、编辑或删除，与桌面客户端的排队列表保持一致。当前手机版未接入 agy 审批，真实设备联调仍需已运行的 App、Client 和 Server。


## 本机开始

需要 macOS、Node.js 22.13+、npm、Python 3.9+，以及支持 Python API 的 iTerm2。

在项目根目录执行：

```bash
npm install
npm run setup
```

`setup` 只创建配置并安装 Python 依赖，不启动服务：

- `.env`：生成独立随机 `CLIENT_TOKEN` 和 `WEB_TOKEN`，文件权限为 `0600`；已有文件不会覆盖。
- `.venv/`：本项目的 Python 环境，锁定 iTerm2 SDK 及依赖版本。
- 不向日志打印密钥。

打开 iTerm2 → **Settings → General → Magic → Enable Python API**。不同版本文案可能是 “Enable Python API server”。保持至少一个终端会话打开。

本地开发用一个终端启动三个部分。先退出已打开的 Mac Client，并在旧 Server 的终端按 Ctrl+C，然后执行：

```bash
npm run dev
```

浏览器默认打开 `http://127.0.0.1:8787`，已经打开的旧页面第一次手动刷新即可。修改 Web 资源会自动刷新网页，修改 Client 界面会刷新 Electron 窗口。Server 或共享协议代码改动会重启 Server，需要重新登录 Web。Client 主进程、preload、共享协议或 Python 桥接改动会重启 Client，需要重新点击“连接 Server”。修改 `.env` 后，在运行开发命令的终端按 Ctrl+C 再运行一次。

单独开发时可以用 `npm run dev:server`（含 Web）或 `npm run dev:client`。普通启动方式如下：

```bash
# 终端 1：Server 同时提供 Web 页面和 WebSocket 中转
npm run server
```

```bash
# 终端 2：Electron Client
npm run client
```

Client 默认读取 `.env` 中的 Server 地址和 `CLIENT_TOKEN`。点击“连接 Server”，然后允许 iTerm2 / macOS 出现的本机控制授权。连接成功后 Client 会显示本机会话数量。

浏览器访问 `http://127.0.0.1:8787`，输入 `.env` 中的 **WEB_TOKEN**。选择会话，先查看屏幕，点击“接管输入”后即可发送内容。可以先输入 `pwd` 进行人工烟测。测试脚本不会向真实终端发送任何输入。

Mac 在首次使用系统安全存储时可能显示钥匙串授权。Client 在 `.client-data/config.json` 保存设备 ID、地址及加密后的 Client 密钥；Web 密钥不会传给 Client 界面。关闭 Client 窗口会退出转发程序，iTerm2 本身不会被关闭。

## 手机与远程部署

同一 Wi-Fi 临时调试时，在 `.env` 中设 `HOST=0.0.0.0`，手机访问 `http://Mac的局域网IP:8787`。Client 仍可用 `http://127.0.0.1:8787` 连接。局域网 HTTP 是明文，限可信调试网络使用。

线上 Server 使用 Node.js 22.13+ 和 PM2，不需要 Electron、Python 或 iTerm2。在服务器项目根目录安装依赖并生成配置：

```bash
npm ci --omit=dev
npm run setup:server
# 服务器尚未安装 PM2 时执行
npm install -g pm2
```

部署前在服务器 `.env` 配置 `PUBLIC_ORIGIN=https://你的域名`，通过 TLS 反向代理转发到 `127.0.0.1:8787`。以 Caddy 为例：

```caddyfile
terminal.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

完成 `.env` 和 HTTPS 配置后，通过根目录的 `ecosystem.config.cjs` 启动：

```bash
pm2 start ecosystem.config.cjs
pm2 save
```

配置固定使用项目目录作为工作目录，每次启动都通过 Node 的 `--env-file=.env` 加载密钥、端口等配置，不把密钥写入 PM2 配置文件。进程环境中的同名变量优先于 `.env`；建议仅在 `.env` 管理这些变量，避免旧环境覆盖修改后的值。

Server 的设备连接、Web 登录和输入控制权保存在内存中，因此使用 **单实例 cluster 模式（`instances: 1`）**，通过 `wait_ready` 支持 `pm2 reload` 优雅重载；在未引入外部共享存储前，不要将实例数增加到 1 以上。配置启用崩溃自动重启、3 秒重启间隔、256 MiB 内存重启阈值，连续 10 次未稳定运行 10 秒则停止重试；关闭文件监听，并留出 5 秒退出时间。日志使用 PM2 默认目录，附带时间戳。

常用维护命令：

```bash
pm2 status remote-ssh-server
pm2 logs remote-ssh-server --lines 100
# 修改代码或 .env 后优雅重载；修改 PM2 配置后也使用这个命令
# 若此前以 fork 模式运行，需先执行一次 pm2 delete remote-ssh-server && pm2 start ecosystem.config.cjs
pm2 reload ecosystem.config.cjs --update-env
pm2 save
pm2 stop remote-ssh-server
```

如需开机自启，运行 `pm2 startup`，执行它输出的系统安装命令，然后运行 `pm2 save`。启动、维护和保存进程列表时使用同一个部署账号。重启 Server 会断开连接并清空 Web 登录；Client 会自动重连，浏览器需重新登录和获取输入控制权，Mac 上的终端进程不受影响。

在 Mac Client 中填写 `https://你的域名`，填入该服务器的 `CLIENT_TOKEN`，手机访问同一个 HTTPS 地址并使用服务器的 `WEB_TOKEN` 登录。两份密钥职责不同，不能互换。域名只作为示例，需要替换成自己的域名并配置 DNS。

远程 Client 拒绝非 TLS 地址。代理需要支持 WebSocket 升级，不能只代理普通 HTTP；`PUBLIC_ORIGIN` 必须与浏览器地址完全一致，不带末尾 `/`。Server 使用固定路径，暂不支持挂在域名的子路径下。

**传输安全范围：** HTTPS / WSS 保护网络传输；Server 在内存中能读取终端内容。本版没有端到端加密，部署在你信任的服务器上。Server 不保存终端输出或输入内容。当前两个共享密钥对应一个工作区；轮换密钥并重启 Server 会撤销现有连接和 Web 登录。Web 登录有效期为 8 小时，登录接口每来源 IP 每分钟最多 10 次尝试。

## 验证

```bash
npm run check
```

包含 ESLint、Node 原生测试和 Python unittest。测试覆盖：角色鉴权、Origin 校验、Cookie 过期与撤销、输入锁、跨设备路由、断线不重放、背压、屏幕大小限制、中文输入与 iTerm2 广播隔离。

测试使用内存连接及 mock 的 iTerm2 API，不监听端口、不启动前后端 / Electron，也不向本机终端执行命令。真实 iTerm2 的授权、屏幕展示、手机软键盘及跨网络连接仍需启动后人工联调。没有运行过的真实链路不能视为已验收。

## 目录

```text
client/           Electron 主进程、隔离 preload、配置页面、iTerm2 Python 桥接
server/           HTTP 登录、Web 静态资源、WebSocket 中转、输入控制权
web/              无构建依赖的响应式手机 / 桌面 Web
shared/           消息格式、大小限制、Server URL 校验
scripts/          安装配置和 Client 启动
tests/            无端口的行为与安全边界测试
ecosystem.config.cjs  线上 Server 的 PM2 cluster 单实例配置
.env              本机开发配置（不提交）
.client-data/     Client 运行时数据（不提交）
.venv/            Python 依赖（不提交）
```

设计上以少依赖、可诊断的错误和有上限的资源消耗为优先：Node.js 负责 I/O 中转；不启用 WebSocket 压缩；屏幕更新合并且去重；发送缓冲超过 1 MiB 时断开慢连接，浏览器重连后读取新屏幕。输入有请求 ID 和确认，确认只表示已交给 iTerm2，不表示命令执行成功。
