# Chrome 远程浏览器

在本机 Client 的「Chrome 浏览器」中点「一键开启」，按 Chrome 提示允许调试。在远程控制台进入设备的「浏览器」，选择要操作的 HTTP 或 HTTPS 标签页。页面脚本、登录、存储和网络请求都使用本机 Chrome 当前文档。远端显示 DOM 和样式，点击、输入和滚动发送给这个标签页。

Windows 客户端支持 Google Chrome 稳定版 144 及以上版本，会检查系统的 Program Files、Program Files (x86) 和当前用户的本地应用目录。请用运行客户端的同一 Windows 用户开启 Chrome 授权。客户端从该用户的 `%LOCALAPPDATA%\Google\Chrome\User Data` 读取调试端口。

顶部标签栏显示已在工作区打开的网页。点「＋」可以从本机标签页列表选择网页，也可以在地址栏输入 HTTP/HTTPS 网址并回车，在本机 Chrome 创建标签页。已有镜像时，在地址栏输入网址、后退、前进或刷新都会操作当前本机网页。

切换标签、关闭工作区标签或从右上角菜单选择「停止访问」会结束当前镜像，本机 Chrome 标签页保留。页面导航后镜像自动更新；需要重新获取快照时，在菜单中选择「重新连接镜像」。Client 或 Chrome 重启后需要重新接入 Chrome。

## 本机 HTTPS 配置

Safari 验收入口为 `https://console.linkdeck.test:8787/browser`。本机 DNS 须将控制台和随机会话子域解析到 Server。证书须包含 `console.linkdeck.test` 和 `*.sites.linkdeck.test`，并被浏览器信任。Client 使用 HTTPS 连接 Server，并信任对应的 CA。

```dotenv
HOST=127.0.0.1
PUBLIC_ORIGIN=https://console.linkdeck.test:8787
BROWSER_PROXY_ORIGIN=https://sites.linkdeck.test:8787
TLS_CERT_FILE=.certs/linkdeck.pem
TLS_KEY_FILE=.certs/linkdeck-key.pem
```

使用 Clash Verge 的 TUN / fake-IP 时，代理可能将这些域名解析到 `198.18.*`，导致服务在 `127.0.0.1:8787` 正常监听但域名无法访问。在「全局扩展覆写配置」已有的对应字段中加入以下内容，保留其他配置，并让 Clash 重新应用配置。通配规则覆盖控制台和随机生成的会话子域，不能只为控制台添加一个 hosts 记录。

```yaml
hosts:
  "+.linkdeck.test": 127.0.0.1
dns:
  use-hosts: true
  fake-ip-filter:
    - "+.linkdeck.test"
prepend-rules:
  - DOMAIN-SUFFIX,linkdeck.test,DIRECT
```

加载后直接请求 `https://console.linkdeck.test:8787/healthz` 应返回 `200` 和 `{"ok":true}`，同时检查任意 `测试标识.sites.linkdeck.test` 也解析到本机。只请求 `127.0.0.1` 并手动设置 Host 不能证明域名访问正常。修改覆写文件后，如果运行中的 Clash 尚未重新加载，旧的解析结果仍会存在。

部署时保留请求 Host，使控制台和会话子域到达同一 Server。Client 的数据隧道使用 WebSocket。会话入口通过一次性 POST 令牌换取 Host 专有的 HttpOnly Cookie。控制连接、设备授权和标签页授权需要持续有效。

支持范围、验证命令及剩余限制见[镜像协议与验收](browser-dom-mirror.md)。
