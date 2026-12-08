# Daocut 当前交接

## 当前状态（每阶段覆盖重写）

- **线上已发布版本**：`0.2.107`（2026-12-06 推送公司局域网更新通道，对应 Git 提交 `8e4194f` 与标签 `v0.2.107`）。
- **NAS 共享缓存状态**：
  - `12.1` 场次（2026-12-07 零 API 修订）：`47` 品 / `61` 区间 / `900` 条方案 / `2,188` 候选（含 `p-32 精品羽绒服` 白板实拍 `¥299` 解锁 `81` 条），空白隔离端实测 `requestCount: 0`、`warnings: []`。
  - `12.3` 场次（2026-12-06 修订 `r5`）：`30` 品 / `40` 区间 / `338` 条方案 / `1,553` 候选（已零 API 回补 `排骨版羽绒服 第2段` 9 条 `¥199` 与 `老爹鞋` 8 条 `¥128`，出片商品 `20 -> 22`），空白隔离端与剪映导出主轨 `allGapsZero: true` 验通。
- **Git 与工作区状态**：已推送到 `origin`：`feat/whole-live-pipeline-0.2.91`、`main` 与标签 `v0.2.107` 均已同步（先合入 `origin/main` 的 PR #13 空合并记录 `f7047b8`，确认代码零差异，再快进至 `be3a85e` 并继续同步本交接提交）。
- **审计与未验证项**：
  1. [`scripts/audit-public.mjs`](../scripts/audit-public.mjs) 已改为默认不查中文（传 `--cjk` 才启用），保留个人路径、越界路径、工作区依赖与密钥检查（`--no-secrets` 已 0 告警，完整密钥扫描由 GitHub CI 的 gitleaks 负责）；
  2. [`scripts/daily-live/`](../scripts/daily-live/README.md) 仅通过 8/8 合成单测，本机 PATH 尚无 `yt-dlp`，真实回放页、NAS、正式 Studio 会话与 Windows 定时触发待接实机验证；**且 [`studio.mjs`](../scripts/daily-live/studio.mjs#L19) 硬编码要求 Studio 版本等于 `0.2.102`，与当前 `0.2.107` 不兼容，待拍板放宽或升级**。
- **架构门禁与测试债**：本地已启用 `npx pnpm@9.15.9 check:arch`（`--strict` 阻断门禁，全绿）；`ai-structure-curated.test.mjs` 存在基线既有漂移，接入 GitHub CI 与清零全仓旧失败测试待阶段 E 完成。
- **下一步路线**：
  - **阶段 E**：将 `npx pnpm@9.15.9 check:arch` 接入 GitHub CI，拆出 100% 全绿的 `test:fast`，并对全仓失败测试逐项分类清零；
  - **阶段 F**：为 Top 9 巨石业务文件制定模块拆解蓝图，随业务按童子军法则增量拆分。

## 最近阶段记录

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
