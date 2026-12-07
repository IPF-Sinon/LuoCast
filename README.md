# 洛映 (LuoCast)

![主题色](https://img.shields.io/badge/主题色-天依蓝-66CCFF)

[简体中文](README.md) | [English](README.en.md)

面向课堂的开源课件放映器。PPTX、Word、Excel、CSV 与 PDF 全部**原生打开**，不装 Office，不联网。

Windows 桌面应用，Tauri 2 + WebView2。单个 NSIS 安装包约 12.6 MB，没有内置转换引擎，也没有首次使用时要下载的组件。


## 特性

### 按内容识别的原生渲染

| 格式 | 解析方式 | 说明 |
| --- | --- | --- |
| `.pptx` `.pptm` `.ppsx` `.ppsm` `.potx` | react-pptx (WASM) | 不解压成文件、不转换，直接解析整个包 |
| `.ppt` `.pps` `.pot` | react-pptx (WASM) | 旧版二进制包整体交给解析器 |
| `.odp` `.otp` | react-pptx (WASM) | 实验性支持 |
| `.docx` `.docm` `.dotx` | 洛映原生 | 段落样式、列表、表格合并、图片、分页、分栏与底纹 |
| `.xlsx` `.xlsm` `.xltx` `.xls` `.xlt` `.xla` `.csv` `.tsv` | calamine + 自有几何读取 | 合并单元格、列宽、多工作表、GBK 自动解码；旧版 `.xls` 的合并与列宽也从二进制流读取 |
| `.pdf` | 原生 | pdf.js Range 流式渲染 |

格式按**文件内容**识别，扩展名只作为提示；名字与实际内容不符时会提示。

演示文稿支持点击步进动画、路径动画、点击触发器与幻灯片转场，也支持课件内自带的超链接按钮——右下角的「返回」、底部的页码按钮都会跳转到作者指定的页面。

### 阅读与放映

- **按类型绑定视图**：演示文稿默认幻灯片模式 + 标准底栏；文档、表格、PDF 默认单列竖屏 + 悬浮球
- **单列竖屏**：页面连续排列铺满宽度，两指捏合缩放 50%–300%，可见页自动高清重绘
- **悬浮球工具栏**：48px 磨砂圆球，可拖到任意位置并记住，展开画笔/橡皮/撤销/清屏/白板/全屏切换，落笔自动收起；设置面板在球侧展开，不遮住球与菜单
- **批注**：与内容等比锁定的墨迹层，滚动缩放不漂移；留边多页白板
- **放映**：预览保持挂载，进入和退出放映都不重新加载文档；退出后仍在原来的位置

### 首页

- 拖入文件时角色图立即切换姿态，虚线边框呼吸、光晕扩散——在松手之前就给出反馈
- 2×2 格式卡片，各自筛选对应格式
- 标题、提示语、角色图可换；或用**你自己的 HTML** 整体替换（见下）

### 其他

- **主题色**：默认天依蓝 `#66CCFF`，五个预设 + 自由取色，全局由一个变量派生
- **开机预加载**：开启后登录时静默驻留托盘，课堂上双击文件瞬间打开
- **多标签页**：首页即新标签页，`Ctrl+T` 新建，关闭最后一个文档落回首页
- **打开进度**：原生索引在后台线程执行，界面按真实阶段显示「正在打开文件 / 正在读取幻灯片结构 / 正在解析演示文稿」，耗时不明的阶段显示动态进度条，而不是编造百分比

## 下载

[最新版本](https://github.com/IPF-Sinon/LuoCast/releases/latest)

每次发布包含两个文件，文件名带版本号：

- `LuoCast-vX.Y.Z-x64-Setup.exe` — NSIS 安装包
- `LuoCast-vX.Y.Z-x64-portable.exe` — 单文件，免安装

`sha256sums.txt` 覆盖上面两个文件。

## 构建

CI 在 GitHub Actions 的 `windows-latest` 上执行打包。

```bash
pnpm install
pnpm typecheck    # tsc -p tsconfig.node.json && tsc -p tsconfig.web.json && tsc -p tsconfig.pptx.json
pnpm lint         # eslint . --max-warnings 0
pnpm test         # vitest run
pnpm build        # 复制 pdf.js / pptx 资源后 vite build
```

Rust 侧：

```bash
cd src-tauri
cargo test --all-targets
cargo clippy --all-targets
```

打包需要 Tauri CLI。CI 用 `pnpm add -D -w "@tauri-apps/cli@~2.12.0"` 安装后再执行 `pnpm exec tauri build --bundles nsis`。

## 目录结构

```
src-tauri/            Rust 外壳
  src/
    lib.rs            窗口、托盘、单实例、URI 协议注册
    commands.rs       IPC 命令面
    protocol.rs       deck:// pptx:// home:// 协议与 MIME
    open_progress.rs  开档阶段事件（按文件路径关联）
    zip_vfs.rs        ZIP 读取（中央目录、ZIP64）
    detect.rs         按内容识别格式
    spreadsheet.rs    calamine 表格解析 + GBK 解码
    ink.rs settings.rs paths.rs log.rs types.rs
  tauri.conf.json     应用配置与文件关联

src/
  renderer/src/       React 19 渲染进程
    lib/pptx/         OOXML 演示文稿解析、动画与表格修正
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

自定义首页的脚本是你自己选择的文件，因此会被执行；只加载你信任的页面。

## 关于大文件

解析器默认把超过 100 MB 的演示文稿判为无法打开，而课堂课件里嵌入视频后轻易超过这个数。洛映按文件自身的体积放宽上限：一份 277 MB 的课件（含视频与三套内嵌字体）约 30 秒打开，因为内嵌媒体不会被解码。

## 更新

「设置 → 更新」可手动检查，也可设为启动时检查。检查只告诉你有没有新版本、并给出下载页；**不会自动替换程序**。自动替换需要签名清单与替换助手，在没有完成 Windows 实测与密钥配置前不提供，因为一个出错的自更新无法靠后续版本修复自己。

可填写更新镜像：它只替换请求地址，不改变来源是否为同一仓库。

## 已知限制

- `.xls`（BIFF8）不读取合并单元格与列宽，按等宽无合并显示
- 旧版二进制 `.doc` / `.dot` 不支持，会提示另存为 `.docx`
- SmartArt、图表、OLE、EMF/WMF 依赖上游解析器，渲染结果可能与原文件有差异
- 音视频暂不重放
- 表格与文本框的排版以 PowerPoint 的度量为准，个别字体在缺少对应字库的机器上换行位置会不同

## 致谢

洛映的 PPTX 渲染建立在这两个开源项目之上：

- [**react-pptx**](https://github.com/extend-ai/react-pptx)（MIT）—— 提供 WASM 解析器与
  React 渲染层。演示文稿的解析与静态绘制由它完成；洛映在其上叠加了动画引擎、触发器、
  高亮、翻转防镜像、上下标修正、表格修正与课件内超链接。
- [**duke-slides**](https://crates.io/crates/duke-slides)（MIT）—— react-pptx 底层的
  OOXML 解析 crate。

其他依赖：Tauri、React、pdf.js、calamine、Vite。

## 许可

见 [LICENSE](LICENSE)。第三方组件的许可证见 `THIRD_PARTY_NOTICES.md` 与
`src/renderer/public/assets/pptx/Office-Font-Licenses.txt`。
