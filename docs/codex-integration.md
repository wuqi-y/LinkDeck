# Codex App 直连

## 新版桌面（2026-12-11）

macOS 的 ChatGPT 26.1209.21633 会在旧接口的首次配置读取时返回 `"mcp-request" is not implemented in Electron`。遇到这个错误，在 LinkDeck Client 的 Codex 设置中点击 **重启并连接新版 Codex**。请先等本机任务完成。后台连接验证通过后点击 **保存并重连**。

macOS 上，Client 使用桌面自带的 CLI 启动本机 daemon，或复用已运行的服务。Windows 原生桌面遇到同一错误时使用同一个按钮。首次启用时，Client 在当前用户目录用 Windows 自带的 .NET Framework 编译器生成启动器，并通过桌面的 `CODEX_CLI_PATH` 启动选项接入。桌面继续提供 CLI 参数和配置。启动器把桌面的标准输入输出接入后台，配置检查、登录和退出登录命令直接交给原 CLI。Windows 的 Microsoft Store 安装继续通过包的应用执行别名启动。

Windows 后台由官方 CLI 创建仅当前用户可访问的 socket，LinkDeck 通过官方 `app-server proxy` 连接。Client 核对桌面完成初始化的记录、进程关系、后台 PID 和 Codex Home。状态读取只检查文件与进程。桌面断开后，Client 会撤销远程写入能力。共享连接使用 LinkDeck 自己的协议身份，模型网关仍执行其客户端准入策略。

在 Mac 上用隔离桌面实例和模拟模型分别验证了共享服务和标准输入输出适配，包括中文项目中新建、同一会话重连续聊、流式回复、审批取消、重复提交失效和退出桌面后撤销写入。Windows 传输按桌面安装包及公开 CLI 源码核对，并用模拟进程测试了重启流程。Windows 原生启动器、Store 启动以及线上模型网关尚未实机验收。Windows 旧版继续使用下述消息桥。

在已安装 LinkDeck 开发依赖的 Windows 测试机上，从仓库根目录运行 `node --import=tsx scripts/probe-codex-proxy.mjs`。脚本查找桌面自带的 CLI，也可在命令末尾指定该 CLI 的绝对路径。它在临时目录启动独立后台，经官方 `app-server proxy` 连接两次，核对后台 PID、Codex Home 和项目归属，结束后清理临时目录。输出的 `sameBackend` 和 `projectReadAfterReconnect` 反映 CLI 代理能力。桌面接入、流式回复和审批还需在 Windows 桌面实例中单独验证。

## 旧版桌面消息桥（2026-12-04）

默认使用 `app://`：Client 通过本机调试连接，在正在运行的 ChatGPT/Codex App 主窗口注入固定消息桥，调用 App 已有的 `electronBridge.sendMessageFromView`。新建、续聊、停止、排队及审批经过 App 自己的后台连接；回复通过 App 事件返回 Client。

Client 不向模型服务直接发 HTTP 请求，也不向 App 后台发送 `initialize`，不会设置第二个客户端身份。App 保持自己的私有运行进程。注入只存在于内存，不修改 App 安装包、登录凭据或模型网关配置。

```text
Web → 已鉴权 Relay → CodexHost / CodexControl
    → AppBridgeRpc → 本机 CDP → App 窗口消息桥
    → App 已初始化的私有后台 → 模型服务
```

这次调整针对旧方案中第二个客户端初始化影响共享进程身份的问题。它不能保证模型服务永远不返回 403；若在 App 内手动发送也失败，应保留错误并联系模型服务方。

### 旧版使用步骤

1. 等当前 App 任务结束，在 Client → Agent → 共享 Codex 项目点击 **启用 App 直连**。Windows 会先请求关窗，如果 App 仍在托盘运行，Client 会结束已确认的 App 进程及其私有后台，确认退出后自动重开。
2. 确认本机入口已验证。验证通过后标记需要保存并重连，保留项目选择及原写权限。
3. 勾选需要共享的项目，开启「允许远程访问 Codex」和「允许远程新建、续聊和修改会话」，点击 **保存并重连**。只有消息桥、Codex Home 和 App 后台进程校验通过才开放写入。
4. 在 Web 继续原会话，或在所选项目中新建。首次验收建议新建纯文本会话，检查回复以及 App 内同步显示；旧失败会话可能保留旧来源信息。

Client 固定使用 App 直连（`app://`），不提供连接方式配置。旧配置中保存的 `unix://` / `ws://` 地址在读取时忽略，下次保存时清除。App 直连失败时不会回退到旧共享后台。

「允许远程访问 Codex」开关立即作用于已保存项目，无需重启 App。关闭撤销全部 Codex 远程入口和监听，本地已开始的任务继续。项目和写权限的修改仍需保存；草稿不会被开关顺带保存。

### 旧版本机接入边界

macOS 适配 `/Applications/ChatGPT.app` 或 `~/Applications/ChatGPT.app`。Windows 依次检查运行中的 App 进程、`%LOCALAPPDATA%\Programs\Codex` 等常见用户安装目录，以及当前用户的 Microsoft Store 安装记录，无需配置环境变量。Store 版从包清单读取主程序和应用执行别名，重启时通过别名保留包身份。启动入口缺失时，Client 会在退出 App 前报错。两个平台都依赖当前安装版本的私有 App 消息桥。启用按钮仅为本次启动传入以下参数。

- `CODEX_APP_SERVER_FORCE_CLI=1`、空 `CODEX_APP_SERVER_WS_URL`、`CODEX_APP_SERVER_USE_LOCAL_DAEMON=0`、空 `CODEX_CLI_PATH`、Client 的 `CODEX_HOME`。
- `--remote-debugging-address=127.0.0.1 --remote-debugging-port=0`：随机选择本机端口。

控制入口具有 App 调试权限，不能映射到公网或其他机器。发现时核对 `~/Library/Application Support/Codex/DevToolsActivePort` 的属主、文件及目录权限，并通过 lsof / 进程表核对当前用户的 App 进程、唯一监听者和回环地址。App 启动的辅助进程（如 Codex Computer Use）会继承同一个监听 socket，只有内核 socket 相同且进程属于该 App 进程树时才放行，其他监听者一律拒绝。只连接一个 `app://-/` 主窗口，排除浏览器网页和辅助窗口。多个主窗口时明确报错，请关闭多余窗口后重连。

Windows 的 `DevToolsActivePort` 从用户的 Roaming 与 Store 包的 `LocalCache\Roaming` 读取，涵盖 App 数据目录及其中的 `Codex\web\chatgpt-desktop` 等 Chromium 配置目录。入口必须是当前用户目录里的普通文件，且大小在 1 KiB 以内。`netstat -ano` 与进程表用于确认端口只由一个 App 进程监听，地址仅限 `127.0.0.1` 或 `[::1]`。

App 完全退出后普通启动可能不带调试参数，需要再次启用。只开启远程授权不会启动 App。状态检查只读文件和进程，不进行模型后台初始化。旧调试端口未监听显示未启用；端口被其他程序占用、非回环监听或权限异常均拒绝连接。

实际连接从 App 返回的 user 配置层核对 Codex Home，并核对后台 PID 确实属于同一 App。配置内容在 App 窗口内过滤，仅传回配置层位置。遇到仍连接外部共享后台的 App 时拒绝写入，防止沿用旧身份。

### 旧版会话、权限与故障处理

- 本机项目选择、会话归属、cwd、归档、projectless、设备/Provider 隔离及网页独占写租约仍由原有 CodexHost / CodexControl 校验。Web 不能指定本机调试端口、注入代码、cwd、sandbox 或任意 RPC。
- App 桥只接受固定方法列表。输入通过 JSON 序列化传递；不拼接用户脚本、不使用剪贴板或模拟键盘。
- 事件仅接收 local host 上本连接已加入的会话，过滤原始推理增量。未共享会话的审批和 App 自己的工具调用不会被远程拒绝或接管；远程审批必须匹配实际收到且仍有效的请求。
- App 直连的「断开网页会话」只撤销桥内订阅，不向 App 的后台连接发送 `thread/unsubscribe`，避免卸载本机正在查看的会话。
- 新建只读取 `.codex-global-state.json` 当前 App owner 的明确权限选择；缺省交给 App 后台，未知值报错。续聊与分叉保留原权限。
- 超时、断线、App 重载或后台连接改变均关闭写入并明确显示结果未知，不重放消息。重新连接由用户在 Client 操作。注入脚本有心跳租约，Client 丢失后自动撤除监听。
- 新建成功、首条消息失败仍返回会话 ID 和错误，保留草稿，避免重试时创建重复会话。
- 历史范围仍是本机 Codex 用户目录中的已共享 App 项目，不是 ChatGPT 云聊天，也不代表云账户级隔离。

### 旧版验证记录

已按本机安装包确认 App 消息入口、请求/响应结构和事件格式；新增测试执行实际注入脚本及模拟 CDP / App 消息往返，覆盖不初始化第二客户端、超时不重放、监听清理、端口归属、配置过滤、队列与重启流程。另运行类型检查、lint 和相关既有回归。

**尚未完成真实 App 直连发送验收**：当前 App 未开启调试入口，重启会中断正在执行的开发对话。因此没有重启本机 App，没有通过新通道实际发送模型消息，也未验证 403 已消失。App 更新后私有消息协议可能改变，此时应明确报错并调整适配，不自动切回共享 daemon。

旧共享服务诊断脚本 `node --import=tsx scripts/probe-codex.ts` 仍仅用于旧通道；默认只检查 socket/进程，显式 `--rpc` 会初始化该后台，不应针对正在工作的共享 App 后台运行。

## 旧方案的调查记录

### 19:00 后的新建失败复核

用户在真实 App 新建会话后，网关连续返回 `This account only allows Codex official clients`。日志中同一时段、同一模型和网关，已有桌面来源会话请求为 200，而两个新会话为 403；新会话 originator 为先前诊断初始化留下的 `remote_ssh_probe`。该版本源码的进程级 originator 首次设置后不会随客户端断开清空，initialize 还会更新 User-Agent 后缀。关闭远程授权确实持久化为 false，但不会更换 App 后台或清除这些状态。

先前隔离测试会话也使用该 originator 且曾成功，因此这些证据仍不足以确定网关具体拦截条件。原验收结论只证明所测会话的双端同步，不能推广为真实项目中新建请求稳定可用。

已移除自动状态/地址检测的 RPC 初始化副作用，修正了关闭状态和连接状态文案；未重启 App/daemon、未修改网关或模型配置，也未伪造官方身份。当前 403 仍需验证恢复：保持远程关闭，用户完成当前任务后完全退出 App，再通过 Dock 普通启动，确认恢复独立进程后新建一个纯文本会话。已有失败会话可能保留旧来源，不能仅重试它来判断恢复。共享方案在该网关上的长期可用性尚未成立。

协议参考：官方 `https://developers.openai.com/codex/app-server/` 和本机 CLI `app-server --help` / `app-server proxy --help` / `app-server daemon version`。兼容性以安装版本、实际连接和测试结果为准。
