# LinkDeck 更新与 R2 发布

更新源为 `https://updates.example.org/`，存储桶为 `linkdeck`。客户端无需令牌，更新不经过业务 Server。GitHub Release 记录版本说明及当前版本的 R2 下载链接，安装包仅上传 R2；发布 Release 不触发 GitHub Actions 打包。

## 一次性配置

1. Cloudflare 控制台 → R2 → `linkdeck` → 设置 → 自定义域名，绑定 `updates.example.org`，等待域名及证书状态正常。不要 CNAME 到 `r2.dev`。
2. 使用 Standard 存储。在该域名为 `/index.json` 配置绕过缓存；`/releases/*` 遵循源站 `Cache-Control` 长期缓存，避免缓存未上传对象的 404。不要给更新域名开启要求交互验证的挑战或 Cloudflare Access 登录。
3. 创建只允许访问 `linkdeck` 桶的对象读写凭据。填写本地 `.env`，不要填写截图上方的 Cloudflare API 令牌：

```dotenv
R2_ENDPOINT=https://<账户 ID>.r2.cloudflarestorage.com
R2_BUCKET=linkdeck
R2_ACCESS_KEY_ID=<S3 访问密钥 ID>
R2_SECRET_ACCESS_KEY=<S3 机密访问密钥>
LINKDECK_UPDATE_PRIVATE_KEY=

# 自动更新总结：填写兼容接口的基础地址和 API Key。
RELEASE_LLM_BASE_URL=
RELEASE_LLM_API_KEY=
RELEASE_LLM_PROTOCOL=anthropic
RELEASE_LLM_MODEL=qwen-plus
```

`LINKDECK_UPDATE_PRIVATE_KEY` 留空时，签名私钥取 `~/.config/linkdeck/update-private.pem`；如覆盖，填写绝对路径。`.env` 已忽略，发布脚本不输出密钥，客户端不包含它。更新签名私钥单独保存在本机，`.env` 仅引用文件路径。

模型协议支持 `anthropic`（默认，Messages API）和 `openai`（Chat Completions API）；模型名默认 `qwen-plus`。基础地址可包含网关前缀、`/v1` 或完整接口路径，脚本会按协议拼接 `/v1/messages` 或 `/v1/chat/completions`。使用 HTTPS，本机接口也允许 HTTP。模型服务需支持所选协议和模型名；未配置地址或密钥会明确停止，使用 `--notes` 时无需模型配置。

项目初始化时执行一次 `pnpm run update:keygen`，生成 Ed25519 密钥对。当前工作区已经初始化：公钥为 `electron/update-public-key.pem`，私钥在上述默认位置。**备份私钥，不要在每次发版时重新生成或替换公钥**；旧客户端只能信任内置公钥，换钥需要专门的迁移版本。命令拒绝覆盖现有密钥。

R2 免费额度按 Cloudflare 账户合计，而脚本只能统计当前授权的桶。该桶应专用于 LinkDeck；账户其他桶的用量、请求费及订阅支付方式需在控制台核实。8 GB 是软件保护线，不是账单封顶。已绑定的域名无需为此新增注册，但原有域名续费照常。

## 每次发布

版本统一取根目录 `package.json`，只支持 `MAJOR.MINOR.PATCH` 正式版本。先修改版本号；同一次发布的产物必须来自同一份代码和版本。pnpm 锁文件不记录根项目版本，未改依赖时无需改锁文件。现有打包命令仍是显式操作，不会自动上传。

```sh
# 用户主动执行；Mac 输出各架构 DMG + ZIP，Windows 输出 x64 EXE。
pnpm run dist:mac
pnpm run dist:win

# 无参数：自动识别当前版本已有的完整安装包，生成更新总结并发布。
npm run release:r2

# 平台专用命令：只上传 package.json 当前版本对应平台的已有产物。
npm run release:r2::mac:x64
npm run release:r2::mac:arm64
npm run release:r2::win:x64
# Windows 简写
npm run release:r2::win

# 一键打包并发布：先完成对应平台打包，再生成更新总结并上传。
npm run release:r2::mac:x64:build
npm run release:r2::mac:arm64:build
npm run release:r2::win:x64:build
# Windows 简写
npm run release:r2::win:build
# 全平台：依次打包 Mac 两种架构和 Windows x64，须在 macOS 上执行。
npm run release:r2:build

# 预检查：可以调用模型并保存总结，但不会写入 R2。
npm run release:r2::mac:x64 -- --dry-run

# 人工更新说明：跳过模型；也可指定非标准产物目录。
npm run release:r2 -- --notes docs/releases/0.1.1.md --artifacts release/mac-x64 --target mac-x64 --dry-run
```

所有命令只读取根 `package.json` 的 `version`，不会修改版本。原有不带 `:build` 后缀的发布命令只上传已有产物，不触发构建；新增的 `:build` 命令先调用对应的 `dist:*` 打包，全部成功后才执行上传，打包失败立即停止。`release:r2:build` 打包并发布全部平台；平台专用命令只打包并发布所选平台。追加的 `--notes`、`--dry-run` 等参数传给发布阶段，因此 `:build -- --dry-run` 仍会实际打包，但不会写入 R2。

默认仅扫描 `release/mac-x64/`、`release/mac-arm64/`、`release/win-x64/` 顶层，忽略其他版本、历史备份和未打包应用。`--target` 默认 `auto`，选择当前版本有产物的平台；一旦发现某个平台缺少配套文件就报错，不静默漏发。`--target all` 强制要求全部平台齐全。自定义 `--artifacts` 目录会递归检查，同名产物重复会明确失败。

首次发布某个版本时，脚本自动调用模型生成中文更新总结，保存为 `release/notes-<version>.md` 并写入签名索引。只发送版本、平台、Git 提交标题、变更路径和统计，不发送源码正文、`.env`、作者身份或密钥。优先使用上一已发布版本的 `v<version>` / `<version>` 标签界定范围；无标签时提供最近 30 条提交标题作为背景，以及当前未提交变更统计。请在打包后保持对应代码状态，提交标题应准确描述变化。模型失败、返回空内容、内容截断或格式错误都会停止上传；不会生成假总结或静默回退。可用 `--notes` 完全改用人工说明。

每个已发布平台必须有完整的一对文件：Mac 的 DMG + ZIP，或 Windows 的 EXE + 自动生成的 `latest.yml`。Mac 单平台发布使用签名 `index.json`，不生成 Windows 元数据。更新说明作为纯文本在关于页显示，不执行 HTML。

当前已发布版本允许补传尚未发布的平台，保留最初的更新说明、发布时间及已有文件，且不重复调用模型。已有产物只有在大小、摘要和公开下载校验全部通过后才跳过；文件内容不同则拒绝覆盖，必须升版本并重新打包。`--notes` 也不会改写已经发布的说明。历史旧版本不能再补传。

每次上传前同时满足两个约束：

- 所有对象加待上传文件及索引预留的峰值不能超过 **8,000,000,000 字节**。
- 加上新版本后，最多 **10 个仍保留安装包的版本**。

任意约束超限，按版本号从最旧开始清理，直到两个约束都满足。当前正式版及上一版始终保留；如果保护它们后仍无法容纳新版本，发布失败。先列出当前使用量、可用量、待上传量、将清理版本、预计峰值及剩余容量，再执行清理。每个文件上传前还会重新读取占用量。

清理先将历史条目标记为 `available: false`，保留全部文字说明，再删对应安装包。未知文件和上次失败上传的未发布文件计入容量，但不会擅自删除；已标记不可用的历史文件若上次清理中断，下次会重试清理。

新文件使用不可覆盖的版本路径及服务器校验摘要。所有文件在 S3 和公开下载域名验证通过后，才以条件写入切换 `index.json`。失败时当前正式版本保持可用。所有 Windows YAML 和版本历史均由这一份签名索引对应的发布记录生成。

## 失败恢复

- 上传失败留下目录：核对发布记录后，在 R2 控制台仅删除本次未写入签名索引的残留文件，再重试；补传平台失败时尤其不能删除已在索引中的文件。已正式发布的安装包不能覆盖，内容改变必须增加版本号。
- 进程被强制终止留下 `.publish-lock.json`：确认没有其他发布任务运行后，删除该锁，再重试。不要在另一发布进程运行时解除锁。
- 删除旧包失败：脚本明确失败；历史已标记不可用，下次发布会继续清理。当前及上一版本不会被删除。
- 公开域名验证失败：修复自定义域名、TLS 或缓存配置后重试；脚本不会把尚不可下载的版本设为最新。

## 客户端行为

正式安装版默认开启自动检查。每次启动立即检查，持续运行期间每 6 小时检查一次。发现可用的新版本时弹窗提示，选择“稍后”后，下次检查仍可提醒。检查或更新弹窗尚未结束时会跳过重叠的检查。开关写入独立的 `update-settings.json`，关闭后仍可手动检查。开发模式可查看版本历史。

版本历史只显示当前系统及运行架构对应的版本，已归档版本仍保留说明；软件更新只选择其中最新且安装包可用的版本。其他平台先发布不会触发本机更新或缺包报错；没有适用的可下载版本时显示“暂无适用于当前系统的更新”，不冒充“已是最新版本”。完整索引仍须通过签名和文件校验，网络或校验失败继续明确报错。

发现更新后由用户选择下载；下载进度和错误在关于页显示。Mac 支持续传和重试，Windows 使用 `electron-updater` 的全量下载。签名绑定版本、平台、架构、大小和 SHA-512，下载后、安装前都验证。选择“稍后”不会在退出时偷偷安装；准备好的包可从关于页再次点击“重启并安装”。重启会断开远程连接、关闭 Client 托管的 PowerShell 会话。

Mac 安装前拒绝 DMG、App Translocation、符号链接和不可写路径，并检查解压及替换所需空间。助手先准备同目录暂存应用，确认后旧进程才退出。新版本完成本地初始化并挂载界面后写入带随机令牌的就绪标记；不依赖 Server 或插件在线。启动失败或 90 秒未就绪则恢复旧应用并尝试启动。安装日志、恢复结果位于用户数据目录 `updates/`。Windows 由 NSIS 覆盖并启动，不承诺具备 Mac 助手相同的自动回滚能力。

项目签名不替代 Apple Developer ID / 公证或 Windows Authenticode。Mac ad-hoc 升级可能需要重新批准钥匙串或系统权限；同机解密失败会报错并保留原配置，不重建设备身份。跨机复制配置时仍按原有规则处理设备身份。

## 验证和首次上线

`pnpm run typecheck`、`pnpm run lint` 和更新相关 Node 测试覆盖签名篡改、版本/架构选择、网络重试、安装确认、调度去重、两个保留限制、发布中断及界面错误。Mac 助手测试用临时假应用验证真实文件交换和回滚，不启动正式客户端或服务。

首次发布需显式打包，在已发布平台的真机验证升级、凭据保留及恢复；同时实测国内直连与海外网络的下载。0.1.1 起支持只包含部分平台的索引。此前的 Intel 0.1.0 更新控制器强制要求三个平台文件齐全，无法读取单平台索引；其他旧包可能没有更新控制器。需手动安装一次 0.1.1，此后可继续读取单平台版本历史及更新。
