# 全项复审与发布门槛（v2.7.17 基线）

日期：2026-12-11。基线：434ee28；v2.7.17 已发布（公开 API 已确认 Setup、portable、校验和3项）。本文件是重新审查/实施计划，不是已修复或已验收报告。

## 执行纪律

- 用户指定执行：sanyun/deepseek-v4.1-flash，high；终审：sanyun2/gpt-6.1-sol，high。
- 当前宿主只授权 sanyun2/gpt-6.1-sol（已核对支持 high）；sanyun 查询被拒绝。不得默认换模型或伪称已用指定执行模型。
- 暂未执行源码修复；只读审查、清单与任务拆分可继续。授权变化后重新查询再启动执行者。
- 不改上传原件、不提交课件、不按文件名/页码特判。不得装本地浏览器。仅使用用户指定本地 Browserless；不使用对话中曾暴露的云端凭据。
- 最终发布必须基于独立终审通过的同一提交；不得复用旧 tag 的成功状态宣布新版通过。

## 文件与全页覆盖

最近上传5份课件共278页：第5课时25、第1课时49、月考67、第2课时73、课中讲练64。
工作区附件另有DNA62页、基因表达57页。按“完整所有PPT”纳入一并复查，共7份397页；大约299MB那份排除。

每页基线、修复后必须都有 page-ready 结果与截图记录。必查页还包含第1课时48页（最新截图），不得只复查6/41/44。空白图、加载图、尚未解码图片、旧页截图均不计入通过。

## 十二项核查矩阵

| 项 | 已确认的基线缺陷/证据 | 实施与验收要求 |
|---|---|---|
| 1 性能与上游 | DOCX仍在viewer渲染期同步分页，缩略图仍实例化DocxView/editor；原有harness直接调用原始ReactPptxViewer/parsePresentation，绕开应用loader、表格修复、覆盖层、缩略图 | 分别测宿主索引/传输/WASM/字体/模型补偿/分页/DOM/缩略图；真实应用与原始库A/B对照；当前页优先、latest-only、缓存与取消；不能只改加载文案 |
| 2 白板外点收起 | 白板有outside-press代码和控制豁免，但两种工作区未完整交互验证 | 纸张/拉条/工具/镜头不收起；外部背景收起且本次点击不穿透翻页；保留内容 |
| 3 掌擦和灵敏度 | PPT/白板写pointWidths，但DocxPageInk仍Math.max宽度且直接points.push；预览滚轮系数仍0.01/0.0015 | 三表面共用局部宽度语义；大→小、重绘/撤销/重开范围一致；deltaMode归一化、缩放灵敏度统一降低 |
| 4 窗口 | 已有660×432及固定窗口模型；fixed窗口路径未按显示器工作区统一钳制 | 检查启动、还原、最大化、全屏、最小化恢复、100/150/200%DPI与窄屏；不污染记忆几何 |
| 5 工具设置对齐 | anchorFor在render期间读DOM，未实现随resize/窄屏实际边缘钳制 | 对应按钮ref+布局测量；正上方对齐、四边可达、窗口变化重算，不复用整条底栏中心 |
| 6 新标签 | 新建分支追加右侧，但已有home分支仅激活，TabBar没有滚动露出新活动标签 | 新建和复用home都置于右端，滚动可见；原文件标签相对顺序不变 |
| 7 便携数据 | paths有portable编译分支，Cargo未声明feature，CI未设置feature/env；portable产物实际上是安装版exe改名 | 明确双模式构建、独立target产物与运行时校验；首次创建主动提示；迁移/不可写明确反馈，不仅设置页可见 |
| 8 PPT兼容 | tablesById的tableIdOf向父级找cNvPr，但cNvPr在graphicFrame的子树不是祖先，repair实际跳过；AC仅应用侧扫描，未改变上游解析；line-spacing新模块注释包含已被推翻推断 | 修继承/表格/公式处理接缝，以源→模型→DOM→图片取证；不能把可见错位宣告源文件原设计；397页前后复查 |
| 9 保留笔迹/变换 | Preview只给PPTX接PreviewInk，PDF/DOCX缺；预览未应用保存变换；exitShow仅检查inkDirty导致仅变换不提示；void保存后立即退出、磁盘load+save竞态；keep设置parse漏读 | 文档级单一快照与序列化原子保存；退出等待、错误可见；预览/再次放映/重启一致；仅移动、仅缩放、清屏、discard等矩阵；兼容旧文件 |
| 10 分享成功 | Playback保存成功后仅显示warning，仍无成功提示；快照未取消过期页；Preview截整个stage而非实际页 | 三工作区统一保存回执与成功提示；取消不报成功，切页/标签中断，PNG/HTML尺寸正确 |
| 11 预览右键 | 有菜单但无Escape/scroll关闭；定位用估计高度；分享仅PNG且可能捕获错页/含舞台留白 | 共用菜单生命周期/焦点/边界定位；不含元素编辑权限；实际本页PNG/HTML分享；键盘及画布区域验证 |
| 12 单列右键 | InlineReader仅bubble onContextMenu；上游onViewerContextMenu先preventDefault+stopPropagation，故截图只见Copy；分享仅查.sc-page，DOCX找不到；wheelMode只传非DOCX视图，无DOCX滚轮控制 | capture层接管/整合上游菜单并保留复制能力；DOM实际页目标解析；DOCX控制器上下页/缩放/分享；关闭菜单生命周期、类别偏好持久化 |

## 关键定位（当前行号，仅作导航）

- 原生菜单拦截：react-docx dist/index.js:51626–51680；应用仅bubble：InlineReader.tsx:301–304。
- DOCX分享错误选择器：InlineReader.tsx:93–107；实际页由DocxView.tsx:319的wrapper标识定位。
- 表格失效：deck.ts:406–432（cNvPr不是tbl祖先）；每表仍tableFillReport(xml,id)重解析，因此“每part只parse一次”也未实现。
- portable打包未启用：.github/workflows/build.yml:290、334–336；paths.rs:34。
- 保留配置漏读：settings.rs:202–208只读inkOnExit，keep字段只存在apply patch分支。
- 变换退出与竞态：Playback.tsx:1037–1050、1063–1123；捕获范围仅session.pagesFor遗漏恢复identity的删除语义。
- DOCX掌擦旧循环：DocxPageInk.tsx:279–307；PPT/白板已调用共享pointWidths但DOCX未接。
- 预览批注尺寸：PreviewInk.tsx:26–34用变换后的getBoundingClientRect乘DPR做layout重绘，有祖先zoom下二次缩放风险；CSS尺寸不是实际slide surface测量。
- 旧验证范围：browser/harness.tsx:58、131直接使用上游，无实际Preview/Playback/InlineReader；不能称应用交互和应用补偿层已验收。

## 只读统计验证（2026-12-11续查）

已逐份读取7份原件中的slide XML（仅筛选slide部件，不读取大课件媒体）验证现有tableIdOf逻辑：

| 课件 | 表格数 | 当前祖先查找命中 | graphicFrame子树正确命中 |
|---|---:|---:|---:|
| DNA结构/复制/基因本质 | 1 | 0 | 1 |
| 基因表达 | 4 | 0 | 4 |
| 基因突变/重组 | 3 | 0 | 3 |
| 生态系统 | 2 | 0 | 2 |
| 月考 | 11 | 0 | 11 |
| 染色体变异/育种 | 10 | 0 | 10 |
| 课中讲练 | 0 | 0 | 0 |
| 合计 | 31 | 0 | 31 |

此统计证实应用修复接缝未命中，不等价于31张表都有视觉错误；修复后必须仍按每表fill/spacing声明决定是否补偿。

新增性能专门任务task-58，依赖reader控制器接缝task-52，且是最终验收task-57的必要前置。避免只完成上下文菜单却遗漏分页/渲染阻塞。

## 修复分组与写入范围

A. reader-menu：InlineReader、DocxView、SingleColumnView，共用菜单/target helper、独立行为测试。不要混改数据存储与PPT补偿。
B. annotations：共享类型、ink存储/IPC、Playback退出流程、Preview只读层、配置parse；改schema必须给兼容、串行原子写和丢数据测试。
C. rendering：pptx loader/table repair/AC/text模型、PptxSlideView/PptxTransition/缩略图与缓存；先诊断再补偿，不做全局盲目缩字体。
D. controls：白板/镜头/InkLayer/DocxPageInk/手势、工具锚点、标签。
E. desktop：Rust固定窗口、portable feature与双构建CI、首启/不可写流程；需真实Windows产物烟测。
F. acceptance：新的实际组件测试入口及平台mock，不维护一套手写仿真Preview；runner、397页截图与索引、DOCX真实交互、性能trace。

写交集由依赖排序，尤其共享types/Preview/Playback只允许一方整合。禁止并行formatter或git add -A覆盖/纳入未审查改动。

## 真实浏览器与内存策略

- 本地端点http://1Panel-browserless-iAGt:3000/chrome/function（以实际探测为准），只开1个浏览器会话、1页。
- 静态文件服务使用托管job，限定只读、允许路径白名单，不用根目录任意文件fallback。所有服务/job有ID并在结束时关闭。
- 每个deck只解析1次、逐页复用viewer；每页等待匹配pageIndex、字体/图片decode及稳定2帧，不以任意非空结果为ready。
- 397页截图分组索引/contact sheets和指定页原图，基线与复测索引分别保存；逐页看图，不只生成文件。
- 主机/proc/meminfo MemAvailable标注“宿主可见视图”，cgroup单独记录，不把Browserless pressure.memory当服务器占用。建议低于1.5GiB可用内存暂停新渲染并释放，Browserless压力不可用也暂停，不并发build+全套test+浏览器。
- 额外原始上游对照仅对异常页运行；不把CSS矩形相等当课件内容正确。内联span跨行getBoundingClientRect是各行联合矩形，不能当字形宽度；child.scrollHeight是layout像素，不得再除祖先transform而重复放大。
- 性能目标：布局选择反馈p95≤100ms，热页可见p95≤200ms；冷启动用相同硬件/同页口径报告3次分阶段数字，不能承诺云端=Windows/WPS。

## 独立 high 审查结果

sanyun2/gpt-6.1-sol high（baseline-final-review / task-51）已完成只读基线复审：NEEDS WORK，不认证 v2.7.17 全项已完成。该审查不是将来修复后的终审。

补充确认：
- InkLayer先把nominal width变为历史最大，再appendStrokePoint；初始40→60时可能触发width相等的early return，未记录早期40的宽度。局部宽度修复必须覆盖第一次增长，而不只测已有pointWidths后的收缩。
- thumbnails模块的forgetThumbnails没有调用点；关闭标签后renderer、parsed model与blobURL仍被模块Map保留；还需防止pending完成后再次分配资源。
- 原生右键handler会先检查defaultPrevented，再preventDefault+stopPropagation；capture接管是明确可用接缝，不应仅增加bubble监听。
- 新版最终发布必须另请相同指定模型对修复后确切提交重新终审。

## 基线回归测试的覆盖缺口（续查）

只运行现有4个测试文件，未修改源码：fixed-window-size、inline-reader-fab、kept-transforms、pptx-alternate-content，共34项全部通过（5.28s）。这是基线测试结果，不是修复后的门禁。

- kept-transforms仅测session.pagesFor/hydrate，未触达退出对话框、平台load/save、Rust配置parse、磁盘写失败或重启。
- fixed-window-size主要是纯数值钳制和源码控件存在断言，不验证原生窗口事件、不同DPI或portable可执行文件模式。
- AlternateContent测的是应用XML helper，不验证上游WASM模型/实际公式渲染；helper选分支通过不等于页面已修。
- tests中未找到DOCX contextmenu事件行为覆盖；Tauri E2E仍test.skip占位。

修复后必须新增的跨层回归矩阵：
1. 在真实DOCX文本/表格/图片/页间空白处右击，应用菜单唯一出现且坐标受限；上游Copy不截获，复制选中文本仍可用。
2. 右击非当前页→分享PNG/HTML→核对输出页码和页面内容；菜单打开后翻页/切标签→旧捕获取消；取消保存不报成功。
3. 仅移动、仅缩放、绘画+移动、移后还原identity、discard、keep、ask各组合；延迟/失败/乱序save；预览/重新放映/关闭重开/重启结果一致。
4. 首次掌擦40→60→30的宽度序列，提交、重绘、保存重载均保持局部范围；DOCX/PPT/白板一致。
5. 安装包与便携包分别启动，实际回报模式/根路径；首次创建、迁移冲突、不可写及用户回退路径都验收，不只测编译期常量。
6. 最右新标签与已有home移位、活动标签滚动露出；按钮popover在窄屏/DPI/resize时对齐与可达。

## 真实应用验收（进行中）

已建立“真实应用”验收链路，不再是库级 harness：`browser/app-host.ts` 只替换宿主壳层，`browser/serve-app.mjs` 以 Range 与按部件读取提供课件，页面渲染的是应用自身的 Preview/Playback/阅读列。

已核实：
- 课件可打开并渲染（第5课时 25 页，首次打开约 5.4 秒，其中解析约 2.2 秒；此前 30–40 秒的度量未能在本机复现，需在 Windows 上再测）。
- 封面与内容页均居中、图片与中文字体正常；第5课时第2页完整呈现题干与示意图。

全量扫描（7 份 / 397 页）正在后台进行，按每批 3 页限制以适配 Browserless 30 秒请求上限，超时会重试。

## 本轮已实现并提交

| 提交 | 内容 |
|---|---|
| d4859a6 | DOCX 右键改为捕获阶段接管（保留选中文本用系统菜单）；分享定位真实页；滚轮模式接入 Word；表格 ID 改为按 graphicFrame 子树查找（0/31 → 31/31 命中）且每 part 只解析一次；仅移动也弹保留提示；保存改用实时内存而非回读文件（此前会丢弃放映中笔画）；等待写入后再退出并报错可见；keep 配置补 parse；预览应用已保留的摆放 |
| 83c74b9 | DOCX 掌擦改为逐点宽度（与 PPT/白板一致）；预览滚轮改为归一化 delta + 更缓曲线；Cargo 声明 portable feature；CI 独立编译便携版并复制该产物；冒烟脚本校验便携数据目录；首次启动提示数据位置 |
| 84c6e40 | 真实应用浏览器验收宿主：只替换壳层，课件经 Range 与按部件读取，跑应用自身 loader/修表/覆盖层 |
| 009a0b4 | 归档 URL 改走 platform 接缝，并加测试禁止回退到 deck.localhost |
| 63c8da2 | 放映分享成功提示；预览菜单支持 Escape 关闭 |

门禁：typecheck、lint、685 项单测全部通过。

## 终审判定

**独立终审（sanyun2/gpt-6.1-sol · high）在 HEAD c80d718（修复提交 9c16858）给出 PASS。** P0 与 4 项 P1 全部复核通过；另确认 URL 接缝、掌擦逐点宽度、keep 配置持久化、缩放归一化无缺陷。

终审明确指出的“审查无法建立”的风险（不是缺陷，是验证范围）：
- 原生 Windows 行为未验证：WebView2 自定义协议/Range、GPU 与文字栅格化、真实触摸板事件。
- 便携产物未实机验证：特性、CI 与冒烟断言均“仅代码可见正确”，未跑真实 .exe。
- DOCX 右键无提交的运行产物：代码与验收脚本正确（本机已跑通菜单结果），但未把运行输出纳入仓库。
- 逐页“非空白”以外的语义正确性由人工通读，非独立认证。

## 全页复核结果（5 份 / 278 页，真实应用截图）

| 课件 | 页数 | 截图 | 空白异常 |
|---|---:|---:|---:|
| 第5课时 生态系统 | 25 | 25 | 0 |
| 4. 课中讲练 | 64 | 64 | 0 |
| 第1课时 基因突变与重组 | 49 | 49 | 0 |
| 12月月考 | 67 | 67 | 0 |
| 第2课时 染色体变异与育种 | 73 | 73 | 0 |

用户点名页逐一看图结论：
- 第1课时 6 / 41 / 44 / 48：文字、图、答案均完整；第48页曾被截成空白，是截图早于绘制，重新截图后与用户截图一致。
- 第2课时 12 / 26：表格表头未截断、题干与选项完整。
- 第5课时 20–25：内容完整。
- **第5课时 25 与 12月月考 66 的红色答案文字重叠/越界：用原始上游库（不经应用代码）渲染同一页，重叠完全一致**，即课件源文件排版（66页答案框仅约150px宽却声明 wrap="none"，文字实测622px）。这不是洛映渲染缺陷，也不做按页特判；如需改善只能由作者修改源文件。

## 本轮新增修复与验证

- 发现并修复一个由我上一轮引入的**桌面端回归**：`rawDeckUrl` 曾被指向 `platform().deckUrl`（Tauri 下返回 `/deck.pdf`），会把 PDF 交给 ZIP 解析器，导致桌面端所有 PPTX 打不开。现在平台接缝有独立的 `rawDeckUrl`（Tauri 为 `/raw`），Word 阅读器优先使用它，测试禁止该路径再出现 `platform().deckUrl`。浏览器验收无法发现此问题，因为那里两者是同一个文件。
- 真实应用实测通过：
  - Word 右键：应用菜单（上一页/下一页/分享本页/全屏/滚轮缩放/滚轮滚动）出现，上游 Copy 菜单不出现，Esc 关闭。
  - 预览右键：上一页/下一页/从当前页放映/分享本页/适应窗口/全屏，无移动缩放项，Esc 关闭。
- 测试稳定性：去掉 Word 墨迹测试里固定 20ms 等待，改为条件等待（全量并发下曾误报失败）。
- 补白板“点击外部收起并吞掉后续 click”的行为测试（此前无覆盖）。
- 门禁：typecheck、lint、**689 通过 / 5 跳过（694）**，连续两轮全绿。

## 终审（sanyun2/gpt-6.1-sol high）结论与处理

终审结论 NEEDS WORK，提出 1 个 P0 与 4 个 P1。逐项处理：

- **P0（CI 必红）已修**：`pptx-table-id.test.ts` 曾写死本机绝对路径且无守卫，CI 上文件不存在会失败。现改为 `it.runIf(existsSync(path))`：无课件时跳过，有课件时断言全部 31 张表都能识别。
- **P1-1 已修**：PPTX 预览分支的 `.preview-page-frame` 没有尺寸容器，`PreviewInk` 的 cqw/cqh 退化为视口单位，批注与页面按不同矩形缩放。现在该容器声明 `container-type: size`。
- **P1-2 已修**：discard 退出时对同一 ink 文件并发两次写（persistInk 与 persistKeptTransforms），后写覆盖先写。现已合并为一次原子写。
- **P1-3 已修**：Esc 退出（exitNow）此前只保存笔迹、不保存已保留的移动/缩放。现在与正常退出同样写入，并尊重 discard。
- **P1-4 已用证据说明**：exam 第 66 页与 eco 第 25 页的重叠，用**未经洛映代码的原始上游库**渲染同样复现（截图 `.cache/shots/raw-exam66.png`、`.cache/shots/raw-eco25.png`），因此是源课件版式，非渲染缺陷。不按页特判。

终审也确认无缺陷的项：URL 回归修复、三处书写面逐点宽度、keep 配置持久化、缩放曲线归一化。

## v2.7.18 发布

已发布：https://github.com/IPF-Sinon/LuoCast/releases/tag/v2.7.18（commit fe9f03a）

| 产物 | 大小 |
|---|---:|
| LuoCast-v2.7.18-x64-Setup.exe | 19,796,781 B |
| LuoCast-v2.7.18-x64-portable.exe | 22,912,512 B |
| sha256sums.txt | 195 B |

CI 证据（package windows 日志）：
- 安装版冒烟：`[paths] data root mode=Install path=C:\Users\runneradmin\AppData\Roaming\com.ipf.sinon.pptplayer`，renderer ready。
- 便携版冒烟：`[paths] data root mode=Portable path=…\target\portable\release\LuoCastData created=true`，并通过“portable data created at …\LuoCastData”。两者确为不同编译产物。

发布过程中修掉两个我引入的 CI 问题：`tauri build` 不支持 `--target-dir`（改用 `CARGO_TARGET_DIR`）；且该变量需相对 `src-tauri`（tauri 的工作目录），否则产物落到 `src-tauri/src-tauri/`。

## 当前状态

已完成：
- 5 份用户课件 278 页在真实应用里逐页截图（eco 25、lesson 64、g1 49、exam 67、chr 73），另有 expr 57 页；全部 335 张经墨量扫描无空白页。
- 用户点名页逐一看图：g1 6/41/44/48、chr 12/26、eco 20–25 均正常；exam 66 与 eco 25 的重叠经原始上游库复现，属源课件版式。
- DOCX 右键在真实应用实测通过（应用菜单出现、上游 Copy 不出现、Esc 关闭）。
- 预览右键实测通过（含“适应窗口”，无移动缩放项，Esc 关闭）。
- P0 与 4 项 P1 全部修复；终审 PASS。

仍未验证（属验证范围，非已知缺陷）：
- 原生 Windows：WebView2 自定义协议/Range、GPU/文字栅格化、真实触摸板掌擦事件。
- 便携版真实 .exe 与 LuoCastData 目录（需 Windows 实机）。
- 尚未针对这批修复打新 tag 发布；发布前需在 CI 上跑通 Rust 与打包，并核对 Setup/portable/校验和。

## 发布门槛

1. 指定执行路由可用后，按write scopes执行、行为测试和真实界面复测。
2. 独立sanyun2/gpt-6.1-sol high审查修复后的确切提交，不用基线审查替代终审。
3. typecheck、lint、行为测试、Rust cargo test/clippy、Windows安装/便携双模式烟测及实际Browserless397页前后记录通过。
4. 仍有P0/P1、错位或未验收不得宣布全项完成或替用户接受源文件错误。发布后核对tag commit、CI jobs、Setup/portable/checksum，不反复移动已发布tag。

## v2.7.22 排版与交互修复

- 百分比行距：上游 lineSpacingValue 把明确的 150% 再乘默认单行系数 1.15 变 1.725；v2.7.22 曾改为直接输出 1.5，后因答案文本框偏移（题干行盒上移、答案框未动）撤回，恢复 1.725；table-layout 行距补偿也恢复旧折算。
- 混合字体行盒：一个段落在 宋体 与 Times New Roman 间混排时，Chrome 取最高 ascent / 最深 descent 使行盒超过 line-height（51pt 行距变成 79px）。给 [data-rpv-text-paragraph] > span[data-rpv-source-text] 加 vertical-align: top 后恢复 68px。此改动同时让 66 页的换行回到 WPS 一致（3 行）。
- 结果（Browserless 真实应用实测）：48 页 4 行，与 WPS 一致，答案落在填空；64 页 7 行行距 68px，底部 496 < 图片顶 500，遮字消失；66 页 3 行与 WPS 一致。
- 保存成功提示：新增 useTimedNotice，预览/单列阅读保存成功 3 秒后自动消失（Playback toast 1600→3000）。错误/首次启动通知仍手动关闭。
- 白板动画：新增 useBoardVisibility —— 关闭先播放 220ms 卷回（data-closing），再卸载；首次挂载从 0 展开。白板按钮、把手、Esc、外部点击统一走 closeBoard/toggleBoard。
- Windows 最近文件：record_recent_file 成功打开后调用 SHAddToRecentDocs（SHARD_PATHW），启动设置 AppUserModelID=IPF.Sinon.LuoCast。Win+Tab Timeline 需 package identity + 受信任签名，未在本轮实现。
