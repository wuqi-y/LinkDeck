# LinkDeck 客户端安装包

沿用 AgentPilotClient 的 electron-builder 打包方式：macOS 为 Intel（x64）和 Apple 芯片（arm64）分别输出 DMG，Windows 为 x64 输出 NSIS 安装 EXE。本地命令将产物保存在本地 `release/`，不上传服务器或发布到 GitHub Releases；另保留手动触发的 GitHub Actions 打包工作流。构建不会启动 Client 或 Server。

## 打包命令

先执行 `npm ci`。构建机需要 Node.js 22.13+；Mac 还需要 Python 3 和 pip、Xcode Command Line Tools。产物已自带运行环境，安装使用不需要 Node.js、Python 或源码。

| 命令 | 产物 |
| --- | --- |
| `npm run dist:mac` | 顺序生成 Intel 和 Apple 芯片的两个 DMG |
| `npm run dist:mac:x64` | `release/mac-x64/LinkDeck-0.1.0-macos-x64.dmg` |
| `npm run dist:mac:arm64` | `release/mac-arm64/LinkDeck-0.1.0-macos-arm64.dmg` |
| `npm run dist:win` | `release/win-x64/LinkDeck-0.1.0-windows-x64-setup.exe` |

版本号取根目录 `package.json`。Mac 安装包须在本地 macOS 构建，两种 CPU 均可交叉打包。Windows 推荐在本地 Windows 构建，也已验证可在 Mac 上生成安装器；Windows 原生模块加载及安装运行需在 Windows 验证。当前只提供 Windows x64 安装器。

需要 GitHub 构建发布时，在仓库 **Actions → Build LinkDeck installers → Run workflow** 中选择分支并运行。工作流在 macOS 和 Windows Runner 上分别打包，全部构建和检查成功后，为本次实际构建的提交创建版本 Tag 和 GitHub Release，不部署到业务服务器。工作流仅支持 `workflow_dispatch`，提交代码或创建 Tag 不会自动触发。

- 版本号取所选提交的根目录 `package.json`，例如 `0.1.0` 对应 Tag `v0.1.0`、Release `LinkDeck v0.1.0`。下次发布前通过 `npm version patch --no-git-tag-version` 等命令更新 `package.json` 与 `package-lock.json`，提交并推送后再手动触发。
- Release 附件包含 Intel DMG、Apple 芯片 DMG、Windows x64 安装 EXE 和 `SHA256SUMS`；安装包也保留在该次 Actions 的 artifacts 中。带 `-beta.1` 等预发布后缀的版本会标记为 Pre-release。
- 发布先创建草稿，所有附件上传成功后才正式发布。同版本已有 Release 时明确失败；已有 Tag 指向其他提交时也失败，不会覆盖安装包或移动 Tag。若上传失败，草稿保留以供检查；删除失败草稿后，可重跑该次运行的失败任务，指向同一提交的 Tag 可复用。
- 仅发布任务获得 `contents: write` 权限，使用 GitHub 自动提供的 `GITHUB_TOKEN`，无需额外配置个人令牌。仓库或组织的 Tag 保护规则必须允许该工作流创建版本 Tag。

本地首次构建可能联网下载 Electron、便携 Python、依赖和打包工具；这些是依赖下载，不会上传源码或安装包。打包配置固定使用 `publish: null` 和 `publish: 'never'`。

只检查应用目录时，可追加 `-- --dir`，例如 `npm run dist:mac:x64 -- --dir`。这仍然会显式编译客户端、准备资源、打包并校验签名，但不生成 DMG。

Windows 安装器允许选择安装目录，默认安装到当前用户目录，创建桌面和开始菜单快捷方式；安装结束不自动启动应用，卸载保留用户配置。Mac 打开 DMG 后把 LinkDeck 拖入 Applications，再从 Applications 启动。

## macOS 签名

签名选择顺序为显式 `CSC_LINK` / `CSC_NAME`、钥匙串中有效的 Developer ID Application 证书、ad-hoc 自签名（`identity: '-'`）。显式证书无效或签名校验失败时构建失败，不会改为自签名。强制使用 ad-hoc 可执行：

```sh
CSC_NAME=- npm run dist:mac
```

如使用已有 Apple 证书，可设置 `CSC_NAME`，或设置 `CSC_LINK`（P12 文件路径 / electron-builder 支持的证书内容）与 `CSC_KEY_PASSWORD`。带证书的构建启用 hardened runtime；无证书的构建显式使用 ad-hoc。主应用、Electron Helpers、内嵌 Python 二进制由 electron-builder 签名，完成后执行 `codesign --verify --deep --strict`。

Ad-hoc 不等于 Apple Developer ID 签名或公证，本流程不自动公证。经网络下载的 DMG 首次打开可能被 Gatekeeper 拦截；只在确认来源后通过系统“隐私与安全性”中的“仍要打开”授权。若提示应用已损坏，需要在确认来源后仅对已安装的应用移除隔离标记，例如 `xattr -dr com.apple.quarantine /Applications/LinkDeck.app`；不要全局关闭 Gatekeeper。自签名更新后系统权限可能需要重新授权。

Windows 默认未做 Authenticode 签名，系统可能显示未知发布者 / SmartScreen 提示。需要正式签名时在本机配置 `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD`。GitHub Actions 对应可选 secrets：`MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD`；不在仓库保存证书或密码。

## 安装包内容与运行

- 主进程、桌面页面、preload 和 Antigravity Sidecar 独立编译；不携带 `.env`、用户数据、服务端、源码目录、开发 TS 加载器。
- Mac 内嵌对应 CPU 的便携 CPython 3.12.12（python-build-standalone 20251120，下载和缓存均校验固定 SHA-256），以及 `client/bridge/requirements.txt` 中锁定的纯 Python 依赖。构建时执行架构检查，在同架构机器上验证依赖可导入。依赖包自带许可证随 Python 一同保留。
- Windows 内嵌 node-pty 1.1.0 的 Node-API x64 预编译模块及 ConPTY 辅助程序，全部放到 `app.asar.unpacked`。构建验证必需二进制的 PE 架构，不把 Mac 原生模块混入 Windows 包。
- 安装版的配置和附件写入 `~/Library/Application Support/LinkDeck`（Mac）或 `%APPDATA%\LinkDeck`（Windows）；开发版继续使用项目的 `.client-data`。应用资源保持只读。
- 首次打开需要填写自己的 Server 地址与 Client 密钥。Mac 仍需安装 iTerm2、启用 Python API 并允许连接；Windows 使用系统 PowerShell 或已安装的 PowerShell 7。
- Antigravity 扩展运行编译后的独立 JS，使用应用自带 Electron 的 Node 模式；如果同名扩展是用户自定义配置，继续明确报错，避免覆盖。

`dist/` 是构建中间产物，`release/` 是安装包及解包应用，均不提交 Git。打包不包含自动更新或发布服务。

构建客户端后可执行 `npm run test:release:client`：在没有源码或 node_modules 的临时目录加载主进程，用 Electron 替身阻止窗口和网络启动，检查编译产物导入及用户数据路径初始化。Windows 原生构建还会用安装包内 Electron 的 Node 模式加载 ConPTY 模块，确认原生模块可用，不创建终端会话。
