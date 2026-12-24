# 上游组件问题清单（@extend-ai/react-pptx 0.6.5 / react-docx 0.15.5）

洛映是这两个库的宿主。下列问题在**不经过洛映代码**的对照渲染中复现，因此属于上游库或源课件本身，不是洛映的渲染缺陷。记录在此，供提交上游 issue 与后续评估使用。

## 1 · react-pptx：textWrap="none" 的文本框不限制宽度，文字越出页面

**影响**：课件里“答案/批注”类文本框常由作者设成“不自动换行”。此类框在源文件中宽度很小，而 PPT 语义是文字可以溢出框外（PowerPoint 与 WPS 也这样显示），所以严格说与 PPT 一致；但在投影场景下表现为红字压住题干并越出右边界。

**实测（12月份月考评讲，第 66 页）**
- 答案文本框：x=5555673, cx=1717964 EMU（约 135 px 宽），`<a:bodyPr wrap="none">`，`spAutoFit=false`，`normAutofit=false`
- 一行文字实测渲染宽 622 px，起点 x=486，右缘 1107，而舞台宽度 1066
- 洛映渲染与原始 react-pptx 渲染**重叠位置完全一致**（截图 `raw-exam66.png`）

**同类（第5课时 生态，第 25 页）**：`raw-eco25.png` 同样复现。

**期望**：无。这里更可能是源课件问题；仅记录以免被误判为本项目缺陷。若上游想做增强，可在 `wrap="none"` 且框宽远小于内容时提供可选裁切或告警，但默认行为不应偏离 PPT。

### 已打的补丁（patches/@extend-ai__react-pptx@0.6.5.patch）

上游 renderer 原先对 spAutoFit 只让形状增高、宽度仍固定；近满页正文框因此提前换行，窄答案框也无法扩到答案文字宽度。PowerPoint/WPS 的目标行为是形状随文本双向扩展。另一个 wrap=none 的行对齐缺陷仍由本补丁一并处理。

补丁内容（react-pptx dist/index.js）：
1. spAutoFit：形状 width=max-content，minWidth 保留源框宽度；maxWidth 为父 slide/group 坐标系内从形状 x 到右边界的剩余百分比。textBody 与 textContent 设 max-content，并各自受 100% 上限约束。
2. wrap=none/nowrap：flex 列容器加 align-items:flex-start；行使用 max-content，自身按段落 center/right 对齐。

实测（第1课时 第48页，Browserless 真实应用）：源正文框宽约 1199px，右侧剩余约 46px；修复后扩展到约 1037px，第二行容纳“检测”，正文从 5 行变为 WPS 截图中的 4 行。答案框坐标与两条填空线对应，答案文字均在该页 PPTX XML 中。

回归实测：月考第26页表格补丁前后截图相同，表头和单元格布局保持不变。月考第66页的 spAutoFit 长答案会按定义扩展到可用页宽，可能与正文区域重叠；需要用 WPS 实机对照检查，不按课件名或页码特判。

百分比行距仍保留上游的 1.15 单行系数（150% -> 1.725）：课件中的答案文本框按这一行盒定位，去掉系数会让题干上移而答案停在下方，出现答案偏移。v2.7.22 曾直接输出 150% -> 1.5，现已撤回；table-layout 的行距补偿同步恢复。另一个相关修正见下：混合字体让 51pt 行盒变 79px，用 vertical-align:top 恢复 68px。

月考第66页仍存在源码答案较长、画面中与题干相交的风险；本次未对该页做 WPS 实机对照，不能将其判为上游或源课件缺陷。补丁按通用 spAutoFit 语义实现，不按文件名或页码特判。

回归实测：月考第26页表格补丁前后截图相同，表头和单元格布局保持不变。

高 DPI 缩略图属于洛映侧修复：在 thumbnails.ts 按 devicePixelRatio 请求栅格尺寸；2x Browserless 中 CSS 149px 缩略图自然宽度实测 304px。

## 2 · react-docx：自绘右键菜单会拦截宿主的上下文菜单

**实测（react-docx 0.15.5，`dist/index.js` `onViewerContextMenu`）**
- 该处理函数挂在 viewer 根元素上，属于**冒泡**阶段，且内部先判断 `event.defaultPrevented`，随后执行 `event.preventDefault()` 与 `event.stopPropagation()`
- 任何在祖先上用冒泡监听 `contextmenu` 的宿主都收不到事件，只能看到库自带的 Copy 菜单
- 宿主的实际后果：洛映的阅读列菜单从未出现，用户截图显示的是库菜单

**宿主的绕过**：在祖先上用**捕获**阶段监听，命中后 `preventDefault + stopPropagation`，库里因 `defaultPrevented` 提前返回。已验证可用（应用菜单出现、库菜单不出现、Esc 可关闭）。

**期望**：库提供 `onContextMenu` 回调或 `contextMenu={false}` 开关，使宿主不必依赖捕获阶段的时序巧合。

## 3 · react-pptx：文档注释与实现不符

- `deck.ts` 调用处注释称“每 part 只解析一次”，但 `tableFillReport(xml, id)` 内部仍对同一 XML 重新 `parseXml`；一张有 4 个表的 slide 会被解析 4 次（洛映已在自己的调用侧改为传入已解析文档）
- 与本项目相关的另一条：`useWorker: 'required'` 在无 Worker 环境直接抛错而非回退

## 4 · 待补：解析可中断 / 布局会话复用

洛映实测：7 份课件（963 KB–8.4 MB，25–73 页）冷解析 0.9–18.4 秒（Node 侧 `parsePresentation`，无 UI）。这段是单次不可中断的 WASM 调用，进度只能是不确定条。若上游能提供增量/可中断解析或可复用的布局会话，宿主就能做到“选中即开、当前页优先”。

## 复现方式

- 素材：用户提供的课件（不随仓库分发）
- 渲染对照：`browser/harness.tsx` 直接调用上游 `parsePresentation` 与 `ReactPptxViewer`，不经过洛映的 loader、修表与覆盖层
- 截图：`.cache/keep/raw-exam66.png`、`.cache/keep/raw-eco25.png`
