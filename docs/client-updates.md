# LinkDeck 更新与 R2 发布

更新源为 `https://updates.example.org/`，存储桶为 `linkdeck`。客户端无需令牌，更新不经过业务 Server。GitHub 仅用于项目链接及可选的 CI 构建，不再发布第二套 Release。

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
```

最后一项留空时，签名私钥取 `~/.config/linkdeck/update-private.pem`；如覆盖，填写绝对路径。`.env` 已忽略，发布脚本不输出密钥，客户端不包含它。更新签名私钥单独保存在本机，`.env` 仅引用文件路径。

项目初始化时执行一次 `pnpm run update:keygen`，生成 Ed25519 密钥对。当前工作区已经初始化：公钥为 `electron/update-public-key.pem`，私钥在上述默认位置。**备份私钥，不要在每次发版时重新生成或替换公钥**；旧客户端只能信任内置公钥，换钥需要专门的迁移版本。命令拒绝覆盖现有密钥。

R2 免费额度按 Cloudflare 账户合计，而脚本只能统计当前授权的桶。该桶应专用于 LinkDeck；账户其他桶的用量、请求费及订阅支付方式需在控制台核实。8 GB 是软件保护线，不是账单封顶。已绑定的域名无需为此新增注册，但原有域名续费照常。

## 每次发布

版本统一取根目录 `package.json`，只支持 `MAJOR.MINOR.PATCH` 正式版本。先修改版本号；同一次发布的产物必须来自同一份代码和版本。pnpm 锁文件不记录根项目版本，未改依赖时无需改锁文件。现有打包命令仍是显式操作，不会自动上传。

```sh
# 用户主动执行；Mac 输出各架构 DMG + ZIP，Windows 输出 x64 EXE。
pnpm run dist:mac
pnpm run dist:win

# 先只读检查产物、签名、远端版本、空间和清理方案。
pnpm run release:r2 --notes /绝对路径/本版本更新说明.md --artifacts /绝对路径/待发布产物 --dry-run

# 确认产物后显式发布；此命令不会构建或启动客户端、服务端。
pnpm run release:r2 --notes /绝对路径/本版本更新说明.md --artifacts /绝对路径/待发布产物

# 仅发布已打包的 Intel Mac：生成签名 index.json，上传 DMG 和 ZIP。
npm run release:r2 -- --notes docs/releases/0.1.1.md --artifacts release/mac-x64 --target mac-x64 --dry-run
npm run release:r2 -- --notes docs/releases/0.1.1.md --artifacts release/mac-x64 --target mac-x64
```

省略 `--artifacts` 使用 `release/`。目录中每种产物必须只有一份；历史备份目录中的同名文件会被视为重复。发布脚本生成 Windows `latest.yml`，不需要手写。更新说明作为纯文本在关于页显示；Markdown 符号保留原文，不执行 HTML。

`--target` 默认 `all`，仍要求全部平台产物；也可指定 `mac-x64`、`mac-arm64` 或 `win-x64`。每个已发布平台必须有完整的一对文件：Mac 的 DMG + ZIP，或 Windows 的 EXE + 自动生成的 `latest.yml`。Mac 单平台发布使用签名 `index.json`，不生成 Windows 元数据。同一版本仍不可覆盖，后续发布其他平台需使用新版本号。缺少当前平台的更新包会明确报错，不会下载其他架构的包。

每次上传前同时满足两个约束：

- 所有对象加待上传文件及索引预留的峰值不能超过 **8,000,000,000 字节**。
- 加上新版本后，最多 **10 个仍保留安装包的版本**。

任意约束超限，按版本号从最旧开始清理，直到两个约束都满足。当前正式版及上一版始终保留；如果保护它们后仍无法容纳新版本，发布失败。先列出当前使用量、可用量、待上传量、将清理版本、预计峰值及剩余容量，再执行清理。每个文件上传前还会重新读取占用量。

清理先将历史条目标记为 `available: false`，保留全部文字说明，再删对应安装包。未知文件和上次失败上传的未发布文件计入容量，但不会擅自删除；已标记不可用的历史文件若上次清理中断，下次会重试清理。

新文件使用不可覆盖的版本路径及服务器校验摘要。所有文件在 S3 和公开下载域名验证通过后，才以条件写入切换 `index.json`。失败时当前正式版本保持可用。所有 Windows YAML 和版本历史均由这一份签名索引对应的发布记录生成。

## 失败恢复

- 上传失败留下新版本目录：核对发布记录后，在 R2 控制台仅删除该未发布版本的残留文件，再重试同版本。已正式发布版本不能覆盖，必须增加版本号。
- 进程被强制终止留下 `.publish-lock.json`：确认没有其他发布任务运行后，删除该锁，再重试。不要在另一发布进程运行时解除锁。
- 删除旧包失败：脚本明确失败；历史已标记不可用，下次发布会继续清理。当前及上一版本不会被删除。
- 公开域名验证失败：修复自定义域名、TLS 或缓存配置后重试；脚本不会把尚不可下载的版本设为最新。

## 客户端行为

自动检查默认开启：启动后 15 秒，以后每 6 小时检查；同版本自动弹窗 24 小时内最多一次。开关写入独立的 `update-settings.json`，手动检查不受开关影响。仅正式安装版允许下载和安装，开发模式可查看版本历史。

发现更新后由用户选择下载；下载进度和错误在关于页显示。Mac 支持续传和重试，Windows 使用 `electron-updater` 的全量下载。签名绑定版本、平台、架构、大小和 SHA-512，下载后、安装前都验证。选择“稍后”不会在退出时偷偷安装；准备好的包可从关于页再次点击“重启并安装”。重启会断开远程连接、关闭 Client 托管的 PowerShell 会话。

Mac 安装前拒绝 DMG、App Translocation、符号链接和不可写路径，并检查解压及替换所需空间。助手先准备同目录暂存应用，确认后旧进程才退出。新版本完成本地初始化并挂载界面后写入带随机令牌的就绪标记；不依赖 Server 或插件在线。启动失败或 90 秒未就绪则恢复旧应用并尝试启动。安装日志、恢复结果位于用户数据目录 `updates/`。Windows 由 NSIS 覆盖并启动，不承诺具备 Mac 助手相同的自动回滚能力。

项目签名不替代 Apple Developer ID / 公证或 Windows Authenticode。Mac ad-hoc 升级可能需要重新批准钥匙串或系统权限；同机解密失败会报错并保留原配置，不重建设备身份。跨机复制配置时仍按原有规则处理设备身份。

## 验证和首次上线

`pnpm run typecheck`、`pnpm run lint` 和更新相关 Node 测试覆盖签名篡改、版本/架构选择、网络重试、安装确认、调度去重、两个保留限制、发布中断及界面错误。Mac 助手测试用临时假应用验证真实文件交换和回滚，不启动正式客户端或服务。

首次发布需显式打包，在已发布平台的真机验证升级、凭据保留及恢复；同时实测国内直连与海外网络的下载。0.1.1 起支持只包含部分平台的索引。此前的 Intel 0.1.0 更新控制器强制要求三个平台文件齐全，无法读取单平台索引；其他旧包可能没有更新控制器。需手动安装一次 0.1.1，此后可继续读取单平台版本历史及更新。
