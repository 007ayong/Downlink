# 媒体嗅探适配器

通用引擎位于 `lib/background-media.js`。它处理捕获开关和暂停状态、响应头、去重、缓存、大小探测、HLS 清单合并以及角标更新。未匹配站点默认保留最近捕获的 60 个资源，不主动探测大小。站点黑名单在各浏览器的后台入口检查。

## 选择适配器

`lib/media-adapters.js` 按注册顺序调用 `matchesPage(pageUrl)`，只选第一个命中的顶层站点。没有命中时，允许通过 `matchesSource(details)` 为嵌入式媒体补充元数据。嵌入式匹配只提供 `metadata`，不能接管整个标签页的列表。

- `lib/media-douyin.js` 从直播 FLV 直链提取分辨率，不创建播放器会话。
- `lib/media-instagram.js` 处理字节分片、音轨识别、当前 Reel 的选择、命名和恢复。后台最多保留 300 个媒体资源，保护正在显示的轨道，优先淘汰最久未使用的其他资源。
- `lib/instagram-player.js` 在页面环境读取清单。`lib/instagram-content.js` 在隔离环境维护最多 150 条帖子索引，向后台发送当前播放器信息。只有 Instagram 顶层页面加载这两个脚本。

## 添加站点

1. 新建 `lib/media-站点名.js`，调用 `globalThis.MediaAdapters.register`。提供唯一的 `id` 和 `matchesPage`。用 `metadata(url, kind)` 补充媒体类型或尺寸，用 `normalizeUrl` 合并等价 URL。仅当分片长度不能代表文件长度时启用 `fullFileSizeOnly`。
2. 需要跟踪播放器时才实现 `createSession`。每个标签页独立创建，返回 `select(items)`、`updatePlayer(message)`、`clear()`，按需提供 `onCapture`、`pause`、`resume`。选择函数只返回当前可见的资源，不能发起网络请求。会话调用 `publish()` 刷新列表，调用 `probeSize(url, signal)` 前必须验证媒体域名、协议、文件类型和所属播放清单。异步结果写入前检查会话是否仍有效。
3. 页面脚本用 `MEDIA_PLAYER_UPDATE` 发送适配器 ID 和播放器信息，在打开弹窗时响应 `SYNC_MEDIA_PLAYER`。后台根据发送端的顶层标签页重新匹配站点。返回资源中的 `playerKey` 与适配器的 `playerKey(pageUrl)` 对应，`trackBasename` 用于单轨和合并命名。
4. 在根目录和 Safari 的后台入口、Firefox 打包脚本、Safari 清单及同步脚本、弹窗 HTML 中加入相同的适配器脚本。页面脚本只在相应站点注册。更新测试加载器并测试非目标网站、导航、暂停、乱序消息和缓存淘汰。
5. 运行 `npm run safari:sync`、`npm run safari:check`、`npm run package:all -- --no-zip` 和 `npm test`。
