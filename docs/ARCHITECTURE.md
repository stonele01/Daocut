# Daocut 架构地图

Daocut 是面向直播带货录播的 AI 视频拆解与成片编排系统：把长时录播自动转写、拆出商品讲解区间、提炼带货话术与画面反馈、按规则拼出结构方案，并导出为可二次编辑的剪映草稿（同步支持局域网团队共享缓存，避免同事重复调用付费模型）。

---

## 1. 仓库顶层地图

| 路径 | 职责与技术栈 |
|---|---|
| [`packages/daocut/`](../packages/daocut/package.json) | 核心包与 CLI。`studio/server/` 为 Node.js ESM 本地后端（分析、拼结构、导出）；`studio/ui/` 为 React 19 + TypeScript + Vite 7 + Tailwind 4 前端。 |
| [`apps/desktop/`](../apps/desktop/package.json) | Electron 桌面壳：公司账号/更新/凭证桥接、FFmpeg 运行时与 Windows NSIS 安装包。 |
| [`apps/company-service/`](../apps/company-service/package.json) | 独立公司服务包（有自己的 `package-lock.json`）：Better Auth + SQLite（`better-sqlite3`），负责员工账号、共享分析记录、TOS 预签名、反馈与桌面端热更新分发。 |
| [`packages/shared/src/`](../packages/shared/src/index.ts) | 跨端共用 TypeScript 数据契约、视频/活动消息类型。 |
| [`scripts/`](../scripts/) | 共享缓存发布脚本 [`publish-live-cache.mjs`](../scripts/publish-live-cache.mjs)、每日回放调度 `scripts/daily-live/`、公开合规审计 [`audit-public.mjs`](../scripts/audit-public.mjs)。 |
| [`docs/`](../docs/) | 架构/协同规范、交接记录 [`HANDOFF-CURRENT.md`](../docs/HANDOFF-CURRENT.md) 与月度归档 `docs/archive/handoff/`。 |

---

## 2. 主流程与整场编排

整场流水线由 [`whole-live-pipeline.mjs`](../packages/daocut/studio/server/whole-live-pipeline.mjs)（`createWholeLivePipeline`）编排，桌面端通过 [`studio-process.mjs`](../apps/desktop/src/studio-process.mjs) 拉起后端并把公司设置、TOS 预签名与模型调用桥接到 [`desktop-analysis-services.mjs`](../packages/daocut/studio/server/desktop-analysis-services.mjs)。

```mermaid
flowchart LR
  V["原片录播 MP4/TS"] --> ASR["ASR 转写 (豆包 2.0: TOS 235m 或 20m 分段)"]
  ASR --> D01["01 拆品 (product-discovery)"]
  D01 --> S02["02 话术+视觉+白板 OCR (live-analysis / text-structure)"]
  S02 --> C03["03 拼结构 (structure-plans / ai-structure-*)"]
  C03 --> G["声学刀口+视觉门禁 (audio-cut-refiner / plan-visual-gate)"]
  G --> EXP["预览与剪映草稿导出 (exports / structure-export-media)"]
  C03 -.->|"发布/只读拉取"| SH["团队共享 (.daocut-shared + company-service)"]
```

---

## 3. 各阶段模块、产物落盘与缓存身份

| 阶段 | 核心服务端模块与主要导出 | 工程 `.film/` 落盘位置 | 缓存与复用规则 |
|---|---|---|---|
| **ASR 转写** | [`product-transcription.mjs`](../packages/daocut/studio/server/product-transcription.mjs)（`transcribeProductSource`）、[`transcription-segments.mjs`](../packages/daocut/studio/server/transcription-segments.mjs)（`resolveAudioSegmentPolicy`）、[`providers/doubao.mjs`](../packages/daocut/studio/server/providers/doubao.mjs)、[`tos-presign.mjs`](../apps/company-service/src/tos-presign.mjs) | `.film/product-transcripts/` | 启用 TOS + 豆包 2.0 标准版时用 `LONG_AUDIO_SEGMENT_POLICY`（235 分钟，最大 500MB），否则按 `AUDIO_SEGMENT_POLICY`（20 分钟）切段；断点支持按 `providerRequestId` 仅轮询。 |
| **01 拆品** | [`product-discovery.mjs`](../packages/daocut/studio/server/product-discovery.mjs)（`discoveryWindows` / `combineDiscoveryWindows` / `discoverProducts`）、[`product-discovery-route.mjs`](../packages/daocut/studio/server/product-discovery-route.mjs)（`createProductDiscovery`） | `.film/product-discovery/`、`.film/product-analysis.json` | 含 `isSkincareUnitEquivProduct`、`sameProductNameFamily` 跨窗合并规则；整场重跑会清理本目录，不清理转写。 |
| **02 话术与画面** | [`live-analysis.mjs`](../packages/daocut/studio/server/live-analysis.mjs)（`createLiveAnalysis` / `withSavedAnalysisSupplements`）、[`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs)、[`speech-granularity.mjs`](../packages/daocut/studio/server/speech-granularity.mjs)、[`spoken-price.mjs`](../packages/daocut/studio/server/spoken-price.mjs)、[`whiteboard-ocr.mjs`](../packages/daocut/studio/server/whiteboard-ocr.mjs)、[`lightweight-visual-tags.mjs`](../packages/daocut/studio/server/lightweight-visual-tags.mjs) | `.film/live-analysis/`、`.film/lightweight-visual-tags/`、`.film/whiteboard-ocr/` | `textResultCacheIdentity` 按提示词与策略算键；`withSavedAnalysisSupplements` 先合入 `whiteboardSynthesizedCandidates` 再叠 `withSavedVisualPayoff`。 |
| **03 拼结构与门禁** | [`structure-plans.mjs`](../packages/daocut/studio/server/structure-plans.mjs)（`createStructurePlans` / `isDominantConfirmedProductLecture`）、[`ai-structure-plans.mjs`](../packages/daocut/studio/server/ai-structure-plans.mjs)、[`ai-structure-priced.mjs`](../packages/daocut/studio/server/ai-structure-priced.mjs)、[`ai-structure-order.mjs`](../packages/daocut/studio/server/ai-structure-order.mjs)、[`structure-composition.mjs`](../packages/daocut/studio/server/structure-composition.mjs)、[`audio-cut-refiner.mjs`](../packages/daocut/studio/server/audio-cut-refiner.mjs)、[`plan-visual-gate.mjs`](../packages/daocut/studio/server/plan-visual-gate.mjs) | `.film/structure-plans/`、`.film/ai-structure-plans/`、`.film/whole-live-progress.json` | 方案规则含：真实现价闭环、无价纯种草门禁、跨开头全局去重、前后声学 10ms RMS 刀口对齐、视觉门禁；整场首尾短无价预告按 `shouldSkipBoundaryPreviewCompose` 跳过。 |
| **剪映导出** | [`exports.mjs`](../packages/daocut/studio/server/exports.mjs)、[`structure-export-media.mjs`](../packages/daocut/studio/server/structure-export-media.mjs)（`encodeVerifiedRange` / `materializeSelectedMedia`）、[`nle.mjs`](../packages/daocut/studio/server/nle.mjs)（`planNleTimeline`）、[`jianying.mjs`](../packages/daocut/studio/server/jianying.mjs)（`alignTrackClips` / `jianyingDraft`）、[`structure-batch-exports.mjs`](../packages/daocut/studio/server/structure-batch-exports.mjs) | `.film/cache/{export,nle-cuts,render,seek}/`、`.film/selected-export.json` | 兼容 TS 封装 `.mp4`；支持硬件编码选择与 VFR 掉帧空档 `-fps_mode cfr` 回退校验；`0.2.107` 修复 1ms 舍入缝、对齐源/目标时长与 `maintrack_adsorb` 消除片段零间隔黑屏。 |

---

## 4. 共享与多人零费用读取

- **协调与存储两端**：[`apps/company-service/src/service.mjs`](../apps/company-service/src/service.mjs) + [`shared-analysis.mjs`](../apps/company-service/src/shared-analysis.mjs) 管状态与任务锁；Studio 侧 [`packages/daocut/studio/server/shared-analysis.mjs`](../packages/daocut/studio/server/shared-analysis.mjs) + [`existing-analysis-publication.mjs`](../packages/daocut/studio/server/existing-analysis-publication.mjs) 负责共享发布和 `.daocut-shared` 快照读写。
- **整场缓存与修订链**：[`scoped-live-cache.mjs`](../packages/daocut/studio/server/scoped-live-cache.mjs)（落盘 `.film/scoped-live-cache/` 与 `.film/scoped-live-proof/`）与 [`scripts/publish-live-cache.mjs`](../scripts/publish-live-cache.mjs) 支持 `scoped-live-cache-v1` → `expansion-v1` → `revision-v1`（通过 `originalCacheIdentity` 指向前驱 `taskKey` 并由 `resolveRevisionChain` 校验链条），让新端/老端刷新后 `requestCount: 0` 直接继承。

---

## 5. 提示词版本契约

- 目录：`packages/daocut/studio/server/prompts/`，现行入口为 `01-discover-products.txt`、`02-analyze-speech-curated.txt`、`03-compose-structure.txt`（及 `v12` 等版本文件）。
- [`approved-prompts.mjs`](../packages/daocut/studio/server/approved-prompts.mjs)（`01` 到 `v5`、`02` 到 `v6`）和 `text-structure.mjs` / `product-discovery.mjs` 用 `PREVIOUS_*` 常量保留已发布提示词原文，确保历史本地/共享缓存的 `inputHash` 仍判为未过期。
- **铁律**：已发布的 `*-vN.txt` 禁止原地改字；升级规则只能新增新版本，并把旧版冻成 `PREVIOUS_V*` 同时保留单测契约。

---

## 6. 代码层关键不变量（不可破坏）

1. **共享键纯净**：`structure-plans.mjs` 在 `visibility === 'shared'` 下**绝不能**将本机 `lightVisualTags` / `localVisualHash` 写入 `engineInput`，且 `canonicalCandidate` 通过 `stripLocalVisualDetails` 剥离本地 `visualTag`，否则会漂移公共 `taskKey`。
2. **人工改动防覆盖**：`structure-plans.mjs` 必须拦截私自改字、改标签或篡改时间范围（`PRIVATE_CANDIDATES` / `PRIVATE_TRANSCRIPT`），仅放行未篡改的合法共享底稿（含 `shared-scoped-live` 来源、经核验的物理切点/无 `physicalCut` 的整句纯 `visualPayoff`、以及白板合成候选）。
3. **整场重跑保转写**：`whole-live-pipeline.mjs` 的 `RESET_FILM_ENTRIES` 不包含 `product-transcripts`，重跑只清 `product-discovery` / `live-analysis` / `ai-structure-plans` / `structure-plans` / `shared-analysis` / `whole-live-progress.json`。
4. **源片搬迁/恢复兼容**：[`source-move.mjs`](../packages/daocut/studio/server/source-move.mjs) 与 [`project-backup-rebind.mjs`](../packages/daocut/studio/server/project-backup-rebind.mjs) 必须同时兼容 `audio-window-v1` / `v2` 与新旧豆包模型（`volc.bigasr.auc_turbo` / `volc.seedasr.auc`）分段身份。

---

## 7. 巨石文件清单（>1,000 行源码，现行基线，只减不涨）

注：`i18n/*.ts` 与 `whats-new.ts` 为多语词典/发行日志，不作拆分要求；Top 9 业务巨石的逐文件真实解剖、不可破坏契约与按童子军法则渐进拆分的切片蓝图见 [`docs/MONOLITH-SPLIT-BLUEPRINT.md`](MONOLITH-SPLIT-BLUEPRINT.md)：

1. [`Timeline.tsx`](../packages/daocut/studio/ui/src/components/Timeline.tsx)（4995 行）→ 拆出底部控件、播放头/预览条、纯几何与类型、工具栏、合成器缩放 hook、菜单/浮动条及片段行/轨头渲染
2. [`ProjectView.tsx`](../packages/daocut/studio/ui/src/components/ProjectView.tsx)（3917 行）→ 拆出缩略图派生、播放传输、媒体 I/O、工程/拆品/画布/片段编辑 hooks、宿主桥接、快捷键与顶栏/预览/检查器/底栏布局（注意保留 `server/ops.mjs` 跨层豁免）
3. [`FilmStageSelect.tsx`](../packages/daocut/studio/ui/src/components/FilmStageSelect.tsx)（3296 行）→ 拆出画布纯覆盖层（`Box`/`Guide`/`CropOverlay`/`Measures`）、几何与 `Latest` 队列、裁剪/测距/聊天选区/改字/拖放 hooks（拆 8 模式指针状态机前先补浏览器烟测）
4. [`FilmInspector.tsx`](../packages/daocut/studio/ui/src/components/FilmInspector.tsx)（2310 行）→ 拆出纯适配器、共享头部控件、影片/转场/编组面板、时序与滑移裁切条、单/多片段面板及图层位置/文本面板（保 `[data-film-inspector]` 契约）
5. [`speech-granularity.mjs`](../packages/daocut/studio/server/speech-granularity.mjs)（2289 行）→ 按常量、20 分钟分桶说话人、文本谓词、句/词边界裁切与精修、物理切点校验、分级合并、主播抢救与呼吸块自愈拆纯函数子模块（原文件保留 barrel 门面）
6. [`exports.mjs`](../packages/daocut/studio/server/exports.mjs)（2282 行）→ 拆出画幅与参数校验、文件系统/工程打包统计、`nle-cut-v1` 切段缓存、FFmpeg 辅助管线、渲染进程池、各类媒体导出器与瘦身后的 `exportNle`
7. [`stage.js`](../packages/daocut/studio/server/stage.js)（1644 行）→ 先建无构建依赖的纯脚本拼接加载器（替代 `pages.mjs` / `stage.test.mjs` 单文件读取），再按内置 11 段拆为 `core-dom`、`style-read`、`inspect-hit`、`drafts-text`、`layout-hold`、`ops`
8. [`ExportCenter.tsx`](../packages/daocut/studio/ui/src/components/export/ExportCenter.tsx)（1648 行）→ 拆出纯模型与估算、基础表单原语、批量结构与重复确认弹窗、音视频/NLE 表单、素材/工程表单与底栏（保 `storage-migration.ts` 顺序与 `batchSession` 防污染）
9. [`ProjectsView.tsx`](../packages/daocut/studio/ui/src/components/ProjectsView.tsx)（1584 行）→ 拆出纯格式化工具、排序/视图/海报控件、`FolderPicker`、文件夹项、新建/导入项、工程卡片/列表项与底部多选栏（保 `Escape` 捕获优先级）
10. 其余超千行待逐步拆分：`MediaPool.tsx`、`server.mjs`、`inspector-look.tsx`、`agents.mjs`、`local-agent-run.ts`、`text-structure.mjs`、`ai-structure-plans.mjs`、`structure-plans.mjs`、`ai-structure-order.mjs`、`live-analysis.mjs`（由 `scripts/arch-baseline.json` 锁住各自上限）。

---

## 8. 构建、测试与隔离运行入口

- 依赖与检查：`npx pnpm@9.15.9 install --frozen-lockfile`、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build`、`npx pnpm@9.15.9 test`；公司服务独立执行 `npm --prefix apps/company-service test`（CI 覆盖列表见 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)）。
- 隔离要求：任何本地测试、启动 Studio/桌面端或公司服务前，必须按 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 清空 `OPENFILM_*` 并把 `DAOCUT_*` 指向当前工作树的 `.tmp/<task>/` 隔离目录，严禁触碰生产目录。
