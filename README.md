<p align="center"><img src="web/logo.png" width="72" height="72" alt="LinkDeck"></p>

# LinkDeck

**简体中文** · [English](README.en.md)

在手机或电脑的浏览器里接着用工作机上的终端、Codex 和 Antigravity。LinkDeck 的桌面客户端主动连接你自建的中转服务。终端进程、项目文件和 Agent 仍在原来的电脑上，工作机无需开放入站端口。

![桌面 Web 终端工作台，左侧选择会话，右侧查看工作目录和终端输出](docs/media/web.webp)

## 主要功能

| 工作区 | 能力 |
| --- | --- |
| 终端 | 新建 macOS 登录 Shell 或 Windows PowerShell。查看屏幕与历史输出，接管输入后发送命令。同一会话同时只允许一个网页输入。 |
| iTerm2 | 从浏览器选择 Mac 上已有的窗口、标签和分屏，继续使用原来的会话。 |
| AI 会话 | 查看客户端已共享的 Codex 和 Antigravity 项目、对话与文件。远程续聊需要在客户端开启对应权限。 |
| 多设备 | 一个中转服务可连接多台工作机。每台设备有独立的 ID 和访问密码，设备所有者可以断开或屏蔽浏览器。 |

## 客户端与手机 Web

桌面客户端管理连接、会话和共享权限。手机浏览器从设备列表进入工作区。本文截图中的设备、项目、对话和终端内容均为演示数据。

<p>
  <a href="docs/media/client.webp"><img src="docs/media/client.webp" width="74%" alt="macOS 客户端的桥接总览"></a>
  <a href="docs/media/mobile.webp"><img src="docs/media/mobile.webp" width="24%" alt="手机 Web 中的设备列表与工作区入口"></a>
</p>

## Codex 与 Antigravity 网页面板

**Codex** 按项目整理共享会话。左侧列出最近的聊天，可以直接打开一段历史对话，也可以从中间选择项目开始新聊天。

![Codex 网页面板中的节拍器、排练室日历和曲目笔记示例项目](docs/media/codex.webp)

**Antigravity** 在同一页展示项目侧栏、对话和任务概览。图中的示例用表格解释相邻时段、重叠时段和不同场地的预约规则。

![Antigravity 网页面板中的排练室预约示例对话](docs/media/agy.webp)

## 下载与安装

1. 打开 [GitHub Releases](https://github.com/wuqi-y/LinkDeck/releases)，在版本说明中找到安装包下载链接。
2. 在 Mac 的“关于本机”中查看芯片。Apple 芯片选 `macos-arm64.dmg`，Intel 选 `macos-x64.dmg`。打开 DMG，把 LinkDeck 拖入“应用程序”。Windows x64 选 `windows-x64-setup.exe`，运行安装向导。
3. 在需要远程访问的工作机上启动 LinkDeck。手机或另一台电脑使用浏览器访问。

## 首次使用

1. **连接中转服务。** 准备好自托管服务的 HTTPS 地址和服务端 `.env` 中的 `CLIENT_TOKEN`。在桌面客户端「连接设置」填写两项信息，点击「连接服务」。首次部署见[自托管与访问安全](#自托管与访问安全)。
2. **配对浏览器。** 在手机或电脑打开同一个 HTTPS 地址，选择「添加客户端」，输入桌面客户端「总览」显示的设备 ID 和访问密码。
3. **进入工作区。** 在设备卡片上选择「终端」，新建或打开会话。点击「接管输入」后即可发送命令。使用 Codex 或 Antigravity 时，先在客户端选择要共享的项目，再从网页打开相应面板。

## 系统架构

```mermaid
flowchart TD
    Web["手机或桌面浏览器"] -->|"设备 ID 与访问密码 · WSS"| Relay["自托管中转服务"]
    Client["桌面客户端"] -->|"主动连接 · CLIENT_TOKEN · WSS"| Relay
    Relay -->|"转发已授权的会话请求"| Client
    Client <--> Term["本机 Shell、PowerShell 或 iTerm2"]
    Client <--> Agent["已共享的 Codex 或 Antigravity 项目"]
    Relay -->|"返回终端画面或会话内容"| Web
```

中转服务验证浏览器的设备访问权限，然后将请求发给对应的在线客户端。客户端在工作机上读取会话或执行已授权的操作，结果沿原连接返回。多人查看同一终端时，中转服务只接受持有输入控制权的网页发来的按键。

## 从源码运行

准备 Node.js 22.13 或更高版本、pnpm 11.18.0，以及 macOS 或 Windows 10 1809 及以上的工作机。在 macOS 上，标准安装还会用 Python 3.9+ 创建 iTerm2 桥接环境。若需同步已有 iTerm2 会话，在 iTerm2 的 **Settings → General → Magic** 启用 **Python API**。

检出仓库后，在根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm run setup
pnpm run dev
```

启动后，在本机打开 [Web 工作台](http://127.0.0.1:8787)，按[首次使用](#首次使用)完成配对。

## 自托管与访问安全

部署中转服务时，在服务端安装依赖后运行 `pnpm run setup:server` 和 `pnpm run build`。将 `.env` 中的 `PUBLIC_ORIGIN` 设为外部 HTTPS 源站（例如 `https://relay.example.org`），配置支持 WebSocket 的 TLS 反向代理，最后运行 `pnpm run server`。每台客户端使用该地址及服务端的 `CLIENT_TOKEN` 接入。服务以单实例运行，迁移时保留 `.server-data/` 中的设备登记。

HTTPS/WSS 保护传输链路，中转服务可以读取终端内容，请部署在可信主机上。浏览器在本地存储保存已添加设备的凭据，请使用受信任的浏览器。设备所有者可以在客户端修改访问密码，撤销已有网页的授权。[完整部署步骤与代理示例](docs/guide.zh-CN.md#手机与远程部署)

## 文档与贡献

- [使用与部署手册](docs/guide.zh-CN.md) · [架构](docs/architecture.md)
- [Codex 接入与限制](docs/codex-integration.md)
- [客户端打包](docs/client-packaging.md) · [更新发布](docs/client-updates.md)
- [贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [MIT 许可证](LICENSE)

如果你对 LinkDeck 感兴趣，欢迎在 GitHub 上点一个 Star。

[![在 GitHub 上给 LinkDeck 点 Star](docs/media/star.gif)](https://github.com/wuqi-y/LinkDeck)

## 社区交流

非常好的论坛社区推荐：[linux.do](https://linux.do/)

# 📩 Disclaimer | 免责声明

本工具仅供学习和研究使用，使用本工具所产生的任何后果由使用者自行承担。

This tool is only for learning and research purposes, and any consequences arising from the use of this tool are borne by the user.
