# 洛映 (LuoCast) 架构

## 目标

在 Windows 上打开并放映教学资料——演示文稿、文档、表格、PDF——全屏演示带半透明工具栏，
不依赖本机安装 Office。

## 外壳

Tauri 2（Rust）承载 WebView2，渲染进程是 React 19。相比 Electron，安装包从 108 MB 降到
4.6 MB：不需要随包分发一个 Chromium，用系统已有的 WebView2。

渲染进程**不直接接触 Tauri API**，全部经 `src/renderer/src/platform/api.ts` 这一个接缝。
换外壳时只改这一个文件。

## 渲染路径

| 输入 | 路径 |
| --- | --- |
| `.pptx` 系列 | 原生：Rust 索引 ZIP，渲染进程直接解析 OOXML |
| `.docx` 系列 | 原生：同一 ZIP 通道，渲染进程解析 `word/document.xml` 并分页 |
| `.xlsx` `.xls` `.csv` | 原生：Rust 侧 `calamine` 解析，前端渲染表格 |
| `.pdf` | 原生：pdf.js |
| `.ppt` `.doc` `.odp` | 转换：LibreOffice 无头转 PDF 后交给 pdf.js |

```
源文件 ──按内容探测──┬── PDF ────────────────────────────────► pdf.js ──► canvas
                    │
                    ├── OOXML 演示文稿 ──ZIP 索引──► pptx:// ──► 解析 OOXML ──► DOM
                    │
                    ├── OOXML 文档 ────ZIP 索引──► pptx:// ──► 解析 OOXML ──► DOM
                    │
                    ├── 表格 ──────────calamine──► IPC 模型 ──► 表格视图
                    │
                    └── 旧版二进制 ───LibreOffice──► PDF ──► pdf.js
```

所有路径共用同一个放映舞台、批注层、白板与工具栏，观感一致。

## 自定义协议

WebView2 上自定义 scheme 以 `http://<name>.localhost/` 形式提供。三个：

- `deck` — 已转换 deck 的 PDF
- `pptx` — 原生打开的 OOXML 包内任意部件（图片、主题、幻灯片 XML）
- `home` — 用户自定义首页的资源：`/asset/idle`、`/asset/drag`、`/custom/<相对路径>`

三者都要处理 OPTIONS 预检并带 CORS 头，否则浏览器只报一个没有信息的 `Failed to fetch`。

`home` 的 `/custom/` 是安全边界：路径先解码后查穿越，再 `canonicalize` 确认仍在用户所选
文件的父目录内（符号链接可能指向外面）。读取磁盘之前完成。

## 格式识别

按**文件内容**判断，不看扩展名。先看容器（ZIP / CFB / PDF / 文本），再由扩展名在同一容器内
细分。一个叫 `.pptx` 的 CFB 是加密文档或旧版演示文稿——相信扩展名会得到「压缩包损坏」这种
误导性报错。

## 状态与缓存

- 转换结果按「路径 + 大小 + mtime」哈希缓存，可设上限，LRU 淘汰
- 批注按同一哈希键存放，因此重启、切模式后仍能找到
- 原生 deck 的 slide 惰性解析：首屏只解析第 0 页，其余按需

## 前端结构

```
pages/Preview.tsx      标签页、缩略图栏、舞台、底栏
pages/Playback.tsx     放映：全屏、批注、白板、触发器、转场
components/HomeView    首页（即新标签页）
components/SingleColumnView   单列竖屏，捏合缩放，观察器惰性挂载
components/FloatingBallToolbar  悬浮球工具栏
lib/pptx  lib/docx  lib/sheet  三种格式的解析与排版
lib/render.ts          PDF 页渲染队列
```

`Preview` 与 `Playback` 只决定「用哪个视图」，格式细节留在各自的 lib 里。

## 安全

- CSP 只放行 `self`、`ipc:` 与三个自定义协议；自定义首页额外放行 `frame-src`
- 自定义首页的 iframe 带 `sandbox`，但仍允许 `allow-scripts`——用户页面需要运行自己的脚本
- 双向 postMessage 都校验 `source` 字段，防止页面内其他内容驱动宿主
- 主题色写入 CSS 变量前校验格式（仅 hex 或颜色函数），避免通过 `;` `}` 注入规则

## 构建

CI 在 `windows-latest` 上跑：`cargo test`、`tsc`、`eslint`、`vitest`，然后打包 NSIS。
Lite 与 Full 的差别只在 `bundle.resources`：Full 通过 `tauri.full.conf.json` 这个 merge patch
把裁剪过的 LibreOffice 树挂进去。

打包前 `scripts/set-variant.mjs` 把 variant 写进 `resources/engine.json`，否则本地打 lite 会
带着「full」的元数据。

## 数据目录与便携版

安装版的数据在平台应用数据目录（`com.ipf.sinon.pptplayer`）；便携版只在可执行文件旁的
`LuoCastData` 里读写。两者不共享任何内容：便携版首次启动不会从安装版复制设置或批注，
目录无法确定或不可写时报告错误，而不是回退到用户目录。

WebView2 自己的 profile（localStorage、缓存）同样属于数据：主窗口在 setup 里用
`WebviewWindowBuilder::data_directory` 建到便携目录下的 `webview`，所以 `tauri.conf.json`
的 main 窗口是 `"create": false`。便携包使用独立的 bundle identifier，单实例互斥量因此
不会把便携版的文件转交给正在运行的安装版。

## 显示修饰

`TabItem.decorations` 是每个标签页的 `{ ink, move, scale }`，只存在于会话内，不写入设置或
批注文件。预览、放映、单列阅读与分享导出都经 `lib/decorations.ts` 取可见内容：隐藏批注只是
不画洛映自己的笔迹（源课件的文字、图片、动画不受影响），隐藏移动/缩放显示原始位置与尺寸，
原始数据一律不改，重新勾选即恢复。隐藏批注时拒绝「清除」，因为那会删掉看不见的内容。
