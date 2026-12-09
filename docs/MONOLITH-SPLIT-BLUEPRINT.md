# Daocut Top 9 巨石业务文件模块拆解蓝图

> **制定日期**：2026-12-08（基于 `feat/whole-live-pipeline-0.2.91` 真实代码与 [`scripts/arch-baseline.json`](../scripts/arch-baseline.json) 基线）
> **定位**：本文件是 [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) 第 7 节的详细执行蓝图（非进度看板，阶段进度仍统一写入 [`docs/HANDOFF-CURRENT.md`](HANDOFF-CURRENT.md)）。
> **执行策略（童子军法则）**：**不做高风险一次性大重写**。以后每当某个业务需求或 bug 触及以下任意巨石文件时，先按本文对应切片做一次**纯结构抽取提交**（行为零变化、测试全绿、基线收紧），再在新结构上叠加业务改动。

---

## 0. 通用拆解红线与优先级总览

### 6 条不可违背的拆解纪律

1. **重构与功能严格分提交**：纯结构拆解独立成提交，零行为改动；业务需求/修 bug 放到下一笔提交。
2. **门面保兼容（Facade First）**：原巨石文件路径与所有对外 `export` 签名保持不变（通过 `export { ... } from './...'` 转出），避免首轮拆分牵连全仓调用方。
3. **单文件尺寸与分层硬门禁**：每个新建源码文件必须 `<= 400` 行；新建 `packages/daocut/studio/ui/` 文件**严禁**导入 `packages/daocut/studio/server/`（否则触发 `check-arch --strict` 的 `LAYER` 阻断——`layerAllow` 白名单只豁免历史旧文件）。
4. **缓存键与持久化零漂移**：拆解过程严禁改动 `localStorage` 键（如 `daocut.exportCenter.v1`）、NLE 切段缓存键（`nle-cut-v1`）、批量收据 `.daocut-structure-export.json`、`stage.js` 的 `postMessage` 协议与 `__EDITOR__` 占位符，以及 `speech-granularity.mjs` 影响下游共享缓存判定的规则输出。
5. **只减不涨，拆完立刻收紧基线**：每次将巨石文件缩行数后，必须执行 `node scripts/check-arch.mjs --update-baseline` 并验证 `npx pnpm@9.15.9 check:arch` 全绿，让新上限永久锁死。
6. **标准验收门禁**：每次拆解必跑：对应定向单测/浏览器测试 + `npx pnpm@9.15.9 test:fast` + `npx pnpm@9.15.9 typecheck`（UI 改动加 `npx pnpm@9.15.9 build`）+ `npx pnpm@9.15.9 check:arch` + 只读 Codex 独立审查。

### 拆解优先级与风险分级（按推荐开工顺序）

| 梯队 | 文件 | 当前行数 | 风险 | 推荐理由 |
|---|---|---|---|---|
| **T1 优先** | [`ProjectsView.tsx`](../packages/daocut/studio/ui/src/components/ProjectsView.tsx) | 1584 | 低 | 401 行以下全是干净的 props 驱动子组件，几乎零闭包耦合，最适合作为首例 UI 样板拆分 |
| **T1 优先** | [`speech-granularity.mjs`](../packages/daocut/studio/server/speech-granularity.mjs) | 2289 | 低 | 100% 纯函数模块（仅依赖 `spoken-price.mjs`），且拥有 10+ 套件强回归测试保护 |
| **T1 优先** | [`ExportCenter.tsx`](../packages/daocut/studio/ui/src/components/export/ExportCenter.tsx) | 1648 | 低-中 | 仅 1 个调用方，有 6 个浏览器 E2E + 4 个纯逻辑单测兜底；纯模型和 10 个导出表单天然正交 |
| **T2 中期** | [`exports.mjs`](../packages/daocut/studio/server/exports.mjs) | 2282 | 中 | 切段缓存、多格式导出器与渲染进程池边界清晰，测试网完备，但含 FFmpeg/文件原子重命名不变量 |
| **T2 中期** | [`stage.js`](../packages/daocut/studio/server/stage.js) | 1644 | 中 | 源码内部已自带 11 个 `/* ── ... ── */` 段落；**前置前提是先建无构建依赖的纯脚本拼接加载器** |
| **T2 中期** | [`FilmInspector.tsx`](../packages/daocut/studio/ui/src/components/FilmInspector.tsx) | 2310 | 中 | 子面板已基本独立，但缺少直接组件/浏览器测试，需优先补齐纯 helper 单测后再拆 `LayerPanel` |
| **T3 审慎** | [`Timeline.tsx`](../packages/daocut/studio/ui/src/components/Timeline.tsx) | 4995 | 中-高 | 底部按钮/播放头/几何工具可低风险先抽；但缩放滚动合成器与 `clipElements`/`headElements` 姿态缓存耦合极紧 |
| **T3 审慎** | [`ProjectView.tsx`](../packages/daocut/studio/ui/src/components/ProjectView.tsx) | 3917 | 高 | 顶层编排器且含跨层豁免 `server/ops.mjs`（L23），须先抽只读派生/IO/传输 hooks，保留 `applyOps` 留在原文件或回调注入 |
| **T3 审慎** | [`FilmStageSelect.tsx`](../packages/daocut/studio/ui/src/components/FilmStageSelect.tsx) | 3296 | 高 | **当前 0 自动化浏览器测试覆盖**，单指针捕获复用 8 种手势状态机；只能先拆纯覆盖层与独立模式（裁剪/测距/改字），拆指针状态机前须先补浏览器烟测 |

---

## 1. `Timeline.tsx`（4995 行）

- **路径**：[`packages/daocut/studio/ui/src/components/Timeline.tsx`](../packages/daocut/studio/ui/src/components/Timeline.tsx)
- **真实职责**：主成片与源片模式（`sourceMode`）共用的多轨交互时间轴——包含工具栏、虚拟化轨头与片段行（胶片缩略图、波形、逐词刻度、淡入淡出、转场、缝隙、字幕轨与标记轨）、合成器缩放/滚动/播放头动画、刷选与框选、区间标记、素材拖放落点预览、刀片切分、右键菜单、`SelectionToolbar` 及 `TimelineCommands` 命令句柄。
- **对外契约与调用方**：
  - 导出：`MarkerGuide`（L202）、`MarkerLaneView`（L205–215）、`timelineFitHeight`（L295–298）、`TimelineHistory`（L538–546）、`TimelineProps`（L548–740）、`TimelineCommands`（L743–777）、`Timeline`（`React.memo`，L946–4474）、`TimelineMode`（L4667）。
  - 调用方（5 处）：`ProjectView.tsx`、`SourceTimeline.tsx`、`SourceProductMarkers.tsx`、`TimelineMarkers.tsx`、`use-editor-tools.tsx`。
- **内部解剖（1-based 行号）**：
  - `L14–173`（160L）：导入（已拆出 `useBlockDrag.ts`、`timeline-head-extras.tsx`、`BlockThumbs.tsx`、`BlockWaveform.tsx` 及 12+ `lib/timeline-*.ts`）。
  - `L174–278`（105L）：尺寸/颜色常量与标记轨类型。
  - `L279–535`（257L）：纯布局/几何计算（`laneTone`、`rowH`、`timelineFitHeight`、`trackSlotTop`、`landingForClip`、`cutsOf`、`cueTicks`）及 `LandingMark`（L381–455）。
  - `L538–777`（240L）：对外类型接口（`TimelineHistory` / `TimelineProps` / `TimelineCommands`）。
  - `L780–940`（161L）：小展示件（`SelectFrame`、`ChatNumbers`、`TrimHandle`、`TimelineRangeBar`）。
  - `L946–4474`（3529L）：`Timeline` 主体，核心分段：
    - `L1013–1229`（217L）：时钟/视口/偏好/选区/行虚拟化与标尺步长；
    - `L1230–1525`（296L）：合成器缩放、滚动锁定与 `ScrollTimeline` 绑定；
    - `L1527–2011`（485L）：坐标命中、`useBlockDrag` 接线、擦洗/区间/框选/标尺引用/播放头抓手；
    - `L2013–2425`（413L）：刀片预览线、删除/波纹/吸附删除、快捷键与素材/文件拖放；
    - `L2426–2889`（464L）：右键菜单入口、轨头拖拽重排、`heads` 渲染（含 `headElements` 姿态缓存）、淡入淡出与转场边缘拖拽；
    - `L2890–3364`（475L）：`rows` 片段块渲染（含 `clipElements` 姿态缓存）与刻度线；
    - `L3365–3900`（536L）：拖放落点、`commandsRef`、`menuItems` 构建器（L3531–3766）、`SelectionToolbar` 计算（L3768–3900）；
    - `L3901–4474`（574L）：主 JSX（工具栏 L3917–4076、轨头/标尺/滚动体/覆盖层）。
  - `L4476–4995`（520L）：底部独立子组件与工具（`GestureLabel`、`PlayheadKnob`、`TrackHeadButton`、`OpsButton`、`ToolButton`、`SubtitlePicker`、`ModePicker`、`PreviewBar`、`PlayheadTrack`、`edgeAutoScroll`、`RulerRefer`）。
- **关键约束与暗坑**：
  - 跨层导入：无。
  - `clipElements` 与 `headElements` 通过手写 `pose` 字符串键跳过未变片段重渲染；拆出渲染组件时必须保持等价的 memo/pose 稳定性，不可破坏拖拽帧率。
  - `scrollRef`/`rulerRef`/`headShiftRef`/`laidPxRef`/`inHandRef` 与 `ScrollTimeline` 紧密联动；`sourceMode` 分支贯穿偏好、选区、拖放与菜单，拆分后需保证 `SourceTimeline.tsx` 复用不受影响。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/timeline/`，按风险从低到高，均 `<= 400L`）：
  1. `timeline/timeline-controls.tsx`（~290L）：移出底部按钮/标签组件（`ToolButton`、`OpsButton`、`SubtitlePicker`、`ModePicker`、`TrackHeadButton`、`GestureLabel`、`signedSeconds`、`TimelineMode`）；`Timeline.tsx` 转出 `TimelineMode`。
  2. `timeline/timeline-playhead.tsx`（~260L）：移出 `PlayheadKnob`、`holdAt`、`PlayheadTrack`、`PreviewBar`、`RulerRefer`、`chatClock`、`edgeAutoScroll`、`TimelineRangeBar`。
  3. `timeline/timeline-geometry.tsx`（~260L）：移出常量、纯几何函数（L279–535）及 `LandingMark`/`SelectFrame`/`ChatNumbers`/`TrimHandle`；`Timeline.tsx` 转出 `timelineFitHeight`。
  4. `timeline/timeline-types.ts`（~250L）：移出 `MarkerGuide`/`MarkerLaneView`/`TimelineHistory`/`TimelineProps`/`TimelineCommands`/`DropLanding`/`AssetHint` 并在 `Timeline.tsx` 转出。
  5. `timeline/TimelineToolbar.tsx`（~190L）：抽出 L3917–4076 工具栏 JSX。
  6. `timeline/use-timeline-zoom.ts`（~310L）：封装 L1230–1525 合成器缩放/滚动/双指捏合逻辑。
  7. `timeline/use-timeline-menu.tsx`（~260L）与 `timeline/use-timeline-selection-bar.tsx`（~160L）：分别抽出右键菜单构建（L3531–3766）与浮动工具条计算（L3768–3900）。
  8. `timeline/use-timeline-drops.ts`（~180L）与 `timeline/use-timeline-fades.ts`（~110L）：抽出外部素材拖放落点（L2247–2386, L3376–3443）及淡化/转场拖拽（L2808–2888）。
  9. `timeline/TimelineHeadColumn.tsx`（~220L）与 `timeline/TimelineBlockRow.tsx`（~380L）：最高风险最后拆，完整保留 `headElements`/`clipElements` 姿态缓存语义。
- **验收测试**：`ui/src/lib/timeline-*.test.ts`、`studio/selection-toolbar.test.mjs`，加浏览器回归 `product-analysis-drag-browser.test.mjs`、`source-shared-timeline-browser.test.mjs`、`source-takes-project-browser.test.mjs`、`source-take-preview-browser.test.mjs`、`source-film-export-browser.test.mjs`、`source-move-browser.test.mjs`、`shared-history-roundtrip-browser.test.mjs`、`legacy-candidate-browser.test.mjs`。

---

## 2. `ProjectView.tsx`（3917 行）

- **路径**：[`packages/daocut/studio/ui/src/components/ProjectView.tsx`](../packages/daocut/studio/ui/src/components/ProjectView.tsx)
- **真实职责**：Studio 单个工程的顶层工作区外壳与状态编排中枢——负责工程与媒体加载/SSE 订阅/探测/代理轮询、播放传输控制（`Player` + JKL 变速 + 循环 + 预览渲染）、全部片段/画布图层/字幕/转场编辑管线、拆品分析与源片片段流程、桌面宿主（`studioHost`）选区与命令桥接、全局快捷键分发，以及多面板停靠布局和弹窗装配。
- **对外契约与调用方**：
  - 导出：`ProjectView`（`React.memo`，L223–3863，唯一导出）。
  - 调用方（1 处）：`StructureWorkspace.tsx`（L10）。
- **内部解剖（1-based 行号）**：
  - `L1–139`（139L）：导入（**L1 含 `studio/ui/src/lib/storage-migration.ts` 副作用导入**；**L23 含跨层导入 `studio/server/ops.mjs` 的 `applyOps`**）。
  - `L140–221`（82L）：工具函数与常量（`readDemoSession`、`useKeptFlag`、`fitBox`、`clampTitle`、`editStepLabel`、`clipStep`、`clipIdAt`）。
  - `L231–414`（184L）：工程加载、SSE 事件、`useFilm`、批量媒体探测（`batchMap`）、代理轮询与 `warmProjectMedia`。
  - `L415–619`（205L）：`Player` 实例、播放时钟/RAF 循环、JKL 变速、`seek`/`playRange`/`scrubPreview`/`hoverPreview`。
  - `L620–908`（289L）：时间轴派生模型、选区、面板停靠尺寸（`usePaneSize` / `timelineDockState`）、源片与 `productData` 初始化、`useFilmSubtitles`。
  - `L909–1383`（475L）：全套片段编辑管线（属性复制粘贴、淡化/转场、删/切/分离音频、剪贴板、拖放与保存库、字幕、重连媒体、`useEditorTools`）。
  - `L1403–1810`（408L）：商品分析、Demo 模式、源片片段预览/准备、`aiRuns` 轮询、`dragProductCandidate` 与内联 `mediaPool()` 渲染器。
  - `L1811–1994`（184L）：`studioHost` 选区上报、`hostCommands` 分发器与聊天引用（`refOf*`）。
  - `L1995–2396`（402L）：画布图层覆盖/样式/文本/变换、图层面板回调、图片替换、右键菜单扩展与恢复菜单。
  - `L2397–2520`（124L）：撤回重做与缩略图/封面/波形 URL 派生、`mediaTrouble`/`sharedExportIssues`/`relinkCandidates`。
  - `L2521–2786`（266L）：媒体面板 I/O 与全局文件拖拽导入（XHR 上传、`onMove` 含 `beginSourceTakeMove` 屏障、删除、提取音频、设封面）。
  - `L2787–3093`（307L）：画布尺寸调整（**L2836 唯一使用 `applyOps`**）、全屏/音量/倍速、全局键盘快捷键分发器（L2874–3093）。
  - `L3094–3863`（770L）：标题改名/弹窗状态/历史刷新与主 JSX（顶栏 L3219–3302、左栏 L3307–3343、中央预览 L3345–3555、右检查器 L3557–3635、底停靠时间轴 L3638–3817、弹窗区 L3822–3860）。
  - `L3865–3917`（53L）：底部辅助件（`GeometryStore`、`createGeometryStore`、`LiveGeometryInspector`、`PanelSeam`）。
- **关键约束与暗坑**：
  - **跨层红线（极易踩坑）**：`ProjectView.tsx -> packages/daocut/studio/server/ops.mjs` 位于 `arch-baseline.json` 的 `layerAllow` 历史豁免名单中。**绝不能**把对 `studio/server/ops.mjs`（`applyOps`）的导入搬进任何新建的 `project-view/` 子文件，否则 `check:arch --strict` 立刻报 `LAYER` 违规。做法：保留 `applyOps` 在 `ProjectView.tsx` 中作为回调传入，或待后续将 `ops.mjs` 纯函数迁往 `packages/shared/src/`。
  - **初始化顺序**：L1 对 `studio/ui/src/lib/storage-migration.ts` 的副作用导入必须留在最顶部，确保早于 `useKeptFlag` 读取 `localStorage`。
  - **循环引用桥接 ref**：`dropAssetRef`、`duplicateRef`、`openClipExportRef`、`pickReplacementRef`、`editStageOverrideRef`、`keyNowRef` 连接了多个子系统，拆 hooks 时以参数对象显式传递 ref，避免隐式循环依赖。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/project-view/`，均 `<= 400L`）：
  1. `project-view/project-view-helpers.tsx`（~150L）：纯工具与底部小组件（L140–221 + L3865–3917）。
  2. `project-view/use-project-thumbs.ts`（~140L）：只读派生缩略图/封面/波形与缺源/共享问题计算（L2415–2520）。
  3. `project-view/use-project-transport.ts`（~230L）：播放传输、JKL、循环、音量/倍速与全屏（L415–619, L2846–2873）。
  4. `project-view/use-project-media-io.ts`（~290L）：媒体文件 CRUD、XHR 导入、全局拖放与移动屏障（L2521–2786）。
  5. `project-view/use-project-media-data.ts`（~200L）：工程加载、SSE、探测与代理轮询（L251–414）。
  6. `project-view/use-project-products.ts`（~360L）：拆品、源片片段、`aiRuns` 与候选拖拽编排（L802–850, L1415–1726）。
  7. `project-view/use-project-stage-edits.tsx`（~340L，因 L2307/L2324–2325 菜单项含图标 JSX 须用 `.tsx`）：画布图层编辑与右键菜单扩展（L1995–2326、L2358–2373、L2388–2395，不含 `duplicateBlocks`）。
  8. `project-view/use-project-clip-edits.ts`（~260L）：核心片段编辑（`editBlocks`/`editOps`、属性复制粘贴、淡化/转场、删除/切分/分离音频与 `duplicateBlocks`，L916–1131 + L2374–2383，由本文件唯一持有 `duplicateBlocks`）。
  9. `project-view/use-project-clip-io.tsx`（~240L，因 L1325–1328 `saveEntry` 含 `<BookmarkPlus />` 须用 `.tsx`）：剪贴板复制粘贴、素材拖放/落轨与保存库动作（L1132–1330）。
  10. `project-view/use-project-host-bridge.ts`（~210L）与 `project-view/use-project-keys.ts`（~230L）：宿主桥接与全局快捷键。
  11. 展示布局拆出 `ProjectTopBar.tsx`（~160L）、`ProjectViewerPane.tsx`（~250L）、`ProjectInspectorPane.tsx`（~130L）、`ProjectTimelineDock.tsx`（~210L），使 `ProjectView.tsx` 回落至 `<= 350L` 编排外壳。
- **验收测试**：`ui/src/editor/*.test.ts`、`ui/src/lib/{timeline-dock,canvas-fit,clip-attrs,media-place,product-manual,workspace-resources}.test.ts`，以及浏览器回归 `structure-workspace-browser.test.mjs`、`structure-preview-focus-browser.test.mjs`、`structure-analysis-refresh-browser.test.mjs`、`desktop-live-workflow-browser.test.mjs`、`source-playback-browser.test.mjs`、`export-source-ui-browser.test.mjs`。

---

## 3. `FilmStageSelect.tsx`（3296 行）

- **路径**：[`packages/daocut/studio/ui/src/components/FilmStageSelect.tsx`](../packages/daocut/studio/ui/src/components/FilmStageSelect.tsx)
- **真实职责**（修正旧 `ARCHITECTURE.md` 误记）：渲染并管理覆盖在 `Preview` iframe 之上的交互层——负责画布内页面 DOM 图层与整段片段的命中检测、悬停描边、点选/Alt 循环/Shift 多选/框选、单图层与多图层/多片段拖拽缩放旋转与吸附参考线、方向键防抖微调、原地裁剪（`CropOverlay`）、Alt 间距测量（`Measures`）、与 `stage.js` 联动的原地文字编辑、蒙版宿主、Cmd 拖拽聊天选区、图片拖放替换、右键菜单、`SelectionToolbar`，以及供 `FilmInspector` 调用的 `FilmStageControl` 命令句柄。
- **对外契约与调用方**：
  - 导出：`LayerGeometry`（转出，L89）、`StageLayer`（L125–160）、`StageClipEdit`（L178–182）、`FilmStageControl`（L185–224）、`StagePick`（L227）、`FilmStageSelect`（带自定义比较器的 `React.memo`，L3079–3113）。
  - 调用方（1 处）：`ProjectView.tsx`（L119）。
- **内部解剖（1-based 行号）**：
  - `L91–348`（258L）：常量、对外/内部类型、纯几何与片段描述函数，以及最新优先 RPC 串行队列 `class Latest<A>`（L327–348）。
  - `L350–430`（81L）：`FilmStageSelectProps`。
  - `L432–3073`（2642L）：`FilmStageSelectImpl` 主体：
    - `L437–667`（231L）：核心选区状态、RPC `ask` 与坐标换算、单选/多选提交；
    - `L668–1025`（358L）：多图层/多片段拖拽、选区重测与播放头离场失效（`staleBucket`）、单图层变换与防抖微调；
    - `L1026–1279`（254L）：原地文字编辑桥接、window/iframe 快捷键与外部点击收起、`preview.onStage` 订阅；
    - `L1280–1526`（247L）：`linkedMarks` 与单片段自动选中、`controlRef`（L1353–1407）、悬停/框选/图层指点与图片拖放；
    - `L1527–1946`（420L）：整片段/编组变换与微调（L1527–1711）、裁剪状态机（L1712–1834）、Alt 测距（L1835–1946）；
    - `L1947–2398`（452L）：右键菜单与双击、80ms 播放态悬停轮询、**统一 `endPointer` 8 分支状态机（L2178–2398）**；
    - `L2399–3072`（674L）：`SelectionToolbar`（L2399–2539）、**统一 `pressDown` 分发器（L2540–2811）**、JSX 与内联 `onPointerMove`（L2812–3072）。
  - `L3079–3296`（218L）：自定义 `React.memo` 比较器、`sameLocs`/`boxOfDrag` 与 4 个纯覆盖层子组件（`Box`、`Guide`、`CropOverlay`、`Measures`）。
- **关键约束与暗坑**：
  - **测试缺口高风险**：当前 `*browser*.test.mjs` 对 `data-film-select` / `data-crop-bar` 覆盖率为 **0**。因此在动指针状态机（切片 7：`use-stage-clip-gestures` / `use-stage-layer-gestures` / `use-stage-sync`）前，**必须先补一组最小画布点选/裁剪/文字编辑浏览器烟测**。
  - **8 模式单指针捕获**：`host.current` 复用 `cropDrag`/`regionDraft`/`clipsDrag`/`layersPull`/`multiDrag`/`layerDrag`/`gestureRef`/`draftRef`，`pickedRef`/`multiRef`/`pressSeq` 需在异步 `stage.js` 返回和捕获态按键间同步可读。
  - **自定义 `React.memo` 不可丢失**：L3079–3113 按 `staleBucket(a.timeMs) === staleBucket(b.timeMs)`（四舍五入的 500ms 分桶，跨桶哪怕 1ms 也会触发更新，不可改成绝对差 `<500ms`）判断时间更新，并按值比对 `linkedLocs` 和 `chat`，门面封装必须原样保留该比较器。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/stage-select/`，均 `<= 400L`）：
  1. `stage-select/stage-overlays.tsx`（~200L）：移出 `Box`、`Guide`、`CropOverlay`、`Measures`、`boxOfDrag` 及颜色常量（零闭包耦合，可优先动）。
  2. `stage-select/stage-select-helpers.ts`（~250L）：移出 `Latest<A>`、全部接口类型与纯几何/描述工具（L91–348, L3115–3120），在 `FilmStageSelect.tsx` 原样转出对外类型；补充纯单测。
  3. `stage-select/use-stage-crop.ts`（~150L）：独立裁剪模式状态机（L1712–1834）。
  4. `stage-select/use-stage-measure.ts`（~110L）与 `stage-select/use-stage-region.ts`（~110L）：分别抽出 Alt 测距与 Cmd 聊天框选。
  5. `stage-select/use-stage-text-edit.ts`（~110L）与 `stage-select/use-stage-picture-drop.ts`（~90L）：抽出原地改字与图片拖放替换。
  6. `stage-select/use-stage-selection-bar.tsx`（~160L）：抽出浮动工具条与均分计算（L2410–2539）。
  7. *(补齐浏览器烟测后再做)* `use-stage-clip-gestures.ts`（~260L）、`use-stage-layer-gestures.ts`（~280L）、`use-stage-sync.ts`（~250L）。
- **验收测试**：`ui/src/lib/{stage,stage-crop,stage-mask,stage-measure,group-drag,double-press,clip-look,clip-mask,film-shape}.test.ts`、`ui/src/components/typing-target.test.ts`、`studio/selection-toolbar.test.mjs`，以及阶段拆指针状态机前新增的画布交互浏览器烟测。

---

## 4. `FilmInspector.tsx`（2310 行）

- **路径**：[`packages/daocut/studio/ui/src/components/FilmInspector.tsx`](../packages/daocut/studio/ui/src/components/FilmInspector.tsx)
- **真实职责**（修正旧 `ARCHITECTURE.md` 误记）：编辑器右侧可停靠属性检查器，按选中优先级（`layer` → 单 `clip` → `multi-clip` → `transition` → `layer group` → 整片 `film`）路由到 6 个属性子面板，呈现画布宽高/帧率、文本、图片替换、位置/对齐/缩放/旋转、淡入淡出、时间轴起止与源片滑移裁切条、音量与页面覆盖记录，并把通用外观属性委托给 `inspector-look.tsx`。（不含导出参数设置，也不含独立字幕编辑器。）
- **对外契约与调用方**：
  - 导出：`StageTextEdit`（L71–75）、`StageEditFailure`（L78–80）、`InlineTextFailure`（L83）、`PageChanges`（L86）、`FilmSummary`（L89–99）、`LayerEdit`（L102）、`FilmInspector`（`React.memo`，L143–367）、`LayerPropsActions`（L1199–1204）、`TransitionPick`（L2197–2202）。
  - 调用方（2 处）：`ProjectView.tsx`、`use-page-changes.ts`。
- **内部解剖（1-based 行号）**：
  - `L70–141`（72L）：对外类型、数值舍入工具与 `useCommitBeforeLeaving`（捕获态 `pointerdown` 失焦提交）。
  - `L143–367`（225L）：`FilmInspector` 外壳、锁定横幅（`[data-inspector-locked]`）与 6 路选中分发。
  - `L378–507`（130L）：空选状态面板（`RedesignHint`、`FilmPanel`）。
  - `L511–738`（228L）：共享检查器头与基础 UI（`kindIcon`、`Header`、`AlignBar`、`LockToggle`、`Breadcrumb`、`RefusalBanner`）。
  - `L743–1193`（451L）：图层 CSS 适配器与 `LayerPanel`（L775–1193，单组件即 419 行，含位置区块 L1034–1128）。
  - `L1199–1401`（203L）：`PropButton`、`TextSection`（含 `written`/`typing`/`cancelled` 实时预览与 Esc 回滚）、`GroupPanel`。
  - `L1406–1664`（259L）：片段纯工具/CSS 适配器、`ClipPanel`、`ReplaceButton`。
  - `L1674–2005`（332L）：`TimingSection` + `SourceBar`（指针捕获滑移裁切条）、`VolumeField`、`PageChangesSection`（1s 轮询失效覆盖）。
  - `L2008–2310`（303L）：`MultiClipPanel`、`FadeSection`、`TransitionPanel`、`ClipPositionSection`。
- **关键约束与暗坑**：
  - **全局 DOM 选择器契约**：`[data-film-inspector]` 由 `FilmStageSelect.tsx`、`ProjectView.tsx`、`inspector-fields.tsx` 查询，且不仅挂在 `FilmInspector` 根容器上，也挂在 `FontFamilyPicker.tsx`、`MenuSelect.tsx`、`inspector-look.tsx` 的 Portal 浮层内容上；拆分时根容器与各 Portal 浮层的 `data-film-inspector` 标记都必须保留，防止画布点击外部收起逻辑误伤浮层交互。
  - `LayerPanel` 自身超 400 行（419L），拆分时须把 `LayerPositionSection`（及 `geoAnchor`/`offsetFor`/`sizeFor`/`alignTo`）和 `TextSection` 同步抽出，保持所有新文件 `<= 300L`；`TextSection` 内部 3 个 ref 强联动，应作为一个整体迁出。
  - 跨层导入：无；已有兄弟文件 `inspector-fields.tsx`、`inspector-look.tsx`。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/inspector/`，均 `<= 400L`）：
  1. `inspector/inspector-helpers.ts`（~150L）：纯类型与数学/CSS 适配器（可直接补单测）。
  2. `inspector/inspector-chrome.tsx`（~260L）：共享展示头与控件（`Header`、`AlignBar`、`LockToggle`、`Breadcrumb`、`RefusalBanner`、`VolumeField`、`FadeSection`、`ReplaceButton`、`PropButton`）。
  3. `inspector/FilmAndTransitionPanels.tsx`（~210L）：`RedesignHint`、`FilmPanel`、`TransitionPanel`、`GroupPanel`。
  4. `inspector/ClipTimingSection.tsx`（~260L）：`TimingSection` + `SourceBar`。
  5. `inspector/ClipPositionAndChanges.tsx`（~160L）：`ClipPositionSection` + `PageChangesSection`。
  6. `inspector/ClipPanels.tsx`（~320L）：`ClipPanel` + `MultiClipPanel`。
  7. `inspector/LayerTextSection.tsx`（~115L）+ `inspector/LayerPositionSection.tsx`（~170L）+ `inspector/LayerPanel.tsx`（~280L）。
  8. 瘦身后的 `FilmInspector.tsx`（~240L）：外壳路由 + 原样转出全部 8 个对外类型。
- **验收测试**：`ui/src/lib/{film-clip-edits,clip-look,clip-mask,clip-attrs,look,loudness,canvas-fit,film-frame,component-props,group-drag,field-input}.test.ts` + 新增 `inspector/inspector-helpers.test.ts` + `typecheck` & `build`。

---

## 5. `speech-granularity.mjs`（2289 行）

- **路径**：[`packages/daocut/studio/server/speech-granularity.mjs`](../packages/daocut/studio/server/speech-granularity.mjs)
- **真实职责**：直播带货口播的**100% 纯函数规则引擎**（全文件唯一外部依赖是 `./spoken-price.mjs`）——覆盖时长/标点阈值常量、视觉拒检与白板/CTA 事件判定、声学能量与 20 分钟分桶主/助播说话人分析、口水词/情绪钩子/动作展示/残句判断、句级与逐词边界修剪（`trimFillerBoundaryCues` / `computeWordLevelTrim` / `refineCandidateWithWords`）、物理切点复验（`isVerifiedPhysicalCut`）、核心卖点分层（`classifyCoreTiers`）、相邻零缝合并（`mergeAdjacentCleanClips`）、跨段主播放行与呼吸块语义自愈（`healSemanticBreathingBlocks`）。
- **对外契约与调用方**：
  - 导出：20 个常量（含 L8–38 顶部 16 项，以及分散在文件深处的 `ASR_SPEAKER_SEGMENT_MS` L127、`ZERO_GAP_MERGE_MAX_MS` L1630、`SELF_CORRECTION_RE` L1780、`UNSAFE_MOVE_PREFIX_RE` L1805）+ 48 个纯函数，共计 **68 个具名导出**（无默认导出、无全局可变状态）。
  - 调用方（13 个服务端源码 + 9 个回归测试直接导入）：`ai-structure-curated.mjs`、`ai-structure-order.mjs`、`ai-structure-priced.mjs`、`audio-cut-refiner.mjs`、`audio-speaker-anchor.mjs`、`lightweight-visual-tags.mjs`、`live-analysis.mjs`、`plan-visual-gate.mjs`、`scoped-live-cache.mjs`、`structure-composition.mjs`、`structure-plans.mjs`、`text-structure.mjs`、`whiteboard-ocr.mjs` 等。
- **内部解剖（1-based 行号）**：
  - `L1–45`（45L）：时长/呼吸垫常量与全部正则/集合常量。
  - `L46–126`（81L）：视觉拒检与白板/CTA 豁免、半截倒计时、声学能量统计（`analyzeAcousticIntensity`）。
  - `L127–392`（266L）：20 分钟分桶说话人分析与主/助播归类（`analyzeSpeakers`、`isOffscreenAssistantCue`、`classifyCandidateSpeaker`、`isAssistantOnlyCurrentPriceEvidence`）。
  - `L393–795`（403L）：文本语义特征判定与句级口水词边界修剪（`isFillerText`、`detectEmotionHook`、`detectVisualActionCue`、残句/互动水词/控场/常规参数判定与 `trimFillerBoundaryCues`）。
  - `L796–1321`（526L）：词级对齐与切点精修（`normalizeWordsInRange`、`stripLeadingTrailingWordTokens`、`computeWordLevelTrim`、`splitClauseWithPause`、`alignClausesToWords`、`refineCandidateWithWords` L1040–1321）。
  - `L1322–1570`（249L）：显式价格/下单信号与物理切点硬校验（`hasExplicitPriceSignal`、`hasNumericPriceDigit`、`hasExplicitPurchaseSignal`、`isVerifiedPhysicalCut` L1370–1570）。
  - `L1571–1779`（209L）：比价判定、卖点分级与相邻片段合并（`isPriceComparisonText`、`classifyCoreTiers`、`mergeAdjacentCleanClips`）。
  - `L1780–2289`（510L）：口误/非卖点过滤、主播确认与视觉/跨段抢救判定（`isHostHighEnergyClaim`、`isVisuallyVerifiedHostSpeech`、`isCrossSegmentRescuedHost`、`isRescuableEmotionOpeningHook`、`isHostConfirmedSpeech`）及语义呼吸块自愈（`canSafelyMoveOrDropClip`、`healSemanticBreathingBlocks` L2033–2289）。
- **关键约束与暗坑**：
  - **下游缓存敏感**：`isVerifiedPhysicalCut`、`classifyCandidateSpeaker`、`trimFillerBoundaryCues` 等直接参与 `structure-plans.mjs` 共享底稿校验与 `0.2.106/107` 主助播归属锁；拆分时**严禁改动任何正则、阈值或边界分支**。
  - **全量 barrel 重导出**：13 个业务模块与 9 个历史测试均从 `./speech-granularity.mjs` 直接按名导入；拆分后 `speech-granularity.mjs` 应保留为 `<= 120L` 的纯 barrel 门面，并以“逐一原样转出全部 68 个具名导出（含 `ASR_SPEAKER_SEGMENT_MS`、`ZERO_GAP_MERGE_MAX_MS`、`SELF_CORRECTION_RE`、`UNSAFE_MOVE_PREFIX_RE` 等文件深处常量）”作为门面验收硬标准，实现零调用方改动。
  - **规避循环依赖（已按全文件函数 + 顶层常量/正则全符号依赖图核实 0 环）**：
    - 函数层：`classifyCandidateSpeaker`（L290）→ `detectEmotionHook`（L420）→ `analyzeAcousticIntensity`（L102）；`isRoutineParameterText`（L783）→ `isPriceComparisonText`（L1571）；`refineCandidateWithWords`（L1079）→ `hasNumericPriceDigit`（L1335），而 `isVerifiedPhysicalCut`（L1536）→ `refineCandidateWithWords`（L1040）；
    - 常量层：文件深处散落了多组跨模块共享正则/常量（`L127` `ASR_SPEAKER_SEGMENT_MS`、`L340–341`、`L385–393` 含 `VISUAL_ACTION_RE`/`MEASUREMENT_UNIT_RE`/`PRICE_COMPARISON_RE`/`PRIMARY_CORE_RE`/`SECONDARY_CORE_RE`/`cleanSpan`、`L1347–1357` 含 `PHYSICAL_CUT_MODES`/`VALID_STRIPPED_EDGE`、`L1630`、`L1780–1784`、`L1799–1805` 含 `OFFSCREEN_EXCLUSION_RE`/`HOST_HIGH_ENERGY_CLAIM_RE`/`UNSAFE_MOVE_PREFIX_RE`），若留在原段会造成 `speaker ↔ text-predicates`、`speaker ↔ host-rescue` 等环。
    - 解法：将**全部顶层 `const` 常量/正则与 `cleanSpan`**统一归入 `constants.mjs`，并将声学/基础视觉（`acoustics.mjs`）与 4 个价格/下单信号谓词（`price-signals.mjs`）沉到最底层，形成 11 个子模块（`constants.mjs` + 10 个领域模块）严格单向 0 环 DAG：`constants` → `acoustics` / `price-signals` → `text-predicates` → `speaker` → `boundary-trim` → `word-refiner` → `physical-cut` / `tier-merge` / `host-rescue` / `semantic-heal`。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/server/speech-granularity/`，11 个子模块 + 1 个门面，均 `<= 400L`）：
  1. `speech-granularity/constants.mjs`（~85L）：集中收敛**全部 51 处顶层常量/正则与 `cleanSpan`**（L5–40、L127、L340–341、L385–393、L1347–1357、L1630、L1780–1784、L1799–1805），0 内部依赖；以下领域切片均明确排除上述顶层常量行。
  2. `speech-granularity/acoustics.mjs`（~90L）：L46–126 视觉拒检、白板/CTA 豁免、半截倒计时、`median` 与 `analyzeAcousticIntensity`（仅依赖 `constants`）。
  3. `speech-granularity/price-signals.mjs`（~50L）：`hasExplicitPriceSignal`（L1322）、`hasNumericPriceDigit`（L1335）、`hasExplicitPurchaseSignal`（L1343）、`isPriceComparisonText`（L1571）（仅依赖 `constants` + `spoken-price.mjs`）。
  4. `speech-granularity/text-predicates.mjs`（~320L）：L399–640 + L727–795 文本语义特征与句级分类纯谓词（含 `detectEmotionHook`、`isRoutineParameterText`，仅向下依赖 `constants` + `acoustics` + `price-signals`）。
  5. `speech-granularity/speaker.mjs`（~260L）：L130–339 + L349–384 20 分钟分桶主助播说话人分析与主助播价归类（不含 L127/L340–341/L385–393 常量；仅向下依赖 `constants` + `text-predicates` + `spoken-price.mjs`）。
  6. `speech-granularity/boundary-trim.mjs`（~330L）：L642–726 + L797–1039 句级/词级边界裁切与子句词对齐（仅向下依赖 `constants` + `text-predicates` + `speaker` + `spoken-price.mjs`）。
  7. `speech-granularity/word-refiner.mjs`（~295L）：L1040–1321 `refineCandidateWithWords`（仅向下依赖 `constants` + `price-signals` + `text-predicates` + `speaker` + `boundary-trim`）。
  8. `speech-granularity/physical-cut.mjs`（~215L）：L1370–1570 `isVerifiedPhysicalCut`（不含 L1347–1357 常量；仅向下依赖 `constants` + `text-predicates` + `word-refiner`）。
  9. `speech-granularity/tier-merge.mjs`（~205L）：L1584–1779 `classifyCoreTiers`、`mergeAdjacentCleanClips`（不含 L1630 常量；仅向下依赖 `constants` + `speaker`）。
  10. `speech-granularity/host-rescue.mjs`（~200L）：L1791–1798 + L1816–1991 主播高能/视觉/跨段抢救判定（不含 L1780–1784/L1799–1805 常量；仅向下依赖 `constants` + `acoustics` + `text-predicates` + `speaker` + `spoken-price.mjs`）。
  11. `speech-granularity/semantic-heal.mjs`（~315L）：L1992–2289 `canSafelyMoveOrDropClip` 与 `healSemanticBreathingBlocks`（仅向下依赖 `constants` + `acoustics` + `text-predicates`）。
  12. 最终 `speech-granularity.mjs`（~95L）：纯 `export { ... } from './speech-granularity/*.mjs'` 门面，完整覆盖全部 68 个具名导出。
- **验收测试**：`rescue-0296.test.mjs`、`rescue-0298.test.mjs`、`rescue-0299.test.mjs`、`upgrade-0294.test.mjs`、`upgrade-02100.test.mjs`、`upgrade-02104.test.mjs`、`upgrade-02105.test.mjs`、`upgrade-02106-p1.test.mjs`、`upgrade-02107-fixes.test.mjs`、`structure-plans.test.mjs`、`text-structure.test.mjs` 及全量 `pnpm test:fast`。

---

## 6. `exports.mjs`（2282 行）

- **路径**：[`packages/daocut/studio/server/exports.mjs`](../packages/daocut/studio/server/exports.mjs)
- **真实职责**：Studio 导出总引擎与双通道任务调度器——提供导出能力探测、交付画幅与编码参数计算、NLE 切段缓存（`nle-cut-v1`）与清理、字幕烧录/单片段临时工程拼装、8 类导出执行器（视频、GIF、音频混音/分轨、静帧/封面、PPTX/PDF 幻灯片、字幕、Premiere/FCP/剪映/CapCut NLE 工程、完整工程打包/个人备份）、互动与批量双队列调度（`createExports`），以及渲染子进程池（`render` / `drawer` / `shareOf`）。
- **对外契约与调用方**：
  - 导出（**23 项**）：`__nleCutStats`（测试探针，L90）、`exportsRoot`（L156）、`diskFull`（L188）、`ExportError`（L191）、`exportCapabilities`（L202）、`installedDraftsFolder` 与 `installedCacheFolder`（L218）、`draftApps`（L220）、`frameRatio`（L225）、`frameBox`（L240）、`dimsForShortEdge`（L254）、`framing`（L277）、`renameSafely`（L319）、`sweep`（L358）、`exportDirectory` 与 `exportBaseName`（L487）、`projectFiles`（L502）、`projectSizes`（L541）、`keepChanges`（L873）、`writableFolder`（L930）、`createExports`（L949，返回 `{ startSnapshot, start, startAll, list, cancel, subtitles, busy, stopAll }`）、`rendererErrorLog`（L2140）、`shareOf`（L2278）。
  - 直接生产调用方：`server.mjs`（L31）、`structure-batch-exports.mjs`（L8），以及 **13 个直接导入该模块的测试文件**（含动态导入，另有多套经由 HTTP 路由间接覆盖导出的集成测试；`render-worker.mjs` 由 `exports.mjs` 子进程拉起，`projects.mjs` 仅注释提及）。
- **内部解剖（1-based 行号）**：
  - `L90–187`（98L）：NLE 切段缓存统计 `__nleCutStats`、串行清理锁 `runPruneSerialized` 与 `pruneNleCutCache`。
  - `L188–372`（185L）：错误/能力/画幅数学、原子重命名 `renameSafely`、残留清理 `sweep`。
  - `L373–565`（193L）：请求校验 `checked`、`folderOf`、`baseName`、`projectFiles`/`projectSizes`。
  - `L566–948`（383L）：FFmpeg 工具与辅助媒体管线（`run`、`filmElsewhere`、`clipFilm`、`burnFilm`、`encoding`、`alphaOf`、`countFrames`、`tempo`、`transcode`、`keepChanges`、`rasterize`、`writableFolder`）。
  - `L949–1338`（390L）：`createExports` 队列基础 helper + `exportVideo`、`exportGif`、`exportSound`、`stillFrames`、`exportStills`、`exportSlides`、`exportSubtitles`。
  - `L1339–1885`（547L）：**`exportNle` 单函数巨块**，天然分为 4 段：
    - `L1340–1492`（153L）：目录/字体/编码准备、`plain` 快路径 vs Playwright 探测、竖屏画布兜底与分轨混音；
    - `L1494–1687`（194L）：大源片 NLE 预切段、`nle-cut-v1` 缓存命中/编码/校验/硬链接；
    - `L1689–1810`（122L）：多浏览器页面渲染池（`asEditorsPlay` / `page` / `shareOf` / `keepChanges`）；
    - `L1812–1885`（74L）：流式大文件拷贝/栅格化/转码、剪映/XML/FCPXML 落盘、原子重命名与 `.daocut-structure-export.json` 收据写入。
  - `L1887–2134`（248L）：`exportProject`（含个人完整备份）、`cloneOf`、双通道 `runLane`/`next`/`queue` 与对外 API。
  - `L2136–2282`（147L）：`rendererErrorLog`、`render`、`drawer`、`shareOf`。
- **关键约束与暗坑**：
  - **缓存与收据不可漂移**：`nle-cut-v1` 缓存键字段顺序、`.daocut-structure-export.json` 与 `draft_*.json` 同批次原子 `renameSafely` 语义、以及 `__nleCutStats` 命中计数对象引用必须保持原样（`export-perf-0292.test.mjs`、`export-snapshot.test.mjs`、`structure-batch-exports.test.mjs` 直接断言）。
  - **隔离与取消信号**：`exportNle` 与 `exportVideo` 必须严格把 `AbortSignal` 贯通到 `probeSource`、`encodeVerifiedRange`、`mix`、`pipeline` 与 `render`，且 `finally` 块始终清理 `scratch`/`staging`。
  - **相对 URL 解析陷阱（极其重要！）**：`burnFilm`（L667）通过 `new URL('./film-subtitle.mjs', import.meta.url)` 复制字幕脚本，`render`（L2177）与 `drawer`（L2213）通过 `new URL('./render-worker.mjs', import.meta.url)` fork 渲染子进程。把它们迁入 `studio/server/exports/` 子目录后，原有 `./` 会多下一层目录导致运行时报错；**必须同步改为 `../film-subtitle.mjs` 与 `../render-worker.mjs`（或由 `exports.mjs` 传入已解析 URL），并实测验证烧录字幕与渲染 worker 启动**。
  - **已有兄弟模块**：`structure-export-media.mjs`、`nle.mjs`、`jianying.mjs`、`fcpxml.mjs`、`export-source-guard.mjs`、`project-backup.mjs`。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/server/exports/`，均 `<= 400L`）：
  1. `exports/export-framing.mjs`（~260L）：`ExportError`、`diskFull`、`exportCapabilities`、`installedDraftsFolder`、`installedCacheFolder`、`draftApps`、`frameRatio`、`frameBox`、`dimsForShortEdge`、`gifDims`、`framing`、`baseName`、`checked`、`folderOf`（及别名 `exportDirectory`）。
  2. `exports/export-fs.mjs`（~190L）：`safeName`（及别名 `exportBaseName`）、`freeFile`、`renameSafely`、`sweep`、`writableFolder`、`projectFiles`、`projectSizes`。
  3. `exports/export-nle-cut-cache.mjs`（~290L）：`__nleCutStats`、`pruneNleCutCache` + `exportNle` L1494–1687 切段预编码与缓存命中逻辑。
  4. `exports/export-ffmpeg.mjs`（~360L）：L566–929（`run`、`filmElsewhere`、`clipFilm`、`burnFilm`、`encoding`、`alphaOf`、`countFrames`、`tempo`、`transcode`、`keepChanges`、`rasterize`；**同步修正 `burnFilm` 的 `../film-subtitle.mjs` URL**）。
  5. `exports/export-renderer-pool.mjs`（~270L）：L2136–2282（`rendererErrorLog`、`render`、`drawer`、`shareOf`；**同步修正 `../render-worker.mjs` URL**）+ `exportNle` L1689–1810 多页渲染编排。
  6. `exports/export-media-handlers.mjs`（~350L）：`exportVideo`、`exportGif`、`exportSound`、`stillFrames`、`exportStills`、`exportSlides`、`exportSubtitles`、`exportProject`。
  7. `exports/export-nle.mjs`（~260L）：瘦身后的 `exportNle` 主流程（调用 `export-nle-cut-cache` 与 `export-renderer-pool`）。
  8. 最终 `exports.mjs`（~230L）：双通道队列调度 `createExports` + 原样转出全部 **23 个具名导出**（含 `exportsRoot`、`installedDraftsFolder`、`installedCacheFolder`、`exportDirectory`、`exportBaseName`）。
- **验收测试**：`exports.test.mjs`、`export-capabilities.test.mjs`、`export-audio-cancellation.test.mjs`、`export-perf-0292.test.mjs`、`export-snapshot.test.mjs`、`export-source-guard.test.mjs`、`project-export-compat.test.mjs`、`structure-batch-exports.test.mjs`、`structure-batch-integration.test.mjs`、`structure-export-hang.test.mjs`、`structure-speed-export-integration.test.mjs`。

---

## 7. `stage.js`（1644 行）

- **路径**：[`packages/daocut/studio/server/stage.js`](../packages/daocut/studio/server/stage.js)
- **真实职责**（修正旧 `ARCHITECTURE.md` 误记）：注入影片预览 iframe 的**纯浏览器端画布交互引擎**（单一 IIFE，经 `postMessage` 与编辑器跨源通信）——负责元素弱句柄管理、页面片段到画布像素的矩阵映射、DOM 图层识别/文本提取/样式检查/堆叠次序与命中检测、未保存预览草稿与变换绘制、原地文字编辑浮层、焦点按键转发、层级重排校验、改字/改样式防兄弟错位求解器（`holdSearch` / `holdFor`）、图层面板树构建，以及 23 个 RPC `ops` 入口。
- **对外契约与加载机制（关键特殊性！）**：
  - **无 ESM 导出**：运行在浏览器 `<script>` 标签中，**不能直接使用 ESM `import`/`export`**。
  - 加载方（2 处）：
    - [`packages/daocut/studio/server/pages.mjs`](../packages/daocut/studio/server/pages.mjs#L75)（L75, L129–134）：`readFileSync(new URL('./stage.js', import.meta.url), 'utf8')`，替换 `__EDITOR__` 后拼接到 `timelineInject`；
    - [`packages/daocut/studio/server/stage.test.mjs`](../packages/daocut/studio/server/stage.test.mjs#L10)（L10, L27）：以同样方式直接读取并注入测试页面。
  - 协议契约：`editor → { source: 'daocut-studio', type: 'stage', seq, op, ...args }`，`film → { source: 'daocut-film', type: 'stage', seq, result, error? }`，以及 `stage-event`（`typing` / `text` / `key`）。
- **内部解剖（源码已自带 11 个 `/* ── ... ── */` 段落）**：
  - `L23–95`（73L）：上下文桥接、弱句柄表（`handleOf`/`nodeOf`）、片段矩阵坐标映射与 `clipAt`。
  - `L96–320`（225L）：页面 DOM 图层判定、文本/词框测量、旋转/缩放几何与 `measureFrame`/`frameOf`。
  - `L321–723`（403L）：选择器定位（`selectorOf`/`locOf`）、堆叠上下文与绘制序（`paintKey`/`siblingOrder`）、样式读取（`styleOf`）、命中测试（`layersAt`/`pageAt`）与详情描述（`describe`）。
  - `L724–866`（143L）：未保存草稿合并与实时变换绘制（`show`/`draft`/`holdBlocks`/`paint`/`paintAround`/`pivotCenter`）。
  - `L867–1048`（182L）：原地文本编辑浮层（`openOverlay`/`finishText`/`startText`）与焦点按键转发（`onKey`/`listenAll`）。
  - `L1049–1223`（175L）：重排验证（`seeingAll`/`drawnOver`/`steady`）与布局防抖求解器（`holdSearch`/`keptHold`/`holdFor`）。
  - `L1224–1293`（70L）：图层面板树构建（`ownOverrides`/`nameOf`/`rowsOf`）。
  - `L1294–1644`（351L）：23 个 RPC `ops` 实现与 `window.addEventListener('message', ...)` 分发器。
- **关键约束与暗坑**：
  - **前置改造（必须第一步做）**：新建无构建依赖的轻量拼接加载器 `packages/daocut/studio/server/stage-bundle.mjs`（~40L），按固定顺序读取 `packages/daocut/studio/server/stage/*.js` 片段并包裹进单个 `(() => { ... })()` IIFE 中返回字符串；`pages.mjs` 与 `stage.test.mjs` 统一改为调用 `loadStageScript()`（或保留 `stage.js` 仅作为最小入口/向后兼容检测）。**无需引入 esbuild/Vite 构建步骤，零额外运行时依赖。**
  - **严禁破坏 `holdSearch` 坐标数学**：阶段 E 刚修复 `boxOf()` + 父级累积 `DOMMatrix.inverse()` + `{}` 轴向优先（已覆盖 `scale(2)` 与 `rotate(90deg)`），拆出 `hold.js` 时必须逐字保持逻辑不变。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/server/stage/`，所有片段均 `<= 360L`）：
  1. `stage-bundle.mjs`（~40L，前置步骤）：先建拼接加载器，由加载器统一包裹外层 `(() => {\n...\n})();`，让 `pages.mjs` 与 `stage.test.mjs` 切换过去，跑通 `stage.test.mjs` 14/14 及 `pages.mjs` 注入校验。
  2. `stage/core-dom.js`（~300L）：L24–320 句柄、矩阵坐标、DOM 图层识别与几何测量（不含外层 `(() => {`）。
  3. `stage/style-read.js`（~110L，必拆）：L461–564 样式/颜色/文本填充读取与标签名提取。
  4. `stage/inspect-hit.js`（~300L）：L321–460 + L565–723 选择器、堆叠顺序、命中测试与 `describe`（因 L321–723 原长 403 行，拆出 `style-read.js` 后稳落 300 行以内）。
  5. `stage/drafts-text.js`（~325L）：L724–1048 草稿预览、变换绘制、原地改字浮层与按键转发。
  6. `stage/layout-hold.js`（~245L）：L1049–1293 重排校验、`holdSearch`/`holdFor` 与 `rowsOf` 图层树。
  7. `stage/ops.js`（~350L）：**L1294–1643** RPC `ops` 与 `message` 监听（**必须止于 L1643，严禁包含 L1644 原外层闭合 `})();`**，避免与加载器双重闭合）。
- **验收测试**：`node --test packages/daocut/studio/server/stage.test.mjs`（14/14，需真浏览器，含 `scale(2)` 与 `rotate(90deg)`）、`node --test packages/daocut/studio/server/preview-cache.test.mjs`（覆盖 `startPages` 生产路径，并同步补一条断言核验 `pages.mjs` `timelineInject` 含拼接后的 stage 脚本且替换了 `__EDITOR__`）以及 `pnpm test:fast`。

---

## 8. `ExportCenter.tsx`（1648 行）

- **路径**：[`packages/daocut/studio/ui/src/components/export/ExportCenter.tsx`](../packages/daocut/studio/ui/src/components/export/ExportCenter.tsx)
- **真实职责**（修正旧 `ARCHITECTURE.md` 误记）：Portal 渲染的导出设置弹窗，支持双模式：(a) 10 类普通单工程导出（视频、NLE、社媒预设、透明通道、GIF、音频、字幕、图片/封面、幻灯片、工程打包/个人备份）及 `localStorage` 配置持久化；(b) 结构方案批量/合并剪映导出（`structureBatch`）及重复导出二次确认弹窗。（队列进度与历史不在此文件，分别位于 `ExportTray.tsx` 与 `StructureExportBatches.tsx`。）
- **对外契约与调用方**：
  - 导出：`ExportCenterProps`（L215–250）、`ExportCenter`（L255–1400）。
  - 调用方（1 处）：`ProjectView.tsx`（L116, L3838）。
- **内部解剖（1-based 行号）**：
  - `L1–60`（60L）：**L1 副作用导入 `storage-migration.ts`** 与业务库导入。
  - `L62–213`（152L）：纯类型、选项常量、`loadSettings`/`saveSettings`（`daocut.exportCenter.v1`）、`codecAvailable`。
  - `L255–638`（384L）：约 20 个本地状态、打开水合/保存/Esc/FPS 探测 effects、请求列表与体积估算推导（L430–550）、异步提交动作（`executeBatchExport`、`queue`、`exportPoster`、`changeFolder`）。
  - `L640–740`（101L）：弹窗外壳、左侧导航栏与批量结构导出表单（L714–740）。
  - `L742–1258`（517L）：10 类普通导出表单内联 JSX（`social`/`video`/`alpha`/`nle` L742–1016；`gif`/`audio`/`subtitles`/`project`/`images`/`slides` L1018–1217）+ 公共时间区间选择器（L1219–1258）。
  - `L1265–1396`（132L）：底部栏（目录/文件名/估算与 `[data-export-reason]` 拦截提示）+ 嵌套 `已导出方案提醒` 确认弹窗（L1352–1396）。
  - `L1405–1648`（244L）：12 个可复用小 UI 原语（`Field`、`Hint`、`Callout`、`OptionCard`、`FpsSelect`、`Chips`、`Segmented`、`Toggle`、`PartToggle`、`QualityPicker`、`AspectGlyph`、`FrameField`）。
- **关键约束与暗坑**：
  - **初始化顺序**：L1 对 `studio/ui/src/lib/storage-migration.ts` 的副作用导入必须在读取 `daocut.exportCenter.v1` 前执行。
  - **`batchSession` 防污染不变量**：打开批量导出弹窗时会把内存目录置空，`batchSession` ref 阻止 `saveSettings(s)` 覆盖用户的普通导出本地配置（`structure-batch-ui-browser.test.mjs` L176 明确断言）。
  - **陈旧选区静默关闭**：`executeBatchExport` 捕获 `StructureExportSelectionChangedError` 时直接关闭弹窗不弹错（`structure-export-refresh-browser.test.mjs` 明确断言）。
  - 跨层导入：无。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/export/`，均 `<= 400L`）：
  1. `export/export-center-model.ts`（~280L）：纯类型、选项常量、`loadSettings`/`saveSettings`、`codecAvailable`、`folderName`，以及从组件内提纯的 `countStillFrames`、`buildExportRequests`、`estimateExportBytes`、`countExportFiles`（可直接补单测）。
  2. `export/export-center-controls.tsx`（~270L）：`DESTS` 与 L1409–1648 全部小 UI 原语。
  3. `export/ExportBatchPanel.tsx`（~160L）：批量结构表单（L714–740）+ `DuplicateExportConfirmModal`（L1352–1396）。
  4. `export/ExportMediaPanels.tsx`（~320L）：`SocialExportPanel`、`VideoExportPanel`、`AlphaExportPanel`、`NleExportPanel`。
  5. `export/ExportAssetPanels.tsx`（~280L）：`Gif`/`Audio`/`Subtitles`/`Project`/`Images`/`Slides` 面板 + `ExportRangeField`。
  6. `export/ExportCenterFooter.tsx`（~150L）：底部栏（L1265–1349，保留 `[data-export-reason]`）。
  7. 瘦身后的 `export/ExportCenter.tsx`（~290L）：保留 `storage-migration.ts`、状态与 `batchSession` 守卫、动作处理、弹窗外壳与对外导出。
- **验收测试**：`ui/src/lib/{export-spec,export-jobs,export-source-issues,structure-export-selection}.test.ts` + 6 个浏览器回归：`export-source-ui-browser.test.mjs`、`source-film-export-browser.test.mjs`、`structure-batch-ui-browser.test.mjs`、`structure-export-refresh-browser.test.mjs`、`upgrade-0293-browser.test.mjs`、`project-backup-ui-browser.test.mjs`。

---

## 9. `ProjectsView.tsx`（1584 行）

- **路径**：[`packages/daocut/studio/ui/src/components/ProjectsView.tsx`](../packages/daocut/studio/ui/src/components/ProjectsView.tsx)
- **真实职责**（修正旧 `ARCHITECTURE.md` 误记）：工程库浮层的纯视图与本地浏览状态（搜索、排序、卡片/列表切换、多选模式、内联改名、文件夹面包屑与移动到文件夹树弹窗）。数据加载、确认弹窗、NAS/共享状态校验与备份恢复弹窗均在外部 `ProjectsLibrary.tsx` 与专用弹窗中，不在本文件内。
- **对外契约与调用方**：
  - 导出：`LibraryProject`（L28）、`ProjectsView`（L32–401）。
  - 调用方（2 处）：`ProjectsLibrary.tsx`（`ProjectsView`、`LibraryProject`）、`ProjectCover.tsx`（`LibraryProject`）。
- **内部解剖（1-based 行号）**：
  - `L32–401`（370L）：`ProjectsView` 主体（本地状态、过滤排序、顶栏、网格/列表体、底部多选栏 L340–378、`FolderPicker` 挂载）。
  - `L403–663`（261L）：选框、`ProjectCardTitle`（含输入法组合态与宽度限制）、新建工程卡片/行与 `ImportMenu`（打开目录/从共享创建/恢复工程备份）。
  - `L665–856`（192L）：`ProjectCard`、`MissingActions`、`ItemMenu`（读 `ProjectCoverContext` + `api.revealProject`）、`ProjectListRow`。
  - `L865–1227`（363L）：文件夹图标/卡片/列表行/菜单/面包屑与共用内联输入 `InlineNameInput`。
  - `L1236–1390`（155L）：`FolderPicker` 移动目录 Portal 树弹窗。
  - `L1398–1584`（187L）：`PosterMedia`（海报退避重试）、`SortButton`、`ViewButton` 与 4 个纯格式化工具（`titleOf`/`gradientForId`/`formatDuration`/`formatDate`）。
- **关键约束与暗坑**：
  - **全仓最干净的切入点**：L403 以下几乎零外部闭包依赖，拆解成本最低。
  - **`Escape` 捕获优先级**：`FolderPicker` 与 `SortButton` 在 `window` 捕获阶段调用 `stopImmediatePropagation()`，优先于 `ProjectsView` 的 `document` 级 `Escape` 监听和外层 `ProjectsPopover`，迁出时必须保留原监听阶段与调用顺序。
  - 主体 `L32–401` 自身约 370 行，加导入后易超 400 行，需顺手抽出 `ProjectsSelectionBar.tsx`（~60L）确保原文件稳落 `<= 340L`。
  - 跨层导入：无。
- **推荐渐进拆分切片**（目录 `packages/daocut/studio/ui/src/components/projects/`，均 `<= 400L`）：
  1. `projects/project-view-helpers.ts`（~75L）：`LibraryProject`、`LibraryViewMode`、`SORT_OPTIONS`、`titleOf`、`gradientForId`、`formatDuration`、`formatDate`（直接补纯单测）。
  2. `projects/ProjectControls.tsx`（~250L）：`InlineNameInput`、`SortButton`、`ViewButton`、`SelectionCheck`、`SelectToggle`、`PosterMedia`、`MiniPoster`。
  3. `projects/ProjectFolderPicker.tsx`（~170L）：`FolderPicker` 树弹窗。
  4. `projects/ProjectFolderItems.tsx`（~325L）：`FolderGlyph`、`FolderItemProps`、`FolderFace`、`FolderCard`、`FolderListRow`、`FolderMenu`、`FolderCrumb`。
  5. `projects/ProjectCreateItems.tsx`（~140L）：`NewProjectCard`、`NewProjectListRow`、`ImportMenu`。
  6. `projects/ProjectListItems.tsx`（~340L）：`ItemProps`、`ProjectCardTitle`、`ProjectCard`、`MissingActions`、`ItemMenu`、`ProjectListRow`。
  7. `projects/ProjectsSelectionBar.tsx`（~60L）：底部悬浮多选条（L340–378）。
  8. 瘦身后的 `ProjectsView.tsx`（~330L）：主外壳 + 转出 `type LibraryProject`。
- **验收测试**：`ui/src/lib/{project-folders,projects-page,project-sources,project-delete}.test.ts` + 浏览器回归 `project-backup-ui-browser.test.mjs`、`shared-folder-open-browser.test.mjs`、`shared-live-folder-ui-browser.test.mjs`、`shared-product-entry-browser.test.mjs`、`acceptance-1123-browser.test.mjs`。

---

## 附：何时启动下一次拆分？

不需要专门停下业务做“大重构周”。只要满足以下任一条件，就按对应章节挑 1–2 个最低风险切片先拆：
- 某个新需求/修 bug 需要改动上述 9 个文件之一，且改动可能触及基线行数上限；
- 需要为其中某块核心逻辑补纯单测，但目前它被埋在数千行组件/函数闭包里难以单测（例如 `ExportCenter` 的请求与估算、`speech-granularity` 的子领域、`FilmInspector` 的纯适配器）。
