# Daocut 当前交接

## 当前状态（每阶段覆盖重写）

- **线上已发布版本**：`0.2.109`（2026-12-10 推送公司局域网更新通道，对应 Git 提交 `877dbb6` 内核提速 + `00869b4` 发版，标签 `v0.2.109`）。
- **NAS 共享缓存状态**：
  - `11.29` 场次（2026-12-09 修订 `6899d8fc1f481a65cafdc1c41fac29128c537513de16293bb7ab9e3d274579c4`）：`58` 品 / `72` 区间 / `807` 条方案（`p-47 积雪草的淡纹舒缓精华液` 重跑升级 `v14` `11` 条，其余 `57` 品零 API 保留原 `v12` `796` 条）/ `2,353` 候选；空白隔离 `0.2.108` 客户端实测 `requestCount: 0`、`warnings: []`。
  - `12.1` 场次（2026-12-07 零 API 修订）：`47` 品 / `61` 区间 / `900` 条方案 / `2,188` 候选（含 `p-32 精品羽绒服` 白板实拍 `¥299` 解锁 `81` 条），空白隔离端实测 `requestCount: 0`、`warnings: []`。
  - `12.3` 场次（2026-12-06 修订 `r5`）：`30` 品 / `40` 区间 / `338` 条方案 / `1,553` 候选（已零 API 回补 `排骨版羽绒服 第2段` 9 条 `¥199` 与 `老爹鞋` 8 条 `¥128`，出片商品 `20 -> 22`），空白隔离端与剪映导出主轨 `allGapsZero: true` 验通。
- **Git 与工作区状态**：当前位于主工作树 `D:\CodexWork\Daocut\.feat-0291`（分支 `feat/whole-live-pipeline-0.2.91`）。已提交并推送至 `origin`（含标签 `v0.2.109`）：**导出视频与剪映/NLE 批量内核极限提速（`877dbb6`）** 与 **`0.2.109` 发版提交 `00869b4`（[`whats-new.ts`](../packages/daocut/studio/ui/src/lib/whats-new.ts) `1207L -> 1189L` CRLF + [`whats-new-legacy.ts`](../packages/daocut/studio/ui/src/lib/whats-new-legacy.ts) `394L`）**。
- **架构门禁与测试状态**：
  - 架构门禁 `node scripts/check-arch.mjs --strict` 全绿（0 违规、0 冗余白名单、`largeFiles: 114`；[`whats-new.ts`](../packages/daocut/studio/ui/src/lib/whats-new.ts) 收紧至 `1189` 行）。
  - 提速与发版全仓实测：`877dbb6` 上 10 套结构/批量服务端回归 `73/73` 与 4 套导出 UI 浏览器回归 `4/4` 通过；`0.2.109` 发版门禁全过：`whats-new.test.ts` **5/5**、`npx pnpm@9.15.9 typecheck`（3/3）、`npx pnpm@9.15.9 build`、`npx pnpm@9.15.9 audit:public --no-secrets`（1337 文件 0 告警）、`check-arch --strict`（0 违规）、`npx pnpm@9.15.9 test:fast` **365 文件（89.0s，packages/daocut 1991 pass / 0 fail）**，独立只读审查 **NO BLOCKING FINDINGS**。
  - 导出实测提速基线（`.tmp/export-perf-bench/` 1080×1920 30fps + 1.3x）：导出视频直通 FFmpeg `22,548 ms -> 2,534 ms`（**8.90x**）；12 条分别导出冷启 `22,327 ms -> 9,710 ms`（**2.30x**）；6 条重叠方案热批 `11,293 ms -> 2,303 ms`（**4.90x**，`encodes=0`）；12 条合集冷/热 `11,804 ms -> 8,987 ms / 4,244 ms`（**1.31x / 2.78x**）；单条剪映冷/热 `4,033 -> 3,316 ms` / `2,108 -> 1,786 ms`（**1.22x / 1.18x**）。
  - `0.2.109` 安装包构建与局域网验签：`out-1796867281292`（`ASAR integrity: verified`，解包 `0.2.109` 含新内核 3 模块）；`https://192.168.10.32:4715/updates/win/x64` 三文件 HTTPS `200` 且 SHA-512 逐字节一致。
- **审计与未验证项**：
  1. [`scripts/audit-public.mjs`](../scripts/audit-public.mjs) 默认不查中文（`--no-secrets` 0 告警）；
  2. [`scripts/daily-live/`](../scripts/daily-live/README.md) 仅通过 8/8 合成单测，本机 PATH 尚无 `yt-dlp`，真实回放页、NAS、正式 Studio 会话与 Windows 定时触发待接实机验证；**且 [`studio.mjs`](../scripts/daily-live/studio.mjs#L19) 硬编码要求 Studio 版本等于 `0.2.102`，与当前 `0.2.109` 不兼容，待拍板放宽或升级**。
- **下一步路线**：
  - 员工端验证 `0.2.109` 局域网自动更新、导出视频与批量剪映导出实操表现；按需安排 `daily-live` 版本校验拍板与线上环境验证。

## 最近阶段记录

### 2026-12-10 `0.2.109` 导出视频与剪映/NLE 批量内核提速及局域网发布

- **内核提速改造（`877dbb6`，`perf(export): accelerate video and Jianying batch/NLE export kernel`）**：
  - 拆分新增 [`cut-cache.mjs`](../packages/daocut/studio/server/exports/cut-cache.mjs)（`218L`，共享 `nle-cut-v1` 切片缓存 + `activeNleCutKeys` 并发去重）、[`media-cut-helpers.mjs`](../packages/daocut/studio/server/exports/media-cut-helpers.mjs)（`266L`，`isLateVideoStartOnly` VFR→CFR 快速路径与字幕缓存复用）与 [`direct-video-export.mjs`](../packages/daocut/studio/server/exports/direct-video-export.mjs)（`299L`，H.264/HEVC 纯视频时间线 FFmpeg 直通导出，按边量化帧精确 `trim=end_frame`、单声道上混立体声与 BT.709 色彩标签）；并协同优化 [`structure-export-media.mjs`](../packages/daocut/studio/server/structure-export-media.mjs)（并发提至最高 6 路 + `factsByAsset` 复用 + 并行 `.film/` 拷贝）、[`structure-export-snapshot.mjs`](../packages/daocut/studio/server/structure-export-snapshot.mjs)（`parsedAnalysis` 内存复用）、[`structure-batch-exports.mjs`](../packages/daocut/studio/server/structure-batch-exports.mjs)（4 路预取流水线 + `exports.waitFor` 零轮询）与 [`exports.mjs`](../packages/daocut/studio/server/exports.mjs)（无贴片跳过 Chromium 子进程），新增 [`direct-video-export.test.mjs`](../packages/daocut/studio/server/direct-video-export.test.mjs) 与 [`export-cut-cache.test.mjs`](../packages/daocut/studio/server/export-cut-cache.test.mjs) 守护不变量。
  - **改造前后同批对比实测**（`.tmp/export-perf-bench/`，1080×1920 30fps + 1.3x 倍速，全部保留音画同步、BT.709 与剪映主轨零间隔 `maintrack_adsorb: true` / `allGapsZero: true`）：导出视频 `22,548 ms -> 2,534 ms`（**8.90x**，精确 `15.00s`）；12 条分别导出冷启 `22,327 ms -> 9,710 ms`（**2.30x**）；6 条重叠方案热批 `11,293 ms -> 2,303 ms`（**4.90x**，`encodes=0`）；12 条合集冷/热 `11,804 ms -> 8,987 ms / 4,244 ms`（**1.31x / 2.78x**）；单条剪映冷/热 `4,033 -> 3,316 ms` / `2,108 -> 1,786 ms`（**1.22x / 1.18x**）。
- **发版打标、Windows NSIS 打包与 HTTPS SHA-512 验签（`00869b4`，标签 `v0.2.109`）**：
  - 更新五语日志至 [`whats-new.ts`](../packages/daocut/studio/ui/src/lib/whats-new.ts)（`1189L` CRLF）并将 `0.2.6` 移入 [`whats-new-legacy.ts`](../packages/daocut/studio/ui/src/lib/whats-new-legacy.ts)（`394L`），跑通全门禁与全仓 `test:fast`（**365 文件，89.0s，0 失败**）后先提交打标 `v0.2.109` 并推送 `origin`。
  - `build-daocut.mjs` 输出至 `apps/desktop/.release/win-x64-1796270135337/out-1796867281292`（`ASAR integrity: verified`，解包版本 `0.2.109`）；备份原 `latest.yml` 至 `.tmp/latest.before-2109.yml` 后经 `publish-lan-update.mjs` 推送公司局域网通道，实测 `https://192.168.10.32:4715/updates/win/x64` 三文件 HTTPS `200` 且 SHA-512 逐字节一致：`latest.yml`（`355 B`，`uoQ3NIgASu/vT2ami57l309nGzIezrsPV9KQG7PyjhjAxI2+olO529fVuSQFQJFVIEV91FI8ijmq1dvuvkAmhg==`）、`Daocut-Setup-0.2.109-x64.exe`（`281,329,860 B`，`nbNNr03gUJ40JZyl432KgMMwiuIX860hz7WEA5nyWtu3YhVPqGqGezyDsXpGW2j480Fv672L8sdIvvksL/JY6w==`）、`.blockmap`（`293,667 B`，`b862gHul6A3NCdRRTRsIfhyxKlJKkoHFiLsa8vHwFoMCEIdZv/Anf/53QEXH76f9GOQyu9QwoYXchU14t3NrcQ==`）。

### 2026-12-09 `11.29` `积雪草的淡纹舒缓精华液`（`p-47`）补全重跑与 NAS 修订发布

- **问题根因与新版拆品验证（`.tmp/stage-1129-jxc/` 隔离运行）**：
  - 原 `11.29` NAS 缓存中 `p-47`（`i-59`）被老拆品截断在 `14986430–15037750 ms`（第 `6030–6046` 句，`52s`），漏掉后续 `6047–6098` 句的「小金珠次抛赠品 + 69.9 买一送一两瓶正装 + 额外送 10 支次抛 + 上 200 单逼单」。
  - 先用新版紧凑格式步骤 01 对 `5925..6175` 句单窗复测，模型直接自动合并出 `6030–6099` 句（`14986430–15148980 ms`，`162.55s`），与人工核验边界完全一致。
- **单品重跑 + 其余 57 品零 API 修订发布（`6899d8fc...`）**：
  - 其余 `57` 品（`2,320` 候选、`796` 条 `v12` 方案）零 API 完整保留；仅对 `p-47`（`14986430–15148980 ms`）实跑步骤 02（`96 KB`，提取 **`14 -> 33` 条候选**）与步骤 03 `v14 (medium)`（3 轮 `241.7s`，覆盖 `9` 个可用开头，产出 **`11` 条 `v14` 方案**，Top 1–3 均完整包含「69.9 两瓶正装 + 额外送 10 支小次抛 + 200 单逼单」）。
  - 经 `publish-live-cache.mjs --revision` 预演通过（`58` 品 / `72` 区间 / `807` 方案 / `2,353` 候选）后，使用隔离 `0.2.108` 桌面端正式发布至 NAS `11.29\.daocut-shared`（`published: true`，`requestCount: 0`）。
  - **全新空白隔离 `0.2.108` 端复核**：`sharedRead.status === 'ready'`、`warnings: []`、`requestCount: 0`，成功同场混读 `p-47`（`ai-structure-plans-v14`，`11` 条）与 `葡萄籽面霜`/`兰花油面膜` 等老品（`ai-structure-plans-v12`，`requestCount: 0`）。

### 2026-12-09 `0.2.108` 发版打包与公司局域网通道发布

- **发版准备与提交打标（`2efd837`，标签 `v0.2.108`）**：
  - 将早期 `0.2.5`–`0.1.6` 更新说明整段抽离至 [`whats-new-legacy.ts`](../packages/daocut/studio/ui/src/lib/whats-new-legacy.ts)（`348L`），在 [`whats-new.ts`](../packages/daocut/studio/ui/src/lib/whats-new.ts)（`1207L` CRLF）顶部补充 `0.2.108` 五语更新日志并同步升级 [`packages/daocut/package.json`](../packages/daocut/package.json) 与 [`apps/desktop/package.json`](../apps/desktop/package.json)，收紧 [`scripts/arch-baseline.json`](../scripts/arch-baseline.json)。
  - 跑通 `whats-new.test.ts`（5/5）、`typecheck`（3/3）、`build`、`audit:public --no-secrets`（0 告警）、`check-arch --strict`（0 违规）、`test:fast`（**365 文件，99.4s，0 失败**）与只读独立审查（`NO BLOCKING FINDINGS`），先提交打标 `v0.2.108` 并推送至 `origin`。
- **Windows NSIS 安装包构建、局域网发布与 HTTPS SHA-512 验签**：
  - `build-daocut.mjs` 输出至 `apps/desktop/.release/win-x64-1796270135337/out-1796833484301`（`ASAR integrity: verified`，解包版本 `0.2.108` 且含 `03-compose-structure-v14.txt`）；原 `latest.yml` 备份至 `.tmp/latest.before-2108.yml`。
  - 通过 `publish-lan-update.mjs` 推送至公司局域网通道，并经 `https://192.168.10.32:4715/updates/win/x64`（使用工作树构建配置 CA）实测三文件 HTTPS `200` 且 SHA-512 与本地产物逐字节一致：`latest.yml`（`355 B`，`v5XU2szfg5Mz2eRXxjP/p5xajvrGmRfW3VBl0aqQWA1G2yWKEUMvK6l4UR9jXIxqcLQthEu/PqIQUzK3/av77Q==`）、`Daocut-Setup-0.2.108-x64.exe`（`279,947,966 B`，`oOTOeHt5NI5KGxWOwHtkNsW9XYMUqQZe51TlXjPY/gJzlv589UwQ5R0kvCgfK9JkfopDd2fdiz3Q+S8efetqVw==`）、`.blockmap`（`292,405 B`，`5TIE1V+ObDsRg/XrO6WIJJUskAuSwBWHXS8Kd1mh/h7O59vs5YDz2piCik3kOCK9hPdx3kl3q6uatDDGWiAiTQ==`）。

### 2026-12-09 导出弹窗精简（仅保留导出视频与剪映工程）

- **精简与向后兼容（`51c11b2`）**：
  - 清理 [`ExportCenter.tsx`](../packages/daocut/studio/ui/src/components/export/ExportCenter.tsx)（`1648L -> 1120L`，`-528` 行，纯 LF），仅保留 `video`（导出视频）与 `nle`（剪映/NLE 工程）出口，移除 8 个未用出口（社媒预设、透明通道、GIF、音频、字幕、图片、幻灯片、工程打包）及其状态、请求、估算与表单代码；同步收紧 [`scripts/arch-baseline.json`](../scripts/arch-baseline.json)。
  - 保留 `storage-migration.ts` 首行副作用导入、`ExportCenterProps` 签名、`batchSession` 防污染、`StructureExportSelectionChangedError` 静默关窗与 `[data-export-reason]`；`loadSettings()` 自动将旧本地存储中的已移除 `dest` 回退至 `video`。
- **实测与审查闭环**：`check-arch --strict`（0 违规）、`typecheck`（3/3）、`build`、6 套导出浏览器回归 **6/6 通过**、`test:fast`（**365 文件，96.8s，0 失败**）与只读独立审查（`NO BLOCKING FINDINGS`）。

### 2026-12-09 步骤 03 拼结构提示词瘦身升级（`v13 -> v14`）与 `medium`/`low` 实测对照

- **提示词瘦身与版本并发兼容（`fdc7e0c`）**：
  - 新增 [`03-compose-structure-v14.txt`](../packages/daocut/studio/server/prompts/03-compose-structure-v14.txt)（`5,360 B`，较 `v13` `12,739 B` 瘦身 **57.9%**）：保持 `v13` 单份带标记原文与短 ID 编解码协议不变，移除过拟合单品原话案例与与本地校验重复的细碎毫秒/重合率算术，并保留 3 条通用底线（悬念/对比价钩子第 2 刀直接揭秘反差价、禁同方案语义车轱辘复述、统一「逻辑兑现」含正片未兑现挖坑/空承诺跳过），删除与 `rules` 重叠的「30～40 秒」文案约束（由请求 `rules` 的倍速后 `20～40` 秒/原片 `26～52` 秒与本地校验兜底）。
  - 逐字节冻结 [`03-compose-structure-v13.txt`](../packages/daocut/studio/server/prompts/03-compose-structure-v13.txt)（及 `v1`–`v12`）与 `structure-export-history.mjs`；升级 [`ai-structure-inline.mjs`](../packages/daocut/studio/server/ai-structure-inline.mjs)、[`ai-structure-priced.mjs`](../packages/daocut/studio/server/ai-structure-priced.mjs)（`863L`）、[`ai-structure.mjs`](../packages/daocut/studio/server/ai-structure.mjs)、[`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs)（`1221L`）、[`structure-plan-availability.mjs`](../packages/daocut/studio/server/structure-plan-availability.mjs)、[`StructureWorkspace.tsx`](../packages/daocut/studio/ui/src/components/StructureWorkspace.tsx)（`839L` CRLF）及 6 套回归单测，按具体版本号（`'ai-structure-plans-v13'` vs `'ai-structure-plans-v14'`）分流系统提示词与版本判定。
- **实测对照、选型拍板与收尾门禁（`.tmp/v14-live-trial/`，未触碰 `D:\OpenFilm\` 或公司库）**：
  - `12.3` `羊毛保暖裤`（119 条话术，`deepseek-flash`）：老 `v13` 缓存零 API 复用通过（`31` 方案、`apiCalls: 0`）；`v14 (medium)` 10 轮 `0` 报错，总思考 `294,667`（**-12.2%**）、单轮峰值 `45,985`（**-22.9%**）、`33` 条方案覆盖 `16/34` 个开头（较 `v13` `11/34` **+45%**）；同批素材单变量 `v14 (low)` 对照虽缩至 `1096.7s` / `180,417` 思考，但产出降至 `27` 条（`12/34` 开头）且 Top 1 选入半截句「里面添加的全部都是。」，确认生产默认保持 `medium` 档（[`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs#L20-L22)）。
  - 终稿微调后完整通过 `check-arch --strict`（0 违规）、`typecheck`（3/3）、`build`、`test:fast`（**365 文件，95.5s，0 失败**）及只读独立审查（`NO BLOCKING FINDINGS`），并清理 `.tmp/v14-live-trial/` 中间目录。

### 2026-12-09 .tmp 清理 + 基线对齐 + 步骤 01 拆品紧凑行编码与 120 KB 大窗优化

- **临时目录清理与测试基线对齐（`d866895`）**：
  - 清理 `.tmp/packaging-verify/` 下 `proj-1`/`proj-2`/`proj-skill-1`/`proj-skill-2`/`proj-v2-1`/`proj-v2-2`/`iso` 共 7 个临时工程目录（释放 `218.69 MB`），完整保留 `packaging-verify/out/`、`packaging-assets/`、`v13-live-trial/` 与 `live-1203-client/`。
  - 修复 [`upgrade-02104.test.mjs`](../packages/daocut/studio/server/upgrade-02104.test.mjs) 受 `speech-fragment-guard` 生效影响的 `0.75s` 碎片断言（不放宽生产守卫）与 [`product-workflow-server.test.mjs`](../packages/daocut/studio/server/product-workflow-server.test.mjs) 高并发下的轮询上限（`500ms -> 4s`），恢复全仓 `test:fast` `365/365` 全绿。
- **步骤 01 紧凑编码、120 KB 分窗与提示词精简（`4a18aaa`）**：
  - 新增 [`product-discovery-encoding.mjs`](../packages/daocut/studio/server/product-discovery-encoding.mjs)（`109L`）：实现 `compact-lines-v1`（清洗 `\r`/`\n` 为空格，严格一行一句 `[index] 文本`、本地保留毫秒表无损还原）、默认 `120,000` 字节大窗（`DEFAULT_DISCOVERY_MAX_BYTES = 120000`），并借助 `Buffer.byteLength(JSON.stringify(line), 'utf8')` 精确预算含引号/反斜杠等转义字符的 UTF-8 字节上限。
  - 冻结现网提示词至 [`01-discover-products-v6.txt`](../packages/daocut/studio/server/prompts/01-discover-products-v6.txt)（`8,338 B`，SHA-256 与 `12.3` 存盘 `promptHash` 一致）并在 [`approved-prompts.mjs`](../packages/daocut/studio/server/approved-prompts.mjs) 导出 `PREVIOUS_V6_*`；精简 [`01-discover-products.txt`](../packages/daocut/studio/server/prompts/01-discover-products.txt) 至 `4,268 B`（**-48.8%**），完整保留 `previousWindowTrailingProduct`、`50ml=50g`、开/尾预告 `transition`/`mention`、返场与身份/范围状态分离等全部护栏。
  - 接入 [`product-discovery.mjs`](../packages/daocut/studio/server/product-discovery.mjs)（`677L`）、[`product-discovery-route.mjs`](../packages/daocut/studio/server/product-discovery-route.mjs)、[`scoped-live-cache.mjs`](../packages/daocut/studio/server/scoped-live-cache.mjs)（`473L`）与 [`product-workflow.mjs`](../packages/daocut/studio/server/product-workflow.mjs)：默认策略兼容识别历史 `24 KB + json-cues-v1`（`v1`–`v6`）已完成运行、共享导包 `importShared` 与离线证明 `reviewedOfflineDiscovery`（缺省 `policy.maxBytes` 时回退 `24000`）；老未完成任务仍禁止混跑新规则，自定义分窗严格失效。
- **本阶段实测与审查闭环（`.tmp/` 隔离目录，未触碰 `D:\OpenFilm\` 或公司库）**：
  - 隔离 `12.3` 老缓存验证：`view().stale === false`、`plan().cached === true`、`0` 次模型请求、`existingSharedContract` 保持 `{ maxBytes: 24000, contextCues: 3 }`（无 `cueEncoding`），17 窗老共享导包 `importShared` 零 API 完整还原 `30` 品 / `40` 区间。
  - 隔离 `12.3` 真机对比（`deepseek-flash`）：窗口数 **`17 -> 2`**（`119,957 B + 73,932 B`），耗时 **`184.6s`**，输入 token **`169,660 -> 67,247`（-60.4%）**，输出/思考 token **`254,183 -> 41,107`（-83.8%）**，单窗峰值思考 **`22,124`**（低于 `45,000` 红线）；`18` 品 / `22` 实讲区间完整覆盖全部在售商品，准确剔除开场 `0–213` 巡览预告与结尾 `4087–4125` 未谈成价格剧透，并合并跨窗「小欧包/排骨版羽绒服」与「男士加绒上衣」。
  - 只读独立审查指出 2 项边缘问题（P1 紧凑行 JSON 转义字节估算、P2 离线校验/导包缺失 `maxBytes` 回退）已全部修复补测并复核 **`NO BLOCKING FINDINGS`**；最终全仓 `npx pnpm@9.15.9 test:fast` **365 文件（97.5s，0 失败）**、`typecheck` **3/3 通过**、`check-arch --strict` **0 违规**。

### 2026-12-09 步骤 02/03 源头加固与 `羊毛保暖裤` 真机复验

- **三大根因按真实出错环节精准收口**：
  1. **步骤 02 口癖切分碎片守卫**：新增 [`speech-fragment-guard.mjs`](../packages/daocut/studio/server/speech-fragment-guard.mjs)（`isAbortedSplitFragment`）并接入 [`speech-granularity.mjs`](../packages/daocut/studio/server/speech-granularity.mjs)（`2287L`，抽共 `formatGroupText` 并按 `origIndices` 对称维护 `hasDroppedBefore` / `hasDroppedAfter` 前后气口补偿与逗号清理），过滤 `split-and-excised` 切出的 0.7–0.9 秒废碎片（如 `"裤子的外"`、`"你可以，哎呀"`），同时放行价/促单/规格补丁/动作演示与长句（如 `"加羊毛的"`、`"发两瓶"`、`"看版型"`、`"直接拍"`）。
  2. **步骤 02 提示词冻结与杂句规则升级**：冻结 `0.2.100`–`v0.2.107` 提示词至 [`02-analyze-speech-curated-v7.txt`](../packages/daocut/studio/server/prompts/02-analyze-speech-curated-v7.txt) 并在 [`approved-prompts.mjs`](../packages/daocut/studio/server/approved-prompts.mjs)、[`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs)（`1221L`）与 [`live-analysis.mjs`](../packages/daocut/studio/server/live-analysis.mjs)（`1032L`）注册 `PREVIOUS_V7_*`，确保老缓存零重跑 `stale: false`；在现网 [`02-analyze-speech-curated.txt`](../packages/daocut/studio/server/prompts/02-analyze-speech-curated.txt#L25) 明确禁标「大段回复弹幕私事/生活闲聊 + 末尾顺嘴带催单」的混杂句。
  3. **步骤 03 `v13` 报价单元定位与精准重试**：[`ai-structure-inline.mjs`](../packages/daocut/studio/server/ai-structure-inline.mjs) 过滤超出 `cueIdSet` 的旧局部 `pr` 编号，并对单行报价单元显式保留 `c=<cue>`（同步写入 [`03-compose-structure-v13.txt`](../packages/daocut/studio/server/prompts/03-compose-structure-v13.txt#L6)）；[`ai-structure-priced.mjs`](../packages/daocut/studio/server/ai-structure-priced.mjs)（`863L`）与 [`ai-structure-plans.mjs`](../packages/daocut/studio/server/ai-structure-plans.mjs) 将缺自身依据改为聚合抛出 `AI_PRICE_SELF_EVIDENCE` `retryFeedback`，保持不自动付费重发前提下支持点重试精准纠偏。
- **本阶段实测结果（`.tmp/` 隔离目录，未触碰 `D:\OpenFilm\` 或公司库）**：
  - 8 套核心与回归套件 **94/94 通过**（含新增 [`speech-fragment-guard.test.mjs`](../packages/daocut/studio/server/speech-fragment-guard.test.mjs)、[`ai-structure-inline.test.mjs`](../packages/daocut/studio/server/ai-structure-inline.test.mjs) 扩展、[`ai-structure-priced.test.mjs`](../packages/daocut/studio/server/ai-structure-priced.test.mjs)、[`approved-prompts.test.mjs`](../packages/daocut/studio/server/approved-prompts.test.mjs) 及 [`upgrade-0294.test.mjs`](../packages/daocut/studio/server/upgrade-0294.test.mjs) 补齐显式 `v12`/`v13` 版本断言）、`check-arch --strict` **0 违规**、`typecheck` **3/3 通过**、`build` 通过、只读 `research` diff 审查 **NO BLOCKING FINDINGS**。
  - `12.3` `羊毛保暖裤` 真机重跑对比：步骤 02 `151 -> 119` 候选（`244.0s`），3 类问题碎片与闲聊 `0` 命中；步骤 03 `v13` **10/10 轮（`1555.0s`）全量成功、0 批报错**，覆盖 **34/34 个开头**、有效成片方案 **`19 -> 31` 条**（round-0 同输入请求体积 `49,714 -> 28,618` 字节，省 **42.4%**）。

### 2026-12-09 步骤 03 单份带标记原文与短 ID 编解码（`ai-structure-plans-v13`）

- **单份带标记原文与无损短 ID 协议**：
  - 新增 [`ai-structure-inline.mjs`](../packages/daocut/studio/server/ai-structure-inline.mjs)（`244L`）与提示词 [`03-compose-structure-v13.txt`](../packages/daocut/studio/server/prompts/03-compose-structure-v13.txt)（保留 `v12` 冻结提示词逐字节不变）：将步骤 03 `units + transcript` 双份对照改为单份按时间排列的 `timeline`（`=== I0 ===` 分段、`字幕编号|原话` 与缩进 `<U0 10s @0 ...>` 标记 + `:: 精裁原话`），并以防冲突递增前缀短 ID（`U0/U1/...`，冲突时顺延 `X/K/U_/X_/UNIT_0_...`）无损编解码 `openingIds`、`previous`、`targetCounts`、`siblingExclusion`、`materialRotation`、`feedback`、`prices` 与 `plans`。
  - 接入 [`ai-structure-priced.mjs`](../packages/daocut/studio/server/ai-structure-priced.mjs)（`876L`）、[`ai-structure.mjs`](../packages/daocut/studio/server/ai-structure.mjs)、[`ai-structure-plans.mjs`](../packages/daocut/studio/server/ai-structure-plans.mjs)（`1087L`）、[`reviewed-structure-plans.mjs`](../packages/daocut/studio/server/reviewed-structure-plans.mjs)、[`scoped-live-cache.mjs`](../packages/daocut/studio/server/scoped-live-cache.mjs)（`473L`）、[`structure-plan-availability.mjs`](../packages/daocut/studio/server/structure-plan-availability.mjs)、[`product-final-price.mjs`](../packages/daocut/studio/server/product-final-price.mjs)（`569L`）、[`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs)（`1223L`）及 [`StructureWorkspace.tsx`](../packages/daocut/studio/ui/src/components/StructureWorkspace.tsx)（`839L`）：完全冻结 `v1`–`v12`，已存本地 `v12` 与 `scoped-live-cache` `v12` 快照零 API 原样重开。
- **只读 Codex 独立审查与闭环（10 项全关）**：
  - 修复 `scoped-live-cache` 保留原 `v12` 版本/显式重开不触发 `409`、为 `v12` 超预算错误附加 `lookupRequest` 防阻断合法 `v13`、`fmtSec` 毫秒精度（`1.49s`/`@11.49`）、`normalizeVariantPlans` 分组响应解码、单趟词边界反馈映射防短 ID 误伤、`reviewed-structure-plans` 对齐 `inspectAiPricedInput` 共享 `semanticReview` 投影，以及 `product-final-price` 畸形 `prices` 容错，并新增 [`ai-structure-inline.test.mjs`](../packages/daocut/studio/server/ai-structure-inline.test.mjs)（`357L`）覆盖全部回归。
- **本阶段实测结果（`.tmp/` 隔离目录 + 只读核对 `12.3`）**：
  - `12.3` 真实 26 份 round-0 请求（1,100 个片段）：`519,099` 字节（`v12`）降为 `312,072` 字节（`v13`），节省 **39.88%** 且 `openingIds` 解码零误差；合成与保存的本地 `v12` 与 `scoped-live-cache` `v12` 状态重开均实测 `0` 模型调用。
  - 6 套核心/回归测试 **93/93 通过**、UI 浏览器套件 **7/7 通过**、`typecheck` **3/3 通过**、`build` 通过、`check-arch --strict` **0 违规**、`audit:public --no-secrets` **0 告警**、`test:fast` **364 文件（109.2s，0 失败）**。

### 2026-12-09 步骤 02 `96 KB` 单窗扩容（兼 `32 KB` 老缓存复用）+ 前端只读「好片优先」排序

- **后端窗口扩容与零重跑兼容**：
  - 新增 [`text-structure-window-policy.mjs`](../packages/daocut/studio/server/text-structure-window-policy.mjs)（`34L`），将步骤 02 默认窗口预算从 `32 KB`（`32768`）放宽到 `96 KB`（`98304`，`contextCues: 2`），并通过 `compatibleTextStructureWindowPolicies` 为默认配置保留对老 `32768`（含 `contextCues: 2`）完成缓存与断点尝试的向后识别（自定义窗口配置仍严格失效）。
  - 同步收敛 [`text-structure.mjs`](../packages/daocut/studio/server/text-structure.mjs)（`1223L`）与 [`live-analysis.mjs`](../packages/daocut/studio/server/live-analysis.mjs)（`1032L`），确保 `view()`、`startInner()` 断点续跑、[`product-workflow.mjs`](../packages/daocut/studio/server/product-workflow.mjs)（`683L`）在失败后 `retry` 与明确 `rerun` 间各自对齐 `32 KB`/`96 KB` 次数与身份，`existingSharedContract()` 如实上报原窗口契约。
- **前端只读「好片优先」排序**：
  - 新增 [`structure-plan-rank.ts`](../packages/daocut/studio/ui/src/lib/structure-plan-rank.ts)（`249L`）与 [`StructurePlanToolbar.tsx`](../packages/daocut/studio/ui/src/components/StructurePlanToolbar.tsx)（`102L`），并接入 [`StructureWorkspace.tsx`](../packages/daocut/studio/ui/src/components/StructureWorkspace.tsx)（`839L`，保持 CRLF）：纯内存对「价格对比/福利开头、合规时长、完整度、待解释承诺/半截句/明显后台杂句/口播重复」打分置顶（不把「把运费取消了」误判为杂句），不改 `.film/` 存档、`plans.plans` 原序、方案编号与导出绑定，切换排序时保留已展开开头分组。
- **本阶段实测结果（`.tmp/` 隔离目录 + 只读核对 `12.3`）**：
  - `12.3` 整场 30 品 / 40 讲解段 / 4157 条字幕实测：步骤 02 分窗总数由 **81 降为 40**（全 40 段均单窗打完，最大 89,259 字节），40 个老 `32 KB` 缓存实测 `40/40` `stale: false` 零请求复用；21 组 `12.3` 方案实测排序正常把含半截句方案沉底。
  - 只读 Codex CLI 独立审查（`v0.172.0`）指出的 `failed 32 KB` + `rerun` 计划身份漂移与切排序折叠展开组两项问题已全修并补齐工作流与浏览器回归；`check:arch --strict`、`typecheck`、`build`、`audit:public --no-secrets`、3 套浏览器回归与 `test:fast`（**363 文件、105.0s、0 失败**）全部通过。

### 2026-12-09 自动包装技能级双风格扩展（`skill-viral` & `skill-editorial`）

- **新增模块与能力升级（全部包装模块 `<= 391L`，`default` 预设完全向后兼容）**：
  - [`packaging-director.mjs`](../packages/daocut/studio/server/packaging/packaging-director.mjs)（`334L`）：定义 `default` / `skill-viral` / `skill-editorial` 三套导演预设、Unicode 码点切分字幕重点词局部着色（`buildSubtitleKeywordSpans`）、主轨推拉运镜（`applyDirectorCameraMotion`，不改零间隔与变速）、BGM 报价格前 `KFTypeVolume` 自动压低留白、3 张限时顶部视觉卡片排期（`buildVisualCardPlan`）与 `三标签` 封面标签提炼；
  - [`packaging-overlays.mjs`](../packages/daocut/studio/server/packaging/packaging-overlays.mjs)（`125L`）：Playwright 渲染 840×232 高清透明 PNG 浮窗卡片（`viral` 珊瑚橙黑金 / `editorial` 祖母绿磨砂金）；
  - 同步升级 [`packaging-jianying-schema.mjs`](../packages/daocut/studio/server/packaging/packaging-jianying-schema.mjs)（`270L`，富文本多段字幕 + 3 点弹性 `buildElasticPopKeyframes` + `buildAudioVolumeKeyframes`）、[`packaging-assets.mjs`](../packages/daocut/studio/server/packaging/packaging-assets.mjs)（`363L`，单槽模板优先 + 5 类分场景音效）、[`packaging-timeline.mjs`](../packages/daocut/studio/server/packaging/packaging-timeline.mjs)（`275L`）、[`packaging-cover.mjs`](../packages/daocut/studio/server/packaging/packaging-cover.mjs)（`294L`，完整渲染「左上价签」「三标签」「双短词」等 5 款封面）、[`packaging-jianying.mjs`](../packages/daocut/studio/server/packaging/packaging-jianying.mjs)（`391L`）、[`index.mjs`](../packages/daocut/studio/server/packaging/index.mjs)（`185L`）及新增 [`packaging-director.test.mjs`](../packages/daocut/studio/server/packaging-director.test.mjs)。
- **实测与目视验看结果（`.tmp/` 隔离运行）**：
  - `兰花油_技能高燃炸场版`（`skill-viral`、`12-超级给力`、`左上价签`）：9 轨（13 条局部高亮字幕、3 张视觉卡片、10 条 5 类音效、BGM `KFTypeVolume` 压低躲闪 + 弹性关键帧）；
  - `光颜御肌精华露_技能测评种草版`（`skill-editorial`、`22-好物测评`、`三标签`）：9 轨（16 条局部高亮字幕、3 张视觉卡片、9 条 5 类音效、BGM `KFTypeVolume` 压低躲闪）；已用 `read_file` 目视核对两张新封面与两张透明卡片 PNG；
  - 定向单测与导出套件 **55/55 通过**，`typecheck` **3/3 通过**，`audit:public --no-secrets` **0 告警**，`test:fast` **363 文件（105.5s，0 失败）**。

### 2026-12-09 自动包装 Phase 1 + v2 导演升级（0.2.107 主干后端闭环与双实片导出）

- **前置纯结构抽离（`8aaa8b1`）**：按拆分蓝图从 [`exports.mjs`](../packages/daocut/studio/server/exports.mjs) 与 [`structure-batch-exports.mjs`](../packages/daocut/studio/server/structure-batch-exports.mjs) 抽离 [`export-fs.mjs`](../packages/daocut/studio/server/exports/export-fs.mjs)（`180L`）及 [`structure-batch-receipts.mjs`](../packages/daocut/studio/server/structure-batch-receipts.mjs)（`73L`），收紧基线并验通 93 项既有导出用例与 3/3 `typecheck`。
- **独立包装模块群（全部 `<= 360` 行，零巨石膨胀，默认关闭不影响既有导出）**：
  - [`packaging-rules.mjs`](../packages/daocut/studio/server/packaging/packaging-rules.mjs)（`192L`）：720×1280 标定坐标、安全区、`<= 60%` 花字宽限、按模板真实 `attach_info` 缩放反推的 `computeTemplateClipScale`、5 款封面坐标表（默认「右侧价签」）与混音常数；
  - [`packaging-facts.mjs`](../packages/daocut/studio/server/packaging/packaging-facts.mjs)（`323L`）：复用 `resolveProductFinalPrice` 零 AI 提取核价/口播单位（兼容「88块钱一瓶油」与 `【89.9元】`/`【88元/瓶】`）/补贴清洗/重点花字与 4–6 字封面副标题；
  - [`packaging-timeline.mjs`](../packages/daocut/studio/server/packaging/packaging-timeline.mjs)（`231L`）：仅认 `jianyingDraft()` 校准后主轨时钟，帧对齐、价格火花期间智能抽离口播价并保留前置购买条件（如「所有打体验的人」）与补贴/紧迫句、全程「手慢无」及 BGM/音效截齐防串刀；
  - [`packaging-zip.mjs`](../packages/daocut/studio/server/packaging/packaging-zip.mjs)（`98L`）+ [`packaging-assets.mjs`](../packages/daocut/studio/server/packaging/packaging-assets.mjs)（`350L`）：通用解析 22 套文字模板 ZIP 与 40 首 BGM/40 音效库，拷贝暂存并重写嵌套转义 JSON 路径；
  - [`packaging-jianying-schema.mjs`](../packages/daocut/studio/server/packaging/packaging-jianying-schema.mjs)（`195L`）+ [`packaging-jianying.mjs`](../packages/daocut/studio/server/packaging/packaging-jianying.mjs)（`357L`）：补齐原生剪映花字字段（`check_flag: 47`、`use_effect_default_color: true`、`non_text_info_resources`、`aigc_config`、`attach_info`），按模板独立缩放（`0.25/0.39/0.33/0.32`），并在保持主轨零间隔与 `maintrack_adsorb: true` 前提下为开篇与卖点/价格刀点加入 `KFTypeScaleX`/`KFTypeScaleY` 轻微推镜呼吸关键帧；
  - [`packaging-cover.mjs`](../packages/daocut/studio/server/packaging/packaging-cover.mjs)（`254L`）+ [`index.mjs`](../packages/daocut/studio/server/packaging/index.mjs)（`132L`）：最多抽取 6 帧并以清晰度/亮度/胸口干净度评分选出最佳封面帧，去除浑浊暗色遮罩，改用剪映同款硬黑投影与描边输出三处封面，接入 `structure-export-snapshot.mjs`、`structure-batch-exports.mjs` 与 `exports.mjs`。
- **本阶段实测结果（全部在 `.tmp/` 隔离目录，未碰生产目录与 `.feat-packaging`）**：
  - 3 个包装单测 + 5 个剪映/批量/0.2.107 零间隔导出套件：**51/51 通过**；
  - 隔离双实片导出（`兰花油_导演升级版` `31` 条字幕/花字缩放 `[0.2526, 0.3981, 0.3338, 0.3248]`/`¥89.9`，`光颜御肌精华露_导演升级版` `24` 条字幕/花字缩放 `[0.2947, 0.4644, 0.2947, 0.3248]`/`¥88/瓶`）：均已通过 `read_file` 目视核对两张「右侧价签」封面视觉图，画面干净、价格单位正确；
  - `npx pnpm@9.15.9 test:fast`（**361 文件、88.7s、0 失败**）、`typecheck`（3/3 通过）、`check:arch`（`--strict` 0 违规）、`audit:public --no-secrets`（0 告警）。

### 2026-12-08 阶段 F（方案 A）：Top 9 巨石文件拆解蓝图与架构地图纠偏

- **文档交付**（只读 Codex 独立审查 `APPROVED`，未改动生产源码）：
  - 新增 [`docs/MONOLITH-SPLIT-BLUEPRINT.md`](MONOLITH-SPLIT-BLUEPRINT.md)：基于真实源码对 Top 9 巨石文件（`Timeline.tsx`、`ProjectView.tsx`、`FilmStageSelect.tsx`、`FilmInspector.tsx`、`speech-granularity.mjs`、`exports.mjs`、`stage.js`、`ExportCenter.tsx`、`ProjectsView.tsx`）逐一完成行号解剖、对外导出契约、调用方清单、红线暗坑、分级拆解切片（全员 `<=400L`）与验收测试清单。
  - 同步修正 [`docs/ARCHITECTURE.md`](ARCHITECTURE.md#L73-L86) 第 7 节历史误记（修正 `FilmStageSelect.tsx`、`FilmInspector.tsx`、`stage.js`、`ExportCenter.tsx`、`ProjectsView.tsx` 的真实职责与 `stage.js` `1644` 行基线）。
- **审查阶段提前排雷的关键工程暗坑**：
  - `ProjectView.tsx` 的 `server/ops.mjs` 导入属于历史白名单 `layerAllow`，新建前端子文件不可复制该导入，且 `use-project-stage-edits.tsx` / `use-project-clip-io.tsx` 含图标 JSX 必须用 `.tsx`；
  - `stage.js` 被 `pages.mjs` 与 `stage.test.mjs` 原文读取并内联进 `<script>`，拆前须先建 `stage-bundle.mjs` 拼接加载器且 `ops.js` 止于 L1643 避免双重闭合 IIFE；
  - `exports.mjs` 共 23 个具名导出，拆入 `server/exports/` 子目录时须同步修正 `burnFilm`（`../film-subtitle.mjs`）与 `render`/`drawer`（`../render-worker.mjs`）的 `import.meta.url` 相对路径；
  - `speech-granularity.mjs` 共 68 个具名导出，将 51 处顶层常量/正则与 `cleanSpan` 统一沉入 `constants.mjs` 并抽离 `acoustics.mjs` / `price-signals.mjs`，经全符号依赖图与内存重建验证 11 个子模块 **0 循环依赖且最大仅 328 行**。
- **本阶段实测结果**：
  - `node scripts/check-arch.mjs --strict`：0 违规、0 冗余白名单；
  - `node scripts/audit-public.mjs --no-secrets`：1301 文件 0 告警；
  - `npx pnpm@9.15.9 typecheck`：3/3 工程全部通过。

### 2026-12-08 阶段 E：CI 门禁接入、`test:fast` 落地与全仓测试清零

- **4 个主题代码提交**（只读 Codex 三轮审查 `APPROVED`，全部 P1/P2/Nit 已闭环）：
  - `b992b36`：修复测试审计挖出的 4 个真实生产 bug：
    1. [`packages/daocut/studio/client.mjs`](../packages/daocut/studio/client.mjs)：本地 Studio HTTP JSON 改用 `node:http`（`agent: false`、`res.once('error')`、`AbortSignal.timeout` 总超时、2xx 畸形/空 JSON 显式报错），消除 Node 24 Windows 下 `daocut get` 的 `UV_HANDLE_CLOSING` 崩溃；
    2. [`packages/daocut/studio/server/one-shot-text-client.mjs`](../packages/daocut/studio/server/one-shot-text-client.mjs)：复用 `textStructureRequest` 规范编码器，同时允许 `indexed-cues-v1` 与旧版 `array-positions-v1`；
    3. [`packages/daocut/studio/server/stage.js`](../packages/daocut/studio/server/stage.js) + [`stage.test.mjs`](../packages/daocut/studio/server/stage.test.mjs)：`holdSearch` 改为 `getComputedStyle` 布局宽高 + 父级累积 `DOMMatrix.inverse()` 坐标逆变换 + 轴向 `{}` 优先，修复中文 Windows 缩放/旋转下兄弟元素错位（源码再降 5 行至 1644 行），补充 `scale(2)` 与 `rotate(90deg)` 用例（14/14 通过）；
    4. [`packages/daocut/studio/ui/src/components/ProductPanel.tsx`](../packages/daocut/studio/ui/src/components/ProductPanel.tsx)：手动调整商品讲解段范围时同步触发只读状态刷新（不增加行数，守住 523 行基线）。
  - `2afff6b`：新增 [`scripts/run-fast-tests.mjs`](../scripts/run-fast-tests.mjs) 与 `package.json` `test:fast`（强制隔离 `OPENFILM_*` 与 `DAOCUT_COMPANY_*`），在 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 接入 `pnpm check:arch`、`pnpm test:fast`、FFmpeg 媒体步骤补入 `daily-live/run` / `process-cancellation` / `product-analysis-demo`、`company-service` 任务补入 `company-quota-http` / `existing-analysis-publication` / `shared-project-open-server`、Windows 任务补入 Chrome 离线门禁检查，并收紧 [`scripts/arch-baseline.json`](../scripts/arch-baseline.json)。
  - `b374741`：同步 32 个非浏览器测试与隔离/重试加固（`@daocut/desktop` 604/604，`structure-batch-integration` 增加红/绿/蓝逐帧像素颜色解码防等长片段互换，`existing-analysis-publication` 改用 `import.meta.dirname` 隔离 `.tmp/`，`exports.test.mjs` 与 `shared.test.mjs` 兼容 Windows 非开发者模式软链接跳过）。
  - `b68fa30`：同步 29 个 Studio 浏览器 UI 测试（含 `acceptance-1123-browser` 保留隐藏按钮与二次确认重跑全流程校验）并按用户确认方案 A 清理 5 个已淘汰的旧版 UI 浏览器测试。
- **本阶段实测结果**（全部在 `.tmp/` 隔离目录运行，未触碰任何生产目录）：
  - `npx pnpm@9.15.9 check:arch`（`--strict`）：0 违规、0 冗余白名单；
  - `npx pnpm@9.15.9 typecheck`：3/3 工程全部通过；
  - `npx pnpm@9.15.9 build`：Studio UI 与桌面 Shell 全部构建通过；
  - `npx pnpm@9.15.9 audit:public --no-secrets`：1300 文件 0 告警；
  - `npm --prefix apps/company-service test`：50/50 通过；
  - `node scripts/run-fast-tests.mjs`（实测 `FFMPEG_ON_PATH=False`、`FFPROBE_ON_PATH=False`、空 `PLAYWRIGHT_BROWSERS_PATH`、缺失 Chrome 路径）：358 个文件全部通过，0 失败（101.3s）；
  - 全部 29 个更新后的浏览器测试、`stage.test.mjs`（14/14）、`structure-batch-integration.test.mjs`（2/2）、`existing-analysis-publication.test.mjs`（15/15）、`company-offline-browser.test.mjs`（6/6）及 3 个慢速渲染套件均已实测通过。

### 2026-12-08 仓库整理、打标 `v0.2.107` 与防屎山体系落地

- 分批完成 5 个主题提交：
  - `8e4194f`（标签 `v0.2.107`）：合并封存 `0.2.106` 与 `0.2.107` 共 40 个已发版代码与测试文件（已提前比对安装包 `app.asar` 中 25 个 `studio/server` 源码与提示词逐字一致，package 运行时字段及桌面/UI 版本确认为 `0.2.107`）；
  - `ab3f4c2`：`scripts/daily-live/` 7 个每日回放调度脚本与 8/8 单测；
  - `0daffef`：`scripts/check-arch.mjs`、`check-arch-rules.mjs`、`check-arch.test.mjs`（8/8 通过）、`arch-baseline.json` 与 `package.json` `check:arch` 入口（登记基线：`largeFiles: 116`、`versionNamedTests: 20`、`prodPathAllow: 14`、`layerAllow: 27`、`orphanPromptAllow: 0`）；
  - `a82e029`：新增 [`ARCHITECTURE.md`](ARCHITECTURE.md)、[`AI-WORKFLOW.md`](AI-WORKFLOW.md)、月度归档 `docs/archive/handoff/2026-11.md`（35 节）与 `2026-12.md`（14 节，逐字节核对一致），清理 [`QA-1202-ISSUES.md`](QA-1202-ISSUES.md) 本机用户名路径；
  - `fbea244`：将 `docs/HANDOFF-0.2.*.md` 8 份旧交接移入 `docs/archive/handoff/legacy/` 并同步更新 4 处引用，启用精简版 `AGENTS.md` / `GEMINI.md` 与本看板。
  - **本轮 Codex 审查闭环**：按只读 Codex 审查关闭 P0/P1：`AGENTS.md` / `GEMINI.md` 补齐独立启动公司服务的隔离环境变量（`DAOCUT_COMPANY_DATA`、`DAOCUT_COMPANY_UPDATES`）及 `--update-baseline` 收紧提示；`check-arch` 升级 `prodPathCounts` 计数防增、修复 `baseline.limits` 合并与缺失治理文档拦截，并将 `package.json` `check:arch` 设为 `--strict`；同步修正 `README.md` / `README.zh-CN.md` / `docs/DEVELOPMENT.md` 版本口径（保留 `daily-live/studio.mjs` `0.2.102` 校验待拍板）。
  - **审计改造与推送合并 `main`**：提交 `cd78f97` 将 `audit-public.mjs` 改为 `--cjk` 可选并放行 `production-0286-fixes.test.mjs` 假路径，实现 `pnpm audit:public --no-secrets` 0 告警；合入远端 `origin/main` PR #13 空合并记录 `f7047b8`（确认 `git diff` 为空）后，将 `feat/whole-live-pipeline-0.2.91`、`main` 与 `v0.2.107` 同步推送至 `origin`。
  - **导师模式写入规则**：在 `AGENTS.md` / `GEMINI.md` 新增「和用户的协作方式（导师模式）」6 条，确保后续任意新对话默认延续大白话讲解、先方案后动手与防踩坑引导。

### 2026-12-07 `12.1` 零 DeepSeek 补结构、白板实拍 `¥299` 解锁与 NAS 修订发布

- 隔离目录 `.tmp/stage-1201-zeroapi/`（0 次外部付费调用）实拍抽帧确认 `p-32 精品羽绒服` 白板写明 `¥299`，结合官方规则链补齐 14 个单品（`66 -> 349`，其中 `p-32` `0 -> 81`）。
- 隔离运行 `publish-live-cache.mjs --revision --publish` 写入 NAS `12.1\.daocut-shared`：`47` 品 / `61` 区间 / `900` 条方案 / `2,188` 候选；全新空白端 `requestCount: 0`、`warnings: []` 验通。

### 2026-12-06 `0.2.107` 共享底稿防误报、剪映导出零间隔修复与 `12.3` NAS 修订 `r5`

- 合并 `0.2.106` 后续 3 项本地修复（对比讲透放行、主助播边界价裁剪与现价归属锁、首尾短无价预告免拼结构）并新增 2 项阻断修复：共享底稿合法放行 `shared-scoped-live`/纯 `visualPayoff`/白板合成且保持人工修改拦截（`structure-plans.mjs`、`text-structure.mjs`、`whiteboard-ocr.mjs`）；`structure-export-media.mjs`、`nle.mjs`、`jianying.mjs` 修复 1.3x 导出片段间黑屏缝与 VFR 帧率对齐。
- 16 个隔离核心/导出测试套 `113/113` 通过、`typecheck` 与 `build` 通过、Codex r3（`gpt-5.6-sol`）`P0:0/P1:0/P2:0` 放行；`12.3` 回补 `老爹鞋` 与 `排骨版羽绒服` 后发 NAS `r5`（`338` 方案），并发布 `0.2.107` Windows NSIS 安装包（HTTPS 200 与 SHA-512 校验通过）。

### 2026-12-01 每日回放下载与整场分析调度

- 新增独立调度 `scripts/daily-live/`（yt-dlp 解析、暂存复用、ffprobe 校验、跨进程互斥、先写提交意图、Windows `register.ps1`），`run.test.mjs` `8/8` 通过并经 Codex 复核关闭 3 项缺陷；真机网页、`yt-dlp`、NAS 与定时任务实跑待后续验证。

---

> 更早的 `2026-11` 与 `2026-12` 完整交接正文请按需检索 [`docs/archive/handoff/`](archive/handoff/)，早期 `0.2.29–0.2.75` 文档已归档至 [`docs/archive/handoff/legacy/`](archive/handoff/legacy/)。
