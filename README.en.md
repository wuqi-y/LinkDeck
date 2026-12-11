<p align="center"><img src="web/logo.png" width="72" height="72" alt="LinkDeck"></p>

# LinkDeck

[简体中文](README.md) · **English**

Pick up a terminal session, Codex conversation, or Antigravity project from a browser on your phone or computer. The LinkDeck desktop client makes an outbound connection to your self-hosted relay. Processes and project files stay on the workstation, which needs no inbound port.

![Desktop web terminal showing the session selector, working directory and shell output](docs/media/web.webp)

## Main features

| Workspace | What you can do |
| --- | --- |
| Terminal | Start a macOS login shell or Windows PowerShell session. Read the screen and scrollback, then take input control to send commands. One browser at a time can type into a session. |
| iTerm2 | Attach to existing windows, tabs, and split panes on a Mac. |
| AI conversations | Browse shared Codex and Antigravity projects, transcripts, and files. Enable the relevant permission on the client to continue a conversation remotely. |
| Devices | Connect multiple workstations to one relay. Each has its own ID and password. The owner can disconnect or block a browser. |

## Desktop client and mobile web

The desktop client manages connections, sessions, and sharing. On a phone, select a device to enter its workspace. All screenshots use sample devices, projects, conversations, and terminal output.

<p>
  <a href="docs/media/client.webp"><img src="docs/media/client.webp" width="74%" alt="Bridge overview in the macOS client"></a>
  <a href="docs/media/mobile.webp"><img src="docs/media/mobile.webp" width="24%" alt="Device list and workspace shortcuts in the mobile web app"></a>
</p>

## Codex and Antigravity on the web

**Codex** groups shared conversations by project. Open a recent chat from the sidebar, or choose a project in the center to start a new one.

![Codex web panel with sample metronome, rehearsal calendar, and setlist projects](docs/media/codex.webp)

**Antigravity** shows the project sidebar, conversation, and task overview together. The sample conversation uses a table to explain back-to-back bookings, overlapping times, and bookings in different rehearsal rooms.

![Antigravity web panel showing a sample conversation about rehearsal room bookings](docs/media/agy.webp)

## Download and install

1. Open [GitHub Releases](https://github.com/wuqi-y/LinkDeck/releases) and follow the installer link in the release notes.
2. On a Mac, check **About This Mac**. Choose `macos-arm64.dmg` for Apple silicon or `macos-x64.dmg` for Intel. Open the DMG and drag LinkDeck into Applications. On Windows x64, run the `windows-x64-setup.exe` installer.
3. Launch LinkDeck on the workstation you want to access. Use a browser on your phone or second computer.

## First connection

1. **Connect the workstation.** Enter the relay’s HTTPS address and the `CLIENT_TOKEN` from its server-side `.env` in the desktop client’s connection settings (连接设置). Select **连接服务**. For a new deployment, see [Self-hosting and access](#self-hosting-and-access).
2. **Pair the browser.** Open the same HTTPS address on your phone or computer. Select **添加客户端** (add client) and enter the device ID and access password shown in the desktop overview (总览).
3. **Open a workspace.** Choose **终端** (terminal) on the device card, create or open a session, and select **接管输入** (take input control) to send commands. For Codex or Antigravity, select the projects to share in the desktop client, then open the corresponding web panel.

## Architecture

```mermaid
flowchart TD
    Web["Mobile or desktop browser"] -->|"Device ID and password · WSS"| Relay["Self-hosted relay"]
    Client["Desktop client"] -->|"Outbound connection · CLIENT_TOKEN · WSS"| Relay
    Relay -->|"Authorized session request"| Client
    Client <--> Term["Local shell, PowerShell or iTerm2"]
    Client <--> Agent["Shared Codex or Antigravity projects"]
    Relay -->|"Terminal screen or conversation"| Web
```

The relay verifies the browser’s access to the selected device and forwards its request to the connected client. The client reads the session or performs the authorized action on the workstation and returns the result over its existing connection. When several browsers watch one terminal, the relay accepts keystrokes only from the browser that holds input control.

## Run from source

Use Node.js 22.13 or later, pnpm 11.18.0, and a workstation running macOS or Windows 10 version 1809 or later. On macOS, the standard setup also uses Python 3.9+ to create the iTerm2 bridge environment. To share existing iTerm2 sessions, enable **Python API** under **Settings → General → Magic** in iTerm2.

From the root of your checkout, run:

```sh
pnpm install --frozen-lockfile
pnpm run setup
pnpm run dev
```

Once the client and relay are running, open the [local web workspace](http://127.0.0.1:8787) and follow [First connection](#first-connection) to pair the browser.

## Self-hosting and access

Install the project dependencies on the relay host, then run `pnpm run setup:server` and `pnpm run build`. In `.env`, set `PUBLIC_ORIGIN` to your external HTTPS origin, such as `https://relay.example.org`. Configure a TLS reverse proxy with WebSocket support and start the relay with `pnpm run server`. Connect each desktop client using that origin and the relay's `CLIENT_TOKEN`. Run a single relay instance and preserve the device registry in `.server-data/` when migrating.

HTTPS/WSS protects traffic in transit. The relay can read terminal content, so run it on a trusted host. Use a trusted browser, as saved device credentials reside in its local storage. Changing the device password on the client revokes existing web access. [Deployment guide and reverse proxy example (Chinese)](docs/guide.zh-CN.md#手机与远程部署)

## Documentation and contributing

The detailed technical guides are in Chinese.

- [Operations guide](docs/guide.zh-CN.md) · [Architecture](docs/architecture.md)
- [Codex integration and limitations](docs/codex-integration.md)
- [Client packaging](docs/client-packaging.md) · [Publishing updates](docs/client-updates.md)
- [Contributing](CONTRIBUTING.md) · [Reporting security issues](SECURITY.md) · [MIT license](LICENSE)

Interested in LinkDeck? Give the project a star on GitHub.

[![Star LinkDeck on GitHub](docs/media/star.gif)](https://github.com/wuqi-y/LinkDeck)

## Community

Forum: [linux.do](https://linux.do/)

# 📩 Disclaimer | 免责声明

本工具仅供学习和研究使用，使用本工具所产生的任何后果由使用者自行承担。

This tool is only for learning and research purposes, and any consequences arising from the use of this tool are borne by the user.
