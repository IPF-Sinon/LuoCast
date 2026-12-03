# 洛映 (LuoCast)

面向课堂的开源课件放映器。PPTX、Word、Excel、CSV 与 PDF 全部**原生秒开**，不装 Office，不联网。

Windows 桌面应用，Tauri 2 + WebView2，单一安装包 12.6 MB，无任何外部引擎依赖。

![主题色](https://img.shields.io/badge/主题色-天依蓝-66CCFF)

## 特性

### 全教学格式原生渲染

| 格式 | 引擎 | 说明 |
| --- | --- | --- |
| `.pptx` `.pptm` `.ppsx` `.potx` | react-pptx (WASM) | 不解压、不转换，毫秒级打开 |
| `.ppt` `.pps` `.pot` | react-pptx (WASM) | 旧版二进制，OLE 原生解析 |
| `.odp` `.otp` | react-pptx (WASM) | 实验性支持 |
| `.docx` `.docm` `.dotx` | 洛映原生 | 段落样式、列表、表格合并、图片、分页 |
| `.xlsx` `.xls` `.xlsb` `.ods` `.csv` | calamine (Rust) | 合并单元格、列宽、多工作表、GBK 自动解码 |
| `.pdf` | 原生 | pdf.js Range 流式渲染 |

格式按**文件内容**识别而非扩展名；名字与实际不符时会提示。

PPTX 原生支持点击步进动画、路径动画、点击触发器与幻灯片转场。

### 阅读与放映

- **按类型绑定视图**：演示文稿默认幻灯片模式 + 标准底栏；文档、表格、PDF 默认单列竖屏 + 悬浮球
- **单列竖屏**：页面连续排列铺满宽度，两指捏合缩放 50%–300%，可见页自动高清重绘
- **悬浮球工具栏**：48px 磨砂圆球，可拖动贴边，展开画笔/橡皮/撤销/清屏/白板/切模式，落笔自动收起
- **批注**：与内容等比锁定的墨迹层，滚动缩放不漂移；留边多页白板

### 首页

- 拖入文件时角色图立即切换姿态，虚线边框呼吸、光晕扩散——在松手之前就给出反馈
- 2×2 格式卡片，各自筛选对应格式
- 标题、提示语、角色图可换；或用**你自己的 HTML** 整体替换（见下）

### 其他

- **主题色**：默认天依蓝 `#66CCFF`，五个预设 + 自由取色，全局由一个变量派生
- **开机预加载**：开启后登录时静默驻留托盘，课堂上双击文件瞬间打开
- **多标签页**：首页即新标签页，`Ctrl+T` 新建，关闭最后一个文档落回首页
- **双版本**：Lite（4.6 MB，全格式原生）与 Full（90 MB，内置引擎支持旧版格式）

## 下载

[最新版本](https://github.com/IPF-Sinon/LuoCast/releases/latest)

- **Lite**：`LuoCast-Setup-x64-lite.exe` — 不含引擎，原生格式全部可用
- **Full**：`LuoCast-Setup-x64-full.exe` — 内置 LibreOffice，旧版 `.ppt` / `.doc` / `.odp` 离线可用
- **Engine**：`LuoCast-Engine-*.zip` — Lite 用户打开旧版格式时可一键下载

## 构建

构建全部在 GitHub Actions 的 `windows-latest` 上执行。

```bash
pnpm install
pnpm typecheck    # tsc -p tsconfig.web.json && tsc -p tsconfig.node.json && tsc -p tsconfig.pptx.json
pnpm lint         # eslint . --max-warnings 0
pnpm test         # vitest run
pnpm package:lite # 写入 lite variant 后打包 NSIS
pnpm package:full # 写入 full variant 后打包 NSIS
```

Rust 侧：

```bash
cd src-tauri
cargo test        # 144 个单元测试
cargo check
```

## 目录结构

```
src-tauri/            Rust 外壳
  src/
    lib.rs            窗口、托盘、单实例、URI 协议注册
    commands.rs       IPC 命令面
    protocol.rs       deck:// pptx:// home:// 协议与 MIME
    zip_vfs.rs        ZIP 读取（中央目录、ZIP64）
    detect.rs         按内容识别格式
    spreadsheet.rs    calamine 表格解析 + GBK 解码
    engine_*.rs       LibreOffice 定位、调用与下载
    ink.rs settings.rs paths.rs log.rs types.rs
  tauri.conf.json     lite 配置；tauri.full.conf.json 为 merge patch

src/
  renderer/src/       React 19 渲染进程
    lib/pptx/         OOXML 演示文稿解析与动画
    lib/docx/         OOXML 文档解析与排版
    lib/sheet/        表格模型与窗口缓存
    components/       HomeView DocxView SheetView SingleColumnView FloatingBallToolbar …
    pages/            Preview Playback
    platform/api.ts   宿主能力接缝（渲染进程不直接碰 Tauri）
  shared/             两端共享的类型与格式表
```

## 自定义 HTML 首页

设置 → 首页 → 选择「自定义 HTML」，指向任意本地 `.html` 文件。该文件所在目录会通过
`home://` 协议提供服务，因此页面可以正常加载自己的 css、js 与图片。

**宿主 → 你的页面**（`window.addEventListener('message', ...)`）：

```js
// 拖拽状态
{ source: 'luocast-host', type: 'drag-state', state: 'enter' | 'over' | 'leave' | 'drop' }
// 主题色
{ source: 'luocast-host', type: 'theme', accent: '#66CCFF' }
```

**你的页面 → 宿主**（`window.parent.postMessage(...)`）：

```js
{ source: 'luocast-home', type: 'pick-file', category?: 'ppt' | 'pdf' | 'docx' | 'xls' }
{ source: 'luocast-home', type: 'open-settings' }
{ source: 'luocast-home', type: 'open-about' }
```

完整示例见 `src/renderer/src/assets/example-home.html`。页面文件被移动或删除时自动回退内置首页。

## 已知限制

- `.xls`（BIFF8）不读取合并单元格与列宽，等宽无合并显示
- SmartArt、图表、OLE、EMF/WMF 依赖上游解析器，渲染结果可能与原文件有差异
- 音视频暂不重放
- 旧版 `.doc`（Word 97–2003 二进制）不支持，会提示另存为 `.docx`
- 无 `tableStyleId` 的表格会被上游套用默认配色，与 PowerPoint 的透明表格不同

## 致谢

洛映的 PPTX 渲染建立在这两个开源项目之上：

- [**react-pptx**](https://github.com/extend-ai/react-pptx)（MIT）—— 提供 WASM 解析器与
  React 渲染层。`.pptx` / `.ppt` / `.odp` 的解析与静态绘制由它完成；洛映在其上叠加了
  动画引擎、触发器、高亮、翻转防镜像与上下标修正。没有它就没有 v2 的多格式原生支持。
- [**duke-slides**](https://crates.io/crates/duke-slides)（MIT）—— react-pptx 底层的
  OOXML 解析 crate。

其他依赖：Tauri、React、pdf.js、calamine、Vite。

## 许可

见 [LICENSE](LICENSE)。第三方组件的许可证见 `THIRD_PARTY_NOTICES.md` 与
`src/renderer/public/assets/pptx/Office-Font-Licenses.txt`。
