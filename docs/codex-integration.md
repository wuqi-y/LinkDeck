# Codex 桌面会话远程接入（2026-12-04）

## 当前行为

目标是让手机/Web 查看并继续本机 Codex App 的原会话。Client 连接**已经运行的共享 app-server**；空地址使用 `unix://`，也接受显式 Unix socket 或数字回环 WebSocket。Client 不再启动独立 CLI。普通连接不会启动或重启桌面/daemon；只有本地 Client 的「ChatGPT 共享模式」开关会显式退出并重开 ChatGPT。

桌面与 Client 必须使用同一个 app-server 进程。共用 `CODEX_HOME` 只意味着共享历史，不能共享另一个进程正在运行的会话。连接时读取 `server/diagnostics`，通过本机进程父子关系识别桌面私有 CLI；发现桌面仍使用另一个进程就拒绝开放写入，历史继续可读。没有桌面私有 CLI 并不证明模型回复成功，仍需验证桌面也使用共享服务。

## 本机切换步骤

Client → Agent → 共享 Codex 项目，切换「ChatGPT 共享模式」。**开启和关闭都会重启桌面并中断正在运行的任务，请先等需要保留的任务完成。** 当前开关支持 macOS 的 `/Applications/ChatGPT.app` 或 `~/Applications/ChatGPT.app`。

1. 开启前先检查已有的默认共享服务、socket 权限、Codex Home 和服务 PID。预检失败时不退出 ChatGPT。若没有 daemon，需先通过官方 CLI 配置启动；该开关不新建 daemon。可用以下只读命令检查状态：

   ```sh
   /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex app-server daemon version
   ```

2. 发送正常退出请求，确认旧 ChatGPT 主进程及其独立 CLI 都已退出，再重新打开。取消退出、权限拒绝或超时会终止操作，不强制杀进程，也不重复打开 App。ChatGPT 未运行时直接启动。
3. 通过 macOS LaunchServices 为新进程设置 `CODEX_APP_SERVER_WS_URL=ws+unix://localhost<已校验的真实 socket 路径>:/rpc`、`CODEX_APP_SERVER_FORCE_CLI=0`、空 `CODEX_CLI_PATH` 和 Client 的 `CODEX_HOME`。显式地址在 App 附加 CLI 参数前选中，避免旧 `CODEX_APP_SERVER_USE_LOCAL_DAEMON` 分支因插件参数而失效。`localhost` 保持桌面的本机路由，实际连接仍是 Unix socket，不开放 TCP 端口。这些设置只用于本次启动，不修改登录环境或 App 安装文件；下次从 Dock 普通启动需重新检查共享状态。
4. 重开后检查新主进程及其 App bundle 内的 Electron helper 与同一 daemon 的实际 Unix socket 连接，连续确认两次，并复核服务身份。当前 App 在 utility helper 中打开连接，只检查主进程会误报失败；同名但不属于该 App 的进程不计入验证。如果仍有桌面独立 CLI、未发现连接或服务变更，显示明确错误，不把启动命令成功当成共享成功。
5. 开启验证成功才在 Client 草稿中打开「允许远程操作 Codex」、设置 `unix://` 地址。关闭则清空显式共享 URL、设置 `CODEX_APP_SERVER_USE_LOCAL_DAEMON=0` 后重开，并连续两次确认 App 的独立 CLI；无需 daemon 可用，也不停止 daemon。关闭验证成功会取消远程操作草稿，保留项目选择、地址和其他未保存设置。两种切换均需点击「保存并重连」。切换期间禁止重复操作及保存，退出界面后的过期结果不覆盖新草稿。
6. Web `/agents` 查看原会话。共享服务已加载的会话直接提供输入；尚未加载的历史点击「继续会话」。原会话 ID 不变。运行中可补充任务、停止并响应审批；空闲时「断开网页会话」仅解除本连接订阅，不关闭桌面或 daemon。

**2026-12-04 失败原因与修正：** 用户首次点击后，主进程已获得共享环境变量，但 CLI 仍为独立 stdio。只读核对发现，当前 App 自动加入 `plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled` 覆盖项，而旧共享分支要求覆盖项为空，因此仅设置旧开关必然无法选中该分支。当前内嵌 CLI 已是 `0.173.0-alpha.4.1`，daemon 为 `0.174.0`。已改用 App 的显式 WebSocket 地址入口，并通过同一 `ws+unix://localhost…:/rpc` 地址完成真实只读握手、Codex Home 和服务 PID 核验。测试覆盖附加参数和 utility helper 归属，尚未代用户再次重启桌面或发送真实模型请求。

开关状态每次从本机进程和共享 socket 读取，不持久化另一个启用标记，也不使用「允许远程操作」配置推断。Client 启动、窗口重新获得焦点和 Codex「刷新」时会重新读取。确认 App 连接默认共享 daemon 才显示「已开启」，确认私有 CLI 才显示「已关闭」，没有主进程显示「App 未运行」。探测异常或缺少正面证据显示「状态未知」并保留原因，不把缺失 socket 当成关闭。切换失败后重新读取实际状态；读取本身不改变项目选择、凭据或远程写权限。

用户后续截图已显示重启验证成功；新状态接口也已只读实测返回 `enabled`。开发验证未执行真实开关切换或发送模型请求。

这是对当前安装版本的兼容适配。App 升级可能改变路由或插件行为；开关仍核验实际连接，不把环境变量或启动命令成功当作共享成功。

## 403 的边界

截图返回 `This account only allows Codex official clients`，是模型服务对客户端的限制。旧实现用 `remote_ssh` 身份启动另一套 app-server，请求被拒绝；把它包装成“检查本机模型配置”不能解决问题。

新的连接仍如实使用 `remote_ssh` 客户端身份。共享 app-server 解决会话与执行进程不一致的问题，**不保证取消模型服务的客户端限制**。已有运行会话、新建、冷恢复的上游行为可能不同，必须分别验证。如果共享模式下仍收到同样的 403，需要模型服务方允许这种接入，或使用其支持的官方远程入口。不会伪造官方身份、修改模型配置或把接受输入当成模型执行成功。

## 数据流与权限

```text
Web /agents
  → 已鉴权 Relay（设备 / Provider / 会话隔离、网页独占写租约）
  → CodexHost（勾选项目及本机会话成员关系复核）
  → CodexControl（轮次、公开输出、审批生命周期）
  → DesktopRpc / AppServerRpc（JSON-RPC 关联、超时、不重放）
  → 桌面共用的 app-server（Unix socket / 回环 WebSocket）
```

- 空地址仅连接现有默认 Unix socket。没有可用服务时明确失败，不降级到独立 CLI。
- Unix socket 可使用 Codex 自己发布的符号链接；连接前核对链接和目标的属主，目标必须是仅当前用户可访问的 socket，两个直接父目录须属于当前用户且不可被其他用户写入。WS 仅允许数字回环地址，无凭据、查询参数和重定向。
- 初始化核对真实 Codex Home。桌面进程判断只读取 PID、PPID、可执行文件名，不读取进程环境或命令参数里的认证信息。不会借用桌面私有 App Tools 管道。
- 只读 `state_5.sqlite` 的 `projects` / `project_roots` 提供项目目录。会话必须属于勾选的 App 项目；CLI、其他编辑器、子代理和明确 projectless 排除。
- Web 不能指定 cwd、endpoint、sandbox 或任意 RPC。已有会话 `thread/resume` 只传 `threadId` 和 `excludeTurns`，沿用本机已有权限和审批设置。新建/分叉仍明确使用 `workspace-write`、`on-request`、`approvalsReviewer: user`。
- 新建持久记录 App projectId；分叉通过 metadata API 记录同一项目，不手写数据库。分叉仍是独立会话，不代替原会话同步。
- 网页的写租约不约束桌面客户端；运行时补充与停止须匹配当前轮次。服务器仍负责多连接和文件写入锁的仲裁。
- 断开网页调用 `thread/unsubscribe`，其他订阅者仍可继续。目录轮询不会再次自动加入用户已经断开的会话。
- 审批/问题只接受显式、一次性答复，校验会话、轮次、连接和请求生命周期；未知工具/权限请求明确拒绝。公开条目过滤模型推理、系统提示及原始响应。
- 断线不重放输入。新建成功而首条发送失败保留 ID 与草稿。模型异步失败由 activity.notice 展示。首次历史刷盘竞争只重试读取，最多等待 350ms。

## 验证记录与未完成项

本轮完成了只读连接实测：默认符号链接 socket 可握手、读取 daemon 版本和 PID、读取 loaded thread 数；桌面进程不一致时 DesktopRpc 明确拒绝写入。未新建服务、未重启桌面、未发送真实模型请求。

回归覆盖共享入口选择、独立桌面进程识别、无入口时明确失败、已有会话配置保留、RPC 断线/超时、项目范围、审批失效、草稿保留和 403 分类。共享开关另有状态读取、开关切换、模拟退出、旧进程等待、启动参数、重复操作、超时、共享连接不匹配、窗口焦点刷新及失败恢复回归；实际重启不在开发测试中执行。验证使用测试、TypeScript 类型检查、lint 和 diff 检查，不 build 或启动前后端服务。

**尚未验收**：通过关闭开关实际重开为独立模式、同一原会话的真实续聊/双端同步、模型服务解除 403、跨设备网络。当前源码修改不能等同于以上场景已经成功。

早先文档记录的 stdio 新建/发送/接管测试针对已经移除的独立进程实现，不适用于当前共享服务模式。模型/用量、排队、重命名、归档尚未开放到 Web。

只读诊断命令：

```sh
node --import=tsx scripts/probe-codex.ts
```

该脚本只执行 initialize、server/diagnostics、thread/loaded/list；`desktopOwnership: unverified` 和 `writesTested: false` 明确表示它本身没有验证桌面归属或模型执行。诊断不读取聊天正文、不恢复会话、不回复审批。

协议参考：官方 `https://developers.openai.com/codex/app-server/` 的 Unix socket transport、initialize、thread/resume、thread/unsubscribe；本机 CLI `app-server --help` / `app-server proxy --help` / `app-server daemon version`。实际兼容性以安装版本和测试结果为准。
