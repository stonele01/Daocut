# Daocut 当前交接

## 2026-12-01 0.2.102 左侧整场控台收敛、01 同族截断合并与 11.29 全品补齐修订

分支 `feat/whole-live-pipeline-0.2.91`，基于 `0.2.101`（`7a226d7`），代码提交 **`513666e`**，版本升至 `0.2.102`。按用户要求先把 `11.29` 剩余可补的 4 个问题商品合并与手工补全成片、干跑核验无误后，再一并升级打包发布 `0.2.102` 并推送更新后的 `11.29` 干净修订。

- **UI 与 01 跨窗修复（代码提交 `513666e`，10 个文件，Codex R2 判定 `可以放行`）**：
  - `packages/daocut/studio/ui/src/lib/structure-workspace.ts`、`structure-workspace.test.ts`、`StructureWorkspace.tsx`、`ProjectView.tsx`、`ProductPanel.tsx`：新增 `wholeLiveControlMode`，将整场分析按钮、进度条与状态提示从右侧边栏收进左侧「已有分析读取状态」卡片；仅在页面已加载且尚无正常单品分析与整场记录时显示「整场分析」，运行/中断保留进度与续跑控件，已有正常分析后自动隐藏；`api.wholeLiveStatus` 补 `{ includeExisting: true }` 并修复异步取消态。
  - `packages/daocut/studio/server/product-discovery.mjs` & `upgrade-02100.test.mjs`：新增 `sameProductNameFamily` 与别名保留，修复同品跨窗口因截断名补全/规范化被拆卡问题（如 `双参次抛 -> 双参紧致亮肤次抛`、`江南印象小油珠精华油 -> 小油珠精华油`，同时阻断跨品类如 `双参精华` vs `双参面霜` 与不同规格 `洁颜蜜 200ml` vs `50g`）。实测对 `11.29` 真实 28 窗重放（`combineDiscoveryWindows`），产出由 `61 品 / 72 区间` 降为 `59 品 / 71 区间`（`双参紧致亮肤次抛` 自动缝合 `1228..1580`）。
  - `apps/desktop/package.json`、`packages/daocut/package.json`、`packages/daocut/studio/ui/src/lib/whats-new.ts`（五语版本说明更新至 `0.2.102`）。

- **`11.29` 4 品数据合并与 `03`（`v12`）零费用成片补齐（`.tmp/stage-1129-02102`）**：
  - **《贵妇膏》**（`product-a97f4bcb54ce46f2ecf664c3`）：原 `W0` 窗口因 `MODEL_CONSTRAINT` 报错导致候选池为 `0`；从本地保存的 `receipt.rawText` 离线解析恢复 `W0` 28 条 + `W1` 24 条（共 52 条，合格 41 条），手动组出 **`8` 条**（原 `0 -> 8`，现价 `¥68` / 50g 与 `¥58` / 20g 分规格不混淆，示例成片 12.2s：`20g升级50g -> 送勺 -> 68发50克`）。
  - **《葡萄籽面霜》**（`product-23468a3b8b417e8bd0129369`）：原拆为 3 卡（`0 / 5 / 1` 条，其中主卡因唯一催单句触发 `AI_UNFINISHED_TRAILING_BECAUSE` / `AI_PREMATURE_PURCHASE_CTA` / `AI_MISSING_CLOSING_PURCHASE` 卡死）；3 段合并后共用 `"321"` 收尾逼单，组出 **`11` 条**（现价 `¥29.9`，示例成片 11.7s：`紧亮状态 -> 淡纹提亮保湿 -> 2028年4月保质期 -> 89改29.9 -> 321拼手速`）。
  - **《美白祛斑身体乳》**（`product-3b5d0a09c577ffcfdd0ebd30`）：原拆为 3 卡（`11 / 0 / 4` 条，其中中段仅有 `future` 预告价无当前实价导致 `0` 条）；3 段合并并排除 `future` 句，以确认 `¥79 / 300毫升` 重编去重出 **`9` 条**（示例成片 16.2s：`白雪肤色对比 -> 可抹脸+美白特证 -> 79/300毫升1000单 -> 一号链接直拍`）。
  - **《双参紧致亮肤次抛》**（`product-6671e25586c3c04de17180dc`）：将原拆分 3 卡（`双参次抛` `49 + 33` 条含旧价 `¥358` 与 `双参紧致亮肤次抛` `12` 条）合为 1 卡 3 段；把 `"卖358"` 正确标为 `superseded`（`replacedBy` 指向 `¥158`），合法配对 `158->138`，去重编出 **`21` 条**（终价 `¥138`，示例成片 15.9s：`本想158首发便宜20 -> 早晚可用 -> 一块钱一次 -> 最后350人`）。
  - `小油珠精华油` 暂保持原状、`6` 个纯无报价短段/比照品维持 `0` 条；其余 `54` 品直接复用 `0.2.101` 成果。

- **单测、构建、内网发布与双端 0 请求实测**：
  - 核心测试（`whats-new.test.ts`、`structure-workspace.test.ts`、`product-discovery.test.mjs`、`product-discovery-route.test.mjs`、`upgrade-02100.test.mjs`）：**`83 / 83` 通过**；`npx pnpm@9.15.9 typecheck` 与 `npx pnpm@9.15.9 build` 均退出码 `0`。
  - Windows NSIS 构建目录：`apps/desktop/.release/win-x64-1795843038298/out-1796132782612`（`ASAR integrity: verified`）；已备份旧清单至 `.tmp/latest.before-employee-2102.yml` 并发布至 `D:\Daocut\CompanyData\updates\win\x64`，经 HTTPS（`https://192.168.10.32:4715/updates/win/x64`）校验写入 `.tmp/release2102-https-verified.json`：
    - `latest.yml`：`355` bytes，HTTP `200`，`byteExact: true`，SHA-512 `yTSb3QPmOSCZLZ/Th7iymmTPRsaL/glQhwvH3lo3JqP6aLDjnsflxYmx3qMkK+ENoC1Y9kyn0hbv0o3KJba7yw==`
    - `Daocut-Setup-0.2.102-x64.exe`：`285,189,787` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `h2A1PwofcOPM8VvW3LqrGuCE9ba7zRdjnPrj3XwmgAGYD+TLxzISyViLzleJ4mU2e1+P8XYufpOg01nAnh4Whg==`
    - `Daocut-Setup-0.2.102-x64.exe.blockmap`：`297,710` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `1gvxean4WaGeX/kV+QR0xMQGxuEZATQgiQRT+RIr/UEc6201j0woN0R15MTxVig0pUcb9nsiimeyEGLzUtPvaA==`
  - **NAS `11.29` 新修订发布**（打包端 `.tmp/publish-client-02102` 实发）：`taskKey` `2f9d0600a6ed4e3ae35f441e49384d2ab631e645ab90af9f89226ed8254136be`，覆盖 **`58` 品 / `72` 区间 / `58` 已选品 / `807` 条方案 / `2334` 候选**，`requestCount: 0`。
  - **全新空白 `0.2.102` 端**（`.tmp/verify-1129-02102-blank.json`）与 **老工程 `0.2.99 -> 0.2.102` 升级端**（`.tmp/verify-1129-02102-upgrade.json`）：打开或刷新均 `requestCount: 0`、`warnings: []`、`readerRevision: 3`、`activeProducts: 58`、`activeIntervals: 72`、`totalPlans: 807`、`nonZeroReq: 0`、`nonComplete: 0`；8 个重点商品数与终价完全一致（眼霜 `54`/`¥99.9`、牡丹籽油 `41`/`¥119`、兰花油 `13`/`¥20`、肌底液 `8`/`¥78`、贵妇膏 `8`/`¥68`、葡萄籽面霜 `11`/`¥29.9`、身体乳 `9`/`¥79`、双参次抛 `21`/`¥138`，且 `纯油护肤品` 与 `双参次抛` 拆分卡均已清除）。

## 2026-12-01 0.2.101 整场共享缓存干净修订发布与 11.29 双端零费用复测

分支 `feat/whole-live-pipeline-0.2.91`，基于 `0.2.100`（`fe6ec9f` / `8877dd3`），版本升至 `0.2.101`（提交 `413e30a`）。通过 `scoped-live-cache-revision-v1` 在不动 `0.2.99 / 0.2.100` 原缓存链的前提下发布整场干净修订，使同事端升到 `0.2.101` 后打开或刷新共享分析即可零模型调用直接拉取最新合并卡与重跑方案。

- **核心改动（提交 `413e30a`，共 8 个文件）**：
  - `scoped-live-cache.mjs`：`buildScopedLiveCache(..., { allowMergedProducts })` 仅认在 `product-analysis.json` 已移除原商品且目标商品带 `evidence: ['人工确认合并']` 的真实人工合并；`adoptScopedLiveCache(..., { allowRevision })` 支持未手工改动的旧缓存/老工程整场升级。
  - `existing-analysis-publication.mjs` & `shared-analysis.mjs`：新增 `scoped-live-cache-revision-v1` 发布与链式校验（`resolveRevisionChain`、`restoreScopedLiveCache`），并在 `taskKey` 与 `originalCacheIdentity` 中使用前驱 `taskKey`，同时修复 `tip.row === anchorRow` 判定，完整支持幂等重复发布及 `A -> B -> A`、`A -> B -> C -> B -> D` 任意版本回退。
  - `scripts/publish-live-cache.mjs`：新增 `--revision` 发布模式（跳过 `latest-run-targets.json` 全量按现存商品校验，强制校验客户端版本 `>= 0.2.101`）。
  - `apps/desktop/package.json`、`packages/daocut/package.json`、`packages/daocut/studio/ui/src/lib/whats-new.ts`（五语版本说明准确标注仅 `0.2.101` 读取修订版、不影响 `0.2.99 / 0.2.100`）、`packages/daocut/studio/server/rescue-0296.test.mjs`（补齐 AI 别名拒绝、`joinedInto` 拒绝、`anchor no-op`、及 `A -> B -> C -> B -> D` / `A -> ... -> A` 回归断言）。

- **测试、构建与 Codex 只读审查闭环**：
  - 全量修改前 R1 修复后跑通 18 个核心单测套（`233 / 233` 通过）；回退链 P1 修复后复跑受影响 4 个单测文件（`rescue-0296.test.mjs`、`scoped-live-cache.test.mjs`、`existing-analysis-publication.test.mjs`、`whats-new.test.ts`，`31 / 31` 通过）、`node --check scripts/publish-live-cache.mjs`、`npx pnpm@9.15.9 typecheck` 与 `npx pnpm@9.15.9 build` 全部通过（退出码 0）。
  - 独立只读 Codex CLI 审查三轮完成：R1（`codex-review-02101.md`）提出 3 P1 + 2 P2 均修复；R2（`codex-review-02101-r2.md`）确认前 5 项通过并定位修订回退链 P1；R3（`codex-review-02101-r3.md`）复核回退链修复无新增 P0/P1，判定 **`可以放行`**。

- **`0.2.101` 局域网更新通道发布与 HTTPS 校验**：
  - NSIS 构建输出：`apps/desktop/.release/win-x64-1795843038298/out-1796118303483`（`ASAR integrity: verified`）；已备份原 `latest.yml` 至 `.tmp/latest.before-employee-2101.yml`，发布至 `D:\Daocut\CompanyData\updates\win\x64` 并通过 HTTPS（`https://192.168.10.32:4715/updates/win/x64`）验签（`.tmp/release2101-https-verified.json`）：
    - `latest.yml`：`355` bytes，HTTP `200`，`byteExact: true`，SHA-512 `PsXAn4gk1eDEErdZ6o7csMOvAoszGZcFf9bWr+R4o9DsXqm08QfpGPDZHAq3F/OJ8uRWeHf+z/5WS7WoBVyK6Q==`
    - `Daocut-Setup-0.2.101-x64.exe`：`283,826,709` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `F+GOHpS0l9reylpGn5vu6FNZx+ThIPakPSVwxUS6OsOTD6u4rhwhbbZrXnWG8Mn/ZgclilhZZeO6BFFjKTaAyw==`
    - `Daocut-Setup-0.2.101-x64.exe.blockmap`：`296,543` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `VQ1we9x4+G1R9g8I+a7/UnEUatuCC1oyOQ1+fuuD79ERW+rR2EWCnbK/4e6xWh9qwANgLxH6/cMWfgbahDzulQ==`

- **`11.29` 干净修订发布与 `0.2.101` 双端 0 请求复测**：
  - 通过隔离打包客户端（`.tmp/publish-client-02101`，0 次模型请求）将 `.tmp/publish-1129-02101` 以 `--revision` 发布至共享协调服务与 `\\SynologyNAS1\稻田科技1\往期录播\小米直播素材\11.29\.daocut-shared`：
    - `taskKey`：`786986f47be6046915a73ba562a261ff1d02bd8830b9618182b735bae93c3b39`
    - 覆盖统计：**`64` 品 / `72` 区间 / `64` 已选品 / `873` 条方案 / `2282` 候选**（黄金多肽眼霜 **`54`**、合并后牡丹籽油 **`41`** 现价 `¥119`、兰花油 **`13`**、肌底液 **`8`**，其余 60 品合计 `757` 条不变）。
  - **全新空白 `0.2.101` 端**（`.tmp/clean-reader-1129-02101` -> `.tmp/verify-1129-02101-blank.json`）：打开 `11.29` 返回 `requestCount: 0`、`warnings: []`、**64 品 / 72 区间 / 873 条方案**（眼霜 `54`、牡丹籽油 `41` / `¥119`、兰花油 `13`、肌底液 `8`，`纯油护肤品` 已合并），全部 64 品 `/structure-plans` 均为 `requestCount: 0, status: 'complete'`。
  - **老工程 `0.2.99 -> 0.2.101` 升级端**（从未触碰的 `.tmp/clean-reader-1129-0299` 克隆至 `.tmp/upgrade-reader-1129-02101` -> `.tmp/verify-1129-02101-upgrade.json`）：经 `/product-workflow/resume-shared` 刷新后从 `65 品 / 867 条` 无缝升级为 **64 品 / 72 区间 / 873 条方案**（眼霜 `54`、牡丹籽油 `41` / `¥119`、兰花油 `13`、肌底液 `8`，`requestCount: 0`、`warnings: []`、`skippedRecords: 0`、`failedRecords: 0`）。`.tmp/clean-reader-1129-0299` 与 `.tmp/live-1129-client` 全程未改动；`0.2.99 / 0.2.100` 旧客户端仍保持原兼容缓存读取。

## 2026-12-01 0.2.100 跨切片主讲对齐、跨开头全局去重、01 闲聊续接与 11.29 定向合并重拼验收

分支 `feat/whole-live-pipeline-0.2.91`，基于 `0.2.99`（`3160ffc` 等），版本升至 `0.2.100`（`packages/daocut/package.json`、`apps/desktop/package.json`、`packages/daocut/studio/ui/src/lib/whats-new.ts`）。按要求暂不做界面手动合并商品卡、不提交 `git commit`、不构建或发布 NSIS 安装包，且严禁向 NAS 覆盖 `11.29\.daocut-shared`（待全员升至 `0.2.100` 后再更新共享缓存）。

- **9 项核心升级与 2 项审查/实测加固**：
  1. **修复 20 分钟 ASR 切片跨界错杀主讲（`speech-granularity.mjs` / `audio-speaker-anchor.mjs` / `structure-composition.mjs`）**：导出 `ASR_SPEAKER_SEGMENT_MS`（`20 * 60_000`），升级 `analyzeSpeakers(cues, { segmentMs })` 按每 20 分钟切片独立分桶判定各片主讲并带 ±5 秒边界拼接（`isPrimarySpeakerForCue`），新增 `isCrossSegmentRescuedHost` 在 `structure-composition.mjs` 救回历史缓存中被误标为 `offscreen_assistant` 的跨切片主讲及单眼拍照试用语境片段（`ADVISORY_NOTE_SELF_RE`）；`alignSpeakersAcrossSegments` 按 20 分钟切片边界与 `>= 600_000ms` 间隔双重切分段并锚定声学主讲。
  2. **02 补强「找旧照 / 前后对比」视觉钩子并保留 V6 缓存兼容（`prompts/02-analyze-speech-curated.txt` / `prompts/02-analyze-speech-curated-v6.txt` / `approved-prompts.mjs` / `text-structure.mjs` / `live-analysis.mjs` / `speech-granularity.mjs`）**：明确将「看看以前什么样 / 看这张照片 / 对比现在的眼睛 / 三天七天十五天拍照实测」等前后对比展示话术作为高优钩子+信任背书连贯保留，扩展 `VISUAL_ACTION_RE` 保护；完整固化 `PREVIOUS_V6_TEXT_STRUCTURE_PROMPT`（对应 `0.2.99` 原文）以保持既有 `02` 缓存 `stale: false` 可直接复用。
  3. **03 跨开头全局柔性控频去重（`structure-composition.mjs` / `ai-structure-priced.mjs` / `ai-structure-order.mjs` / `prompts/03-compose-structure-v12.txt`）**：保留钩子与正文自然互通及价格/逼单/前置绑定句（`requires`）合理复用；新增 `buildGlobalMaterialRotation`、`extractUnorderedBodyIds` 与 `computeUnorderedBodyOverlap`，全品按「最少使用优先」轮转素材并实施动态过热让位（超过全品均值 2 倍或占比阈值时暂排队尾，后续拉平即可继续参与 50 条成片）；`validateSiblingVariantExclusion` 统一卡控跨全品所有已出方案的无序主体重合率（长讲品 `<= 48%`、短讲品 `<= 60%`，`bodyPoolCount >= 4` 时生效），拒绝纯换序复读（`AI_VARIANT_CROSS_OPENING_OVERLAP`）。
  4. **共享缓存补传纯种草与悬念钩子标记（`scoped-live-cache.mjs`）**：`projectPlan()` 与 `validateScopedLiveCache()` 补齐可选布尔字段 `noPriceSeeding` 与 `hookImmediateReveal` 的序列化与向后兼容校验。
  5. **01 拆品跨窗遇闲聊续接 + 顶层 `evidence` 自动补齐（`product-discovery.mjs` / `prompts/01-discover-products.txt` / `prompts/01-discover-products-v4.txt` / `approved-prompts.mjs` / `product-discovery-route.mjs`）**：传入上一窗结尾主售商品（`previousWindowTrailingProduct`），无换品词且新窗开头以 `nameUncertain` 泛名承接时跳过中间闲聊并回同一商品（`trailingChatContinuation`，并已清理 `trailingNext` 冗余判定条件）；模型漏写顶层 `products[].evidence` 时自动从同窗合法 `ranges[]`/`aliases[]` 证据补齐；固化 `PREVIOUS_V4_DISCOVERY_PROMPT` 保持旧拆品缓存兼容。
  6. **01 规格归一化 `50 毫升 == 50 克`（`product-discovery.mjs`）**：扩展 `normProductVariant` 与 `measurements()` 并在 `isSkincareUnitEquivProduct` 显式剔除 `NON_SKINCARE_UNIT_RE`（`食用油 / 汽车机油 / 牛奶乳饮料 / 洗衣液` 等非护肤品，去除裸单字 `膏/霜/油/乳`），仅对护肤品（`面霜 / 眼霜 / 兰花油 / 牡丹籽油 / 贵妇膏 / 精华` 等）及明示「单位不一致」规格将同数值 `ml/毫升` 与 `g/克` 视为等价，新增 `sameKeyNamedSpecReturn` 同品规格归一合并。
  7. **02 话术两项防误杀 + 收紧 3 道主体归属安全锁（`text-structure.mjs` / `live-analysis.mjs` / `structure-plans.mjs`）**：当 `subject.kind === 'comparison'` 且证据合法时直接剥离混入 `tags[]` 的中文 `"对比"`；导出 `healMainLectureSubjectAttribution` 并在 `live-analysis.mjs` 与 `structure-plans.mjs`（本地视图同步更新 `semanticReview.entries`）落实 3 道安全锁；随后经 Codex R1/R2 复审收紧：**`stripMainTerms()`** 剔除主品别名后再扫描他品实体、`SWITCH_PRODUCT_TRANSITION_RE` 覆盖无「了」换品过渡句（`讲完 / 说完 / 先放一边 / 切到` 等）、`isCoMentionPairing` 强制要求匹配 `CO_MENTION_PAIRING_RE`、Lock 1 加 `!mentionsMain(text)`、Lock 3 拦截「含主品名 + 同后缀他品名」或带他品名低价句（如「兰花油讲完，山茶油来」「护手霜今天只要19块9」）并立即关闭 45 秒 bridge。
  8. **老款参考价降级与倒数 `321` 屏蔽（`prompts/03-compose-structure-v12.txt` / `ai-structure-priced.mjs` / `product-final-price.mjs`）**：导出 `isPureOldModelReferenceQuote` 自动将误标为 `current` 的纯老款旧价（如「老款68。」）在存在真实 `current` 报价时降级为 `reference`；`product-final-price.mjs` 新增 `COUNTDOWN_TOKEN_RE` / `COUNT_WORDS_RE` 屏蔽「321 / 三二一」并强化 `ANCHOR_CLAUSE_RE` 对「恢复XX」锚点价的过滤。
  9. **整场提速：按 `taskKey` 精准等待 + 并发升至 5 + 01 改 `medium` 推理（`ai-structure-plans.mjs` / `whole-live-pipeline.mjs` / `text-structure.mjs` / `desktop-analysis-services.mjs` / `product-discovery-route.mjs`）**：`structurePlans.wait(target)` 仅等待目标 `taskKey`/任务锁，`whole-live-pipeline` 默认并发由 `3` 提至 `5`；新增 `DEEPSEEK_DISCOVERY_POLICY`（`reasoningEffort: 'medium'`），并保持 `textResultCacheIdentity` 既有缓存兼容性。
  10. **实测发现并顺带修复的《兰花油》独立短促逼单死锁（`ai-structure-order.mjs` / `ai-structure-priced.mjs`）**：当某商品唯一可参选的 `purchase` 候选为不足 1.0 秒且 `<= 4` 字的孤立超短补丁（必触发 `AI_ISOLATED_MICRO_PATCH`）时，导出 `isStandaloneIsolatedMicroPatch(..., { closingOnly: true })`（片尾逼单只认前向 `<= 1200ms` 邻接、不认后向邻接）将其从 `validPurchaseCount` 与 `purchaseEligibleIds` 排除，使其按既定无强催单兜底规则允许以现价/福利合法收尾，同时不影响含正常 `>= 1.0s` 催单的讲解校验。

- **修改与新增文件清单**（不含未跟踪 `.tmp/` 验证脚本与隔离目录，以及交接文件 `docs/HANDOFF-CURRENT.md`）：
  - 修改（24 项）：`apps/desktop/package.json`、`packages/daocut/package.json`、`packages/daocut/studio/ui/src/lib/whats-new.ts`、`packages/daocut/studio/server/approved-prompts.mjs`、`packages/daocut/studio/server/approved-prompts.test.mjs`、`packages/daocut/studio/server/audio-speaker-anchor.mjs`、`packages/daocut/studio/server/desktop-analysis-services.mjs`、`packages/daocut/studio/server/live-analysis.mjs`、`packages/daocut/studio/server/product-discovery-route.mjs`、`packages/daocut/studio/server/product-discovery.mjs`、`packages/daocut/studio/server/product-final-price.mjs`、`packages/daocut/studio/server/scoped-live-cache.mjs`、`packages/daocut/studio/server/speech-granularity.mjs`、`packages/daocut/studio/server/structure-composition.mjs`、`packages/daocut/studio/server/structure-plans.mjs`、`packages/daocut/studio/server/text-structure.mjs`、`packages/daocut/studio/server/ai-structure-order.mjs`、`packages/daocut/studio/server/ai-structure-plans.mjs`、`packages/daocut/studio/server/ai-structure-priced.mjs`、`packages/daocut/studio/server/whole-live-pipeline.mjs`、`packages/daocut/studio/server/upgrade-0294.test.mjs`、`packages/daocut/studio/server/prompts/01-discover-products.txt`、`packages/daocut/studio/server/prompts/02-analyze-speech-curated.txt`、`packages/daocut/studio/server/prompts/03-compose-structure-v12.txt`。
  - 新增（3 项）：`packages/daocut/studio/server/prompts/01-discover-products-v4.txt`、`packages/daocut/studio/server/prompts/02-analyze-speech-curated-v6.txt`、`packages/daocut/studio/server/upgrade-02100.test.mjs`。

- **最终代码后测试、类型检查与构建结果**（全部在清除 `OPENFILM_*` 与隔离 `.tmp/` 环境运行）：
  - `node --test` 全部 16 个核心测试文件（`upgrade-02100.test.mjs`、`approved-prompts.test.mjs`、`rescue-0299.test.mjs`、`rescue-0298.test.mjs`、`rescue-0296.test.mjs`、`upgrade-0294.test.mjs`、`product-discovery.test.mjs`、`product-discovery-route.test.mjs`、`scoped-live-cache.test.mjs`、`structure-composition.test.mjs`、`text-structure.test.mjs`、`ai-structure-priced.test.mjs`、`ai-structure-order.test.mjs`、`ai-structure-plans.test.mjs`、`milestone1-whole-live.test.mjs`、`packages/daocut/studio/ui/src/lib/whats-new.test.ts`）：**258 / 258 全部通过**（`fail: 0`）。
  - `npx pnpm@9.15.9 typecheck`（`shared` + `daocut` server/ui + `desktop` chat/shell）：**通过（退出码 0）**。
  - `npx pnpm@9.15.9 build`（`daocut@0.2.100 build:ui` + `@daocut/desktop@0.2.100 build:shell`）：**通过（退出码 0）**。
  - 全仓 `npx pnpm@9.15.9 test` 隔离实跑归因（R1 修复后、`task-738`）：`@daocut/shared@0.2.5` **20 / 20 通过（fail: 0）**；`daocut@0.2.100` 共 `2537` 项（**2408 通过、104 失败、25 跳过**，退出码 1）。针对 4 组非浏览器/服务端失败独立复跑与源码核对均确认为 `0.2.100` 之前已有遗留（Windows 符号链接 `EPERM`、Playwright 无头浏览器/UI 历史用例、`export-snapshot` 仍按 `0.2.93` 改 5 秒间隔前的 `2000000` 断言、`curated-workflow-integration` 校验 `v7` 旧提示词、`acceptance-1123` 旧状态断言、`shared-analysis-workflow:215` 共享快照不存 `item.details.composition`），未发现 `0.2.100` 引入的新回归。

- **隔离 `11.29` 缓存定向验收与《牡丹籽油》重拼结果**（从 `.tmp/live-1129-client/Projects/11.29` 拷贝至 `.tmp/verify-02100-1129/Projects/11.29`，**0 次 ASR / 01 / 02 调用**）：
  - **离线规则与合并复核（`verify-offline.mjs`，6/6 通过，退出码 0）**：
    - `01 跨窗重拼`：《牡丹籽油》+《纯油护肤品》合并为 1 品 2 段（`[4180..4290]`、`[4303..4407]`），自动跳过中间 22 秒闲聊 `[4291..4302]`；《葡萄籽面霜》3 张同数值 `50ml/50g` 卡片合并为 1 品 3 段。
    - `贵妇膏 W0` 离线重解析 `02` 返回：完整救回 **28/28** 条候选（剥离 `"对比"` 标签）。
    - `葡萄籽面霜` 终价识别：屏蔽倒数 `321` 与「恢复29/89」干扰后，合并后与原卡2均稳定识别为 **`¥29.9`**（不再错显 `¥321` 或 `¥89`）。
    - `黄金多肽眼霜` 离线主讲与视觉对比复查：`chunk0`（20 分钟前）主讲正确锚定 `spk3`、`chunk1`（20 分钟后）正确锚定 `spk1`；前 20 分钟 `62` 条历史候选救回 **`51` 条**，两条「以前这样… / 三天七天十五天拍个照片…」前后对比钩子均恢复参选。
    - `兰花油`：02:20 前后主讲分别锁定 `spk1` / `spk2`，配合 3 道安全锁顺利保留 `59块9` 与 `89一瓶` 报价候选。
    - `肌底液`：历史 round 0 下「老款68。」成功降级为 `reference`，`AI_PRICE_ROLE_UNCONFIRMED` 降为 `0`。
  - **真实 `03`（`deepseek-flash`）自然完结实跑结果（`finish-live03.mjs`）**：
    - **重点《牡丹籽油》（合并《纯油护肤品》后 `__all__` 重拼）**：**8 轮自然 `complete`**，`resolveProductFinalPrice = ¥119`；共产出 **`41` 条**带正式现价方案（`119` 报价覆盖 **`41 / 41 (100.0%)`**、`noPriceSeeding = 0`），覆盖 **`64 / 93` 条候选（68.8%）**；唯一核心定价句「129改价，119，上链接看惊喜，两瓶用一年。」出现 41 次，主体卖点最高仅重复 **`17 / 41 (41.5%)`**（「不会油，一点都不油，虽然是油」）。
    - **《黄金多肽眼霜》**：第 1～13 轮跑完全部 **`51 / 51` 个开头**产出 `49` 条方案后，第 14 轮（`rounds[13]`）因 DeepSeek `HTTP 402` 余额不足停下；随后由 Antigravity 按 `03-compose-structure-v12.txt` 手工组片并经 `validateAiPricedResponse` 100% 校验补完（`status: 'complete'`，标注 `origin: 'antigravity-manual-round'`，0 外部 API 费用），新增 `5` 条高分方案，全品合计 **14 轮全部完结共 `54` 条方案**；覆盖 **`108 / 163` 条候选（66.3%）**；全片任意单句与主体卖点最高重复率均由旧版 `52/56 (92.9%)` 降至 **`18 / 54 (33.3%)`**；前 20 分钟被救回主讲片段用到 **`42` 条不重复片段**，拍照前后对比话术入选 **`15` 次**。
    - **《兰花油》（`__all__` 新逻辑从头实跑）**：**8 轮自然 `complete`**，实跑产出 **`13` 条**方案（`0 -> 13` 真正跑完破零），覆盖 **`43 / 103` 条候选（41.7%）**，主体最高重复 **`8 / 13 (61.5%)`**。
    - **《肌底液》**：2 轮自然完成 **`8` 条**方案（`0 -> 8` 破零，覆盖 `34/104` 条候选，`老款68。` 稳定降级 `reference`，`¥78` 正式现价正常成片）。

- **独立只读 Codex CLI 审查三轮闭环结论与 MCP 状态**：
  - 核查 `~/.gemini/config/mcp_config.json` 与 `~/.gemini/antigravity/mcp_config.json` 中 `codex` 条目均存在且无禁用标记（当前会话未挂载时需在界面刷新 MCP 或新开对话加载）。
  - **R1 初审（`.tmp/verify-02100-1129/codex-review-02100.md`，结论：阻断）** 列出 **2 项 P0 + 4 项 P1**：
    1. **P0 `text-structure.mjs:558 & 634`**：含主品名时跳过他品检测、换品句开启 45s bridge 串品（已通过 `stripMainTerms()`、`SWITCH_PRODUCT_TRANSITION_RE`、Lock 3 拦截修复，并经 R2 补强无「了」换品词 `讲完/说完/先放一边`、强制 `CO_MENTION_PAIRING_RE` 与同后缀他品拦截）。
    2. **P0 `approved-prompts.test.mjs:14`**：提示词契约随 `01-discover-products.txt` 与 `v12` 更新导致 3 项旧断言失败（已改绑 `PREVIOUS_V4_*` / `v8` 历史逐字契约并校验 `0.2.100` 新合同，不覆盖历史 `docs/prompts-review-*` 归档，独立复跑 **`7 / 7` 通过**）。
    3. **P1 `speech-granularity.mjs:234 & 1645`**：各切片单说话人跨切片换 ID 时 `enabled = false` 导致 `isCrossSegmentRescuedHost` 失效（已修复为在 `segments.size >= 2` 时按分片主讲校验 `>= 65%` 时长占比并补回归测试）。
    4. **P1 `ai-structure-order.mjs:47 & 771` & `ai-structure-priced.mjs:547`**：`isStandaloneIsolatedMicroPatch` 同时认前后邻接导致只有后向邻居的 `<1s` 片尾逼单可能引起死锁（已追加 `{ closingOnly: true }` 只认前向 `<= 1200ms` 邻接并补回归测试）。
    5. **P1 `product-discovery.mjs:16`**：`normProductVariant` 无条件将 `ml` 转为 `g`（已收紧 `isSkincareUnitEquivProduct`，并在 R2 复审后移除裸单字 `膏/霜/油/乳` 并加 `NON_SKINCARE_UNIT_RE`，确证 `食用油 / 汽车机油 / 牛奶乳饮料 / 强效洗衣液` 等保持 `500ml != 500g`）。
    6. **P1 `scoped-live-cache.mjs:72 & 112`**：`0.2.100` 兼容读 `0.2.99` 缓存，但 `0.2.99` 严格校验读新字段会报 `409`（通过版本门禁边界守护：全员升至 `0.2.100` 前严禁向 NAS 覆盖写入 `11.29\.daocut-shared`）。
  - **R2 复审（`.tmp/verify-02100-1129/codex-review-02100-r2.md`）**：确认 R1 第 2/3/4/6 项全部 **PASS**，指出同后缀换品变体（`兰花油讲完，山茶油来`）与裸单字 `油/乳/膏/霜`（`食用油/汽车机油/牛奶乳饮料`）两处残留；修复并补测后经 **R3 复审（`.tmp/verify-02100-1129/codex-review-02100-r3.md`）** 独立复测全部 **PASS**，无新增 P0/P1（仅余严格只读沙箱无法 `mkdtemp` 的 P2 测试环境限制），最终判定：**可以放行**。

- **2026-12-01 `0.2.100` 公司内网更新通道正式发布（基于提交 `fe6ec9f`）**：
  - 使用 `build-daocut.mjs --nsis --resume=apps/desktop/.release/win-x64-1795843038298` 构建安装包（输出目录 `apps/desktop/.release/win-x64-1795843038298/out-1796114784818`，`ASAR integrity: verified`，包内抽检确认 `0.2.100`、`01-v4`/`02-v6` 提示词及 Codex R1-R3 修复生效）。
  - 已将原线上 `0.2.99` 清单备份至 `.tmp/latest.before-employee-2100.yml`，调用 `publish-lan-update.mjs` 发布至 `D:\Daocut\CompanyData\updates\win\x64` 并经 HTTPS（`https://192.168.10.32:4715/updates/win/x64`，CA 取自工作树构建目录 `company-profile.json`）逐字节与 SHA-512 校验（回执 `.tmp/release2100-https-verified.json`）：
    - `latest.yml`：`355` bytes，HTTP `200`，`byteExact: true`，SHA-512 `cHRO/4C9UhQFIloh0FCQl6S+UHfuvEMylg46jkotByRdE+2bE2UGqpaZ7Qw7fo0ddV6bW81V2o+plWx0PbluYg==`；
    - `Daocut-Setup-0.2.100-x64.exe`：`282,461,694` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `XV4HkyQ3aPgvJMd5Rr0JpG+tOxUV/ezDt00WzsN4dL7jmzWwG3EOSEu9FUkgK+Mh/uhHj8xRbuBtjhDYShXGAg==`；
    - `Daocut-Setup-0.2.100-x64.exe.blockmap`：`295,433` bytes，HTTP `200`，`matchLocal: true`，SHA-512 `uAqzNGoM3HR1M97l1eDLe3SuolBfor7801hKQ7Oel1PFH6/LUQG5a6ZqYBJi+PVU/SSm2XQ0z4xy1VX36yrxEQ==`。

- **红线边界保持状态**：
  - 经用户确认提交并发布 `0.2.100` Windows NSIS 安装包至内网更新通道；仍未做界面手动合并商品卡、未推送远端（`git push`）、未读写 `D:\Daocut\CompanyData\company.sqlite`、`D:\Daocut\App\resources\company-profile.json`、`D:\OpenFilm\` 或 `.tmp/live-1129-client/`，且未向 NAS 覆盖写入 `11.29\.daocut-shared`（如需向共享盘发布含新字段的结果，需先提醒对应拉取端升级至 `0.2.100`）。

## 2026-11-29 0.2.99 质量门控、悬念钩子承接、无报价纯种草与整场复用 ASR 升级

分支 `feat/whole-live-pipeline-0.2.91`，基于 `e99c151`，版本升至 `0.2.99`（覆盖 `packages/daocut/package.json`、`apps/desktop/package.json` 及五语种 `studio/ui/src/lib/whats-new.ts`）。按用户要求在现有提示词与流程上做最小外科手术式升级，严格避免重跑已确认 ASR / 不产生额外外部计费请求与未授权发布。

- **6 项核心升级内容**：
  1. **02 脏卖点拦截（`prompts/02-analyze-speech-curated.txt` / `speech-granularity.mjs` / `ai-structure-order.mjs`）**：新增 `isNonSellingPointCareOrSchedule` 与 `AI_ORDER_NON_SELLING_POINT`，严格屏蔽“不能机洗 / 必须干洗 / 水温别超25度”等负面洗护警示以及“明天来 / 明天给你上 / 删链接”等场次排期预告被误标为 `卖点`（`core`）；同时放行“机洗不变形 / 机洗不会掉”等正向耐洗卖点。
  2. **前倾凑近镜头误判低头修复（`lightweight-visual-tags.mjs`）**：微调 `VLM_COLLAGE_SYSTEM_PROMPT` 第 4 条（区分正视互动/手势前倾与低头玩手机/不看镜头），并在本地 RGB 兜底 `classifyLocalRgbVisual` 新增 `wideUpperSkin`（`x: 0.08..0.92, y: 0.12..0.58`）判断，解决如 `011 一码通内衣` 前倾手势交互被顶部窄框肤色占比过低误标为 `head_down_reject` 的问题，同时保留全暗无正脸画面的 `head_down_reject` 拦截。
  3. **悬念/价格对比钩子第 2 刀即时承接 vs 独立钩子共存（`prompts/03-compose-structure-v12.txt` / `ai-structure-order.mjs` / `ai-structure-priced.mjs`）**：导出 `isSuspenseOrAnchorContrastHook`，允许第 1 刀抛出铺垫/参考价悬念（如保温杯“我前两天刚买了一个这种口袋杯，花我135。”）在 `clips[1]`（第 2 刀）紧跟真实报价/福利揭晓而不触发 `AI_MISPLACED_OFFER_OR_PRICE`，并给予 `hookImmediateReveal`（`+25` 排序加分）；同时对自带闭环高冲击力的独立钩子（如 `007` “你卖这个裤子卖39，我生意还干不？”）保持原自由顺排能力。
  4. **无报价·纯种草版结构模式（`prompts/03-compose-structure-v12.txt` / `ai-structure-priced.mjs` / `structure-workspace.ts` / `StructureWorkspace.tsx`）**：导出 `isEligibleNoPriceSeedingLecture`，仅在整场上下文无 `current`/`future` 成交价、讲解时长 `>= 60s`、至少 2 个合格卖点且不含下播/待定破价试探词时开放无价种草成片（`noPriceSeeding: true`，UI 标琥珀色「无报价·纯种草版」徽章，且默认全选 `usablePlans` 自动排除）；对漏出参考价（`AI_PRICE_NOT_CURRENT`）、不足 2 卖点（`AI_SEEDING_INSUFFICIENT_CORES`）、短片（`< 60s`）及试探/下播预告（如 `026 口红 24s`、`黄金裤 42s`、`羊毛外套` 准备下播）一律严格拦回。
  5. **整场永久复用 ASR、分阶段实时进度条与退除“0 条硬重跑”（`whole-live-pipeline.mjs` / `StructureWorkspace.tsx` / `ProductPanel.tsx`）**：从 `RESET_FILM_ENTRIES` 移除 `product-transcripts` 使整场重跑永久复用已有转写（文案同步更新为「复用转写重新分析」）；移除 `processProduct` 外层强塞的 `autoRescue` 1 次硬补拼循环及前端重复「一键补拼」按钮，保留只读 `pricedZeroPlanAudit` 与商品卡诊断原因；在全片工作流按钮下方新增分阶段实时进度条（`转写 · 拆品 · 话术与画面 X/Y · 拼结构 X/Y · 已出 N 条`）。
  6. **候选片段默认收起为收缩栏（`ProductPanel.tsx`）**：将 `<section aria-label="候选片段">` 改为带 `aria-expanded` 的折叠收缩栏，默认收起（`localStorage` 键 `daocut.candidatesPanelOpen`），点击「查看已有分析」时自动展开。
- **本阶段本地隔离验证结果**（均清除 `OPENFILM_*` 环境变量后在隔离 `.tmp/` 运行，未调用外部付费 LLM API，未发布安装包）：
  - `node --test` 全套 10 项测试文件（`rescue-0299.test.mjs`、`rescue-0298.test.mjs`、`rescue-0296.test.mjs`、`upgrade-0294.test.mjs`、`ai-structure-priced.test.mjs`、`ai-structure-order.test.mjs`、`structure-composition.test.mjs`、`structure-local-plans.test.mjs`、`milestone1-whole-live.test.mjs`、`whats-new.test.ts`）：**108 / 108 全部通过**（`fail: 0`）。
  - `npx pnpm@9.15.9 typecheck`（`shared` + `daocut` server/ui + `desktop` chat/shell）：**通过（退出码 0）**。
  - `npx pnpm@9.15.9 build`（`daocut@0.2.99 build:ui` + `@daocut/desktop@0.2.99 build:shell`）：**通过（退出码 0）**。
  - **UI 体验补修（`whole-live-pipeline.mjs` / `structure-workspace.ts` / `StructureWorkspace.tsx`）**：仅让「全选全部方案 / 全选筛选结果」排除 `noPriceSeeding`，允许人工单独勾选并导出纯种草方案；整场拆品完毕即持久化 `totalProducts` 防止进度条分母在并发期间涨跌、完成后展示 `100%` 完成摘要，并将已有整场分析的主按钮文案更新为「重新分析（复用转写）」（`rescue-0299` / `rescue-0298` / `milestone1-whole-live` 15/15 复核通过，`typecheck` 与 `build` 退出码 `0`）。
  - **02 提示词向后兼容（`prompts/02-analyze-speech-curated-v5.txt` / `approved-prompts.mjs` / `text-structure.mjs` / `live-analysis.mjs`）**：把 `0.2.98`（`e99c151`）原版 `02` 提示词保留为 `PREVIOUS_V5_*` 历史识别版本，确保升级到 `0.2.99` 后既有 `0.2.98` 话术分析缓存保持 `status: 'complete', stale: false` 可直接供 `03` 复用，不会误触发整场话术失效。
  - **11.24 隔离真实 `03`（`deepseek-flash`）7 品抽检 + 052 收尾拦截加固（`ai-structure-priced.mjs` / `rescue-0299.test.mjs`）**：
    - 在零修改 `.tmp/e2e-real-1124` 与生产目录前提下拷贝隔离副本跑完 `03`：`017 微喇加绒裤` `0 -> 5`（全部 `noPriceSeeding: true`，0 参考价泄漏）、`022 妆前隔离乳` `0 -> 5`（全部 `noPriceSeeding: true`，0 参考价泄漏）、`025 保温杯` 输出 `8` 条（命中 `hookImmediateReveal: true` 悬念即时承接）、`007 微喇加绒裤` `13 -> 16` 条；反例 `024 口红` `0` 条、`056 黄金裤` `0` 条；实测同时抓出 `052 羊毛外套` 因真实原话用「一会等我敏姐来了给你们报价 / 明天买行吗」收尾导致误出 `33` 条无价种草方案，已将 `等.{0,10}报价|报价.{0,8}等你|明天买|明天再(?:买|播|来)|你们累了吧` 补入 `SEEDING_REJECT_TEASER_RE` 与 `hasAbortedPriceTeaseWithoutCurrent`，随后在 `017/022/052/056` 真实输入重放与 `羊毛大衣`（`AI_ORDER_NON_SELLING_POINT` 命中「不能机洗」）离线校验全部通过（`55/55` 单元测试 + `typecheck` + `build` 均退出码 `0`）。
  - **11.27 整场新工程空占位商品误报 409 修复（`whole-live-pipeline.mjs` / `StructureWorkspace.tsx` / `rescue-0299.test.mjs`）**：
    - 实跑 `P:\往期录播\小米直播素材\11.27整场\11.27.mp4` 点火时发现新建空白工程默认自带 1 个未拆品空占位商品（`intervals: []`、无 `discoveryApplied`/`manualEdits`），导致 `inspectExisting` 与前端 `localHasData` 误判 `productCount = 1` 并弹出 `WHOLE_LIVE_EXISTING_DATA` 409 拦截。已收紧 `hasRealProducts` 判定（需存在 `intervalCount > 0`、`discoveryApplied`、`manualEdits` 或多商品才计入已有成果），补入回归测试 `0.2.99 #7`（`rescue-0299` + `milestone1-whole-live` 11/11 全通过，`npx pnpm@9.15.9 typecheck` 与 `build` 退出码 `0`）。
  - **11.27 实跑 4 项根因补丁（`structure-plans.mjs` / `ai-structure-priced.mjs` / `speech-granularity.mjs` / `ai-structure-variants.mjs` / `whole-live-pipeline.mjs` / `rescue-0299.test.mjs`）**：
    - **1) `PRIVATE_CANDIDATES` 公共视角误杀**：`structure-plans.mjs` 在 `visibility === 'shared'` 下对未修改的 `physicalCut`（`split-and-excised` / `word-trimmed`）同样校验 `savedAttempt` 与 `baseline` 原始切点记录，将其安全置入 `excluded` 跳过而不再误报“话术原话或起止时间与公共底稿不同”（人工篡改原话仍严格触发 `PRIVATE_CANDIDATES`）。
    - **2) 有价品误退化纯种草 & 主讲报价救回**：`ai-structure-priced.mjs` 在 `isEligibleNoPriceSeedingLecture` 增加对原始 `candidates` 与 `semanticReview.entries` 中 `current`/`future` 报价的硬拦截，杜绝有实价品因前置筛选退化成无价纯种草；`speech-granularity.mjs` 扩展 `isHostHighEnergyClaim` 匹配「直接给你干/拍/上 XX」「今天刷新去拍」「谈到了 X 元」及带现价标注的独立实价口播。
    - **3) 3D 分组变体兼容 & 报错透传**：`ai-structure-variants.mjs` 新增 `normalizeVariantPlans`，安全展平严格合法的 `string[][][]` 三维分组数组并保留畸形对象拦截；`whole-live-pipeline.mjs` 优先读取 `AI_STRUCTURE_FAILED` 真实失败原因，不再被 `issues[0]` 信息性提示遮盖。
    - **4) `shared` 模式透传已计算视觉标签**：`structure-plans.mjs` 向 `engineInput.localVisualTags` 开放 `lightVisualTags` 供主讲视觉核验与低头拦截，同时保持 `shared` 模式不写入 `localVisualHash`（兼容既定缓存键与 `upgrade-0294` 约束）。
    - **验证**：10 套服务端测试（`rescue-0299`/`rescue-0298`/`rescue-0296`/`upgrade-0294`/`milestone1-whole-live`/`live-analysis`/`structure-local-plans`/`ai-structure-priced`/`ai-structure-order`/`ai-structure-plans`）**161/161 全部通过**，`npx pnpm@9.15.9 typecheck` 与 `npx pnpm@9.15.9 build` 均退出码 `0`。
  - **2026-11-30 `shared` 视觉键兼容修复（提交 `3160ffc`）、`11.27整场` 零重分析补拼与全员共享缓存发布终验**：
    - 修正 `30c28e7` 在 `visibility === 'shared'` 下向 `engineInput` 写入本机 `lightVisualTags` 导致的公共 `taskKey` 偏移问题（`structure-plans.mjs` 与 `rescue-0299.test.mjs` `#8`），恢复 `7` 组服务端测试 **142/142** 通过、`typecheck` 与 `build` 退出码 `0`。
    - 对受影响商品在不重跑 ASR / 01 / 02 前提下补跑 `03` 拼结构：首轮救回 `羊毛裤`（70 条）、`米仓好物东北老式麻辣烫`（36 条）、`米仓好物卫生纸`（25 条）、`牛奶裤`（10 条）、`清洁膏`（43 条）、`兰花油`（12 条）；充值后补齐其余 12 品（`12/12 complete`，`面霜` 44、`定制牛翻绒鞋` 38、`奶茶裤` 22、`棉马甲` 22、`苏力羊毛狐狸毛领大衣` 20、`绿宝石95羽绒服` 17、`安睡裤` 16、`小羊裤` 14、`气球裤升级版` 7、`羊毛袜` 7、`加厚绒裤` 3，零 `noPriceSeeding`）。
    - 全量发布 `11.27整场` 共享缓存（`P:\往期录播\小米直播素材\11.27整场\.daocut-shared`）：`taskKey = 88db22e19a5c318ee961d977b6391d5037e078d4d4b540228fbba99511b806a8`，`published = true`，`requestCount = 0`，`coverage = { products: 50, intervals: 62, selectedProducts: 50, plans: 627, candidates: 2259 }`（`35/50` 品有成片方案，较修复前 `262 -> 627` 净增 `365` 条）。
    - 使用完全空白且无模型 Key 的隔离客户端（`DAOCUT_DESKTOP_FLAVOR=bench`，`.tmp/clean-reader-1127-0299`）打开 `P:\往期录播\小米直播素材\11.27整场`（`11.27.mp4`），`live-folder`、`live-project`（`sharedRead.requestCount = 0`，`warnings = []`）及逐品 50 张卡全部回读 `status = "complete"`、`requestCount = 0`，完整恢复 **50 品 / 62 段 / 2,259 条候选 / 627 条方案**（`苏力羊毛狐狸毛领大衣 = 20 / ¥999`、`加厚绒裤 = 3 / ¥59`）。
    - 同日补齐全盘遗漏的 7 个可拼商品（`打底衫` 46 条、`气球裤升级版` 主卡 27 条、`波儿边的打底裤` 20 条、`加厚外套` 19 条、`驼绒裤` 14 条、`过膝袜` 2 条、`品牌保暖套装` 1 条，新增 `+129` 条），经 `publish-scoped-live-cache (expansion: true)` 单调扩展发布至 `taskKey = 76a250211af2e3dd899dcd6099f6457bade65313e94945df66a9ad6321ae1814`，`coverage = { products: 50, intervals: 62, selectedProducts: 50, plans: 756, candidates: 2259 }`（`42/50` 品有方案，其余 8 品为短片/归属未确认/无现价残品）；既有空白隔离端（`lRRTN17FKTS1`）无损无缝升级到 **756 条**（`requestCount = 0`，`warnings = []`，两张 `气球裤升级版` 分别恢复 `27` 条 `¥69.9` 与 `7` 条 `¥98`）。
- **2026-11-30 `0.2.99` 公司线上更新通道正式发布（基于提交 `3160ffc` / `b73c496`）**：
  - 使用 `build-daocut.mjs --nsis --resume=apps/desktop/.release/win-x64-1795843038298` 构建最新安装包（输出目录 `apps/desktop/.release/win-x64-1795843038298/out-1796002464304`，`ASAR integrity: verified`），核验暂存 `structure-plans.mjs` 包含 `fromSharedBaselineCut` 与 `visibility !== 'shared' && savedAnalysis?.lightVisualTags` 全部修复。
  - 已将原线上 `0.2.98` 清单备份至 `.tmp/latest.before-employee-299.yml`，调用 `publish-lan-update.mjs` 发布至 `D:\Daocut\CompanyData\updates\win\x64` 并经 HTTPS（`https://192.168.10.32:4715/updates/win/x64/latest.yml`，使用 `company-profile.json` 公钥证书校验）逐字节与 SHA-512 核验（回执 `.tmp/release299-https-verified.json`）：
    - `latest.yml`：`352` bytes，SHA-512 `EeHtC/arid5a8y9aaK909K2Blf0m0aw5E9+YfkCr3DwQP26EWJCnYc7sQBfPPKzL9LAw8VZfHnZIQZpQjvmX3g==`（与本地逐字节一致）；
    - `Daocut-Setup-0.2.99-x64.exe`：`281,088,195` bytes，SHA-512 `ksjGZ7mMPjHMPuyk4iefsZOOqErxxDD9Jahy2JBRCeNixTwe/0Xdafp+FZnvcSC+1oXaLRBsVGL5Z8YF/N7xsg==`；
    - `Daocut-Setup-0.2.99-x64.exe.blockmap`：`293,006` bytes，SHA-512 `se52ciVf38R8QCBCqHP3miZ+vpFyvW9uUG6+48vpYdbce9WMCbVD6oSTra/VNEyyKAGD2Er6Tz/IXTEz/JWblg==`。

## 2026-11-28 0.2.98 根因修复（主讲声纹误杀 / 短句粘合 / 顺排自愈）、有价零方案工作流闭环与全量定向 03 放量发布

分支 `feat/whole-live-pipeline-0.2.91`，基于 `9dba17f`，版本升至 `0.2.98`（覆盖 `packages/daocut/package.json`、`apps/desktop/package.json` 及五语种 `studio/ui/src/lib/whats-new.ts`）。按用户要求跳过 Codex CLI，以全套单元测试、工作区类型检查/构建、双场全量定向 `03` 实测、NAS 核验及隔离空白客户端零请求回读完成全链路验收。

- **两大根因修复与“有价未出片”工作流闭环**：
  1. **根因 1：不再把画面核验通过的主讲人当场外助播误杀（`speech-granularity.mjs` / `structure-composition.mjs` / `ai-structure-order.mjs` / `ai-structure-priced.mjs`）**：导出 `isVisuallyVerifiedHostSpeech` 与 `isHostConfirmedSpeech` 替代仅限高能词的 `isHostHighEnergyClaim`，允许单说话人换麦位拆分且画面审片明确通过（非 `visualReject`、非 `non_host_or_offscreen`）、不含 `OFFSCREEN_EXCLUSION_RE` 排外词及阻塞复核说明的候选恢复参选；同时放宽单说话人情绪钩子在 `classifyCandidateSpeaker` 的误判。
  2. **根因 2A：`<1.0s` 唯一收尾逼单与中段短句自动粘合 + 冗余碎句安全剔除（`speech-granularity.mjs` / `ai-structure-order.mjs`）**：`healSemanticBreathingBlocks` 支持 `<1.0s`（`<=4` 字）收尾 `purchase` 短句（如 `011 一码通内衣` `690ms` “抓紧时间。”）与其紧邻（`<=1.5s`）`price`/`offer` 报价句粘合，并将中段 `<1.0s && <=4` 字短句升级为 `preItem`/`nextItem` 双向紧邻粘合（`price` 放宽至 `<=1.5s` 并优先绑定非 Stage ③/④ 冲突句，救回 `041 微喇加绒裤` `"149。"`），同时允许满足因果锁的冗余非报价超短补丁安全剔除。
  3. **根因 2B：`11.25 #14 挂挡内衣` 替代报价校对解封（`ai-structure-priced.mjs`）**：导出 `canAdmitUnmarkedCurrentQuote` 并在 `checkedPrices` 支持 `02` 仅标 `钩子` 但原话含明确现价数字且被 `superseded.replacedBy` 引用的候选（解封 `¥58 -> ¥39`）。
  4. **根因 2C：`AI_INTERLEAVED_TIME_JUMP` Stage ③ 自动合并顺排自愈（`ai-structure-order.mjs`）**：在保持 `stage3Clips.length === 3` 原有逻辑同时，对 `stage3Clips.length >= 4` 支持同卖点块就近合并并按原片时间重排（严格校验 `requiresSafe`、`causalPrefixSafe`、`trailingBecauseSafe`、`atomicPairSafe`、`demoPromiseSafe` 与 `!hasStage3JumpViolation`）。
  5. **“有价未出片”工作流闭环（`product-final-price.mjs` / `product-analysis.mjs` / `ai-structure-plans.mjs` / `whole-live-pipeline.mjs` / `ProductPanel.tsx` / `studio/ui/src/lib/product-analysis.ts`）**：新增 `summarizeZeroPlanBlockers` 与 `computeProjectPlanAudit` 并随 `product-analysis` 接口下发 `planAudit`；`ai-structure-plans.mjs` 新增 `collectFeedbackForOpenings` 与 `extraFeedback` 传递；`whole-live-pipeline.mjs` 对有价 0 方案品自动触发 1 次带卡点反馈的 `fillMissingOpenings` 补拼并输出 `pricedZeroPlanAudit`；前端 `ProductPanel.tsx` 顶部新增「全部 / 待复核·有价0方案」筛选胶囊、人话卡点原因条与一键 `补拼` 入口。
- **双场定向 `03`（`deepseek-flash`）全量放量实测（严禁重跑 ASR / 01 / 02 / 视觉）**：
  - **11.24 整场（`464 -> 608` 条，+144 条，6,722 刀，459 闭环，233 五段，NAS 63 文件/15 变更 SHA-256 一致）**：
    - `#11 一码通内衣`：`0 -> 8`（`status: priced`）；
    - `#41 微喇加绒裤`：`1 -> 18`（`¥149`）；`#50 虾肉`：`5 -> 11`（`¥29.9`）；`#16 素维打底衫`：`3 -> 8`（`¥59`）；`#25 保温杯`：`1 -> 12`（`¥79`）；`#18 瘦瘦裤`：`5 -> 51`（`¥149`）；`#42 小弯刀加绒裤`：`2 -> 17`（`¥89`）；`#07 微喇加绒裤`：`2 -> 13`；`#10 羽绒服`：`5 -> 12`（`¥240`）；`#44 加厚针织连帽外套`：`5 -> 18`（`¥99`）；`#48 双头快充线`：`4 -> 9`（`¥28.8`）。
    - 8 个硬控 0 方案对照（`017/022/024/026/052/053/054/056`）全部严格保持 **0** 条，`isScopedLiveCacheExpansion === true`。
  - **11.25 整场（`496 -> 557` 条，+61 条，共 11 次 `03` 请求，6,571 刀，380 闭环，214 五段，NAS 76 文件/11 变更 SHA-256 一致）**：
    - `#14 挂挡内衣`：`0 -> 8`（仅 1 次 `03` 请求，`¥39`）；
    - `#02 刺绣加绒牛仔裤（配植绒腰带）`：`4 -> 37`（4 次请求，`¥139`）；
    - `#06 南极人羊毛无痕保暖裤`：`4 -> 18`（4 次请求，`¥29.9`）；
    - `#13 小神贴打底衫`：`4 -> 10`（2 次请求，`¥38`）；
    - `#21 驼绒裤（男款）` 假实验对照严格保持 **0** 条（`待核价`），`pricedZeroAudit: []`，`isScopedLiveCacheExpansion === true`。
- **全量验证门禁、`0.2.98` 内网发布与空白客户端零请求回读终验**：
  - 最终代码后 `npx pnpm@9.15.9 typecheck` 零错，`npx pnpm@9.15.9 build` 通过（`daocut@0.2.98`、`@daocut/desktop@0.2.98`），12 套单元测试（含 `rescue-0298.test.mjs`、`rescue-0296.test.mjs`、`upgrade-0294.test.mjs`、`ai-structure-priced.test.mjs`、`ai-structure-order.test.mjs`、`ai-structure-plans.test.mjs`、`existing-analysis-publication.test.mjs`、`structure-composition.test.mjs`、`structure-local-plans.test.mjs`、`text-structure.test.mjs`、`product-analysis.test.mjs`、`whats-new.test.ts`）**200/200** 全部通过。
  - Windows NSIS 安装包构建完成（`ASAR integrity: verified`，输出目录 `apps/desktop/.release/win-x64-1795843038298/out-1795866547804`），原 `latest.yml` 已备份至 `.tmp/latest.before-employee-298.yml`，已发布至 `D:\Daocut\CompanyData\updates\win\x64` 并经 HTTPS（`https://192.168.10.32:4715/updates/win/x64/latest.yml`）校验：`Daocut-Setup-0.2.98-x64.exe`（`278,341,560` bytes，SHA-512 `dYoeQxluz7Nzz974U6Ai/vkaYnRG6yEkJTJrmf4v2gqISZH4hTeKkEx/nyGKVTaAhXvpSF2xJoziwMqHF8P9Kw==`）及 `.blockmap`（`290,536` bytes，SHA-512 `aNgDtDBCPmWlqWNVdyK42hp2H2V+P4hjEYxkjlrzjqk4zV3WjhIPRcAl5BLREMwTXYZbgYxr9BbLjzY+4VuBpQ==`）一致。
  - 公共共享缓存单调扩展发布（`.tmp/local-client-0298`，`requestCount: 0`）：
    - `11.24整场`：`taskKey = 1f54081858b5fc7eeaebdb63bd9230c7f21411dc01d6c355d0b0df52c19e51dc`，`coverage = { products: 57, intervals: 67, selectedProducts: 57, plans: 608, candidates: 2447 }`。
    - `11.25最新分析`：`taskKey = 3fefe2ce14e505ca1876381efdb512eae5a12e83a60b413776be2276a29bbdef`，`coverage = { products: 22, intervals: 31, selectedProducts: 22, plans: 557, candidates: 1547 }`。
  - **空白隔离客户端终验（`.tmp/clean-reader-unauth-0298` & `.tmp/clean-reader-0298`，0 模型请求）**：未登录只读挂盘双场均返回 `200 ready`（无 `409`）；已登录空白端回读 `11.24` 完整恢复 `57` 品 / `608` 条方案 / `6,722` 刀（`一码通内衣 = 8`、`微喇加绒裤 = 18`、`瘦瘦裤 = 51`，8 个 hard-zero 均为 `0`，`finalPrices` / `planAudit` / `exportHistoryOk: true` 全通过），`11.25` 完整恢复 `22` 品 / `557` 条方案 / `6,571` 刀（`挂挡内衣 = 8 / ¥39`、`刺绣加绒牛仔裤 = 37 / ¥139`、`南极人羊毛无痕保暖裤 = 18 / ¥29.9`、`小神贴打底衫 = 10 / ¥38`，`驼绒裤（男款） = 0 / 待核价`，`exportHistoryOk: true`）。

## 2026-11-28 0.2.97 永久根因修复、7 品定向 03 救援与上线

分支 `feat/whole-live-pipeline-0.2.91`，源码提交 `b4371fa` + `b2a569d`，版本升至 `0.2.97`（覆盖 `packages/daocut/package.json`、`apps/desktop/package.json` 及五语种 `studio/ui/src/lib/whats-new.ts`）。应用户指示（Codex 额度耗尽），本轮跳过 Codex CLI 只读审查，改为单元测试、类型检查、前后端构建与隔离客户端实测验收。

- **6 项永久性根因修复与批次审计（防未来直播场次再次误杀有价零方案商品）**：
  1. **同话术合窗去重不再误标冲突（`text-structure.mjs`）**：导出 `mergeCompleteSpeechDuplicate`，仅比较核心语义标签 `subject.kind` / `price.kind` 并合并 `evidence` 数组，不再因 `evidence`/`contextEvidence` 索引数组差异做 `JSON.stringify` 比对并误标 `'同一话术在分窗结果中的商品归属不一致'`；导出排除式 `isBlockingReviewNote`（放行 `'仅依据 ASR|未检查原音及画面|库存还是名额|现场操作指令|数量关系不明确|对比基准'` 等提示性说明，保留 `'待核对尺码'` 等显式阻塞标注）并在 `completeSpeechDetails` 中生效。
  2. **兼容历史虚假冲突升级且不越权覆盖人工编辑（`structure-plans.mjs`）**：新增 `isLegacyDuplicateConflictUpgrade`，当 `visibility === 'local'` 且精确 `canonicalCandidate` 未命中时，仅当唯一差异是移除了 `0.2.97` 前误标冲突注释（`同一话术在分窗结果中的商品归属不一致` / `价格归属不一致`）且 `composition.status` 由 `pending` 升为 `confirmed`（`evidence` 为超集）时无损升级匹配；任何真实人工改动（台词、标签、角色等）仍严格触发 `PRIVATE_CANDIDATES`。
  3. **中文数字口播报价识别、高能切入声纹保护与自纠正则收紧（`speech-granularity.mjs`）**：`hasNumericPriceDigit` 识别独立/开拍中文数字（`五十九。`、`五十八上。五十八。`、`十九块九`、`一块。一块。`，排除 `一块儿`）；`classifyCandidateSpeaker` 避免将单说话人情绪化高能切入误判为 `offscreen_assistant`；扩展 `HOST_HIGH_ENERGY_CLAIM_RE` 与 `HOST_HIGH_ENERGY_SIGNAL_TEXT_RE`（`offscreen_assistant` 排外句与 `visualReject` 仍一票否决）；收紧 `SELF_CORRECTION_RE`，防止 `'哎呀，好穿到没朋友，改价39块九。'` 这类赞美开场被误判为口误更正（`AI_UNCORRECTED_MOUTH_SLIP`）。
  4. **灵活收口下无显式逼单与明确现价提权/提示性挂起解锁（`structure-composition.mjs` / `ai-structure-priced.mjs`）**：导出 `isRescuableAdvisoryPendingPrice` 并解除旧缓存中性化挂起报价及显式现价卡死；`aiComposition && input.flexibleClosing` 下只要已有 `offer` 或 `price` 原子即不再因前置 `MISSING_PURCHASE` 锁死拼结构入口；新增 `canPromoteReferenceToCurrent`（四重硬门禁：含明确数字与开拍/上链接词、无锚点参考词、无未来预测词、具备 `cueRange` 依据）。
  5. **批次有价零方案显式审计（`product-final-price.mjs`）**：导出 `findPricedZeroPlanProducts(analysis, finalPrices, plansByProductId)`，在批量交付与救援后主动高亮有确认成交价或现价候选但方案数为 0 的异常品。
- **7 品定向 `03` 救援实测结果（0 次 ASR / 01 / 02 / 视觉调用，共 17 次 `deepseek-flash` `03` 请求）**：
  - **11.24 场（`459 -> 464` 条，+5 条，4,960 刀，331 闭环，158 五段）**：
    - `#4 艾地苯面霜`：`0 -> 2`（2 次 `03` 请求，`待核价`）；
    - `#16 素维打底衫`：`0 -> 3`（由 Fix 2 `isLegacyDuplicateConflictUpgrade` 解除 `PRIVATE_CANDIDATES` 阻塞后 2 次 `03` 请求出片，`¥59`）；
    - `#11 一码通内衣`：保持 `0`（`¥39.9`；整段 31 条合格候选中唯一 `purchase` 句 `'抓紧时间。'` 仅 `690ms`/4 字被 `AI_ISOLATED_MICRO_PATCH` 拦截，`'上链接，39块9，买完了跟我说一声'` 因公屏互动垫话降级）；
    - 8 个对照/残品（`017/022/024/026/052/053/054/056`）全部严格保持 **0** 条；已重跑 `build-independent-delivery.mjs` 并同步 NAS `11.24整场` 63 份交付文件（6 份变更，SHA-256 校验通过）。
  - **11.25 场（`465 -> 496` 条，+31 条，5,825 刀，333 闭环，192 五段）**：
    - `#7 小腿袜`：`0 -> 9`（2 次 `03` 请求，`¥19.9`）；
    - `#11 全羊毛马甲（女款）`：`0 -> 18`（4 次 `03` 请求，`¥59`）；
    - `#12 全羊毛马甲（男款）`：`0 -> 4`（2 次 `03` 请求，`¥59`）；
    - `#14 挂挡内衣`：保持 `0`（2 次 `03` 请求，原声存在 58 元与 39 元改价指向歧义未通过替代报价校对，`finalPrice = 待核价`；`findPricedZeroPlanProducts` 返回空数组 `[]`）；
    - `#21 驼绒裤（男款）` 假实验对照严格保持 **0** 条；已同步 NAS `11.25最新分析`（含 `full-live-results.json`、`full-live-summary.txt`、`11.25-拦截返看.html`、逐品 JSON 及 `ai-structure-plans` 日志，共 73 份文件，11 份变更，SHA-256 校验通过）。
- **测试门禁、`0.2.97` 内网发布与空白客户端零请求回读验收**：
  - 提交 `b2a569d` 后实测 8 个专项套件 `node --test`（`rescue-0296.test.mjs`、`upgrade-0294.test.mjs`、`ai-structure-priced.test.mjs`、`ai-structure-order.test.mjs`、`existing-analysis-publication.test.mjs`、`structure-composition.test.mjs`、`structure-local-plans.test.mjs`、`whats-new.test.ts`）**108/108** 全部通过，`npx pnpm@9.15.9 typecheck` 零错，`npx pnpm@9.15.9 build` 通过（`daocut@0.2.97`、`@daocut/desktop@0.2.97`）。
  - Windows NSIS 安装包构建完成（`ASAR integrity: verified`，输出目录 `apps/desktop/.release/win-x64-1795843038298/out-1795852919883`），已备份原 `latest.yml` 至 `.tmp/latest.before-employee-297.yml` 并发布至 `D:\Daocut\CompanyData\updates\win\x64`。经 HTTPS（`https://192.168.10.32:4715/updates/win/x64/latest.yml`）校验：`Daocut-Setup-0.2.97-x64.exe`（`276,940,918` bytes，SHA-512 `7njcktQcN+CqB0PKd5X/5xY7YAi5k6SPS79lGGmB7z6rsRiB0VXqSfSLWFIv6JPLaYaOOBcrVmQ8lPZMWXNFGA==`）与 `.blockmap`（`289,453` bytes，SHA-512 `cgLNHDt5RaRHRXmbyLoL/yFKVcmv3p8bTZ5Oe6MMEdwbsgNO3KnsaicRK2TkZXxluTXQqDETxC0aUNszneGDRQ==`）全量一致。
  - 公共共享缓存单调扩展发布（`.tmp/local-client-0297`，`requestCount: 0`）：
    - `11.24整场`：`taskKey = 434e337da75918f221ae66860e13f8b39da817f65b38d689e6f0b982eb76944a`，`coverage = { products: 57, intervals: 67, selectedProducts: 57, plans: 464, candidates: 2447 }`。
    - `11.25最新分析`：`taskKey = 11bf6a0ee3a47a65cd69732c937aaeaeb117b8de156ef39ed588c740f14019c3`，`coverage = { products: 22, intervals: 31, selectedProducts: 22, plans: 496, candidates: 1547 }`。
  - **空白隔离客户端终验（`.tmp/clean-reader-unauth-0297` & `.tmp/clean-reader-0297`，`0` 模型请求）**：未登录挂盘双场均返回 `200 ready` + 只读提示（无 `409`）；已登录空白端回读 `11.24` 完整恢复 `57` 品 / `464` 条方案 / `4,960` 刀（`艾地苯面霜 = 2`、`素维打底衫 = 3 / ¥59`，8 个 hard-zero 均 `0`，`exportHistoryOk: true`），`11.25` 完整恢复 `22` 品 / `496` 条方案 / `5,825` 刀（`小腿袜 = 9 / ¥19.9`、`全羊毛马甲（女款） = 18 / ¥59`、`全羊毛马甲（男款） = 4 / ¥59`，`驼绒裤（男款） = 0 / 待核价`，`exportHistoryOk: true`）。

## 2026-11-28 0.2.96 团队协作功能、V12 防误杀自愈与双场救援发布

分支 `feat/whole-live-pipeline-0.2.91`，版本升至 `0.2.96`（覆盖 `packages/daocut/package.json`、`apps/desktop/package.json` 及五语种 `studio/ui/src/lib/whats-new.ts`；放宽 `scripts/publish-live-cache.mjs` 版本号检查至 `>= 0.2.94`）。应用户指示（Codex 额度耗尽），本轮跳过 Codex CLI 只读审查，改为工作区全量类型检查、前后端构建、单元测试与隔离真实数据校验。

- **3 项团队协作 UI 新功能**：
  1. **导出结果全员可见与一键播放/定位**：`apps/company-service/src/export-history.mjs` 增量迁移 `artifactJson` 列并向 peers 回传 `artifact` 元数据；`studio/server/team-export-history.mjs` 与 `structure-workspace.mjs`、`server.mjs` 增加 `.daocut-shared/exports/<media16>/<safePlanId>/<rev16>.mp4` 原子写入与 sidecar 扫描兜底（`read()` 2s TTL 缓存合并，只读权限或公司服务未重启时亦可生效）及 `POST structure-export-history/open-artifact`；`StructureWorkspace.tsx` 为已导出方案提供 `[播放]` / `[定位]` 入口。
  2. **商品卡片唯一最终成交价**：新增 `studio/server/product-final-price.mjs`、`product-analysis.mjs` 下发 `finalPrices` 与 UI `productFinalPrice`，仅提取最终经核实 `current` 成交价（剥离专柜/平时参考价、单位折算句与已作废旧价，兼容 `{ next, previous }` scoped cache 结构、跨逗号减价 `改179，减20`、口播连读数字与 `"79块9"` 正则优先级，无价残品标 `待核价`）。
  3. **顶部外层搜索栏**：`studio/ui/src/lib/product-filter.ts` 与 `ProductPanel.tsx` 将 `searchQuery` 提升至 `ProductPanel` 外层防止切卡清空，支持品名/别名、最终成交价数字（仅匹配 `finalPrices`）及开始时间秒筛。
- **V12 自愈层、前置解封与两处 409 修复（死守 4 条绝对硬底线）**：
  - `speech-granularity.mjs`、`structure-composition.mjs`、`ai-structure-order.mjs`、`ai-structure-variants.mjs`、`ai-structure-priced.mjs`：区分 `reference` 锚点价与 `current` 成交价、允许前段合理 `intro,core` / `intro,story` / `offer` 顺承、同卖点窗口 `SAME_BLOCK_TOPIC_WINDOW_MS` 收紧至 10s 并扩充泛词停用表 + 安全块内逆序顺排、`healSemanticBreathingBlocks` 口误更正成对绑定（“69四条”+“哎呀，说错话了，发五条”）与 `<1.2s` 呼吸块粘合/“因为…”半截话补齐、同义重复安全去重（受 `canSafelyMoveOrDropClip` 因果锁保护）、同规格 `superseded -> replacedBy` 自动补链、`hasAbortedPriceTeaseWithoutCurrent` 严格拦截无现价残品。
  - `structure-plans.mjs` & `text-structure.mjs` & `ai-structure-plans.mjs`：新增 `isDominantConfirmedProductLecture` 与交界回马枪/搭配道具独立报价滤网（解封 `048`/`050` 且保持 `026` 拦截）、主讲高能口播 `isHostHighEnergyClaim`（解封 `008`/`014`）、`429/502/503/504` 退避与 `retry_pending` 隔离、无 `descriptor` 的离线重验轮不再误置 `publish-pending` 且 `publish()` 支持零模型补领描述符。
  - `shared-live-folder.mjs`、`scoped-live-cache.mjs`、`existing-analysis-publication.mjs`：空白或未登录客户端只读打开含 `manifest.json` 共享目录允许挂盘并发只读提示（coordinationId 冲突仍严格 409）；支持单调超集扩展链通过既有允许字段 `originalCacheIdentity`（指向前一版本 `result.sha256`）连续扩增发布与任意基线客户端无损升级，无需重启远端 `company-service`。
- **双场救援实测结果**：
  - **11.25（0 API 离线重验）**：`430 -> 465` 条（**+35**，含 `蓝色喇叭裤` `0 -> 1` 破零），`21 驼绒裤（男款）` 假实验保持 **0** 条，`buildScopedLiveCache` `{ products: 22, intervals: 31, selectedProducts: 22, plans: 465 }` 且 `isScopedLiveCacheExpansion === true`；NAS `11.25最新分析` 69 份交付文件 SHA-256 核验通过。
  - **11.24（离线重验 + 13 次定向 `03` 文本拼结构，0 次 ASR/01/02/视觉）**：`365 -> 459` 条（**+94**，相对初始 `356` 新增 `103`），其中 `046 提臀收腹内裤 0 -> 2`、`007 微喇加绒裤 0 -> 2`、`008 打底衫 0 -> 8`、`014 荔枝裤 0 -> 24`、`048 双头快充线 0 -> 4`、`050 虾肉 0 -> 5`、`051 奶皮子糖葫芦 0 -> 7`；客观无价残品与混品 `017/022/024/026/052/053/056` 全部严格保持 **0** 条；`buildScopedLiveCache` `{ products: 57, intervals: 67, selectedProducts: 57, plans: 459 }` 且 `isScopedLiveCacheExpansion === true`；NAS `11.24整场` 63 份交付文件 SHA-256 核验通过。
- **隔离测试记录**：`npx pnpm@9.15.9 typecheck` 通过；`npx pnpm@9.15.9 build` 通过；`whats-new.test.ts` 5/5 通过；`rescue-0296.test.mjs` + `upgrade-0294.test.mjs` + `ai-structure-priced.test.mjs` + `ai-structure-order.test.mjs` + 核心服务端测试全部通过（终版补丁 `2bb81c1` 后 `rescue-0296.test.mjs` 7/7、`typecheck` 零错）；`apps/company-service test` 48/48 通过。（注：`product-list-virtual-browser.test.mjs:67` 在 `fd80087` 基线已因默认选中 `'product'` 全部讲解范围而存在既定断言滞后，未改动该既有语义。）
- **0.2.96 内网发布与零请求双场公共缓存验收（提交 `2bb81c1`）**：
  - 安装包已正式发布至 `D:\Daocut\CompanyData\updates\win\x64` 并经 HTTPS (`https://192.168.10.32:4715/updates/win/x64/latest.yml`) 全量字节与 SHA-512 校验：`Daocut-Setup-0.2.96-x64.exe`（`275,596,240` bytes，SHA-512 `RgiEBRRMZXudV/4+fWfTp1UwviV40xSEjhFsYmQ837FzTIbppiy6ShA8ca2ecDndekuKVEeiuBfqS59DXUxidw==`）及 `.blockmap`（`288,449` bytes，SHA-512 `6cWTGTwuL+eahKp+1VKAOj2C4evdXdbaXnm9utxao6wqQnFEybC4zzu4t7Jnl+5AT26YCDrcyhkJQskwdeGZzg==`）全部匹配（`ASAR integrity: verified`）。
  - 公共共享缓存扩增发布（模型请求数均 `0`）：
    - `11.24整场`：`taskKey = 3216d2c1a368c1b58885ee9f2cc82034d8fe32e670dfea77da5fc71370540bd3`，`coverage = { products: 57, intervals: 67, selectedProducts: 57, plans: 459, candidates: 2447 }`。
    - `11.25最新分析`：`taskKey = 8f840ca4b1832845c89aaa107c19411740185a0ed949ee3dc8351dfd0059fa26`，`coverage = { products: 22, intervals: 31, selectedProducts: 22, plans: 465, candidates: 1547 }`。
  - **空白隔离客户端终验（`.tmp/clean-reader-0296`，`0` 模型请求）**：
    - 未登录空白客户端挂载 `11.24整场` 与 `11.25最新分析` 均返回 `200 ready` + 只读提示（无 `HTTP 409`）。
    - 已登录空白客户端 `live-project` 全量回读：`11.24整场` 完整恢复 `57` 商品、`67` 讲解段、`2447` 候选、`459` 条 `v12` 方案（`4913` 刀、`exportHistoryOk: true`），价格标精确显示（`荔枝裤 ¥79.9`、`打底衫 ¥16.6`、`双头快充线 ¥28.8`、`虾肉 ¥29.9`、`奶皮子糖葫芦 ¥69.9`、`素维打底衫 ¥59`、`羊毛袜 ¥29`）；`11.25最新分析` 完整恢复 `22` 商品、`31` 讲解段、`1547` 候选、`465` 条 `v12` 方案（`5456` 刀、`exportHistoryOk: true`），价格标精确显示（`蓝色喇叭裤 ¥179`、`瘦瘦靴 ¥79.9`、`顶顶牛仔裤 ¥159`、`黄金乳霜面膜 ¥158`），且 `驼绒裤（男款）` 严格保持 `0` 方案与 `待核价`。

## 2026-11-27 跨员工导出记录开发验收（未上线）

分支 `feat/whole-live-pipeline-0.2.91`，基线 `fd80087`。用户本轮选择先完成开发和验证。线上仍为 0.2.94，本阶段未打包、未发布、未连接生产服务或共享盘。

- 公司服务增加带员工认证的增量导出记录接口。用已登记的原片指纹与方案 ID 关联个人工程，分别导出、合并导出和个人草稿导出成功后写入，服务端按登录身份署名。重复交付同一事件幂等。共用同一指纹的不同目录副本可以互读。
- Studio 在导出开始时固定发起人和素材绑定，完成时原子保存本机收据与待发记录。网络上传在后台合并处理。已知的同事记录在同一公司连接临时中断时继续显示，恢复认证时补传当前员工的收据。原账号打开可核验的旧共享工程后可补存已有署名历史。
- 方案页可见时每 3 秒查询增量，恢复可见时立即查询。本机导出完成沿用工程事件触发刷新。UI 继续显示员工、时间、方式和重复导出提醒。
- 独立只读审查发现并修复直接导出途中换号误记、掉线时远端徽标消失、网络超时阻塞批量导出，以及恢复身份后的首次补传遗漏。复核通过。验收采用两套员工凭证、两个独立个人工程、同指纹的不同库副本及不同原片对照。浏览器测试在卡片打开后改变同事的记录并等待自动更新，使用模拟数据；跨账号数据传输另外使用隔离的真实公司 HTTP 服务验证。
- 工作树隔离脚本 `.tmp/team-export-gates.ps1` 实测：`types`（Corepack pnpm 9.15.9 工作区类型检查）、`ui`（Studio 构建及 1 项浏览器测试）、`exports`（39 项导出/桌面桥回归）、`company`（48 项公司服务测试）均通过。共 88 项测试，0 跳过。模型请求为 0。后续上线需部署含新接口的公司服务及新版桌面客户端。

## 2026-11-27 瘦瘦裤 149 元补拼

11.24 第三次讲解复用了原有转写、话术和审片缓存。两次新的 DeepSeek 03 请求没有得到通过校验的成片。本机编辑用 3 个开头排出 5 个版本，按原字幕恢复“149上吧。”末尾的 140 毫秒，所有版本均经正式 V12 校验并保存，来源记为 local-editor。5 条均有原声实价和购买收尾，共 32 刀，1.3 倍速约 13.1 至 20.8 秒。

共享盘「11.24整场」五份交付文件在更新后逐一回读，57 品、67 段、2447 条话术、365 条方案。另附单品逐刀台词。实际登录的 0.2.94 客户端打开同一文件夹显示 360 条；再次正式发布返回 HTTP 409「此原片已有其他扩展版本，保留现有共享缓存」。客户端显示的 360 条与文件交付的 365 条须分别统计。

## 2026-11-27 公司稳定通道正式发布 0.2.94

基线 `e8fdc32`，功能分支 `feat/whole-live-pipeline-0.2.91`，发布提交 `fd8008780ae1e058686f34df84b29ba122d814c3`。提交仅包含 40 个正式源码、测试、提示词、迁移脚本及更新说明文件。两个包版本在基线中均已是 0.2.94。

| 同事打开的目录 | 商品 | 讲解段 | 候选话术 | V12 方案 | 刀数 |
|---|---:|---:|---:|---:|---:|
| 11.24整场 | 57 | 67 | 2447 | 360 | 3841 |
| 11.24最新分析 | 57 | 67 | 2447 | 360 | 3841 |
| 11.25最新分析 | 22 | 31 | 1547 | 430 | 5012 |

通过实际公司身份调用 `scripts/publish-live-cache.mjs`。11.24整场在原 356 条基础上扩展，11.24最新分析补入 19,619,766,795 字节整场原片并沿用既有目录编号。11.25 使用 UNC 原片与 9 个成功批次的离线校验底稿，重建 96 条独立续跑记录，核对输入指纹、回执正文和逐方案内容。双场迁移与验收均为零模型请求。使用正式包、空工程与空素材库，通过 P 盘在同一台 Windows 电脑模拟员工入口，逐品比对所有候选台词、时间、方案 ID 和逐刀内容，并验证重复初始化沿用库编号。三个读回回执在 `.tmp/clean-reader-release294/readback-*.json`。

独立只读审查确认并发初始化等待正在写入的 manifest；视觉 429/503 只在适配器重试，单批 401 仅请求一次。使用工作树隔离目录，Corepack pnpm 9.15.9 工作区类型检查与 Studio / shell 构建均通过，278 项相关测试通过，0 失败、0 跳过。自动接缝测试核对两侧原话，测试数据跳转到工作树内。独立审查确认目录包与 20 份相关源码、提示词逐字节一致。

正式构建命令 `node apps/desktop/scripts/build-daocut.mjs --nsis` 使用已准备运行时、生产依赖、公司公开配置与内网更新地址。产物在 `apps/desktop/.release/0.2.94-local-validation/out-1795768483596`。通过 `publish-lan-update.mjs` 从线上实读的 0.2.89 切换至 0.2.94，旧清单保存在 `.tmp/latest.before-employee-294.yml`。从正式 HTTPS 端点 `https://192.168.10.32:4715/updates/win/x64/latest.yml` 校验证书并实读清单、完整安装包及 blockmap。清单与本地逐字节一致，安装包 278,246,709 字节，SHA-512（Base64）为 `5X/HELz8QmZO7gouH+KbrfMv13NV18OFfeN8ckni83g6u5XQ29gmuIPNRSd03aH54vAifDN6Id1YTVm1yd73Cg==`。blockmap 289,740 字节，SHA-512 与本地一致。机器可读验收记录在 `.tmp/release294-https-verified.json`。员工各电脑的实际安装状态未采集。

## 2026-11-27 科丝美诗油霜单品补拼

在 11.24 的 00:08:45.170 讲解上复用 39 条话术及已有视觉结果，实际发送一次 DeepSeek 03 请求。首轮 HTTP 200 产出 4 条已通过 V12 校验的方案，36 刀，成片长度约 30.4–32.7 秒。调用次数限制拦住引擎的后续请求，本品按部分完成保存。四条均未标记为成交闭环或完整五段。独立共享文件夹的逐品 JSON、汇总、逐刀表等 5 份更新文件已回读比对。此前 356 条与新增后 360 条逐项比对保留。艾地苯面霜仅在本机重验旧回包，仍为 0 条。

## 2026-11-27 独立的 11.24 整场文件夹

为同卷副本首发全量记录使用 `scripts/publish-live-cache.mjs --all-products`。独立初始化保留旧库登记，受管理的父子库只按同一库编号和库内相对路径匹配个人工程。发布的暂存工程不参与日常选片匹配。临时转写随新副本重绑前核验原片指纹，并比对迁移前后的完整公开内容。共享目录回归 26 项通过，Studio 服务和 UI 类型检查通过。

微喇加绒裤 00:14:23.670 的 03 在单品授权下补跑一次，HTTP 200，正式校验完成，方案为 0。全场 57 品、67 段、2,447 条话术、356 份方案、3,805 刀。独立交付中 57 份逐品文件与 6 份汇总和转写文件已在共享盘逐个核对 SHA-256。

## 2026-11-27 11.24 扩展至全部 57 品

以 `scripts/publish-live-cache.mjs --expansion` 复用原始缓存，在同一原片目录正式发布扩展，共享任务键 `17bd23e4a65f3d13bd5c43625ee265eea1b6e34b7a99bc0fb353377f88d222a5`。扩展依附基础公共记录，并逐项验证原 50 品与原 345 条方案。更新后的本地 0.2.94 目录包位于 `apps/desktop/.release/0.2.94-local-validation/out-1795762618330/win-unpacked`。正式公司客户端通过打开原片验证了已载入旧结果的工程和全新个人工程，两者都读到 57 品、67 段、2,447 条话术和 356 条方案。新工程经 57 个商品入口逐一检查 356 个唯一 V12 ID，模型请求为零。公司更新通道未推送。

## 2026-11-27 离线缓存发布与 0.2.94 同事读取

在 `feat/whole-live-pipeline-0.2.91`（基线 `e8fdc32`）增加 `scripts/publish-live-cache.mjs`。默认仅在跑批目录下暂存并核验。发布参数为 `--publish --studio-home <已登录的0.2.94客户端StudioData>`。命令用客户端的本机运行记录连接 Studio，由公司服务协调登记已有结果，不调模型。公司服务程序无需更新。

```powershell
node scripts/publish-live-cache.mjs --job .tmp/e2e-real-1124 --media 'P:\往期录播\小米直播素材\11.24.mp4'
node scripts/publish-live-cache.mjs --job .tmp/e2e-real-1125 --media 'P:\往期录播\小米直播素材\11.25最新分析\11.25.mp4'
```

两条命令均以共享盘真实原片完成离线预检。11.24 对应 57 个原始商品、67 段，其中选定 50 品、2,265 条候选、345 条 V12 方案。11.25 为 22 品、31 段、1,547 条候选、11 条方案。原始素材和跑批工程保持原位。11.25 的复核归并由本机归档的原回包、窗口及字幕核对。公共记录只含经验证的拆品、候选和方案。

37 份旧结构记录缺少协调描述符，旧 `ai-structure-plans.mjs` 补保存分支要求 `publish-pending` 状态及对应描述符。新入口 `product-workflow/publish-scoped-live-cache` 从正式完成日志验证方案，通过现有协调服务领取和完成公共任务。未登录时 `shared-live-folder.mjs` 的协调身份检查会返回 409。已初始化的同一目录沿用原编号，同时创建时复用成功写入的说明文件。原片、公司或个人工程布局冲突继续交由使用者确认。

隔离 SQLite 与 Studio 联调覆盖已授权发布、重复和并发发布、空白客户端读入、空工程刷新及保留私人修改。真实 11.24 台词和方案另经空工程 API 核对 345 个唯一 ID，其中 33 条跨段。0.2.94 多语言更新说明测试 5/5 通过。此处的离线与隔离结果独立于正式公司账户发布验收。

正式公司账户已通过本机 0.2.94 打包客户端成功发布 11.24。共享任务键 `da855d8b2da430313d7160fe9c474e44cc23561940ffee321a9bf7316eb61a3b`，结果目录在原片父目录的 `.daocut-shared`。发布回执为 57 品 / 67 段 / 选定 50 品 / 2,265 条话术 / 345 条方案，模型请求数为 0。工作区类型检查通过；本地目录包与源码、前端资源逐项核对。未发布软件更新。11.25 仅预检。

## 2026-11-27 原回包兼容与切点隔离

11.24 最终按用户确认列名的 20 品恢复，16 品从零产出，新增 199 条方案。50 品从 146 条增至 345 条，240 条通过成交闭环核验，106 条通过顺序完整五段核验。逐品结果和全部逐刀台词已同步，D/P 两份总览 SHA-256 一致。满天星恢复阶段仅使用缓存，缺少完整视觉记录，未重新抽帧。正式方案数为引擎输出，未渲染成片。

- `feat/whole-live-pipeline-0.2.91`，基线 `e8fdc32`。三修前的工作树差异已保存在 `.tmp/backup-before-3fixes.patch`。
- `structure-plans.mjs` 只在候选可与已完成本地模型记录精确匹配时隔离坏切点，并排除依赖它的话术。独立审查复现了叠窗合并字段与单窗不同的情况，现已按正式合并输出和视觉延长记录核验。`structure-local-plans.test.mjs` 覆盖该回归。`live-analysis.mjs` 导出已有视觉延长核验函数。
- `text-structure.mjs` 在归属类别和原字幕证据都有效时移除混入标签的同类别词。`ai-structure-priced.mjs` 从 V12 报价表排除已知、无报价资格的普通候选；保留其普通候选身份及真报价证据、覆盖、去重、替代关系校验。两模块均已补回归测试。
- 六个相关测试文件（structure-local-plans、structure-plans、text-structure、ai-structure-priced、upgrade-0294、live-analysis）共 108 项通过；Corepack pnpm 9.15.9 执行 `pnpm -r --if-present typecheck` 通过。满天星用原五窗数据恢复 111 个候选，七品的 03 原回包离线重验后五品新增 31 条正式方案。

## 2026-11-27 视觉延长底稿同步与 11.24 断点续跑

- 工作树 `D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，HEAD `e8fdc32`。在原有 23 个已验收文件改动上增量更新 `live-analysis.mjs` 和对应测试，保留原并发、弱逼单与块间换序规则。
- 分析完成后把视觉延长候选的完整快照保存至原分析记录。导出底稿、归档与采用共享草稿时应用经过原始候选比对的延长。共享导入还原延长时复核原话和切点，并限制在讲解范围内。
- 历史记录只有延长标志，无法证明精确切点。11.24 隔离工程中仅对金钻一号、荔枝裤的两条已独立核验候选补录快照，更新前备份原分析记录。既有转写、拆品、话术窗口与视觉记录均复用。
- 实测 `node --test packages/daocut/studio/server/live-analysis.test.mjs packages/daocut/studio/server/upgrade-0294.test.mjs` 通过 34 项，`corepack pnpm -r --if-present typecheck` 通过。旧进程已结束，新进程继续 24 个商品的细拆，对 22 个有已存细拆的零方案商品仅补拼结构。本轮仍在运行，余额和最终出片情况以本场结果为准。

## 2026-11-26 拼结构收口硬化：结尾逼单防早泄、数字实价闭环、4.6s 完整钩子与口误残尾裁切（`feat/whole-live-pipeline-0.2.91`，基于 `9dec777`，包版本保持 `0.2.94`）

- **约束遵守**：未打包 Windows NSIS `.exe`、未改动版本号（`packages/daocut/package.json` 与 `apps/desktop/package.json` 仍为 `0.2.94`）、未推送、未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`G:\` 原目录及 `.fix286` / `.fix278` / `.p29`；双品端到端直接复用 `.tmp/e2e-real-1123/` 已有豆包 2.0 ASR 与 `deepseek-flash` V4.1 视觉缓存。
- **三项结构收口与粒度硬化清单**：
  1. **结尾强制 `purchase` 收口 + 前中段禁插纯控场促单 + 尾部稀缺安全豁免**（`packages/daocut/studio/server/ai-structure-order.mjs`、`structure-composition.mjs`、`ai-structure-priced.mjs`、`prompts/03-compose-structure-v12.txt`）：
     - `editorGradeRules`（`v12`）下强制最后 1 刀具备 `purchase` 属性（否则报 `AI_MISSING_CLOSING_PURCHASE`）；正片前中段（除第 1 刀钩子与有前置卖点支撑的最后 `1~2` 刀收尾区外）禁止插入纯控场/促单喊话（通过剥离标点与促单控场词后残余实词 `< 4` 字判定，避免误伤含实词的 `core+purchase` 复合句，否则报 `AI_PREMATURE_PURCHASE_CTA`）。
     - `buildSiblingExclusionPool` 统计 `>= medianCoreEndMs` 的尾部非双胞胎 `purchase` 簇（不回落到早段促单），当合法尾部主讲 `purchase` 不足 3 条时，自动豁免最短且 `<= 2.6s` 的尾部压轴主讲 `purchase`（`exemptClosingPurchaseId`），同步纳入 `scarceExemptIds` 以防 `AI_VARIANT_CLOSING_DUPLICATE` 与重叠率死锁。
  2. **原价悬念钩子 → 今日成交数字实价闭环**（`packages/daocut/studio/server/speech-granularity.mjs`、`structure-composition.mjs`、`ai-structure-priced.mjs`、`prompts/03-compose-structure-v12.txt`）：
     - 新增 `hasNumericPriceDigit`（识别 `70`、`59`、`9.9`、`9.9上车`、`原来9.9` 等数字实价，排除 `300单/500件/1号链接/321/2026新款/269人/衣长70胸围100` 及模糊价“只收包装钱/这么便宜”）。
     - 当第 1 刀经报价审计为 `reference / future / superseded` 且含数字高价、且整场存在数字成交价候选时，每条方案正片或收尾必须落地至少 1 个数字 `current` 实价锚点（否则报 `AI_MISSING_NUMERIC_CURRENT_PRICE`）；当数字现价锚点唯一或被前序变体用尽时，动态豁免最短 `<= 2.6s`（回退 `<= 3.0s`）的数字现价锚点及其 `requires` 链。
  3. **第 1 刀 `4.6s` 完整钩子保护与句尾口误残尾物理裁切**（`packages/daocut/studio/server/speech-granularity.mjs`、`text-structure.mjs`、`live-analysis.mjs`、`ai-structure-order.mjs`）：
     - 新增 `MAX_OPENING_HOOK_CUT_MS = 4600` 保护第 1 刀完整语义钩子（纯正片口播仍严控 `4200ms`，含 `visualPayoff` 展示延展仍为 `5500ms`）。
     - 新增 `TRAILING_STUTTER_CLAUSE_RE` / `STUTTER_TAIL_FULL_RE` / `hasTrailingStutterClause`（要求明确口误上下文，绝不误裁“这个颜色今天不卖。”等合法否定句），物理剥离“，而且今天是发。”等残尾及残余末尾逗号并保持 `isVerifiedPhysicalCut` 校验通过。
- **Codex MCP 独立只读审查（`cwd: D:\CodexWork\Daocut\.feat-0291`，`model: "gpt-5.6-sol"`，`sandbox: "read-only"`）**：
  - 经过 3 轮审查：第 1 轮指出 1 High（单字动词误裁“今天不卖”）+ 3 Medium（非价格数字钩子误触发、关键词白名单误伤 `core+purchase`、零尾部促单误回退早段）+ 1 Low（空置回归断言）；第 2 轮进一步收紧残余实词判定、两刀收尾区说明与 `9.9/原来9.9` 小数价识别；第 3 轮复审明确返回 **`PASS`**（0 项遗留问题）。
- **隔离实测结果（`.tmp/`，`OPENFILM_*` 与 `DAOCUT_COMPANY_*` 已清理）**：
  - `git diff --check`、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build`（`daocut` + `@daocut/desktop`）全部通过（exit 0）。
  - 核心服务端与桌面端 16 个测试套件（`upgrade-0294`、`acceptance-1123`、`text-structure`、`structure-composition`、`structure-plans`、`ai-structure-order`、`ai-structure-priced`、`ai-structure-plans`、`ai-structure-curated`、`ai-structure-variants`、`live-analysis-windows`、`providers/doubao`、`providers/doubao-standard`、`desktop-analysis-services`、`apps/desktop/src/desktop-analysis-service`、`apps/desktop/src/product-vision-client`）：**254/254 全部通过**（0 失败，0 跳过）；另注：历史旧版 `ai-structure-required.test.mjs`（v5）存在早于本轮的既有基线失败（未纳入 16 套件）。
  - `npm --prefix apps/company-service test`（`DAOCUT_COMPANY_TEST_ROOT` 指向 `.tmp/company-test`）：**47/47 全部通过**。
- **`11.23` 复用缓存重跑与通用 `libx264` 6 条预览 MP4（`.tmp/e2e-real-1123/preview-videos/`）**：
  - 全部 6 条均以通用 `libx264`（`High@L4.1`, `yuv420p`, `30fps`, `aac`, `+faststart`）导出并通过 `ffprobe` 与 `ffmpeg -v error -i ... -f null -` 零错误解码核验：
    - **《全羊毛马甲》**（钩子 `ebcfee4d` 完整保留 `4.36s`「卖269的东西，好几百的，你自己看有多好。」）：3 条方案全部落地 `70。70。` 现价闭环、全部以 `purchase` 收尾、0 助播、0 低头、`postHookOverlap` = `0.0% / 4.0% / 0.0%`（`<= 20%`），导出 `19.30s` / `21.43s` / `20.93s`（`38.28MB` / `41.89MB` / `38.43MB`）。
    - **《双仓眼部精华》**（钩子 `7b197995`「鱼尾纹，眼睛像倒三角眼了，」）：方案 1 收尾 `上300上300。`，方案 2/3 均落地 `59` 现价、已裁净口误残尾（「你现在买那个价格就收了你一个包装钱」）并通过稀缺豁免安全复用尾部主讲逼单 `再贴300单，以后不会再有这个价格了`（`2.34s`），0 助播、0 低头、0 早泄纯促单、全程第 2 刀至末刀 100% 严格递增、`postHookOverlap` = `0.0% / 0.0% / 12.3%`（`<= 20%`），导出 `16.10s` / `20.70s` / `23.60s`（`40.07MB` / `43.60MB` / `48.93MB`）。

---

## 2026-11-26 音画双锁、Visual Payoff 延展、全程严格时间单调与 11.23 豆包 2.0 + DeepSeek-V4.1 真实重跑（`feat/whole-live-pipeline-0.2.91`，基于 `07fe01b`，包版本保持 `0.2.94`）

- **约束遵守**：未打包 Windows NSIS `.exe`、未改动版本号（`0.2.94`）、未推送、未修改 `D:\Daocut\`、`D:\OpenFilm\`、`G:\` 原目录及 `.fix286`/`.fix278`/`.p29`。
- **四大实战硬伤修复清单**：
  1. **听觉+视觉双锁封杀助播/场外音/全程低头废镜头**：
     - 听觉层（`packages/daocut/studio/server/audio-speaker-anchor.mjs`、`speech-granularity.mjs`、`text-structure.mjs`、`live-analysis.mjs`）：`speaker !== primarySpeaker` 一律按 `offscreen_assistant` 100% 硬拦截剔除（不限时长）；新增 16kHz PCM 基频 Pitch F0 + 频谱质心声学校验（含八度倍频谐波保护与跨窗说话人对齐）防止编号漂移与同麦串音。
     - 视觉层（`packages/daocut/studio/server/deepseek-vision-client.mjs`、`lightweight-visual-tags.mjs`、`desktop-analysis-services.mjs`、`apps/desktop/src/desktop-analysis-service.mjs`、`apps/desktop/src/agent-roster.mjs`、`structure-plans.mjs`）：接通 `deepseek-flash`（DeepSeek-V4.1-Flash）Chat Completions `image_url` 与 Responses API `input_image` 关键帧拼图审查（含试穿模特展示识别、同时间窗双胞胎候选去重与拒审传递 `propagateIdenticalIntervalVisualVerdicts`、离线 `256x456` RGB 兜底及无全片人脸基线保护）；严格保护 `closeup_showcase` 与 `host_up_facing`，一票否决 `non_host_or_offscreen` 与 `head_down_reject`（`AI_ORDER_VISUAL_REJECT`），且仅限本地私密视角透传 `localVisualTags`（保持共享 `inputHash` 不变）。
  2. **视觉承诺兑现（Visual Payoff Lock）**：
     - `applyVisualPayoffExtensions`（`lightweight-visual-tags.mjs`）与 `isVerifiedPhysicalCut`（`speech-granularity.mjs`）：台词命中「看上身/看这个型/看版型/看区别/摸摸」等短语时，抽检后续 `0.6s / +1.5s / +2.4s` 帧，由 `deepseek-flash`（本地兜底严格仅认 `closeup_showcase`）确认真实展示画面后将 `endMs` 物理向后延展 `1.2s–2.5s`（含画面兑现切片单刀放宽至 `5.5s`）并写入防篡改审计记录。
  3. **全程严格时间递增与片尾钩子禁入**：
     - `ai-structure-order.mjs`、`ai-structure-priced.mjs`、`prompts/03-compose-structure-v12.txt`：`editorGradeRules`（`v12`）下取消结尾 `purchase` 与 `price/offer` 的时间倒流豁免，从第 2 刀至全片最后 1 刀强制 `unit[i].startMs >= unit[i-1].endMs`（保留 `v11` 向后兼容）；`isDisqualifiedTailOpening` 与 `ai-structure-curated.mjs` 统一剥夺 `>= 85%` 片尾（`>= 40s`）及包含 `刷新去拍/直接去拍/不要占订单` 的开头资格；`ai-structure-curated.mjs` 同 `opening.group` 按分数优选钩子；`structure-composition.mjs` 为 `buildSiblingExclusionPool` 补齐同时间段双胞胎冷却。
  4. **卖点快刀细拆与消灭悬空残句**：
     - `speech-granularity.mjs`、`text-structure.mjs`：纯口播目标 `1.0s–3.8s`、硬上限 `4.2s`（`restorePhysicalCuts` 与 `AI_ORDER_CLIP_TOO_LONG` 同步卡控，兼容无逐词时间戳 VTT 测试）；剥离或阻断句尾悬空连词（`因为/所以/而且/但是` 等，`AI_ORDER_DANGLING_CLAUSE`）；多段拆分后若无显式逼单信号，剥除误继承的 `行动指令`/`逼单` 标签并安全回落至 `卖点`。
- **Codex MCP 独立只读终审（`cwd: D:\CodexWork\Daocut\.feat-0291`，`model: "gpt-5.6-sol"`，`sandbox: "read-only"`）**：
  - 分 Pass A（音频/视觉/粒度/桌面接线）与 Pass B（拼结构/排序/测试），首轮分别指出 5 项（1 Blocking 桌面生产接线 + 4 High）与 3 项（1 High 片尾去拍规则 + 2 Medium）问题；全部修复并补充回归单测后复审，**Pass A 与 Pass B 均已明确返回 `PASS`**。
- **隔离实测结果（`.tmp/`，`OPENFILM_*` 与 `DAOCUT_COMPANY_*` 已清理）**：
  - `git diff --check`、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build`（`daocut` + `@daocut/desktop`）全部通过（exit 0）。
  - 核心服务端与桌面端 16 个测试套件（`upgrade-0294.test.mjs`、`acceptance-1123.test.mjs`、`text-structure.test.mjs`、`structure-composition.test.mjs`、`structure-plans.test.mjs`、`ai-structure.test.mjs`、`ai-structure-order.test.mjs`、`ai-structure-priced.test.mjs`、`ai-structure-plans.test.mjs`、`ai-structure-curated.test.mjs`、`live-analysis-windows.test.mjs`、`providers/doubao.test.mjs`、`providers/doubao-standard.test.mjs`、`desktop-analysis-services.test.mjs`、`apps/desktop/src/desktop-analysis-service.test.mjs`、`apps/desktop/src/product-vision-client.test.mjs`）：**235/235 全部通过**（0 失败，0 跳过）。
  - `npm --prefix apps/company-service test`（`DAOCUT_COMPANY_TEST_ROOT` 指向 `.tmp/company-service-test`）：**47/47 全部通过**。
- **`11.23` 真实豆包 2.0 + `deepseek-flash` V4.1 双品端到端（`.tmp/e2e-real-1123/`）**：
  - **《全羊毛马甲》**（60 cues / 581 words / 42 候选）：V4.1 视觉分类 `closeup_showcase=11, host_up_facing=25, non_host_or_offscreen=1, head_down_reject=5`（拒绝 6 条）；Visual Payoff 延展 2 条，其中「你自己看这个型。」从 `01:10:21.68 -> 01:10:22.52` 实测延展至 `01:10:24.92`（`+2400ms`）；1 钩 3 变体 `postHookOverlap = 4.5% / 0.0% / 16.6%`（`<= 20%`）、第 2 刀至末尾 100% 严格递增；覆盖导出 3 条 `1.3x` `.mp4`（`17.4s` / `13.97s` / `14.53s`，`ffprobe` 均含 `h264 + aac` 完整音画流）及合并剪映草稿（`encodes=23`, `lastEncoder=h264_mf`）。
  - **《双仓眼部精华》**（`volc.seedasr.auc`，146 cues / 1935 words / 81 候选）：豆包 2.0 分离主讲 `speaker="1"`（124 cues / `285240ms`）与 `03:40+` 助播 `speaker="2"`（22 cues / `41800ms`），硬拦截助播 10 条、声学失配标记 17 处；V4.1 视觉分类 `closeup_showcase=16, host_up_facing=57, head_down_reject=8`（拒绝 8 条含 `03:40:51` / `03:41:32` 低头镜头），Visual Payoff 延展 2 条（`03:35:44` 手背涂抹对比延至 `03:35:49.19` 与 `03:35:51.59`）；1 钩 3 变体 `postHookOverlap = 10.2% / 6.9% / 0.0%`（`<= 20%`）、第 2 刀至末尾（含 `03:40:58.92` 结尾逼单）100% 严格递增；覆盖导出 3 条 `1.3x` `.mp4`（`21.97s` / `20.40s` / `22.37s`）。

---

## 2026-11-26 开箱默认豆包 ASR 2.0 满血增强与「共享第 1 刀钩子、钩子后主体物理互斥」收口（`feat/whole-live-pipeline-0.2.91`，基线 `78f8889`，包版本保持 `0.2.94`）

- **改动范围与约束遵守**：未构建 Windows NSIS `.exe`、未修改版本号（`packages/daocut/package.json` 与 `apps/desktop/package.json` 仍为 `0.2.94`）、未推送、未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`G:\直播片段\` / `G:\DaocutRecovery\` 原文件及 `.fix286` / `.fix278` / `.p29`。
- **2 项收口硬规则落地清单**：
  1. **软件开箱默认直通豆包 ASR 2.0 满血增强模式（含权限不足自动降级保护）**（`packages/daocut/studio/server/providers/doubao.mjs`、`keys.mjs`、`providers/index.mjs`、`get.mjs`、`product-transcription.mjs`、`desktop-analysis-services.mjs`、`project-backup-rebind.mjs`、`source-move.mjs`、`studio/ui/src/components/settings/ProvidersSection.tsx`、`apps/company-service/src/company-data.mjs`、`apps/company-service/public/app.js`）：
     - 未显式指定 `'flash'` 时默认启用 `'standard'`（`volc.seedasr.auc`），并默认全部开启 `enable_speaker_info: true`、`enable_emotion_detection: true`、`show_volume: true`、`show_speech_rate: true`、`enable_itn: true`、`enable_punc: true` 及硬锁 `enable_ddc: false`。
     - `resolveDoubaoAsrConfig` 保留已解析 `flashEndpoint` 避免二次解析覆盖；`desktop-analysis-services.mjs` 在公司后台未显式保存设置（`updatedAt == null`）时遵循本地显式配置或新默认 2.0；`project-backup-rebind.mjs` 与 `source-move.mjs` 同时兼容 `volc.bigasr.auc_turbo` 与 `volc.seedasr.auc` 分段身份校验。
     - Level-1 可选扩展预受理降级之后新增 Level-2 权限拒绝兜底：仅当 `volc.seedasr.auc` 基础提交仍被明确拒绝权限（HTTP `403` 或状态码 `45000010` / `45000030`）时单次回退至 `runFlash` 基础模式（标记 `degradedToFlash: true`），严禁对 `401` / `402` / `429` / `5xx` 或已受理 `20000000` 重试。
  2. **代码级「共享第 1 刀钩子、钩子后主体物理排他互斥」硬门禁**（`packages/daocut/studio/server/structure-composition.mjs`、`ai-structure-order.mjs`、`ai-structure-priced.mjs`、`ai-structure.mjs`、`ai-structure-plans.mjs`、`prompts/03-compose-structure-v12.txt`）：
     - 新增纯函数 `computePostHookOverlap`、`buildSiblingExclusionPool` 与 `validateSiblingVariantExclusion`：
       - **物理冷却屏蔽池**：候选 `>= 20` 的商品在单开头连续生成第 2、3 条变体时，将前序变体钩子后的 `core` / `pain` / `trust` / `purchase` 单元及 `requires` 闭合依赖物理移出 `body.units`（定价审计单元保留并标注 `cooldownExcludedFromPlans: true`；全品仅唯一 `<= 3.0s` 现价锚点及其 `requires` 前置链豁免）；防死锁守卫统一按 `excludedSet U dependentExcludedSet` 反查可达性，且 `unusedPurchaseIds` 同步排除已冷却的中段逼单避免误判或无单可收尾。
       - **硬拦截门禁**：剥离第 1 刀共享钩子后拦截 `AI_VARIANT_SUBSET_DUPLICATE`（严格子集或连续 3 刀及以上一致）、`AI_VARIANT_OVERLAP_EXCEEDED`（`>= 20` 候选 `> 20%`、`< 20` 候选 `> 30%`）、`AI_VARIANT_CLOSING_DUPLICATE`（仍有未冷却可用结尾 `purchase` 时复用同结尾）与 `AI_VARIANT_SIBLING_POOL_CONFLICT`（使用冷却池主体碎片）；`ai-structure-plans.mjs` 在 `v12` 本地生成、自动细修轮次及共享端 `importPublishedVariants` 均透传 `previousPrices` 保证公私重放哈希一致。
- **Codex MCP 只读审查结果（`cwd: D:\CodexWork\Daocut\.feat-0291`, `model: "gpt-5.6-sol"`, `sandbox: "read-only"`）**：
  - **Chunk 1（豆包 2.0 默认直通与双层降级/备份兼容）**：**`PASS`**（0 项问题）。
  - **Chunk 2（同钩互斥池与重合度硬门禁）**：初审及首次复核指出 `unusedPurchaseIds` 未排除已冷却中段 `purchase` 及 `core`/`primary`/`purchase` 防死锁守卫仅遍历 `excludedSet` 而未覆盖 `dependentExcludedSet` 2 项 P1 与 3 项回归用例边界（P2）；全部修复后终审返回 **`PASS`**（0 项遗留问题）。
- **验证与单测结果（隔离 `.tmp/`，已清空 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`）**：
  - `git diff --check`、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build` 全部退出码 `0`。
  - 12 组服务端测试套件（`upgrade-0294.test.mjs`、`providers/doubao.test.mjs`、`providers/doubao-standard.test.mjs`、`providers/doubao-receipts.test.mjs`、`ai-structure.test.mjs`、`ai-structure-plans.test.mjs`、`ai-structure-v8.test.mjs`、`ai-structure-v9.test.mjs`、`ai-structure-v10.test.mjs`、`product-transcription-segments.test.mjs`、`product-transcription-recovery.test.mjs`、`project-backup.test.mjs`）：**110/110 执行通过、0 失败**（1 项既有 Windows 符号链接跳过）；注：`source-move.test.mjs` 第 128 行存在 1 项早于本轮的 `ASR_BOUNDARY_REVIEW` 既有历史基线失败（`transcription-seams.mjs` 已改为自动接缝衔接）。
  - `apps/company-service` 测试（`DAOCUT_COMPANY_TEST_ROOT` 隔离）：**47/47 通过、0 失败**。
- **双品 `11.23` 真实素材端到端复跑与保留成片/草稿（`.tmp/e2e-real-1123/`，本次同步覆盖导出）**：
  - 注：当前 shell 环境无在线 `DOUBAO_ASR_API_KEY`，沿用 `11.23` 实录本地 `whole-asr-result.json` + FFmpeg RMS 音量与语速估算（`全羊毛马甲` 注入场控 `spk_crew` 标识，**`offscreen_assistant = 0`**；`双仓眼部精华` 无真实声纹标签，仅主讲候选 90 条），调用真实 DeepSeek 与真实 FFmpeg `lightweight-visual-tags` 全量提帧。另实事求是说明：当前仓内实现具备 `offscreen_assistant` 说话人拦截与 `lightweight-visual-tags.mjs` 灰度景别/连续度标签，尚无专门的“主播低头看手机”人脸视线分类器。
  - **《全羊毛马甲》**（37 候选，钩子 `a2d8bfa1`）：产出 `2 primary-plus-secondary + 1 secondary-multi`，3 条结尾逼单均不重复（`020f4bf5` / `96cdef9e` / `c883e6e7`），**钩子后两两重合率 `postHookOverlap` = `1v2: 0.0%`、`1v3: 0.0%`、`2v3: 19.4%`**（全部 `<= 20%`，0 子集、0 连续 3 刀雷同、`zeroAssistantVerified: true`）。
  - **《双仓眼部精华》**（90 候选，钩子 `b3067a07`）：产出 `2 primary-plus-secondary + 1 secondary-multi`，混合 `hasIntro`（`true / false / true`）与 3 条不同结尾逼单（`856e9a0f` / `112c0edf` / `82982aeb`），**钩子后两两重合率 `postHookOverlap` = `1v2: 0.0%`、`1v3: 0.0%`、`2v3: 0.0%`**。
  - 已覆盖输出 6 条 `912x1920`（`h264_mf` + `aac`）1.3 倍速 `.mp4` 至 `.tmp/e2e-real-1123/preview-videos/` 及合并剪映草稿至 `.tmp/e2e-real-1123/preview-jianying/全羊毛马甲一钩三变合并验收`（2 处精确 `5,000,000 us` 间隔、0 字幕越界）。

---

## 2026-11-26 剪辑颗粒度物理裁切精修与竖屏硬件编码修复（`feat/whole-live-pipeline-0.2.91`，基线 `a461dae`，包版本保持 `0.2.94`）

- **改动范围与约束遵守**：未构建 Windows NSIS `.exe`、未修改版本号（仍为 `0.2.94`）、未推送、未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`G:\直播片段\` / `G:\DaocutRecovery\` 原文件及 `.fix286` / `.fix278` / `.p29`。
- **5 项真片精修与稳定性修复**：
  1. **物理级 `wordTrim` 覆写与权威逐词核验**（`speech-granularity.mjs`、`text-structure.mjs`、`structure-composition.mjs`、`structure-plans.mjs`、`live-analysis.mjs`）：`analyzeTextStructure` 直接按 50/60ms 呼吸余量覆写 `candidate.startMs / endMs / text` 并写入 `details.granularity.physicalCut`；在 `isVerifiedPhysicalCut(candidate, lines, words)` 中强制比对权威 `words` 重建结果（无 `words` 时仅放行完整字幕切片），并在 `live-analysis.mjs`（恢复/共享导入/采用）、`structure-plans.mjs`（含 `includeAllIntervals` `__all__` 分支与 `_rawIndex` / `rawIndexMap` 共用 `cueRange` 消歧）及 `structure-composition.mjs` 全链路透传 `words`。
  2. **超 5.0 秒长句强制拆短与句中控场挖废**（`speech-granularity.mjs`、`text-structure.mjs`）：`refineCandidateWithWords` 对 `> 5.0s` 长句按停顿拆至 `<= 5.0s`（目标 `<= 4.5s`），物理剔除「你们得答应我一个事情 / 不要在公屏上带节奏 / 扣个1 / 可以吗 / 姐妹们 / 呀 / 啊」等口水与控场插话；`text-structure.mjs` 在子范围缩窄后按实际 `subLines` 重算物理切口并丢弃纯控场空子段。
  3. **无声纹兜底剔除短附和词**：未开说话人分离时剥离句界与句内独立附和词（如 `是的`、`对`、`好吧`、`啊`、`老铁` 等），并在 `stripLeadingTrailingWordTokens` 保留完整短语审计。
  4. **「设问/原价锚点 + 破价数字」保护与 `>= 650ms` 下限**（`speech-granularity.mjs`、`text-structure.mjs`、`ai-structure-curated.mjs`、`ai-structure-order.mjs`）：`isHeadlessNumericQuote` 禁止 `70。70。` 单独抢占首刀并优先与前序设问/锚点合并或建立 `requires`；修正 `isPriceComparisonText`（屏蔽 `62公分` 类物理量词并降权常规参数句 `-60`）；强制 `MIN_CUT_DURATION_MS = 650ms` 并保留混合 merge `coreTier`。
  5. **竖屏 `912x1920` 硬件编码探测与格式协商修复**（`packages/daocut/src/encoders.mjs`、`encoders.test.mjs`、`structure-export-media.mjs`、`exports.mjs`）：新增 `hardwarePixelFormat(encoder)` 对 Windows `*_mf` 返回 `'nv12'`（其余返回 `'yuv420p'`），停止在 `exports.mjs` 中排除 `h264_mf` 并在 `structure-export-media.mjs` 暴露 `__structureExportStats`；在 NVIDIA RTX 5060（路径 FFmpeg `h264_nvenc` API 13.1 与驱动 13.0 不匹配）环境下稳定以 `h264_mf -hw_encoding 1 + nv12` 通过。
  6. **并发状态读取竞态修复**（`packages/daocut/studio/server/live-analysis.mjs`）：修复 `view()` 在初始 `load()` 后与后台 `finally { running.delete(key); }` 并发导致的偶发误报「任务中断」。
- **Codex MCP 只读复审**：分 Chunk A（编码器/导出/共享映射/并发恢复）与 Chunk B（粒度/文本结构/规则/单测）两批在 `D:\CodexWork\Daocut\.feat-0291` (`model: "gpt-5.6-sol"`, `sandbox: "read-only"`) 独立审查并关闭全部 P1 后，**Chunk A 与 Chunk B 均已正式返回 `PASS`**。
- **验证结果（隔离 `.tmp/`，已清理 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`）**：
  - `git diff --check`、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build` 全部通过（exit 0）。
  - 修改相关 7 项核心服务端测试套件（`upgrade-0294.test.mjs`、`text-structure.test.mjs`、`structure-composition.test.mjs`、`structure-plans.test.mjs`、`structure-local-plans.test.mjs`、`ai-structure-curated.test.mjs`、`live-analysis-windows.test.mjs`）**117/117 通过**（含本轮新增 Codex P1 与 `11.23` 实测回归）；`encoders.test.mjs`、`render.test.mjs`、`export-perf-0292.test.mjs` 同期通过；`@daocut/shared` **20/20** 通过；`apps/company-service` **47/47** 通过（`DAOCUT_COMPANY_TEST_ROOT` 隔离）。
  - 全量 `packages/daocut` `pnpm test` 运行 2479 项（2349 通过、25 跳过、105 项为既有历史基线差异：`export-snapshot`/`structure-batch-integration` 仍断言 1s 而非 5s 合并间隔、Windows 非管理员符号链接 `EPERM`、`server.test.mjs` / `subtitle-segments.test.mjs` / `whats-new.test.ts` / `product-structure-tags.test.ts` / `approved-prompts.test.mjs` / `acceptance-1123.test.mjs` 既有上游文案与版本基线，及环境代理下 Playwright UI 超时）。
- **`11.23` 真实双品 E2E 与保留成片/草稿成果（`.tmp/e2e-real-1123/`）**：
  - **「全羊毛马甲」**（39 候选 / 9 优选钩子）实跑产出 **1 钩 3 变体**（`1 secondary-multi + 2 primary-plus-secondary`），钩子 `卖269的东西，几百的，你自己看有多好。`（物理剔除「好」），全段单刀 `0.93s–4.58s`、`midChronological: true`、`hasIntro: false`、`pricePushMatched: true`；合并导出剪映草稿至 `.tmp/e2e-real-1123/preview-jianying/全羊毛马甲一钩三变合并验收` 耗时 `7868ms`、`__structureExportStats = {"encodes":20,"cacheHits":0,"lastEncoder":"h264_mf"}`，含 **2 处精确 `5,000,000` 微秒间隔** 与 0 字幕越界。
  - **「双仓眼部精华」**（80 候选 / 41 优选钩子）实跑产出 **1 钩 3 变体**（`2 primary-plus-secondary + 1 secondary-multi`），物理切碎如 `385.34s->394.02s` 拆为 `2.48s + 4.64s + 1.56s`、剥离无声纹 `是的，`/`老铁。`/`啊`/`哈` 等，全段单刀 `0.78s–4.92s`、`midChronological: true`。
  - 6 条 1.3 倍速独立可播放 `912x1920`（`h264_mf` + `nv12` + `aac`）成片 `.mp4` 已保留在 `.tmp/e2e-real-1123/preview-videos/`，连同 `.tmp/e2e-real-1123/preview-jianying/` 与 `e2e-results.json` 保留供验收，临时抽段源视频与缓存已清理。

---

- **阶段二（补充轮次，基线 `2e174bd`，包版本保持 `0.2.94`，未打包 `.exe`）豆包 ASR 2.0 官方 4 项能力补齐**：
  1. **语速与音量开关及声学高潮加权**（`doubao.mjs`、`transcription-seams.mjs`、`product-transcript-range.mjs`、`speech-granularity.mjs`、`text-structure.mjs`、`ai-structure-curated.mjs`、`ai-structure-priced.mjs`）：修复仅解析未开开关的遗漏，启用豆包 2.0 增强时透传 `show_speech_rate: true` 与 `show_volume: true`；跨接缝与词界完整保留 `speechRate` / `volume`，通过 `analyzeAcousticIntensity()` 将高音量 + 快语速 + 情绪标签加权识别「破价呐喊钩子」与「高潮逼单」（`acousticBoost` / `climaxPush`）。
  2. **说话人分离剔除场控/助播杂音**：开启 `enable_speaker_info: true` 并透传 `speaker`；`analyzeSpeakers()` 按有效发言总时长识别主讲人，将助播/场控短促插话标为 `offscreen_assistant`（置 `status: 'pending'` 并由 `AI_ORDER_OFFSCREEN_SPEAKER` 硬拦截），单说话人或无标签时安全回退；`live-analysis.mjs` 同步扩展 `transcriptHash` 对 2.0 元数据敏感失效并在已完窗口恢复路径透传完整 `speakerStats` / `baselineCues`。
  3. **显式锁死语义顺滑关闭与数字规范化**：全模式请求锁死 `enable_ddc: false`、`enable_itn: true`，避免字词时间戳与嘴型错位。
  4. **商品名自动注入 `corpus.context`、优雅降级与 `image_url` 边界核实**：`live-analysis.mjs` → `desktop-analysis-services.mjs` → `product-transcription.mjs` 自动将可见商品名合并入 `corpus.context`（`{"hotwords":[{"word":"..."}]}`）；`submit` 仅在明确 `400`/`403`/`45000001`/`45000010` 且非 `20000000`/`402`/`429`/`5xx` 时用新 `X-Api-Request-Id` 优雅降级重提一次（保留外层 `requestId`）；[EDITOR-REVERSE-AND-ALGORITHM-DESIGN-0.2.94.md](./EDITOR-REVERSE-AND-ALGORITHM-DESIGN-0.2.94.md) 已记录 `image_url` 须外部公网 URL 的官方边界，视觉协同保持本地离线处理。
  5. **审查与实测（`.tmp/verify-0294/`）**：Codex MCP（`gpt-5.6-sol`）初审指出 `doubao.mjs` 降级条件未显式排除 `402`/`429`/`5xx`/`20000000`（Blocking）及 `live-analysis.mjs` `transcriptHash`/恢复路径缺少完整上下文（High ×2），全部修复后复审返回 **`PASS`**；`npx pnpm@9.15.9 typecheck` 通过、`108/108` 服务端测试（含 `upgrade-0294.test.mjs` 6/6）及 `47/47` 公司服务测试全部通过，并已清理 `.release/win-x64*` 过渡构建目录。

---

## 2026-11-25 `0.2.94` 实证切碎算法升级、豆包 2.0 情绪/热词转写、轻量化画面标签与 `v12` 一钩多出 2+1 拼结构引擎（`feat/whole-live-pipeline-0.2.91`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，基于提交 `8bcbe69`（包版本 `0.2.93` → `0.2.94`：`packages/daocut/package.json`、`apps/desktop/package.json`）。严禁并全程未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`.fix286`、`.fix278`、`.p29`，也未修改 `G:\直播片段` 与 `G:\DaocutRecovery` 原片目录。
- **阶段一：剪辑师成片实证逆向与技术方案**（只读分析 `G:\直播片段` 15 条成片及 `11.23.remux.vtt` / `11.23.商品讲解时间表.md`，详见 [EDITOR-REVERSE-AND-ALGORITHM-DESIGN-0.2.94.md](./EDITOR-REVERSE-AND-ALGORITHM-DESIGN-0.2.94.md)）：
  - 梳理剪辑师前 3–10 秒挑钩子（价格对比/情绪反差/高刺激短句）、短句级切碎与口水废字边界掐尾、中段核心卖点按原片时间轴波纹顺接防动作跳切，以及跳过固定“产品介绍”的比例特征；制定豆包 2.0 ASR（`volc.seedasr.auc`）情绪/副语言识别、`corpus.context` 热词与 FFmpeg 首/中/尾轻量化画面特征协同接入方案。
- **阶段二：核心修改清单**：
  1. **豆包 2.0 ASR 接入与配置透传**（`packages/daocut/studio/server/providers/doubao.mjs`、`providers/index.mjs`、`keys.mjs`、`desktop-analysis-services.mjs`、`transcription-seams.mjs`、`product-transcript-range.mjs`、`apps/company-service/src/company-data.mjs`、`apps/company-service/public/app.js`、`studio/ui/src/lib/providers.ts`、`studio/ui/src/components/settings/ProvidersSection.tsx`）：
     - 保持 `'flash'`（`volc.bigasr.auc_turbo`）默认向后兼容，未开启时不附带额外请求或存储字段；标准版 2.0 支持 `enable_emotion_detection` 与 `corpus.context` 热词列表。
     - `parseUtteranceAdditions` 解析 `emotion` / `events` / `additions` 并在接缝调和（`transcription-seams.mjs`）及商品字幕切分（`product-transcript-range.mjs`，含跨词界裁切）完整保留。
  2. **极度切碎、口水去废字、情绪/动作保护与轻量化画面标签**（新增 `speech-granularity.mjs`、`lightweight-visual-tags.mjs`、`prompts/02-analyze-speech-curated-v4.txt`；更新 `prompts/02-analyze-speech-curated.txt`、`approved-prompts.mjs`、`text-structure.mjs`、`live-analysis.mjs`）：
     - `speech-granularity.mjs` 提供纯句/词级去废字（`trimFillerBoundaryCues` / `computeWordLevelTrim`）、ASR+文本混合高情绪钩子识别（`detectEmotionHook`）、视觉动作展示保护（`detectVisualActionCue`）、价格对比识别（`isPriceComparisonText`）及主/次卖点分类（`classifyCoreTiers`）。
     - `lightweight-visual-tags.mjs` 通过 FFmpeg 提取 `32×56` 灰度首/中/尾关键帧计算景别（`closeup`/`medium`/`wide`）、运动变化及 64 位签名，并在全部候选成功提取且未中止时缓存至 `<root>/.film/lightweight-visual-tags/`；`live-analysis.mjs` 将其独立存入 `state.analysis.lightVisualTags`，不修改 `output.candidates[i].details`，完整保持 `PRIVATE_CANDIDATES` 哈希一致性。
     - 冻结旧版分析提示词为 `PREVIOUS_V4_ANALYZE_SPEECH_PROMPT` / `PREVIOUS_V4_TEXT_STRUCTURE_PROMPT`，兼顾历史任务恢复。
  3. **`v12` 拼结构引擎（`ai-structure-plans-v12`）**（新增 `prompts/03-compose-structure-v12.txt`；更新 `ai-structure.mjs`、`ai-structure-priced.mjs`、`ai-structure-order.mjs`、`ai-structure-curated.mjs`、`ai-structure-required.mjs`、`structure-plans.mjs`、`structure-plan-availability.mjs`、`StructureWorkspace.tsx`）：
     - 将「价格对比 + 顺接逼单（`purchase`）」纳入钩子筛选并提高靠前排序权重（`priceEarly`、`pricePushMatched` 与画面连续性评分联动排序）。
     - 取消每条强制 `intro`（`optionalIntro: true`），允许带/不带产品介绍混合出片以降低同质化查重；`v11` 及更早版本保持严格兼容。
     - 实施单钩子裂变 3 条「**2 条主要卖点+补充次要卖点 + 1 条多维次要卖点变阵**」结构配比校验（`AI_FISSION_QUOTA_MISMATCH`），校验 `primary-plus-secondary` 含次要卖点、`secondary-multi` 含 ≥2 个不同次要卖点。
     - 强制中段主体及卖点严格按原片 `startMs` 升序拼接（`AI_BODY_CHRONOLOGY_VIOLATION`），允许开头钩子（含紧接逼单）跳切及结尾收尾逼单（含混合 `core+purchase` 角色），并支持本地轻量化画面连续性元数据与 `localVisualHash` 隔离（`shared` 请求及 `inputHash` 保持跨机完全一致）。
- **独立只读 Codex MCP 审查与复核（`gpt-5.6-sol`）**：
  - 初审未发现 Blocking，指出 6 项问题（3 High / 2 Medium / 1 Low）：`product-transcript-range.mjs` 全量与切界丢 `additions`/情绪字段、`lightweight-visual-tags.mjs` 部分失败/中止仍写 `complete` 缓存、`speech-granularity.mjs` `computeWordLevelTrim` 未传 cues 给情绪检测、`ai-structure-priced.mjs` 2+1 仅检数量未检结构配比、公私 `lightVisualTags` 哈希隔离与历史 `v8–v11` `inputHash` 一致性、`ai-structure-order.mjs` `!core` 豁免误伤混合角色。全部修复后，复审确认 6 项代码修复正确；补充强化 `upgrade-0294.test.mjs` 回归用例后终审返回 **PASS**。
- **隔离验证与构建边界（`.tmp/verify-0294/`，已清空 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`）**：
  - 核心测试在 `0.2.94` 版本提升后以干净状态复测（包括 `typecheck`、clean `build`、`upgrade-0294.test.mjs` 5 项、8 组核心服务端回归套件 99 项、以及 `apps/company-service` 47 项），并保留原有 `421d864` / `8bcbe69` 导出缓存、共享刷新、UI 双视口零重叠与 5 秒合并间隔能力（未破坏）。Playwright/UI 批次在 `product-structure-tags.test.ts` 与 `whats-new.test.ts` 存在 2 项自 `0.2.51` 起的历史既有 UI 断言失败（本任务未改动这两项既有测试）。
  - 本阶段仅构建内置 `company-profile.json` 的 Windows NSIS 本地测试安装包，**未推送到公司 LAN 更新服务器**。

---

## 2026-11-25 `0.2.93` 冷启动提速、UI 布局防重叠、合并导出 5 秒间隔与团队导出状态协同（`feat/whole-live-pipeline-0.2.91`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，基于提交 `421d864`（包版本 `0.2.92` → `0.2.93`：`packages/daocut/package.json`、`apps/desktop/package.json`）。严禁并全程未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`.fix286`、`.fix278`、`.p29`。
- **核心改动清单**：
  1. **冷启动与打开工程提速**（`packages/daocut/studio/server/server.mjs`、`whole-live-pipeline.mjs`、`studio/ui/src/api.ts`、`StructureWorkspace.tsx`、`acceptance-1123.test.mjs`）：
     - `GET /api/projects` 仅在 `?includeOverview=1` 时计算 `overviewSummary`，默认列表请求不再逐工程扫描 `.film/`、分析结果和批量导出目录。
     - `wholeLivePipeline.status(root, { includeExisting = false })` 仅在 `?includeExisting=1` 时调用 `inspectExisting(root)`；`StructureWorkspace.tsx` 挂载及 `1500ms` 轮询调用轻量 `wholeLiveStatus(projectId)`，仅在点击「整场分析」或触发 `409 WHOLE_LIVE_EXISTING_DATA` 保护弹窗时按需传 `{ includeExisting: true }` 拉取已有统计。
  2. **「整场分析」按钮位置与 2 处 UI 重叠修复**（`packages/daocut/studio/ui/src/components/StructureWorkspace.tsx`、`StructureExportBatches.tsx`）：
     - 保持「整场分析 / 暂停分析 / 继续分析」位于右侧「公共方案」面板中「按当前规则重拼」下方规则操作区（不放回顶栏），保留已有分析保护三选一弹窗与二次确认清空逻辑。
     - 规则面板各区块补充 `shrink-0`，`VirtualList` 外层增加 `overflow-hidden`，并将 `1.3 倍速 · 30～40 秒` 与 `刷新读取` 改为 `min-w-0 flex-1 truncate` + `shrink-0 whitespace-nowrap` 弹性排版，消除文字与按钮叠压。
     - 重构 `StructureExportBatches.tsx` 为纯垂直流式卡片布局（`flex-col gap-2`、`rounded-md border` 卡片、`block cursor-pointer select-none` summary 与 `block h-2 w-full` 进度条），消除「剪映批量导出」展开头部与批次状态/进度条上下叠加问题。
  3. **批量合并导出剪映草稿间隔放大至 5 倍**（`packages/daocut/studio/server/structure-export-combined.mjs`、`ExportCenter.tsx`）：
     - 将 `COMBINED_PLAN_GAP_SECONDS`（`planGapSeconds`）从 `1` 秒提升为 `5` 秒（5 倍），同步更新 `ExportCenter.tsx` 说明文案；`materializeCombinedExport` 与 `revisionOf` 继续依据 `snapshot.gapSeconds` 校验，完整兼容历史 `1` 秒及无间隔快照。
  4. **拼结构方案「导出状态（标记谁导出过）」团队协同**（`packages/daocut/studio/server/structure-export-history.mjs`、`server.mjs`、`structure-batch-exports.mjs`、`structure-workspace.mjs`、`apps/desktop/src/desktop-analysis-service.mjs`、`studio-analysis-bridge.mjs`、`studio-process.mjs`、`studio/ui/src/api.ts`、`lib/structure-workspace.ts`、`lib/structure-export-selection.ts`、`StructureWorkspace.tsx`、`ExportCenter.tsx`）：
     - 新增 `structure-export-history.mjs`，以每工程串行锁 + `writeAtomic` 原子写入 `.film/structure-export-history.json`（按 `id` 去重、倒序保留最多 50 条/方案）。
     - 通过桌面端 IPC `company-user` 读取当前登录员工姓名/账号，覆盖批量导出（含合并/独立导出与收据恢复/重试补偿）及个人草稿直接导出（成片/剪映草稿）完成节点；`server.mjs` 对直接导出采用 `recordingDirectExportJobs` + `recordedDirectExportJobs`（持久化成功后标记）与 `GET /exports` 补偿重试及 `shutDown()` 等待落盘，防止偶发写盘失败或退出抢占丢记录。
     - `GET /structure-plans` 附带 `exportHistory`、`GET /structure-export-history` 暴露完整摘要；前端方案卡显示 `已导出 · [导出人]（MM-DD HH:mm）`（多次附加 `· 共N次`），结合 WebSocket 事件与 15s 可见轮询实时同步。
     - `ExportCenter.tsx` 导出含已导出记录的方案时弹出「已导出方案提醒」轻量确认框，支持「跳过已导出项，仅导出未导出方案」与「仍全部重新导出」。
- **独立只读 Codex MCP 审查与复核（`gpt-5.6-sol`, `reasoning_effort: low`, `cwd: D:\CodexWork\Daocut\.feat-0291`）**：
  - 初审指出 1 项 Medium：`server.mjs` 直接导出在异步 `recordPlanExports` 成功前就写入 `recordedDirectExportJobs` 并吞错，可能导致写失败丢失记录。已改为 `recordingDirectExportJobs` + 仅持久化成功后写入 `recordedDirectExportJobs`、`GET /exports` 补偿重试及 `shutDown()` `Promise.allSettled([...pendingDirectHistoryWrites])` 等待落盘。
  - 复审返回 **PASS**（0 Blocking / 0 High / 0 Medium）。
- **隔离实测结果（`.tmp/verify-0293/`，已清除 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`）**：
  - `npx pnpm@9.15.9 --version`：`9.15.9`
  - `npx pnpm@9.15.9 typecheck`：退出码 `0`（`shared`、`daocut`、`desktop`）
  - 清理 `studio/ui/dist` 后 `npx pnpm@9.15.9 build`：退出码 `0`
  - 11 组服务端与 Playwright 回归套件（`upgrade-0293.test.mjs`、`upgrade-0293-browser.test.mjs`、`acceptance-1123.test.mjs`、`acceptance-1123-browser.test.mjs`、`structure-batch-ui-browser.test.mjs`、`structure-batch-exports.test.mjs`、`structure-export-hang.test.mjs`、`export-perf-0292.test.mjs`、`shared-refresh-perf-0292.test.mjs`、`production-0286-fixes.test.mjs`、`milestone1-whole-live.test.mjs`）：**62/62 通过，0 失败**（其中 `upgrade-0293-browser.test.mjs` 在 `1280×720` 与 `1440×900` 双视口实测 `getBoundingClientRect` 零重叠，验证跳过已导出/全部重导与徽标展示）。
- **0.2.93 Windows NSIS 测试安装包与冷启动实测（暂未发布至公司更新通道）**：
  - **安装包完整路径**：`D:\CodexWork\Daocut\.feat-0291\apps\desktop\.release\win-x64-1795583666076\out\Daocut-Setup-0.2.93-x64.exe`
  - **大小 / SHA-256**：`275475630` 字节 / `3E3126D86F8333194F376C324429AEF5E1976B0DE0AD5CD0EA5EC5529029A826`
  - **解包与冷启动核验**：`7za.exe` 解包至 `.tmp/verify-0293/installed-app`，确认 `resources/company-profile.json`（`https://192.168.10.32:4715`）与 `daocut` `0.2.93` 就位；隔离 `DAOCUT_HOME=.tmp/verify-0293/cold-launch-2/home` 下启动 `Daocut.exe` 到 `/api/health` 就绪耗时 **`1167 ms`**、`/api/projects` 响应累计 **`1180 ms`**（13 ms 返回），进程稳定保活。

---

## 2026-11-25 `0.2.92` 导出提速（排队/大原片防全盘哈希/切段缓存）与共享读取优化（`feat/whole-live-pipeline-0.2.91`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，基于提交 `6b5ecda`（包版本 `0.2.91` → `0.2.92`：`packages/daocut/package.json`、`apps/desktop/package.json`）。严禁并全程未触碰 `D:\Daocut\`、`D:\OpenFilm\`、`.fix286`、`.fix278`、`.p29`。
- **核心改动清单**：
  1. **修复主界面「导出 -> 剪辑工程（剪映草稿）」卡「等待中」与双通道隔离**（`packages/daocut/studio/ui/src/lib/export-jobs.ts`、`ExportTray.tsx`、`i18n/*.ts`、`studio/server/exports.mjs`）：
     - `mergeExportJobs` 引入状态等级（`waiting < running < terminal`）与终态粘性（`done`/`failed`/`cancelled` 不可被旧消息覆盖），并保持列表原位更新不跳动；`exports.mjs` `start`/`startAll`/`startSnapshot` 先调用 `next()` 再返回快照（同步更新 `exports.test.mjs:455` 断言）。
     - `exports.mjs` 拆分为 `interactive` 与 `batch`（`internal` 批量快照）双通道串行，避免后台批量导出阻塞用户手动导出；`sweep()` 通过 `skipNames` 匹配任务 ID 且仅清理已退出进程残留；`waiting` 任务携带 `queuedBehind: { count, kinds }` 并在 `ExportTray.tsx` 展示排队前置任务数量与类型（取消等待中任务时同步广播后续排队状态）。
  2. **大原片防全盘 SHA-256 校验**（`packages/daocut/src/shared-media-reference.mjs`、`studio/server/export-source-guard.mjs`、`shared-media.mjs`、`structure-export-media.mjs`、`structure-export-snapshot.mjs`）：
     - `mediaContentHash` 新增 `signal` 取消支持、引用计数 `AbortController`、`lookupCachedMediaHash`（只查内存/磁盘缓存不读盘）与测试计数钩子 `__mediaHashStats`。
     - 新增 `DAOCUT_EXPORT_FULL_HASH_MAX_BYTES`（默认 `64 MiB`）：超过阈值且模式为 `reference` / `project-reference` 的旧全量 SHA-256 记录，若无 `media-identities-v1` 缓存则不再流式读取全盘视频，改为核对文件 `size` + `SAMPLED_MEDIA_IDENTITY`（至多 8 MiB 采样）并在 `studioHome/cache/export-bindings-v1/` 持久化绑定；小文件（`<= 64 MiB`）、`verified-copy` 及完整备份仍保持全量 SHA-256 校验。
     - `assertExportSources` 通过 `resolveSharedMedia(..., { verifyReferenceContent: false })` 避免前置触发全盘读取，同种 `identityKind` 出现冲突 SHA 时直接拒绝；校验通过后仅将真实全量/采样校验结果写入 `hashes`，大文件旧记录的导出信任映射隔离保存在 `exportTrustedRefs`（绝不污染 `mediaContentHash` / `verified-copy` / 备份）。
     - `assertExportSources` 接入 `onProgress` 与 `signal`（准备阶段进度不再静默卡住）。
  3. **剪映切段硬件编码与持久缓存**（`packages/daocut/src/encoders.mjs`、`studio/server/structure-export-media.mjs`、`exports.mjs`）：
     - 切段排除 `h264_mf`（优先 `h264_nvenc` / `h264_qsv` / `h264_amf`，`nvenc` 加 `-forced-idr 1`，不可用或校验失败时调用 `broken(hw)` 回退 `libx264 -preset superfast`），NLE 切段跳过 `-movflags +faststart` 重写，保留 `-fps_mode passthrough`、`aresample=48000:async=1:first_pts=0,apad` 与 `coversRange` 校验。
     - 对齐配对画面/声音 `(from, to)` 键，排除含 Alpha 通道源的切段有损转码；在 `<root>/.film/cache/nle-cuts/` 建立持久切段缓存（键含 `realpath/size/mtimeMs/sampled/from/to/encoderProfile/fps`，命中时校对 `size` 与切段 `sha256` 后硬链接复用），并带 `activeNleCutKeys` 保护与串行 `pruneNleCutCache`（14 天 / 默认 `20 GiB` 上限）。
  4. **打开共享工程与「刷新共享分析和方案」提速 + 单飞锁**（`packages/daocut/studio/server/shared-analysis.mjs`、`existing-analysis-publication.mjs`、`shared-project-open.mjs`、`shared-original-associations.mjs`、`structure-drafts.mjs`、`product-workflow.mjs`、`studio/ui/src/api.ts`、`lib/sharedResume.ts`、`ProductPanel.tsx`、`ExistingAnalysisSharing.tsx`）：
     - 新增按请求隔离的 `AsyncLocalStorage` `withReadScope`（请求内缓存 `settings`、`readManifest`、`sourceIdentity` 与 `history`，跨请求绝不残留），`catalog(..., { verifyCounts: false })` 跳过已导入行的 `historicalArtifact` 读盘与哈希，`importResult` 补回 `count`。
     - `resumeSharedAnalyses` 将 `unchanged()` 守卫移至跳过判断之后、用 `Map` 消除 O(N^2) scope 过滤；`readOriginalAnalysisReceipts`（并发 8 + `Set` 去重）与 `structureDraftPrivateState`（并发 4）有界并发读盘。
     - 服务端 `openings` 对同源重复 `resume` 复用在途 Promise 并暴露只读内存的 `GET product-workflow/resume-shared/progress`；前端新增模块级 `resumeSharedWithSingleFlight`（拦截同源并发点击及 409 重试轮询）、组件 `identity` 锁与秒级阶段进度文案。
- **双工具只读审查与修复**：
  - **Claude 只读审查与复审（`research` subagent）**：初审指出 1 High（`rememberVerifiedMediaHash` 污染全量 `hashes` 及同种冲突哈希首轮放行）、4 Medium（TOFU `version === 1` 校验、`sweep()` `activeNames` 匹配、`cancel()` 排队更新/列表跳动/`queueSep` 国际化、Alpha 拦截/对称 `sound.to`/`broken(hw)`、`readSharedResumeProgress` 非 resume 活跃状态与 409 重试循环）、1 Low（恢复 `export-jobs.test.ts` 原有用例、`resumeLock` 按 `identity` 隔离）。全部修复后复审返回 **PASS**。
  - **Codex MCP 只读审查与复审（`gpt-5.6-sol`, `reasoning_effort: low`, `cwd: D:\CodexWork\Daocut\.feat-0291`）**：初审指出 1 High（`verified-copy` 走大文件采样快捷方式）、2 Medium（切段缓存未校验 `sha256`、`pruneNleCutCache` 并发删除在途条目）、1 Low（终态粘性）；复审指出 `allowSampledBinding` 默认应为 opt-in 及 `verifiedSources` 缓存键需包含 `source.mode !== 'verified-copy'`。全部修复后终轮复审返回 **PASS**。
- **隔离实测结果与耗时对比（`.tmp/perf-0292/` 隔离环境，已清空 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`）**：
  - `npx pnpm@9.15.9 typecheck`：退出码 `0`（`shared`、`daocut` server+ui、`desktop` chat+shell 全部通过）
  - 清理 `studio/ui/dist` 后 `npx pnpm@9.15.9 build`：退出码 `0`
  - 新增/专项单测（`export-jobs.test.ts`、`export-perf-0292.test.mjs`、`shared-refresh-perf-0292.test.mjs`）：
    - 合成 `3.1 MiB` 旧全量 SHA 原片在 `DAOCUT_EXPORT_FULL_HASH_MAX_BYTES=1048576` 下执行守卫与完整剪映导出：**`__mediaHashStats.fullHashBytesRead = 0`**，采样读取 `<= 8 MiB`，替换后正确拒绝。
    - 剪映切段导出耗时：冷导出（2 次编码）**`530–687 ms`** -> 缓存命中再导出（0 次编码、2 次缓存命中）**`404–438 ms`**（含草稿生成，省去全部 `ffmpeg` 切段编码）。
    - 20 商品并发「刷新共享分析和方案」：**`47 ms`**，`catalogCalls = 1`、`historicalArtifactCalls = 0`，并发双请求返回一致结果且无 409。
    - `batch`（internal）阻塞时 `interactive` 导出立即进入 `running` 并完成。
  - 27 组核心服务端/TS 回归套件（含上述新增 3 组）：**202/203 通过**；唯一失败 `logical-media-reference.test.mjs:42` 系该测试自身硬编码 `PLAYWRIGHT_BROWSERS_PATH='D:/Daocut/App/resources/runtime/ms-playwright'` 导致的宿主路径漂移（该文件其余 9 项均通过）。
  - 4 组 Playwright 浏览器套件（`shared-product-entry-browser`、`existing-sharing-refresh-browser`、`shared-live-reopen-refresh-browser`、`acceptance-1123-browser`）：**4/4 通过，0 失败**（已为 `existing-sharing-refresh-browser.test.mjs` 补齐 `@` 别名回退以适配 `@/lib/*` 导入）。
  - `exports.test.mjs`：**59 通过、4 跳过（`# no pgrep`）、1 失败**（`exports.test.mjs:1344` 为已知未开启 Windows 开发者模式符号链接 `EPERM` 环境漂移）。
- **0.2.92 Windows NSIS 测试安装包与本地核验（暂未发布至公司更新通道）**：
  - **安装包完整路径**：`D:\CodexWork\Daocut\.feat-0291\apps\desktop\.release\win-x64-1795580954109\out\Daocut-Setup-0.2.92-x64.exe`
  - **大小 / SHA-256**：`275471744` 字节 / `751777F611923EA8BC7284180DAEEF4162A5B460F59821BDBE3AEDDC7AD5C919`
  - **解包与冷启动核验**：`7za.exe` 解包至 `.tmp/verify-0292/installed-app`，确认 `resources/company-profile.json`（`稻田公司` / `https://192.168.10.32:4715`）存在、`resources/app.asar.unpacked/node_modules/daocut/package.json` 版本为 `0.2.92`；在隔离 `DAOCUT_HOME=.tmp/verify-0292/home` 下冷启动 `Daocut.exe` 保持存活 6 秒以上后正常终止。
- **边界与待真机验收项**：
  - 大体积旧版全量 SHA `reference` / `project-reference` 首次导出采用「`size` + 采样绑定」首次信任策略（`0.2.92` 产品取舍，存在首次导出前已被等长+同时间戳篡改的理论边界）；`verified-copy` 与完整备份仍执行全字节校验。
  - 真机多小时大原片（如 `11.23.mp4`）实际导出与共享刷新体验、GPU 硬件编码（`nvenc` / `qsv` / `amf`）在员工机上的实测表现仍待本机安装包实测验收；本版本尚未调用 `publish-lan-update.mjs` 推送到公司全员更新服务器。

---

## 2026-11-25 `0.2.91` 拼结构导出提速优化与 `v11` 跨段导出修复（`feat/whole-live-pipeline-0.2.91`）

- **解决的问题与优化点**：
  1. **修复 `v11` 跨讲解段（`intervalId: '__all__'`）草稿与导出校验**（`packages/daocut/studio/server/structure-export-snapshot.mjs`、`structure-drafts.mjs`）：`publicFilm()` 与 `checkedPlan()` 支持 `__all__` 范围校验（要求全部片段落在同一商品可见非拼接讲解段内，仍严格拦截落在间隔空白段的越界片段），并在 `structure-export-hang.test.mjs` 新增端到端回归测试。
  2. **并行选段编码与 `superfast` 预设**（`packages/daocut/studio/server/structure-export-media.mjs`）：将单线程串行剪切改造为基于 CPU 核数（`2–4` 并发）的 `createLimiter()` 并行剪切编码，编码预设调整为 `-preset superfast`（保持 `-crf 18`、`yuv420p`、`-fps_mode passthrough` 与 TS preroll 校验），并通过联动 `AbortController` 确保任一错误或取消立即中止兄弟 `ffmpeg` 进程。
  3. **批级缓存复用与去重，消除重复探测与重复哈希**（`structure-export-media.mjs`、`structure-export-combined.mjs`、`structure-export-snapshot.mjs`、`structure-batch-exports.mjs`）：
     - 批内共享 `factsCache`（并发 `probeSource` 去重）、`verifiedSources`（保留每次 `fs.stat` 实时篡改检测，去重昂贵的 `mediaContentHash`）与 `captureCache`（批内缓存草稿扫描、采样哈希与公共字幕推导，不绕过捕获后 TOCTOU 复核）。
     - `materializeSelectedMedia` 对已切完且校验过 SHA-256 的片段写入 `knownHashes`，`visit(stage)` 直接复用而不再二次读取全盘 `.mp4` 算哈希。
     - `materializeCombinedExport` 在保持 `prepared[partIndex]` 顺序和全局 `limiter` 上限的前提下，以 `Math.min(2, parts.length)` 并行准备多方案部分并单调聚合进度。
  4. **NLE 导出并行探测与前端空闲停轮询**（`exports.mjs`、`StructureExportBatches.tsx`）：`exportNle()` `plain` 分支对去重后的原片路径做 `8` 并发 `ffprobe` 预热；`StructureExportBatches.tsx` 在无 `preparing`/`waiting`/`running` 批次时停止 `1200ms` 轮询。
- **独立只读 Codex MCP 审查（`gpt-5.6-sol`, `reasoning_effort: low`, `cwd: D:\CodexWork\Daocut\.feat-0291`）**：返回 **PASS — no Blocking, High, or Medium findings**。
- **隔离实测结果**：
  - `npx pnpm@9.15.9 typecheck`：退出码 `0`
  - 清理 `dist` 后 `npx pnpm@9.15.9 build`：退出码 `0`
  - 末次代码与测试改动后串行运行 11 组导出与核心回归套件（`structure-export-media`、`structure-export-snapshot`、`structure-export-hang`、`structure-batch-exports`、`structure-speed-export-integration`、`structure-version-workspace-exports`、`production-0286-fixes`、`milestone1-whole-live`、`acceptance-1123`、`acceptance-1123-browser`、`structure-batch-ui-browser`）：**81/81 通过，0 失败**（`structure-export-hang.test.mjs` 修复自身测试缓存复用顺序后单独重跑 **5/5 通过**）。
- **重建 Windows NSIS 安装包与公司通道正式发布**：
  - **已发布代码提交**：`79ab9d11bbb2c49f4c143af1f87e9d598e0bd3f5`（分支 `feat/whole-live-pipeline-0.2.91`）
  - **安装包完整路径**：`D:\CodexWork\Daocut\.feat-0291\apps\desktop\.release\win-x64\out-1795538732099\Daocut-Setup-0.2.91-x64.exe`
  - **大小 / SHA-256 / SHA-512**：`279535488` 字节 / `1CB0FE018B89C4E38D903598EB8E5C0119CF6A5C816787B38FE4C7A25F05A3EF` / `aV1AXiK4Bm27La+AOdcP7voTKeyJ9jJ3pPffy96+6eVt4UqJv3w+YCw0giWLfHgK1VMyApQQ2rUsaOTuB/0w6w==`
  - **原更新清单备份**：发布前已备份 `0.2.89` 的 `latest.yml` 至 `D:\CodexWork\Daocut\.feat-0291\.tmp\release-0291\latest.yml.before-0.2.91.bak`（原 `sha512: zKpQmNLltaXU9mvQ49bLMkFm8QaQfrL717BcTpq7sXJwOdAD4A9utnUMr6QwEZRq2o4+CvoF4iqzgp16OyeubQ==`、`size: 275322610`）。
  - **公司通道发布与实时 HTTPS 核验**：
    - 执行 `node apps/desktop/scripts/publish-lan-update.mjs --from=D:\CodexWork\Daocut\.feat-0291\apps\desktop\.release\win-x64\out-1795538732099 --data-dir=D:\Daocut\CompanyData`（退出码 `0`），推送 `Daocut-Setup-0.2.91-x64.exe`、`Daocut-Setup-0.2.91-x64.exe.blockmap` 与 `latest.yml` 至 `D:\Daocut\CompanyData\updates\win\x64`。
    - 实时 HTTPS 核验 `https://192.168.10.32:4715/updates/win/x64`：`GET latest.yml` 返回 `200`（`version: 0.2.91`、`size: 279535488`，与本地 `latest.yml` 逐字节一致）；`HEAD Daocut-Setup-0.2.91-x64.exe` 返回 `200`（`content-length: 279535488`）；`GET Range: bytes=0-1023` 返回 `206`（`1024` 字节）；`HEAD Daocut-Setup-0.2.91-x64.exe.blockmap` 返回 `200`（`content-length: 292088`）。
  - **解包校验**：已通过 `7za.exe` 解包校验 `resources/company-profile.json`（`https://192.168.10.32:4715`）、`product.json`（`company.required: true`、`desktop.updates: "https://192.168.10.32:4715/updates"`）、`app-update.yml`，并对解包后的 `studio/ui/dist` 通过 `acceptance-1123-browser.test.mjs` 验证通过。

---

## 2026-11-25 `0.2.91` 界面还原、整场拦截/暂停加固与公司版安装包重建（`feat/whole-live-pipeline-0.2.91`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，基于历史提交 `cf49200`（还原全部 UI 与设置页）叠加 `4955090` / `dae2317` 纯后端增强与本次整场防误触/暂停控制重构。未改动 `.fix286`、`.fix278`、`.p29`、`.feat-0290`、`.feat-packaging`、`D:\Daocut\CompanyData\company.sqlite`、`D:\Daocut\App\resources\company-profile.json` 及 `D:\OpenFilm\`。
- **核心改动**：
  1. **界面彻底还原 + 纯后端增强完整保留**：
     - 还原 `packages/daocut/studio/ui/` 全部界面与设置组件（含 `SettingsModal.tsx`、`ProvidersSection.tsx`、`CompanySection.tsx`、`ProductPanel.tsx`、`ProjectsView.tsx`）及 `shared-project-open.mjs`、8 份浏览器测试、桌面错误文案至 `cf49200` 原始稳定版（保留「通用」设置页与公司托管模式「公司账号」入口原样）。
     - 完整保留纯后端与流水线增强：豆包 ASR 标准版 2.0（`volc.seedasr.auc`）异步转写、`apps/company-service` 设置下发、导出取消防卡死、同品名跨讲解段归并 & 闲聊静默归入 `chitchat`、区间级并发执行 & 截断 JSON 断尾抢救、拼接规则引擎 `v11`（`ai-structure-plans-v11`、`03-compose-structure-v11.txt`）、6 种候选开头状态记录与 `openingStatuses` 优先补齐。
     - `packages/daocut/studio/ui/src/components/StructureWorkspace.tsx` 仅做 1 行兼容补丁，将 `'ai-structure-plans-v11'` 加入覆盖进度版本号列表。
  2. **拦截 1 — 已有分析防误触保护 & 二次确认清空**（`packages/daocut/studio/server/whole-live-pipeline.mjs`、`ProjectView.tsx`）：
     - 新增 `inspectExisting(root)` 与 `GET /api/projects/:id/whole-live/inspect`（并随 `whole-live/status` 返回 `existing`），汇总转写字幕、可见商品、讲解段、已分析区间、候选与结构方案数量。
     - `start()` 在存在历史成果且未显式传入 `mode: 'resume'` 时严格拒绝并返回 `409 WHOLE_LIVE_EXISTING_DATA`（0 模型调用）；`mode: 'reset'` 未传 `confirmReset: true` 时返回 `409 WHOLE_LIVE_RESET_CONFIRM_REQUIRED`；确认清空时先核验来源并完成 `authorizeTask()` 授权，再执行 `resetWholeLiveArtifacts()`（仅删除本地 `.film` 派生目录并保留 `analysis.sources`、`film.html` 与原片文件）。
     - `ProjectView.tsx` 顶栏新增紧凑按钮「整场分析」，检测到已有成果时弹出 3 选 1 拦截窗（「从断点续跑 / 补全缺失项」「全部清空重新分析」「取消」），选择清空须经二次确认弹窗后才提交 `mode: 'reset', confirmReset: true`。
  3. **拦截 2 — 运行中合作式暂停与断点续跑**（`whole-live-pipeline.mjs`、`ProjectView.tsx`）：
     - 运行期间按钮实时切换为「暂停分析」，点击调用 `POST /api/projects/:id/whole-live/pause`，停止派发新的来源准备、区间分析或结构生成请求，等待当前单条请求安全落盘后进入 `paused`（`resumable: true`）；随后按钮切换为「继续分析」，点击直接从断点续跑。
- **独立只读 Codex MCP 审查与修复（`gpt-5.6-sol`, `reasoning_effort: low`, `cwd: D:\CodexWork\Daocut\.feat-0291`）**：
  - 初审指出 1 项阻塞发现：`whole-live-pipeline.mjs` 中 `resetWholeLiveArtifacts()` 原本先于 `authorizeTask()` 执行，若授权失败会导致已有成果被清空。已修复为先校验来源并完成 `authorizeTask()`，再执行 `resetWholeLiveArtifacts()`，并在 `milestone1-whole-live.test.mjs` 新增授权失败保护回归用例。
  - 二次只读复核确认通过，无新阻塞/高/中危缺陷。
- **隔离实测结果（`.tmp/test-run` 与 `.tmp/verify-0291`，清除 `OPENFILM_*`、`DAOCUT_COMPANY_*`）**：
  - `git diff --check HEAD`：退出码 `0`
  - `npx pnpm@9.15.9 --version`：`9.15.9`；`npx pnpm@9.15.9 typecheck`：退出码 `0`（`shared`、`daocut`、`desktop`）
  - 清理 `dist` 后 `npx pnpm@9.15.9 build`：退出码 `0`（`daocut build:ui` + `@daocut/desktop build:shell`）
  - 末次服务端修复后串行运行：`milestone1-whole-live.test.mjs`、`acceptance-1123.test.mjs` -> **6/6 通过，0 失败**
  - `acceptance-1123-browser.test.mjs`（分别指向源码 `studio/ui/dist` 与安装器解包后 `studio/ui/dist`）-> **均通过（0 失败）**，验证「通用」设置保持原样、「公司账号」入口正常、已有分析 3 选 1 拦截、二次确认清空及暂停/续跑链路。
  - `npm --prefix apps/company-service test`（`DAOCUT_COMPANY_TEST_ROOT=.tmp/test-run/company-tests`）-> **47/47 通过，0 失败**
  - 前序同批回归（代码在 UI 恢复后运行）：`structure-rules-entry-browser`、`structure-batch-ui-browser`、`existing-publication-ui-browser`、`structure-workspace`（服务端与 TS 单测）均全部通过；`providers/doubao-standard`、`structure-export-hang`、`ai-structure-plans`、`ai-structure-priced`、`product-discovery`、`live-analysis-concurrent-scope`、`production-0286-fixes`、`structure-plans`、`milestone2-rules-engine` 在修复 `HttpError` 测试断言前已全部通过（服务端相关文件未再变更，仅 `whole-live-pipeline.mjs` 调整了 `reset` 与 `authorizeTask` 顺序）。
  - 基线已知漂移：`product-preparation-browser.test.mjs` 在 `cf49200` 基线即存在按钮文案选择器漂移（`'拆商品'`/`'继续拆商品'` vs `ProductPreparation.tsx` 的 `'转写'`/`'继续拆品'`），保持 `cf49200` 原样未改。
- **Windows NSIS 安装包构建与公司托管模式核验**：
  - 依据 `apps/desktop/scripts/build-daocut.mjs` 只读读取工作树内已核验的 `apps/desktop/.release/company-profile.json`（拷贝自 `.release/win-x64/company-profile.json`，未触碰 `D:\Daocut\App\`）并配置 `--updates=https://192.168.10.32:4715/updates`：
  - **安装包完整路径**：`D:\CodexWork\Daocut\.feat-0291\apps\desktop\.release\win-x64\out-1795536326168\Daocut-Setup-0.2.91-x64.exe`
  - **安装包大小 / SHA-256**：`278202073` 字节 / `532507FFBBDD1AE0DB25D7C078247D49688549D1A32A2CAFAC4E672D1B8358E8`
  - **解包与隔离启动验证**：通过 `7za.exe` 将安装包完整解包至 `.tmp/verify-0291/installed-app`（1096 文件），核验 `resources/company-profile.json`（`稻田公司` / `https://192.168.10.32:4715`）、`resources/app.asar.unpacked/node_modules/daocut/product.json`（`company.required: true`、`desktop.updates: "https://192.168.10.32:4715/updates"`）与 `resources/app-update.yml` 均完整就位；在隔离 `DAOCUT_HOME=.tmp/verify-0291/home` 下冷启动 `Daocut.exe` 保持运行 6 秒以上后正常退出，并对解包产物中的 `studio/ui/dist` 通过 `acceptance-1123-browser.test.mjs` 验证通过。
- **未验证边界**：真实员工电脑经图形安装向导覆写安装及登录 `https://192.168.10.32:4715` 真实公司服务器、豆包 2.0 云端长音频转写与 DeepSeek 线上实盘响应仍待真机环境验收。

---

## 2026-11-24 整场分析与拼接全链路升级（`feat/whole-live-pipeline-0.2.91`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0291`，分支 `feat/whole-live-pipeline-0.2.91`，基于 `4955090`（`feat/p0-ui-perf-0.2.90`，完整保留极简界面框架与豆包标准版 2.0 后台配置，未改动 `.feat-0290` / `.fix286` / `.fix278` / `.p29` / `.feat-packaging` 及生产目录）。
- **核心改动（3 个里程碑顺序落地）**：
  - **里程碑 1（数据归集与任务并发底座）**：
    - `packages/daocut/studio/server/product-discovery.mjs`：新增同场同名商品跨讲解段归一化归并（`normProductName`、`knownByName`、`sameLiveProduct`），拓展闲聊过渡匹配并把闲聊静默归入 `chitchat`（留原片、不打标、不进 `unassigned` 待确认队列、不切碎/阻塞相邻讲解段）。
    - `packages/daocut/studio/server/text-structure.mjs`：新增 `salvageTruncatedJson`、`isPartialRecovery`、`hasSalvageableContent`，仅在未闭合截断时抢救完整前缀片段/方案并标记 `partialRecovery: true`（绝不伪造截断 `prices`，且拒绝闭合根对象后附带非法尾随文本的串行抢救）。
    - `packages/daocut/studio/server/live-analysis.mjs` & `product-workflow.mjs`：分析任务锁从工程/源级细化为 `(productId, intervalId)` 区间级并发执行（转写/拆品保持源级互斥），状态写入接入 `withStateLock`/`updateState` 串行化保护。
    - `packages/daocut/studio/server/structure-plans.mjs` & `whole-live-pipeline.mjs`（新增）& `server.mjs`：支持跨讲解段 `includeAllIntervals` / `intervalId: '__all__'` 联合输入与 `localIntervalIds` 定位映射；新增可断点续跑的整场编排器 `.film/whole-live-progress.json`（同步 `startingRuns` 去重、同源串行准备后按商品并发分析并在首商品/就绪商品完成后立即拼结构、单品失败隔离、`retryAcknowledged` 显式门控防静默重发付费重试、按完成度聚合 `complete`/`partial`/`failed` 且绝不自动导出），接入 `POST /api/projects/:id/whole-live/start` 与 `GET /api/projects/:id/whole-live/status`。
    - `packages/daocut/studio/server/shared-live-folder.mjs` & `projects.mjs`：重开同一直播文件夹除近期列表外回溯扫描 `listProjects()`，按原片大小/哈希匹配并优先恢复已含分析/字幕/方案的工程；阻止在 `.daocut-shared/manifest.json` 目录误建空白 `film.html`（返回 `409 live-folder-not-project`）。
  - **里程碑 2（拼接规则引擎升级）**：
    - `packages/daocut/studio/server/ai-structure.mjs`、`ai-structure-priced.mjs`、`structure-plan-availability.mjs`、`prompts/03-compose-structure-v11.txt`（新增）：冻结历史 `ai-structure-plans-v10` 不变（保持 `0.2.89` 兼容与 `38999ms` 基线测试），新增 `WHOLE_LIVE_VERSION = 'ai-structure-plans-v11'` 作为默认 `AI_STRUCTURE_VERSION`（`shortMinDurationMs: 13846`、`shortMinSourceDurationMs: 18000`、`allowTieredPrices: true`、`dedupOverlappingAudio: true`）。
    - `packages/daocut/studio/server/structure-composition.mjs`：支持多讲解区间 `engineInput.scopes` 联选与跨段 `requires`（保留「今天刚才买到的」等买赠限制前置条件）。
    - `packages/daocut/studio/server/ai-structure-order.mjs`：区分档位条件（`TIER_CONDITION_KEYS`，允许「一袋 15.9 / 三袋 39.9」多档共存，同时继续拦截 `规格` 冲突）；支持 ~24s 完整连贯短版（`durationVariant: 'short'`）；新增 `dedupSequenceClips` 审核前自动原声包含/边界重叠去重（标记 `audioDeduped` 且不改写原始 `candidates`）。
  - **里程碑 3（6 种开头状态透出、补拼与首页计数器）**：
    - `packages/daocut/studio/server/ai-structure-plans.mjs`：为 `coverage.perOpening` 透出 6 种状态（`used` 已用 / `unsubmitted` 尚未提交 / `submitted_pending` 已提交未收到结果 / `request_failed` 请求失败 / `model_empty` 模型没给方案 / `rule_rejected` 提案被规则拒绝）、原话/起止时间与原因，`openingId` 本地化；支持 `openingStatuses` 筛选（优先补发 `unsubmitted`），补发前 0 成本自动恢复 `submitted_pending` 本地已保存返回。
    - `packages/daocut/studio/server/structure-workspace.mjs` & `server.mjs`：新增 `overviewSummary` 与 `GET /api/projects/:id/overview-summary`，并为 `GET /api/projects` 挂载 `overview`（目录修改时间指纹缓存静态方案统计 + 实时读取 `.film/structure-export-batches` 与 `exports.list()`，`GET /api/projects` 使用 4 并发上限工作池）。
    - `packages/daocut/studio/ui/src/api.ts`、`lib/structure-workspace.ts`、`lib/structure-plan-card.ts`、`components/ProjectsView.tsx`、`components/ProjectView.tsx`、`components/StructureWorkspace.tsx`：首页与工程顶栏展示「待出首条方案商品」「未用候选开头」，仅在开始导出后展示「未写完视频文件」；草稿态通过 `structure?.ownerId ?? projectId` 锚定父工程发起整场分析与概览查询；方案卡透出 `短版` / `已去重` 徽标、可折叠 6 状态原话清单面板及「优先补尚未提交」按钮（发送 `openingStatuses: ['unsubmitted']`）。
- **新增测试文件**：
  - `packages/daocut/studio/server/milestone1-whole-live.test.mjs`（1.1–1.4：同场跨段合并/闲聊静默、截断 JSON 抢救与脏尾拒收、并发启动去重与 `retryRequired` 人工确认门控、同文件夹复用）
  - `packages/daocut/studio/server/milestone2-rules-engine.test.mjs`（2.1–2.4：跨段连选与条件句、双档价格共存、~24s 短版与原声去重）
  - `packages/daocut/studio/server/acceptance-1123.test.mjs`（6 开头状态+原话/时间/原因、`unsubmitted` 优先补发与 0 成本恢复、全部 7 项 11.23 验收场景端到端及手动作业批导出计数归零）
  - `packages/daocut/studio/server/acceptance-1123-browser.test.mjs`（Playwright 真实构建 UI 端到端回归：首页/顶栏计数器、整场触发不自动导出、6 状态面板、短版/已去重徽标、优先补发与导出后显示未写完文件数）
- **独立只读 Codex MCP 审查与修复（`gpt-5.6-sol`, `reasoning_effort: low`, `cwd: D:\CodexWork\Daocut\.feat-0291`）**：
  - **首轮分域双路复审**发现 2 个 Blocking、2 个 High、2 个 Medium，已全部修复并通过复测：
    1. `whole-live-pipeline.mjs`：在 `start()` 首个 `await` 前加入同步 `startingRuns` 占位防并发重复扣费；取消对 `plan.retryRequired === true` 及失败结构的静默自动重试，未传显式 `retryAcknowledged: true` 时暂停为 `retry_required`；末态聚合改为 `complete` / `partial` / `failed`。
    2. `text-structure.mjs`：`salvageTruncatedJson` 对已闭合根对象后跟非空白/非代码围栏尾随内容直接拒收返回 `null`。
    3. `server.mjs` + `structure-workspace.mjs`：`GET /api/projects` 改为 4 并发工作池；`overviewSummary` 新增按 `.film/product-analysis.json` / `ai-structure-plans` / `live-analysis` 时间戳缓存静态方案统计，导出部分保持实时读取 `batches.list` / `exports.list`。
    4. `StructureWorkspace.tsx`：「优先补尚未提交」按钮修复为显式传入 `['unsubmitted']`，并在 `acceptance-1123-browser.test.mjs` 增加请求参数断言。
  - **二次只读确认（`gpt-5.6-sol`, `low`）**：4 类修复均确认通过，无遗留 Blocking/High 缺陷。
- **隔离实测结果（`.tmp/` 隔离目录，清除 `OPENFILM_*`、`DAOCUT_COMPANY_*`）**：
  - **末次代码修复后（覆盖 M1/M2/M3 核心与全部修复文件）**：
    - `git diff --check HEAD`：退出码 `0`
    - `npx pnpm@9.15.9 typecheck`：退出码 `0`（`shared`、`daocut`、`desktop`）
    - `npx pnpm@9.15.9 build`：退出码 `0`（`daocut build:ui` + `@daocut/desktop build:shell`）
    - 串行运行 10 个核心/新增测试集（`milestone1-whole-live`、`milestone2-rules-engine`、`acceptance-1123`、`acceptance-1123-browser`、`text-response-receipt`、`ai-structure-plans`、`structure-workspace`、`structure-rules-entry-browser`、`structure-batch-ui-browser`、`structure-workspace.test.ts`）：**91/91 通过，0 失败**。
  - **Codex 修复前全量 28 组回归基线**：`task-617` 中 `246/265` 通过（含其余 7 组 Phase 2 Playwright 浏览器测试；当时仅 `live-analysis.test.mjs` 因未建 `.test-temp` 与 `product-range-edit-browser.test.mjs` 超时未过，随后在创建 `.test-temp` 条件下重跑该 2 组 **19/19 通过，0 失败**；其中 `live-analysis.mjs` 与前端交互后续未再变更）。
- **未验证边界（需实机环境验收）**：
  - 本机与测试均通过本地合成 MP4/VTT 与模拟文字/转写模型响应完成，真实 11.23 直播录播文件在豆包 2.0 云端 ASR、DeepSeek 线上真实返回（含长尾截断与多商品并发耗时）及 Windows 目标剪映客户端实际导入播放仍待在隔离真机环境实测验收。
  - 当前工作区未执行 `apps/company-service` 测试或 Windows NSIS 安装包构建（`0.2.91` 仅作用于 `packages/daocut` 整场分析与拼接全链路）。

---

## 2026-11-24 Phase 2：极简界面重构（P1-B/C）、22 条精准提示（P1-A）、豆包标准版 2.0 后台接入与导出防卡死取消修复（`feat/p0-ui-perf-0.2.90`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0290`，分支 `feat/p0-ui-perf-0.2.90`，Phase 2 基于 Phase 1 提交 `cf49200`（`cf492007e03ffa9bb2e8cd59160cc3737796b729`，叠加于 `4c15d08` 之上）。已清理 `.tmp/ui-mockup.html`。
- **核心改动**：
  - **极简界面重构（P1-B / P1-C）与前端轮询收尾（U2–U5）**：
    - 左侧栏与顶部栏（`ProductPanel.tsx`、`ProjectView.tsx`、`ProductDiscovery.tsx`、`ProductPreparation.tsx`、`ProductSharedVersions.tsx`、`ExistingAnalysisSharing.tsx`、`SharedAnalysisSettings.tsx`、`SettingsModal.tsx`）：移除底部 3 组冗余折叠区，保留「候选片段」在商品列表下方；顶部栏新增「+ 添加视频」，「商品」标题旁新增「拆品 ▾」菜单，共享目录设置收进设置弹窗；商品卡右上角挂载「版本 N」徽标/对比弹窗与「⋯」更多操作菜单。
    - 轮询与性能优化（`use-source-workflow.ts`、`ProductPanel.tsx`、`ProjectView.tsx`）：将每源轮询抽离为 `useSourceWorkflow`（空闲停止轮询、切卡不清空导致候选闪烁），记忆化候选列表（U4），抽离公共 `409 SELECTION_CHANGED` 刷新处理（U5），修复定位跳转时禁用自动播放及 `selectedComplete` 对 `stale` / 起止范围校验。
    - 右侧方案栏与候选区（`StructureWorkspace.tsx`）：合并单行覆盖进度（动态兼容规则版本）、「按当前规则重拼」/「补充未出方案的开头」改为浅色描边次级按钮，删除重复「返回已有成片」与静态速度说明，「刷新读取」改为图标按钮，三项全选合并为单枚三态复选框，底部合并为单行说明；候选区隐藏常驻拖拽提示与重复预览按钮。
  - **22 条模糊提示精准定位化（P1-A）**：
    - 更新 `shared-project-open.mjs`（并去重 `warnings`）、`structure-plans.mjs`、`studio-analysis-bridge.mjs`、`ProjectView.tsx`、`StructureWorkspace.tsx` 等文案：清除不存在的「已有分析记录」「请刷新读取已有分析」按钮名指引，统一标明具体 `{商品名称} {起止时间码}` 与原因，指向对应商品卡的「版本」徽标、「分析」或「重试」按钮。
  - **豆包录音文件识别标准版 2.0 后台配置与异步调用链路**：
    - **向后兼容**：`apps/company-service` 新增 `doubaoAsrMode`，缺省默认 `'flash'`（原极速版），升级后原有已配置豆包 API Key 完整保留、默认继续走极速版；仅管理员主动切换 `'standard'` 并保存后启用。
    - **公司后台与桌面同步**：`apps/company-service`（`company-data.mjs`、`service.mjs`、`public/app.js`、`public/style.css`）、`apps/desktop`（`company-client.mjs`、`desktop-analysis-service.mjs`、`studio-process.mjs`、`studio-analysis-bridge.mjs`）与 `ProvidersSection.tsx` / `providers.ts` / `keys.mjs` / `providers/index.mjs` 支持模式切换与资源 ID 预置（`volc.seedasr.auc`，切换不清空 API Key）。
    - **内部调用链路（`providers/doubao.mjs`、`product-transcription.mjs`、`live-analysis.mjs`）**：复用现有 FFmpeg 快速提取音频，按实际后缀动态识别 `audio.format`（`wav`/`ogg`/`mp3`/`m4a`）；接入 `submit`（携带 `X-Api-Sequence: -1`）与 `query`（固定 `{}` 请求体、无 `X-Api-Sequence`、60 分钟长音频轮询上限）并将 `result.utterances` 转为标准分句；极速版 `429`/`45000292` 抛出 `DOUBAO_FLASH_QUOTA_EXHAUSTED` 并提示管理员后台切换标准版 2.0。
  - **导出防卡死、取消透传与进度修复**：
    - `nle.mjs` 与 `structure-export-media.mjs` 为 `ffprobe` / `ffmpeg` 增加 `timeoutMs`、`AbortSignal` 与 `killProcess`。
    - `structure-batch-exports.mjs` 支持按批次 `AbortController` 取消并向准备/组装阶段透传进度（0–85% 素材准备、85–100% 导出入队）与解除队列阻塞。
    - `StructureExportBatches.tsx` 空闲无运行批次时停止 1200ms 轮询。
- **新增与修改测试清单**：新增 `apps/company-service/test/company-settings.test.mjs`、`packages/daocut/studio/server/p1a-warning-messages.test.mjs`、`packages/daocut/studio/server/providers/doubao-standard.test.mjs`、`packages/daocut/studio/server/structure-export-hang.test.mjs`；同步对齐 8 份受极简界面选择器变更影响的 Playwright 浏览器测试，并补齐 `existing-sharing-refresh-browser.test.mjs` 缺失的 `@/lib/product-structure-tags` Vite alias。
- **独立只读 Codex MCP 审查与修复（`gpt-5.6-terra`, `medium`, `cwd: D:\CodexWork\Daocut\.feat-0290`）**：
  - **Batch 1（服务端 / 公司服务 / 豆包 ASR / P1-A / 导出修复）**：确认豆包 Flash 默认向后兼容、Key 保留、Submit/Query 协议与 60m 超时、P1-A `409` 边界与 `ffmpeg`/`ffprobe` 终止链路有效；指出 2 处导出取消缺口，已全部修复：
    1. `structure-export-snapshot.mjs`：为 `validateSnapshot`、`frozenMedia`、`fileHash` 与新增 `copyFileAbortable` 接入 `AbortSignal`。
    2. `structure-export-combined.mjs`：为组装循环、跨盘复制回退 `copyFileAbortable` 与 `EEXIST` `hashFile` 校验接入 `AbortSignal`。
    3. `structure-export-hang.test.mjs`：补充 v1 快照预取消/未取消复制与 `materializeCombinedExport` 中途取消测试。
  - **Batch 2（前端 UI / `use-source-workflow.ts` + 复核 Batch 1 修复）**：确认 2 处导出取消修复及 UI/设置页/三态复选框/409 处理无额外阻塞项；指出 1 项阻塞发现：多视频源下点击非当前选中商品卡的 `⋯ → 查看转写文本` 或 `⋯ → 分析话术` 时会读取前一个视频源的陈旧 `useSourceWorkflow` 状态，已全部修复：
    1. `use-source-workflow.ts`：返回值按当前 `sourceKey` 同步校验后再输出 `liveState` / `workflowStatus` / `error`（消除切源首帧陈旧状态窗口），移除无调用方的旧 `loadSegments` / `transcriptSegments`。
    2. `ProductPanel.tsx`：转写弹窗改为按 `transcriptModalSourceId` 独立 Effect 拉取对应视频源分段；跨源点击卡片 `⋯ → 分析话术` 引入 `pendingMenuAnalyze` 等待目标 `workflowSourceId` 与真实 `state` 到位后再校验 `needsTranscript` 并确认（同时增加 `confirm` 渲染及 Effect 防护）；`版本` / `共享` 弹窗改用 `modalSourceId` / `modalSource`；将布尔 `renaming` 改为 `renamingProductId`，消除切卡瞬间 1 帧重命名态泄漏（由 `product-range-edit-browser.test.mjs:170` 暴露并验证消除）。
  - **二次只读复核（`use-source-workflow.ts` + `ProductPanel.tsx`）**：返回 **PASS**，无阻塞缺陷。
- **隔离实测结果（`.tmp/` 隔离目录，清除了 `DAOCUT_COMPANY_DATA`、`DAOCUT_COMPANY_UPDATES`、`OPENFILM_*`）**：
  - **末次导出修复后**：
    - `git diff --check HEAD`：退出码 `0`
    - `npx pnpm@9.15.9 typecheck`：退出码 `0`
    - 串行运行 5 组导出/死锁测试（`structure-export-hang.test.mjs`、`structure-batch-exports.test.mjs`、`structure-export-media.test.mjs`、`structure-export-snapshot.test.mjs`、`phase1-p0-deadlocks.test.mjs`）：**60/60 通过，0 失败**（注：此前 5 文件默认并发执行时 `structure-export-media.test.mjs:34` 曾因并发 FFmpeg I/O 超时 60s，串行复跑单文件 ~6.1s、全 5 组通过）。
  - **末次 UI / `ProductPanel.tsx` / `use-source-workflow.ts` 修复后**：
    - `git diff --check HEAD`：退出码 `0`
    - `npx pnpm@9.15.9 typecheck`：退出码 `0`（`shared`、`daocut`、`desktop`）
    - `npx pnpm@9.15.9 build`：退出码 `0`（`daocut build:ui` + `@daocut/desktop build:shell`）
    - 串行运行已对齐的 9 组 Playwright 浏览器回归测试（设置 `DAOCUT_STRUCTURE_UI`、`DAOCUT_TEST_EDITOR_DIR`、`DAOCUT_TRANSCRIPTION_UI` 指向 `.feat-0290\packages\daocut\studio\ui\dist`）：**20/20 通过，0 失败**（覆盖 `structure-batch-ui-browser`、`structure-rules-entry-browser`、`existing-publication-ui-browser`、`shared-history-roundtrip-browser`、`existing-sharing-refresh-browser`、`structure-analysis-refresh-browser`、`product-preparation-browser`、`product-range-edit-browser`、`live-analysis-range-browser`）。
  - **导出/UI 终轮微调前（对应代码未再改动）**：
    - `npm --prefix apps/company-service test`：**47/47 通过，0 失败**
    - 13 个核心/新增服务端单元专项（含 `doubao-standard.test.mjs`、`p1a-warning-messages.test.mjs` 等）：**97/97 通过，0 失败**。
- **已知基线漂移与仍待实机验收边界（均非本次回归，未修改）**：
  - 基线遗留漂移测试（共 5 处，早于 `cf49200` / 已停用旧调试入口）：`apps/desktop/src/compact-command.test.mjs:74,80`（`productStructureBlocker is not defined`）、`apps/desktop/src/visual-review-desktop-e2e.test.mjs:167`（未对齐 `v10` 元数据）、`packages/daocut/studio/server/shared-project-open-server.test.mjs:66`（`pendingCount` 0 vs 1）、`packages/daocut/studio/server/structure-workspace-browser.test.mjs:189` 与 `packages/daocut/studio/server/product-analysis-browser.test.mjs:67`（仍断言已下线的旧「分析详情」调试按钮）；另 `exports.test.mjs:125,1346` 在继承 `OPENFILM_EXPORTS` 或未开启 Windows 开发者模式（符号链接 `EPERM`）环境下会受宿主环境影响。
  - **仍待真实环境验收**：豆包标准版 2.0 云端实盘鉴权与长音频真实轮询（本次通过本地 mock 验证协议、回包转换与默认兼容）；Windows 目标剪映客户端实际打开导出草稿播放、原生文字编辑与标签外框核验；公司网页服务（`D:\Daocut\CompanyService`）与桌面端安装包正式发布（本次未部署/未覆盖生产目录）。

---

## 2026-11-24 Phase 1：P0 拼结构死锁全量修复（F1–F9）与 S4/U1 性能优化（`feat/p0-ui-perf-0.2.90`）

- **工作树与基线**：`D:\CodexWork\Daocut\.feat-0290`，分支 `feat/p0-ui-perf-0.2.90`，基于 `4c15d08`（`4c15d08b7bf14238d87b9747046c18b870c44768`）。
- **核心改动**：
  - **P0 死锁修复 F1–F9**：
    - [packages/daocut/studio/server/shared-analysis.mjs](packages/daocut/studio/server/shared-analysis.mjs)：`prepareExisting()` 对远端 `failed`/`uncertain` 暴露 `retryableRemote: true`（F5），对 `allowRetry: true` 下非活动自研 `claimed`/`submitted`/`uncertain` 本地记录返回 `mode: 'retry-required'`（F6）。
    - [packages/daocut/studio/server/ai-structure-plans.mjs](packages/daocut/studio/server/ai-structure-plans.mjs)：修复中断 `'running'` 变体轮次可显式重试（F1）、`material()` 默认版本跳过 `readError` 并发出非阻塞 `readWarnings`（F3）、非可恢复失败旧轮次不再阻断当前规则升级（F4）、同伴确认重试传递 `confirmation.retry`（F5）、`persistClaimedRound()` 持久化失败回滚轮次并调用 `sharedAnalysis?.fail`（F7）、支持 `fillMissingOpenings` 仅补充 0 方案开头（F8），并移除 `retryOne()` 误拦 `409` 输入不一致报错（F9）。
    - [packages/daocut/studio/ui/src/lib/structure-workspace.ts](packages/daocut/studio/ui/src/lib/structure-workspace.ts)、[packages/daocut/studio/ui/src/api.ts](packages/daocut/studio/ui/src/api.ts)、[packages/daocut/studio/ui/src/components/StructureWorkspace.tsx](packages/daocut/studio/ui/src/components/StructureWorkspace.tsx)：新增 `canUpgradeStructureRules` /「按当前规则重拼」（F2）与 `canFillMissingOpenings` /「补充未出方案的开头」（F8）。
  - **S4 转写分句按需懒加载**：
    - [packages/daocut/studio/server/live-analysis.mjs](packages/daocut/studio/server/live-analysis.mjs) 与 [packages/daocut/studio/server/product-workflow.mjs](packages/daocut/studio/server/product-workflow.mjs) 支持 `segments=0` / `includeSegments: false` 并返回 `segmentCount`。
    - [packages/daocut/studio/ui/src/components/ProductPanel.tsx](packages/daocut/studio/ui/src/components/ProductPanel.tsx) 与 [packages/daocut/studio/ui/src/components/ProjectView.tsx](packages/daocut/studio/ui/src/components/ProjectView.tsx) 状态轮询仅拉取 `{ segments: false }`；「转写文本」展开时按序号校验按需拉取，且非 `complete` 时清空旧缓存。
  - **U1 消除 `StructureWorkspace` 轮询重绘**：
    - `ProjectView` 包装为 `React.memo`，并稳定 `bridge`、`onProjectStable`、`onLeaveStable`。
    - `StructureWorkspace.tsx` 增加 `planPollKey` 状态去重（含完整 `confirmation`、`currentRulesVersion`、`savedVersions`）、可见性感知轮询（单调 `pollSeq` 丢弃乱序响应，前 4 次不变保持 1s 后平滑退避至 2s/5s）。
- **回归测试补强**：新增 [packages/daocut/studio/server/phase1-p0-deadlocks.test.mjs](packages/daocut/studio/server/phase1-p0-deadlocks.test.mjs)（F3–F8），并扩展 `ai-structure-variant-workflow.test.mjs`（F1/F9）、`live-analysis.test.mjs` & `product-workflow-server.test.mjs`（S4）、`structure-workspace.test.ts` & `structure-rules-entry-browser.test.mjs`（F2/F8）。
- **独立只读 Codex MCP 审查（`gpt-5.6-terra`, `cwd: D:\CodexWork\Daocut\.feat-0290`）**：
  - 初轮指出 2 Medium（`ProductPanel.tsx` 同源重转写缓存失效、`StructureWorkspace.tsx` 可见性切换并发轮询序号保护）+ 2 Low（`planPollKey` 纳入完整 `confirmation`、`structure-rules-entry-browser.test.mjs` 末尾空行），已全部修复并经二次只读复核确认无残留阻塞缺陷。
- **末次修改后隔离实测（`D:\CodexWork\Daocut\.feat-0290\.tmp\`）**：
  - `git diff --check HEAD`：退出码 `0`
  - `npx pnpm@9.15.9 typecheck`：退出码 `0`
  - `npx pnpm@9.15.9 build`：退出码 `0`
  - `node --test --test-concurrency=1`（13 个服务端/UI 专项测试文件）：**232/232 通过，0 失败**
  - `node --test --test-concurrency=1 studio/server/structure-rules-entry-browser.test.mjs`：**6/6 通过，0 失败**
  - `npm --prefix apps/company-service test`：**46/46 通过，0 失败**
- **后续待办（Phase 2）**：P1-A（22 条顶栏/状态提示精准化与商品归属命名）与 P1-B/C（左侧栏低频折叠清理、版本切换入口上移及主工作区精简重构），待用户确认后继续推进。

---

## 2026-11-24 修复 `company-service` 失败任务重试 `SHARED_INPUT_CONFLICT` 死锁（`fix/production-0.2.86`）

- **问题原因**：`apps/company-service/src/shared-analysis.mjs` 的 `retry()` 原先在状态校验前直接调用 `sameInput(row, body.inputHash)`。当某次共享分析/拆品中途终止为 `failed` 或 `uncertain`（无有效结果）后，新版客户端以新 `inputHash` 显式确认重试时会被 `409 SHARED_INPUT_CONFLICT` 拦截，既无法基于旧失败任务发布 `newVersion`，也无法沿原 `taskKey` 重试，形成死锁。
- **修复内容**：
  - [apps/company-service/src/shared-analysis.mjs](apps/company-service/src/shared-analysis.mjs)：`retry()` 对未产出结果的已结束状态（`failed` / `uncertain`，排除 `failureReason === 'needs-review'` 与 `complete`）且 `expectedAttemptId` 匹配、`acknowledged === true` 的显式重试，允许原子更新 `inputHash`；同时保留活动执行（`claimed` / `submitted` 同账号仍强制校验 `inputHash`、其他账号返回 `403 SHARED_FORBIDDEN`）、`needs-review` / `complete` 不可变，以及同次重试 `clientAttemptId` 重放的 `inputHash` 校验。
  - [apps/company-service/test/shared-analysis.test.mjs](apps/company-service/test/shared-analysis.test.mjs)：补充 `failed` / `uncertain` 换 `inputHash` 重试、重开库、同标识重放防篡改，以及 `claimed` / `submitted` / `needs-review` / `complete` 保护回归测试。
- **隔离验证与只读复审**：
  - `npm --prefix apps/company-service test`（`DAOCUT_COMPANY_TEST_ROOT=D:\CodexWork\Daocut\.fix286\.tmp\test-env\company-tests`）：**46/46 通过，0 失败**。
  - `npx pnpm@9.15.9 typecheck`：退出码 `0`。
  - 独立 Codex MCP 只读复审（`model: gpt-5.6-terra`, `sandbox: read-only`, `cwd: D:\CodexWork\Daocut\.fix286`）：**Verdict: no blocking defects found**。
- **部署边界**：本修复仅改公司服务端，客户端无需重新发包升级；`D:\Daocut\CompanyService` 仍需同步部署并重启公司服务后，线上客户端重试才会生效。

---

## 2026-11-24 发布 `0.2.89` 到公司 Windows 稳定更新通道（`fix/production-0.2.86`）

### 发布基线与隔离检查

- 工作树：`D:\CodexWork\Daocut\.fix286`，分支：`fix/production-0.2.86`，已发布代码提交：`f00870d`（`f00870d9f8f161b58e1ec5e1325b6ffccc3391c6`），打包前工作区 `git status --short` 为空。
- 严格隔离：已验证解包后的 `app.asar` 应用及 `node_modules/daocut/` 目录无 `.test.*` 测试文件（`node_modules` 第三方依赖含 `239` 项，与 `0.2.88` 一致），且应用/源码层 0 命中 `0.2.83` 标识（`payment-required|includePendingStructures|waitingForBatch|retryMessage`），也不含模块 1A 包装/封面代码；`.fix278`、`.p29`、`.feat-packaging` 与外层 `D:\CodexWork\Daocut` 均保持未修改。

### Windows NSIS 打包、解包核验与公司通道校验

- **构建产物（`.tmp/release289/build.mjs` -> `F:\Daocut-Releases\0.2.89\out\`）**：
  - 安装包：`F:\Daocut-Releases\0.2.89\out\Daocut-Setup-0.2.89-x64.exe`（未签名 NSIS；PE/ASAR 完整性已验证），大小 `275322610` 字节，SHA-256 `5f7c5cebe60a01f00ede8bd06c6e98315f66d1f69baa548355d280a75d67e7e7`，SHA-512（base64）`zKpQmNLltaXU9mvQ49bLMkFm8QaQfrL717BcTpq7sXJwOdAD4A9utnUMr6QwEZRq2o4+CvoF4iqzgp16OyeubQ==`，`releaseDate: '2026-11-23T23:29:12.923Z'`。
  - 差量索引：`Daocut-Setup-0.2.89-x64.exe.blockmap`，大小 `288106` 字节。
- **解包与 ASAR 核验（`.tmp/release289/verify.mjs` -> `.tmp/release289/verified.json`）**：
  - 将安装包解压到 `F:\Daocut-Releases\0.2.89\acceptance`，共 `1089` 个文件与 `win-unpacked` 逐文件哈希一致；`app.asar` 与 `node_modules/daocut/package.json` 版本均核验为 `0.2.89`。
  - 17 个已修改服务端模块、`prompts/03-compose-structure-v10.txt`、`studio/ui/dist/index.html`、`shell/dist/index.html` 与源码逐字节一致；`company-profile.json`、`app-update.yml` 与 `0.2.88` 哈希一致。注：较 `0.2.88`（`320,443,983` 字节）包体减小约 `45.1 MB`，系干净构建清除了 74 个历史残留 Vite `assets/index-*.js/.css` 及 4 个未引用的 `examples-index` 静态文件，运行时组件与依赖一致。
- **公司更新通道发布与实时 HTTPS 核验**：
  - 执行 `node apps/desktop/scripts/publish-lan-update.mjs --from=F:/Daocut-Releases/0.2.89/out --data-dir=D:/Daocut/CompanyData`（退出码 `0`，回执 `.tmp/release289/publish.json`），推送到 `D:\Daocut\CompanyData\updates\win\x64`（`Daocut-Setup-0.2.89-x64.exe`、`Daocut-Setup-0.2.89-x64.exe.blockmap` 与 `latest.yml`）。
  - 执行 `.tmp/release289/feed.mjs` 请求 `https://192.168.10.32:4715/updates/win/x64`（回执 `.tmp/release289/feed-check.json`，退出码 `0`）：`GET latest.yml`（`0.2.89`）、`GET .blockmap`（`288106` 字节，`blockmapVerified: true`）、`GET .exe`（`275322610` 字节，`sha512Verified: true`）、`HEAD` 返回 `200`、`Range` 返回 `206`。
- **隔离 `0.2.88 -> 0.2.89` Electron 更新器下载探针**：
  - 打包并运行隔离探针 `F:\Daocut-Releases\0.2.89\packaged-probe\win-unpacked\UpdateVerification.exe`（伪装版本 `0.2.88`，隔离 `DAOCUT_HOME` / `TEMP` / `TMP` 至 `F:\Daocut-Releases\0.2.89\tmp`，仅下载不覆写安装），退出码 `0`。
  - 回执 `.tmp/release289/electron-check.json`：`from: "0.2.88"`、`to: "0.2.89"`、`feedUrl: "https://192.168.10.32:4715/updates/win/x64"`、`downloadedFile: "Daocut-Setup-0.2.89-x64.exe"`、`downloadedBytes: 275322610`（落盘于 `F:\Daocut-Releases\0.2.89\update-client`）、`installerHashVerified: true`。
- **发布快照归档（`.tmp/release289/checkpoint.py`）**：
  - 在 `HEAD = f00870d` 且工作区洁净状态生成并校验 `D:\CodexWork\Daocut\.fix286\.release\checkpoints\0.2.89.zip`（`testzip()` 与全文件 SHA-256 通过），大小 `101537` 字节，SHA-256 `858602375869407bf6f595e82af50da3e88398628000e415ded56a9c258275da`，归档 `16` 个脚本/回执/日志与 `commit-30864d6-to-f00870d.patch`。

### 仍待实机验收边界

- 另一台员工 Windows 电脑实际经由公司更新从 `0.2.88` 执行安装器升级并启动 `0.2.89`；Windows 剪映客户端打开 `23.976 / 29.97 / 59.94 fps` 合并草稿并逐帧播放；真实直播 `v10` 生成与多员工实时 NAS 并发改卡交互（本次隔离探针验证到更新发现、完整下载与 SHA-512 校验，未执行实际安装覆写）。

---

## 2026-11-24 合并 `0.2.86 ~ 0.2.88` 增量修复并对齐 `0.2.89`（`fix/production-0.2.86`）

### 工作树、起点与版本对齐

- 工作树：`D:\CodexWork\Daocut\.fix286`，分支：`fix/production-0.2.86`，基于提交 `54dc2c3`。
- 移植来源与隔离：对照 `.fix278/.tmp/release288/prepare.py` 移植清单，将 `0.2.86 ~ 0.2.88` 的增量改动合入 `.fix286`，彻底排除 `.fix278` 工作区中的 `0.2.83` 跨机付费重试草稿（`payment-required`、`includePendingStructures`、`waitingForBatch`、`retryMessage` 与 `createLedger` 用例均未带入）及模块 1A 包装/封面改动；同时保留 `54dc2c3` 已修复的全部 6 项稳定性/导出能力。
- 版本对齐：`packages/daocut/package.json` 与 `apps/desktop/package.json` 统一调整为 `0.2.89`，避免与公司通道已发 `0.2.88` 冲突。`.fix278`、`.p29`、`.feat-packaging` 与外层工作树均保持未改动。

### 代码审查发现与顺手修复点

1. **High — `ai-structure-plans.mjs` 的 v10 共享修订接入与恢复入口漏口**：`0.2.88` 在 `status()` 第 453 行仍判断 `m.version === FLEXIBLE_VERSION`，导致 `v10` 下 `withReviewedStructurePlans` 静默失效，且 `generateOne`/`retryOne` 的 `reuse()` 分支及 `recover()` 未套用修订叠加。现改用 `withReviewed(m, state)` + `isFlexibleVersion(m.version)` 统一覆盖 `status()`、`reuse()` 返回路径及 `recover()`。
2. **Medium — `ai-structure-plans.mjs` 连续重试切换报价反馈类型会残留过期反馈**：`retryOne()` 原仅按单一 `error.retryFeedback.code` 去重，若先触发 `AI_PRICE_AUDIT_INCOMPLETE`、再触发 `AI_PRICE_REPLACEMENT_EVIDENCE`，上一轮过时的漏项提示会残留在 `feedback[]`。现引入 `PRICE_AUDIT_FEEDBACK_CODES` 在切换时互斥替换两类报价审计反馈，同时保留其余非报价覆盖反馈。
3. **Medium — `ai-structure-priced.mjs` 重复字幕/替代 ID 膨胀反馈载荷与内层 O(N) 扫描**：`checkedPrices()` 改用 `Set`/`Map` 做 O(1) 校验与范围查询，并在构建 `AI_PRICE_REPLACEMENT_EVIDENCE` 的 `retryFeedback.items` 前对 `decision.replacedBy` 与 `decision.evidence` 去重，防止模型重复输出撑爆 128 KB 预算。
4. **Medium — `reviewed-structure-plans.mjs` 空 JSON 与空映射防护**：保留 `54dc2c3` 的 `(state.coverage.perOpening ?? [])` 防护；在 `readReview` 增加 `doc && typeof doc === 'object' && !Array.isArray(doc)` 防 `null`/数组 JSON 报错；在 `parentReply` 对 `artifact?.snapshot?.payload` 与 `value?.schema` 增加可选链保护。
5. **合并防覆盖保护**：`structure-plans.mjs`（`createReadCache()` 与坏文件隔离）保持未退化；`StructureWorkspace.tsx` 仅在覆盖进度数组追加 `'ai-structure-plans-v10'`，完整保留 `54dc2c3` 的 `registerProductRefresh` / `handleSelectionChanged` `409` 自动刷新逻辑。

### 修改与新增文件清单

- 新增：`packages/daocut/studio/server/prompts/03-compose-structure-v10.txt`
- 服务端与包配置：`apps/desktop/package.json`、`packages/daocut/package.json`、`packages/daocut/studio/server/ai-structure.mjs`、`ai-structure-order.mjs`、`ai-structure-priced.mjs`、`ai-structure-plans.mjs`、`reviewed-structure-plans.mjs`、`structure-plan-availability.mjs`
- 前端组件：`packages/daocut/studio/ui/src/components/StructureWorkspace.tsx`
- 测试更新与新增：`packages/daocut/studio/server/ai-structure-priced.test.mjs`、`ai-structure-curated.test.mjs`、`ai-structure-plans.test.mjs`、`project-backup-plans.test.mjs`、`structure-saved-plan-availability.test.mjs`、`production-0286-fixes.test.mjs`（`Bug 6b` 对齐历史 `v9` 轮次恢复 + 新增 `Bug 6d` 覆盖 `v10` 原生 3 卖点、`recover()` 叠加修订与 `null` JSON 防护）

### 隔离全量验证与 Codex MCP 独立复核（最后一次代码/测试改动后实测）

- 工具链：`npx pnpm@9.15.9 --version` -> `9.15.9`（exit `0`）
- 全工作区类型检查：`npx pnpm@9.15.9 typecheck` -> exit `0`
- 两端界面生产构建：`npx pnpm@9.15.9 build`（`daocut@0.2.89 build:ui` + `@daocut/desktop@0.2.89 build:shell`）-> exit `0`
- `0.2.83` 清理检查：`rg -n "payment-required|includePendingStructures|waitingForBatch|retryMessage" packages apps` -> exit `1`（0 命中）
- 专项回归：`node --test studio/server/production-0286-fixes.test.mjs` -> **13/13 通过，0 失败**
- 公司服务测试：`npm --prefix apps/company-service test`（`DAOCUT_COMPANY_TEST_ROOT=D:\CodexWork\Daocut\.fix286\.tmp\test-env\company-tests`）-> **45/45 通过，0 失败**
- `packages/daocut` 23 项服务端与 UI 工具回归套件 -> **279/279 通过，0 失败**（覆盖 `production-0286-fixes`、`jianying`、`native-draft`、`export-snapshot`、`shared-product-layout-reconcile`、`existing-analysis-publication`、`product-analysis`、`structure-batch-exports`、`structure-export-snapshot`、`structure-plans`、`structure-saved-plan-availability`、`structure-speed-export-integration`、`structure-version-workspace-exports`、`ai-structure-order`、`ai-structure-plans`、`ai-structure-variants`、`ai-structure-priced`、`ai-structure-curated`、`project-backup-plans`、`product-manual`、`saved-structure-range`、`structure-workspace`、`structure-plan-card`）
- 独立 Codex MCP 只读复审（`model: gpt-5.6-terra`, `sandbox: read-only`, `cwd: D:\CodexWork\Daocut\.fix286`）：**Review complete: no blocking defects found**，确认 `v10` 逻辑一致、无 `0.2.83` / 模块 1A 混入、`54dc2c3` 防护完整保留、版本统一 `0.2.89`、未发现额外回归或测试缺口。

### 仍待实机验收边界

- Windows 目标剪映客户端对 `23.976 / 29.97 / 59.94 fps` 合并草稿的实际打开与逐帧播放；`v10` 提示词在真实直播样本上的模型生成效果、真实 NAS 高并发读取与多员工实时改卡浏览器交互；以及全仓未随本次合入列表重跑的 `locations` / `exports:120` / Playwright 浏览器套件。

---

## 2026-11-23 稳定性与合并导出专项修复（`fix/production-0.2.86`）

### 工作树与干净基线

- 修复工作树：`D:\CodexWork\Daocut\.fix286`，分支：`fix/production-0.2.86`，基于提交 `30864d6473e7ced2bb63f9a96b280eba207a06bd`（`30864d6`）。
- 基线整理：从 `.fix278` / `.tmp/release286` 干净移植已发布的 `0.2.82 / 0.2.84 / 0.2.85 / 0.2.86` 修复，**彻底剥离** `.fix278` 中尚未发布的 `0.2.83` 跨机付费重试草稿（`rg -n "payment-required|includePendingStructures|waitingForBatch|retryMessage" packages apps` 为 0 命中），并**不包含**模块 1A 包装/封面改动。原 `.fix278`、`.p29`、`.feat-packaging` 与外层工作树均未修改。
- 版本核对提醒：`.fix278` 交接记录显示公司稳定通道已另外发布含 `0.2.87`（`ai-structure-priced.mjs` 报价字幕纠错重试）的安装包；在推送/发包到公司更新源前，请确认是否合入 `0.2.87` 的 `ai-structure-priced` 改动并升级版本号（如 `0.2.88`）。

### 修复清单与涉及文件

1. **合并导出非整数帧率与倍速防串轨（P0）**
   - 文件：`packages/daocut/studio/server/structure-export-combined.mjs`、`packages/daocut/studio/server/jianying.mjs`
   - 改动：`materializeCombinedExport` 按浮点秒计算方案片段区间 `boundsSec: [planStartSec, planEndSec]` 与精确字幕起止浮点秒并裁剪词级时间戳；`jianyingDraft` 对带 `boundsSec` 的合并字幕以 `Math.ceil(bounds[0] * fps - 1e-9)` / `Math.floor(bounds[1] * fps + 1e-9)` 做帧级钳制，顺次消除边界重叠并跳过折叠碎片段，同时保持无 `boundsSec` 字幕原有兼容路径。实测 `23.976 / 29.97 / 59.94 fps × 1.3x` 及 `29.97 fps × 1x` 下 0 溢出 1 秒黑场间隔。
2. **剪映缓存路径发现与并发目录扫描缓存（P0/P1）**
   - 文件：`packages/daocut/studio/server/jianying.mjs`、`packages/daocut/studio/server/exports.mjs`
   - 改动：保持 `0.2.85` 剪映草稿输出不变；新增并导出 `cacheRoot` / `installedCacheFolder`，解析 `User Data/Config/globalSetting` 的 `currentCachePath`（支持 UTF-8 BOM、引号与自定义盘符回退）；`readGlobalSetting` 使用 `statSync` mtime+size 缓存；`scanJianyingDir` 采用 mtime+TTL 异步缓存、并发去重（`dirScanInFlight`）与清理代数保护（`dirCacheEpochs`），对调用方返回浅拷贝数组。注：因 `0.2.86` 未合入模块 1A 字体/封面功能，`installedCacheFolder` 与 `scanJianyingDir` 作为基础缓存能力导出供后续消费，不改动现有草稿结构；`readGlobalSetting` 缓存已直接作用于生产 `draftsRoot` / `draftApps()`。
3. **改归属撤销（`A → B → A`）与范围恢复防串卡**
   - 文件：`packages/daocut/studio/server/structure-plans.mjs`、`packages/daocut/studio/server/shared-product-layout.mjs`、`packages/daocut/studio/ui/src/lib/product-manual.ts`
   - 改动：`applyProductEdit` 在改归属、改时间范围或拆分时剥离过时 `savedResultScopeId`；`applyProductLayout`（`keepLocal`）校验空值并清除改属后的自动关联、恢复原归属后可重挂；`structure-plans.mjs` 增加 `manualEditBaseline` 与归属/范围校验，哪怕历史记录残留旧 `savedResultScopeId` 也不跨品泄露，且 `A → B → A` 或范围恢复后仍可准确找回原结果。
4. **多人并发打开与过期 Scope 拦截（`409 STRUCTURE_SELECTION_CHANGED`）**
   - 文件：`packages/daocut/studio/server/structure-plans.mjs`、`structure-workspace.mjs`、`structure-batch-exports.mjs`、`packages/daocut/studio/ui/src/components/ProjectView.tsx`、`StructureWorkspace.tsx`
   - 改动：`readInput` 先于 `savedResultScopeId` 跟进核验 `startMs / endMs` 与当前归属，不一致统一返回 `409` `{ code: 'STRUCTURE_SELECTION_CHANGED' }`；工作区与批导联动对齐 `409`；UI 通过 `registerProductRefresh` 自动重拉商品分析与结构状态并提示用户，不重放导出或付费模型请求。
5. **大工程性能（单次请求缓存）与坏记录隔离**
   - 文件：`packages/daocut/studio/server/structure-plans.mjs`、`packages/daocut/studio/server/shared-original-associations.mjs`
   - 改动：`structure-plans.mjs` 为单次读取建立 `createReadCache()` 请求级缓存（消除 N×M 扫盘），将损坏 JSON / 非数组 `previousVersions` / 损坏 `live-analysis` 隔离在对应单条记录，其余卡片正常读取；`shared-original-associations.mjs` 按文件 `try/catch` 隔离坏回执。
6. **只读核对原因提示与 `v7/v8/v9` 修订/恢复方案导出资格**
   - 文件：`packages/daocut/studio/server/structure-plans.mjs`、`product-analysis.mjs`、`server.mjs`、`reviewed-structure-plans.mjs`、`ai-structure-plans.mjs`、`structure-plan-availability.mjs`、`packages/daocut/studio/ui/src/lib/product-analysis.ts`、`ProductPanel.tsx`
   - 改动：新增只读 `readProductRecoveryState` 返回 `recoveredResults` 与中文 `recoveryNotices`（覆盖未确认范围、手工改动、重复讲解、多历史、已被占用、拼接讲解、回执损坏、回执缺失、私有/改字等 9 类原因，不回写 `product-analysis.json`），面板在空方案选中态显示只读提示；保留 `0.2.86` `reviewed-structure-plans.mjs`（`.json` 精简修订与 `.originals.json` 多核心恢复）及 `isSavedStructurePlanUsable` 在 `v7/v8/v9` 和并发 `edit`/`batches.create` 下的稳定性。
- 新增测试与对齐同步：`packages/daocut/studio/server/production-0286-fixes.test.mjs`、`shared-product-layout-reconcile.test.mjs`、更新原有回归测试断言及 `package.json` 版本至 `0.2.86`。

### 独立 Codex 只读审查与复核结论

- 审查环境：MCP 工具 `codex`（只读沙箱 `read-only`，`cwd: D:\CodexWork\Daocut\.fix286`，模型 `gpt-5.6-terra`，因本机 OAuth 账号不支持配置默认 `gpt-6.2-astra` 与 `gpt-5.4`）。
- 初审发现（2 项 Medium）：
  1. `scanJianyingDir` 仅在 `await readdir` 完成后写缓存，并发 `Promise.all` 会重复触发 `stat`/`readdir` -> **已修复**：新增 `dirScanInFlight` 并发 Promise 复用及 `dirCacheEpochs` 清理代数保护，并在 `production-0286-fixes.test.mjs` 补充并发 3 路复用与隔离断言。
  2. `installedCacheFolder` / `scanJianyingDir` 当前无业务消费者 -> **已确认架构原因**：按本次需求边界保持 `0.2.85` 草稿逻辑不动且剥离模块 1A，字体/缓存消费将在后续合入模块 1A 时接入；现生产路径已通过 `readGlobalSetting` mtime+size 缓存受益。
- 二次复核（Codex MCP）：确认 **Finding #1 已解决，未发现会阻塞合并的新增实现缺陷**，并提出 1 项非阻塞测试覆盖建议（清理期间保持目录 mtime 不变以直接证明不回填缓存）-> 已补充进 `production-0286-fixes.test.mjs` 并复跑全量验证通过。

### 本阶段隔离实测记录（全部在 `.fix286\.tmp\test-env` 与 `DAOCUT_COMPANY_TEST_ROOT` 下完成）

以下检查均在最后一次代码及测试改动后实测通过（0 失败）：

- `npx pnpm@9.15.9 --version` -> `9.15.9`
- `npx pnpm@9.15.9 typecheck` -> `exit 0`（`packages/shared`、`packages/daocut` server/ui、`apps/desktop` chat/shell）
- `npx pnpm@9.15.9 build` -> `exit 0`（`daocut build:ui` + `@daocut/desktop build:shell`）
- `rg -n "payment-required|includePendingStructures|waitingForBatch|retryMessage" packages apps` -> `exit 1`（0 命中，`0.2.83` 已剥离）
- `node --test studio/server/production-0286-fixes.test.mjs` -> `12/12` 通过（Bug 1×4、Bug 2 含并发与 epoch、Bug 3/3b、Bug 4、Bug 5、Bug 6/6b/6c）
- `npm --prefix apps/company-service test`（设置 `DAOCUT_COMPANY_TEST_ROOT=D:\CodexWork\Daocut\.fix286\.tmp\test-env\company-tests`）-> `45/45` 通过
- `packages/daocut` 定向 19 项核心服务端与 UI 工具回归套件 -> `240/240` 通过（含 `production-0286-fixes`、`jianying`、`native-draft`、`export-snapshot`、`shared-product-layout-reconcile`、`existing-analysis-publication`、`product-analysis`、`structure-batch-exports`、`structure-export-snapshot`、`structure-plans`、`structure-saved-plan-availability`、`structure-speed-export-integration`、`structure-version-workspace-exports`、`ai-structure-order`、`ai-structure-plans`、`ai-structure-variants`、`ai-structure-priced`、`product-manual`、`saved-structure-range`）。

### 历史基线已知失败与本阶段未验证边界

- **未纳入本轮阻塞项的基线历史差异**：全仓 `pnpm test` 中（于早期 `.fix286` 基线核查时观察到），`structure-workspace-routes.test.mjs:120` 因 `0.2.79` (`1e583a1`) v9 压缩去除了重复 `unit.text` 而存在基线期失败；全局导出 `DAOCUT_EXPORTS`/`DAOCUT_STUDIO_HOME` 环境变量时，验证默认桌面导出路径的单元测试（如 `locations` / `exports:120`）以及 4 个 Playwright 浏览器套件未在本轮最后一次改动后重跑。
- **仍待实体环境验证项**：目标 Windows 剪映客户端对 23.976/29.97/59.94 fps 合并草稿的实际打开与逐帧播放核验；真实生产 NAS 挂载与多员工同时改卡的浏览器交互联调。

---

## 2026-11-23 失败批次的报价字幕纠错（0.2.87，历史发布线 `.fix278` 记录）

发布工作树是 `D:\CodexWork\Daocut\.fix278`，分支为 `release/structure-input-0.2.79`，HEAD 为 `30864d6473e7ced2bb63f9a96b280eba207a06bd`。本次没有创建 Git 提交。此时暂存区为空，26 个已跟踪文件有修改，6 个条目未跟踪。完整路径记录于 `.fix278/.tmp/release287/git-status.txt`。发布源码在 `.fix278/.tmp/release287/source`，基于已发布的 0.2.86。混合工作树的两个包文件仍为开发版 0.2.83。

11.22 工程有一段羽绒服连续两次返回缺少替代报价原话的字幕依据。旧版会拒收该回复，重试时没有把这项错误的具体报价编号和字幕范围告知模型。`ai-structure-priced.mjs` 现在收集有问题的旧报价、已经引用的字幕及模型自己选定的替代报价范围，交给现有单批重试流程。模型需要重新核对成交条件和先后关系，报价验证、正常生成及历史方案编号沿用原规则。

独立审查使用合成数据比对了正常请求与已通过方案，42 项报价及分批回归通过。用两份实际失败回执验证新请求只有纠错反馈发生变化；安装包内代码仍能读取小黑裤 29 条。解包对比 1126 个应用文件，公司 Windows 通道已从 0.2.86 升至 0.2.87，0.2.86 更新器发现并下载新包。安装包 SHA-256 为 `3bfe5451e26f1e351723c6a49062a0b65219fc104e3cf6459ca0dc359366c95c`。本机等分析和拼结构保存后正常退出并安装，在原工程的商品卡接口读回小黑裤 29 条。安装包保存在 `F:\Daocut-Releases\0.2.87\out`。当前工程的执行清单位于 `.fix278/.tmp/all-1122/`。

报价反馈改动涉及 `packages/daocut/studio/server/ai-structure-priced.mjs` 和同目录的 `ai-structure-priced.test.mjs`。本机客户端启动后又发生过一次重启，三笔正在等待服务商的请求失去回执。没有服务商账单可核实首次请求的费用。羊毛打底衫和羽绒服的两份原拼结构记录在 `.fix278/.tmp/all-1122/stopped-backup/`，三笔单独获准的重试按原任务号记录在 `.fix278/.tmp/all-1122/events.jsonl`。边界核查应覆盖从提交到回执落盘之间重启，以及一处有回执、另一处尚未保存时的恢复。

## 2026-11-23 小黑裤商品卡恢复与公司发布（0.2.86，历史发布线 `.fix278` 记录）

11.22 工程「小黑裤」在 4:08:01.710 至 4:12:30.900 的商品卡已恢复四轮原始剪法，共 8 + 8 + 7 + 4 = 27 条。两条已有精简版继续使用原方案编号。验收时商品卡共 29 条、12 个开头，原版按 1.3 倍速为 30.43 至 38.62 秒。客户端更新至 0.2.86 后重新打开该商品卡即可查看，展开开头可看到每条的全局编号。此次顺序下 001、002 为原精简版，003 至 029 为恢复的原版。

### 工作树与交付基线

实际发布工作树为 `D:\CodexWork\Daocut\.fix278`，分支为 `release/structure-input-0.2.79`，HEAD 为 `30864d6473e7ced2bb63f9a96b280eba207a06bd`。没有新增 Git 提交。发布源码位于 `.fix278/.tmp/release286/source`，基于已发布的 0.2.85。工作树两个包文件仍记录开发中的 0.2.83，保有跨机付费重试等未随本轮发版的改动。当前有 25 个已跟踪文件修改、6 个未跟踪条目，暂存区为空。完整路径及状态记录于 `.fix278/.tmp/release286/git-status.txt`。进度备份位于 `.fix278/.release/checkpoints/0.2.86.zip`。

### 问题、修复与验证

| 问题 | 相关文件 | 处理与结果 |
|---|---|---|
| 法若诗商品卡显示未完成，已有话术保存在隐藏历史商品名下（0.2.85） | 服务端 `structure-plans.mjs`、`product-analysis.mjs`、`server.mjs`；界面 `product-analysis.ts`、`ProductPanel.tsx` | 对同源、同毫秒且历史唯一的讲解核对回执、字幕和候选，商品卡能读到原有 39 条话术。 |
| 手工改归属或范围后可能继续引用旧商品结果（0.2.85） | `structure-plans.mjs`、`structure-plans.test.mjs`、`product-analysis.ts`、`ProductPanel.tsx`、`ProjectView.tsx` | 只读显示关联与可保存数据分开。商品卡请求带上当前范围，服务端重查手工编辑、当前商品和时间，避免把上一个商品的剪法带给新商品。 |
| 法若诗原有 10 条方案从商品卡找不到或不能导出（0.2.82、0.2.85） | `structure-plans.mjs`、`structure-plan-availability.mjs`、`structure-batch-exports.mjs`、`structure-workspace.ts`、`StructureWorkspace.tsx` | 商品卡与历史入口读取同一组已保存方案。工作区和批导按任务及每条方案的保存状态核资格。0.2.85 验收逐项匹配全部 10 个原方案 ID，实际合并导出 43 个视频片段、313 条字幕及 9 个一秒间隔。 |
| 小黑裤四轮返回了 27 条，卡上只能看到 2 条精简版（0.2.86） | `ai-structure-order.mjs`、`reviewed-structure-plans.mjs` | 四轮的每一条都超过原有的两段卖点上限。独立共享清单按来源、分析版本、任务、响应摘要和行号引用核准的原行。只对这些具体的原行放宽卖点段数，继续检查报价、依赖、结尾、时长和重复路线。现有两条精简版先读，原模型回执及新生成规则沿用原样。 |

### 本次发布证据与待核查边界

- 243 项工作树回归通过。使用安装包内代码核验了缺少清单、清单损坏、来源或版本不符、错响应摘要和重复行。两个具有不同本机编号的隔离客户端从公司记录读到完全相同的 29 个方案，按任务编号再读结果一致。核对全部 27 条的原始片段顺序，29 条均成功建立导出快照。共享服务只发生状态与目录查询，模型调用为零。
- 安装包共 319123031 字节，SHA-256 为 `fba46056bbd5ec4999abc50dfe359eb3e25f7efe36aedd7ecc2776b7d1def2a3`。解包比对 1126 个应用文件，应用归档相对 0.2.85 的差异限于两个服务模块及两处包版本。公司 HTTPS 全包、blockmap、HEAD、区间下载，以及 0.2.85 更新器发现并下载 0.2.86 均已验证。数据与检查结果记录于 `.fix278/.tmp/release286/verified.json`、`reader-live.json` 与 `electron-check.json`。
- 员工实体电脑安装后的卡片展示、29 条分别或合并渲染成剪映草稿及实际播放还待验收。小黑裤本轮逐条核到导出快照；法若诗 10 条的合并导出已在 0.2.85 实测。
- 后续深查重点是多人同时改归属和范围、共享盘在读取清单中途断线后重连、同段出现多份历史或部分回执缺失时的刷新行为。已覆盖单次手工变更、错误清单与两个客户端本机编号不同的情况。0.2.83 的跨机付费重试改动需单独集成和验收。

## 2026-11-23 法若诗牛仔裤商品卡与历史方案（0.2.85）

公司 Windows x64 稳定通道已从 0.2.84 更新到 0.2.85。11.22 工程在 0.2.84 上报告“结构方案未完成”。上次保留的同工程副本可重现：已确认的商品卡和保存了话术的隐藏恢复商品分别使用不同编号，共享布局缺少显式关联。新版本在读取时核对源素材、准确时间、唯一历史版本、共享流程的原始任务标识、字幕和候选内容，把结果提供给商品卡。手工改归属、范围变化、私有候选、进行中的本卡分析及多个版本保留原有处理。显示关联与可编辑工程数据分别返回，写入商品时不会把推断关系发回团队布局。拼结构及对话从当前商品卡发起请求，显式查看旧结构仍保留历史身份。

沿用本地工作树 `.fix278`，分支 `release/structure-input-0.2.79`，基线 `30864d6`。变更涉及 Studio 服务端的 `structure-plans.mjs`、`product-analysis.mjs`、`server.mjs` 和结构读取测试，以及界面的 `product-analysis.ts`、`ProductPanel.tsx`、`ProjectView.tsx`。发行包以 0.2.84 完整应用为基线。工作树中此前独立的 0.2.83 付费重试改动继续保留，未纳入这次发行。

使用原工程副本及 NAS 原片，从商品卡服务接口读取到 39 条话术；新旧方案编号和任务编号逐项相同。用安装包内代码从该卡合并导出原有 10 条方案，生成 43 个视频片段、313 条字幕，9 个间隔均为 1 秒。安装包验证使用已保存的拼结构轮次和隔离的协调服务；工程副本中原有的分析与方案文件逐项校验哈希一致。独立审查发现并复核了打开卡片后改范围、手动转移商品和损坏历史记录三个边界。回归覆盖 14 个测试文件，142 项全部通过；Studio UI 类型检查和两端 UI 构建均通过。

安装包 319122521 字节，SHA-256 为 `ae06b8c8628ef0f858eeccafe077c825d726b607bb7bf182b79c136032de5865`。解包比对 1126 个应用文件，核对旧版 ASAR 差异及公司更新配置。公司 HTTPS 清单、完整下载、blockmap、HEAD 和区间下载均通过。隔离的 Electron 更新器按 0.2.84 的更新配置发现并下载了 0.2.85，完整安装包 SHA-512 与发布清单一致。详细验证保存在 `.fix278/.tmp/release285/`。本地进度备份位于 `.fix278/.release/checkpoints/0.2.85.zip`。员工电脑上的安装与剪映播放仍需在该设备验证。

## 2026-11-23 公共方案读取修复（0.2.84）

已发布至公司 Windows 稳定更新通道。最终安装包 319117189 字节，SHA-256 为 `df4b62d1b38ad9a4b708ef6e650b69368035021ac5a880e585b41203f8846cdc`。验收核对解包后的 1126 个文件以及与旧版的代码差异。公司 HTTPS 完整下载、blockmap 和区间下载校验通过。隔离的 0.2.82 Electron 更新器已发现并下载 0.2.84，SHA-512 匹配。

公司线上 0.2.82 的 11.22 工程出现同一商品有已保存话术、点商品卡却提示无法拼结构。商品卡引用拆品时的讲解编号，同范围的已读共享分析保存在另一个历史编号下。当前讲解没有自有候选、运行记录或显式关联时，读取端可以识别唯一的同源、同商品、同毫秒的已确认共享历史，随后再核对原回执、字幕和候选。真实工程中复核了五个商品入口。重跑、个人修改、多个历史版本及相邻返场不自动替换。

小黑裤两条人工精简的方案作为独立共享记录保存。读取端按原拼结构任务、响应摘要和行号核对，只接受保留头尾的有序子序列，再走原版 v9 校验。读取旧导入记录可核对原共享回执。独立审查后把修订绑定到父请求当时的历史，后续拼结构不会因当期额度使已保存的修订消失。没有写入原模型返回或工程范围。

本地工作树为 `.fix278`，源码提交基线为 `30864d6`。公司安装包基于线上 0.2.82 的完整安装文件构建，只增补上述三处服务端模块与两个包的版本号。工作树同时留有未发布的 0.2.83 跨机付费重试改动，合并和后续升版时需单独集成公司服务端。此次不向 GitHub 推送。

从 `packages/daocut` 运行结构读取、共享历史、报价、方案可用性和批导等七个测试文件，170 项通过。两个隔离客户端从公司共享记录得到相同的方案 ID 和剪辑时长（31.31 秒和 31.12 秒），覆盖不同的本机商品及候选编号。两条真实方案能建立导出快照。员工实体电脑上的更新与播放须由实际安装端验证。

更新于 2026-11-19。本阶段完成双工具配置与交接文档初始化。

| 项目 | 当前记录 |
|---|---|
| 发布基线 | 0.2.77，发布分支 `codex/combined-export-0.2.77` 的 `242032a`，合入 `main` 后为 `4d4f9fd`。 |
| 本次修改 | 创建同内容的 `AGENTS.md`、`GEMINI.md` 与本记录，配置本机 Antigravity 全局只读 Codex MCP。此阶段没有业务代码变更。 |
| 审查范围 | 两个全局配置中的命令、参数及目录，规则文件一致性，发布工作树状态。配置验证不代表产品回归或模型审查已执行。 |
| 产品回归依据 | 0.2.77 的 56 项导出测试和 12 条方案合并样例来自 [发布 PR](https://github.com/stonele01/Daocut/pull/12)。 |
| 遗留边界 | Antigravity 进程内首个真实代码审查和另一台员工电脑上的剪映播放验收待验证。共享恢复的适用条件以及三项暂缓需求见根目录协作规范。 |

下一阶段在本文件记录实际开发分支、基线、文件变更、独立审查发现、修复与复核、回归命令和结果，以及尚未验证的边界。
0.2.78 在 fix/structure-json-0278（基线 4d4f9fd）修复旧工程的 JSON 格式错误阻塞重试。两个服务文件、一个工作流测试和两个版本文件已独立审查，结构及桌面测试 62+6 通过。使用模拟模型，实际工程等待用户确认重试。
0.2.79，release/structure-input-0.2.79，基线 ac64798，提交 1e583a1。整合转写恢复、转写后手动分析以及 v9 收尾核价。新请求按 cueRange 引用字幕，重复原话省略，无法精确还原时保留 text；v8 保持原提示词。长素材只对 v9 最终输入检查字节上限。243 项回归通过。F 盘安装包解包 1123 个文件并比对，待公司通道发布确认。

## 2026-11-23 商品关联读取和已保存方案导出

在 release/structure-input-0.2.79 工作树的 30864d6（0.2.81）上修复。共享布局读取使用版本回执核对基线，读取独立工程时保留个人范围。商品编号、归属、结果摘要和时段对应后才能接回原话术。独立范围的本机保存不能覆盖团队的当前布局。结构工作区和批量导出共用已保存方案判断，真实版本冲突返回可识别的刷新错误。原始结果和个人草稿沿用原编号。

审查补充了路径相同的跨机副本、额外的本机历史范围、缺少完整回执、二次发布和后续更新已关注结果的回归。Node 专项套件 64 项通过，浏览器旧选择自动刷新用例 1 项通过。UI 的 tsc 和 Vite 构建通过。实际工程已分别在副本连续刷新两次并通过本机 Studio 接口核对。操作备份和工程数据只存于本地忽略目录。本次修改尚未提交或发布。

## 2026-11-23 公司通道发布 0.2.82

在 30864d6 基线上，将本次商品关联同步及已保存方案导出修复打入公司版 Windows x64 客户端。发布器已把公司稳定通道从 0.2.81 切换为 0.2.82。安装包 319115162 字节，SHA-256 为 bcc6868b0f24efa441f56cc963c4bd7f42e27ba55ac23907c4d4236963c14f40。

发布前复跑同步、各版方案导出及发布器测试，68 项通过。独立公司服务依赖在工作树中缺失，对应的一个本地集成用例被跳过。另用新构建界面通过浏览器导出刷新测试。解包逐文件核对了 1125 个应用文件、两端界面以及本次服务端改动。公司 HTTPS 更新源的清单、完整文件、blockmap、HEAD 和区间下载均已验证。使用隔离的 Electron 更新客户端按 0.2.81 配置成功发现并下载 0.2.82，安装包 SHA-512 相符。此次操作未启动员工安装，代码未推送。
