# 浏览器镜像协议与验收

`/browser` 中每次选择标签页都会建立独立会话。Chrome 运行原站 JavaScript、读取 Cookie、localStorage 和 IndexedDB，并处理业务请求。Client 在所选页面记录 DOM 快照和增量，Server 在独立的会话域名提供回放页面。Safari 中的嵌套文档通过 sandbox 禁用脚本，父页面负责收集输入。

鼠标操作携带节点 ID 和节点内位置。Client 在源端重新计算坐标，通过 CDP 调用 Chrome。文档 ID 在导航时更新，输入序号在同一分享中持续增长。Client 拒绝重复输入，对还没执行的旧文档输入返回明确回执。原生下拉框和日期等控件在远端选择值，Client 在源控件上更新值并触发 input 和 change。网站如果要求这两类事件的 isTrusted 为真，需要单独验证。

DOM 事件按 UTF-8 字节分块，按序确认。图片、字体和 CSS 只允许读取源 Chrome 已观察到的显示资源，可能触发一次同 URL 的显示资源 GET。Canvas、视频、跨域 iframe 和封闭 Shadow DOM 使用可见区域的局部 JPEG。滚动或导航造成区域消失时，下一轮重新枚举。

文件上传绑定源 Chrome 的文件选择器。远端按块传输选中的文件，Client 写入私有临时目录并通过 CDP 设置对应输入控件的 FileList。单文件上限 64 MiB，每次最多 16 个，当前文档累计最多 128 MiB。保留文件至导航或关闭以允许原站异步读取。目录选择尚不支持。

## 验证

以下测试分别覆盖传输协议、真实 Chromium 源端与 WebKit 显示端。涉及写操作的用例使用隔离测试数据。

```sh
pnpm test
pnpm run typecheck
pnpm run lint
node_modules/.bin/electron tests/browser-engine/mirror-client.cjs
node_modules/.bin/electron tests/browser-engine/mirror-files.cjs
node_modules/.bin/electron tests/browser-engine/chain.cjs
node_modules/.bin/electron tests/browser-engine/chain.cjs --work-arena
node tests/browser-engine/mirror-dialog.cjs
node_modules/.bin/electron tests/browser-engine/mirror-audio.cjs
node --import=tsx tests/browser-engine/run-webkit.mjs
```

源端用例检查一次点击对应一次 POST、中文输入、全选替换、原生选择器、localStorage/IndexedDB 写入、真实 FileList、跨文档输入和局部画面。WebKit 用例使用真实 CSP 响应头和独立存储，覆盖脚本隔离、回放、触摸、输入与错误提示。

桌面镜像根据可用宽度和高度缩放整个源视口，保留固定在底部的操作入口。触屏窄屏会按分享区域的 CSS 宽高调整源标签页布局，关闭分享时恢复。实时回放允许 CSS 入场动画播放，采集器单独同步 popover 显示状态。网页的业务事件仍由源标签页处理。

通用双浏览器测试使用独立页面，覆盖滚动容器、动态滑入面板、固定定位、弹层输入、中文、软键盘退格和回车，以及 localStorage 和 IndexedDB。WebKit 专项覆盖原生对话框、React portal、popover 叠放和剪贴板。站点回归使用单独的临时访客会话，覆盖 Work Arena 任务草稿、桌面登录入口和 390 像素移动菜单。当前桌面 Safari 控制台已实际显示 Work Arena 的登录方式选择弹窗。OAuth 登录完成、远端取回下载文件、长时间音画同步及辅助技术操作仍需单独验收。
