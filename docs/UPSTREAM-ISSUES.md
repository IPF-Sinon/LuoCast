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

上游只实现了“不换行”的一半语义：`white-space: pre` 让行盒按内容伸展，但行仍是块级、占满容器宽度，于是 CSS `text-align: center` 挪不动它，整段贴左缘向右溢出。PowerPoint 的行为是：不换行的行按自然宽度排，再按段落对齐相对**框**摆放——居中就左右等量溢出，右对齐向左溢出。

补丁（均在 `applyText`）：
1. `wrap=none/nowrap` 时给文本容器加 `display:flex; flex-direction:column; align-items:flex-start`——最后一项必需：flex 子项默认 stretch 会拉满宽度，把 `max-content` 抵消掉（第一版漏了它，补丁实际无效）
2. 每行加 `width:max-content; flex:0 0 auto`，并按 `paragraph.alignment` 设 `alignSelf`（center→center，right→flex-end）

实测（第1课时 第48页，预览态）：补丁前答案行被压在框宽 333px 内；补丁后为 400px / 697px，即各自的内容宽度。

实测（12月份月考评讲 第 67 页，放映态）：补丁前橙色答案「聚乙二醇融合法、灭活病毒诱导法、电融合法」整段贴左缘向右溢出、压住题干右端并被页边裁掉；补丁后该行以框中心为基准左右等量溢出，与 PowerPoint 语义一致。

仍然存在（源课件本身）：答案框很窄（约 344px）而文字很长，居中溢出后仍会覆盖正文行——这是作者排版，补丁不改变 PPT 语义。

数值复核（第 67 页，预览态，舞台 1066px）：
- 「聚乙二醇融合法、灭活病毒诱导法、电融合法」lineW=622，leftOver=-344，rightOver=-100，alignSelf=center
- 「抗体检测」lineW=124，leftOver=-834，rightOver=-108，alignSelf=center
两行都以框中心对齐、向两侧溢出；补丁前左侧恒为 0，全部向右。
回归检查：12月份月考评讲 第 26 页（表格）补丁后与补丁前一致，表头未截断、单元格文字在格内——补丁只影响 `wrap=none` 的框。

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
