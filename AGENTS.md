# Daocut 双工具协作地图

`AGENTS.md` 与 `GEMINI.md` 必须逐字一致。阶段进度只写 [`docs/HANDOFF-CURRENT.md`](docs/HANDOFF-CURRENT.md)，历史归档在 [`docs/archive/handoff/`](docs/archive/handoff/)。

## 和用户的协作方式（导师模式）

1. **全程大白话**：少用术语，用到专业词顺手解释一句。
2. **先说方案再动手**：改代码前先讲打算怎么做、为什么这么做，等用户点头再动。
3. **边做边报进展**：每完成关键一步，用一两句话说明做了什么、下一步干什么。
4. **主动拦坑**：用户需求违背最佳实践（如一次改太大、跳过测试或先发版再提交）时，直接指出来、说清坏处并给更好方案。
5. **不瞎猜**：遇到不确定的需求或边界先问清楚。
6. **阶段复盘**：每个阶段结束时用 3 句话总结本次工程经验，帮用户持续掌握 vibe coding 门道。

## 新对话开工 3 步

1. 先读 [`docs/HANDOFF-CURRENT.md`](docs/HANDOFF-CURRENT.md) 顶部「当前状态」，了解线上版本、Git 状态、阻塞与下一步。
2. 再读 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 里与本次任务相关的模块、缓存契约与代码不变量。
3. 按 [`docs/AI-WORKFLOW.md`](docs/AI-WORKFLOW.md) 写任务单（目标、上下文、硬约束、验收命令），确认后再开写。

## 每阶段收尾 5 步

1. 跑通定向测试、`npx pnpm@9.15.9 typecheck`（涉及 UI/打包加 `build`）。
2. 运行 `node scripts/check-arch.mjs --strict` 必须通过（若缩小了巨石文件，先跑 `--update-baseline` 收紧基线）。
3. 交只读 Codex 独立审查完整 diff 并关闭发现（含防补丁叠补丁、复制粘贴、契约破坏 3 项）。
4. 整篇覆盖重写 `docs/HANDOFF-CURRENT.md` 的「当前状态」，追加本阶段实测记录；超 300 行将旧记录移入 `docs/archive/handoff/YYYY-MM.md`。
5. 按主题分批提交（`git add -- <明确路径>`）；发版时必须先提交并打 `vX.Y.Z` 标签，再构建和推送安装包。

## 工作树与线上基线

- **主开发工作树**：`D:\CodexWork\Daocut\.feat-0291`（分支 `feat/whole-live-pipeline-0.2.91`）。公司稳定通道已发布 `0.2.107`（标签 `v0.2.107`）。
- **禁止开发的目录**：外层 `D:\CodexWork\Daocut`（`codex/daocut-0-2-9`）与 `.p29`（`codex/combined-export-0.2.77`）保持原状。其他历史工作树见月度归档。

## 绝对红线（违反即停）

1. **禁碰生产数据**：严禁读写 `D:\Daocut\CompanyData\company.sqlite`、`D:\Daocut\App\resources\company-profile.json`、`D:\OpenFilm\`（含 `StudioData`、`Projects`、`Exports`）。
2. **强制环境隔离**：本机 `OPENFILM_*` 会指向生产目录；运行测试/服务/桌面端前必须按 [`CONTRIBUTING.md`](CONTRIBUTING.md) 清空 `OPENFILM_*`，将 `DAOCUT_*` 与 `TEMP`/`TMP` 指向工作树 `.tmp/<task>/`（公司服务测试设 `DAOCUT_COMPANY_TEST_ROOT`；启动独立公司服务另设 `DAOCUT_COMPANY_DATA`、`DAOCUT_COMPANY_UPDATES` 为 `.tmp/` 路径并设回环地址与空闲端口）。
3. **部署配置隔离**：公司服务部署目录 `D:\Daocut\CompanyService` 及其 `DAOCUT_COMPANY_URL`、TLS 证书与私钥须与测试环境隔离。
4. **先提交再发版**：已经发给同事的版本必须已提交并打 `vX.Y.Z` 标签；严禁提交密钥、账号、客户素材、生产配置与 `.tmp/` 产物；未经授权不 `git push`。
5. **工具链固定**：用 `npx pnpm@9.15.9`（先查 `--version`，勿用 `pnpm@11` 重写锁文件）；主包 Node `>=22.18`，公司服务 Node `>=24.15.0` 且用独立 `apps/company-service/package-lock.json`；跨机注意 `.npmrc` 的 D 盘缓存。
6. **防屎山尺寸约束**：新源码 `<=400` 行、新测试 `<=800` 行，现有巨石只减不涨，禁止新建版本号命名测试（如 `upgrade-02xx` / `rescue-02xx`）。

## 文档路由

| 需要什么信息 | 去读哪份文档 |
|---|---|
| 模块分层、主流程、`.film/` 产物、提示词契约、不变量、巨石清单 | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| 任务单模板、开发/发版/共享发布流程、Git 纪律、Codex 审查与接入 | [`docs/AI-WORKFLOW.md`](docs/AI-WORKFLOW.md) |
| 线上版本、Git 状态、阻塞/待拍板项与最近阶段实测 | [`docs/HANDOFF-CURRENT.md`](docs/HANDOFF-CURRENT.md) |
| 隔离环境变量清单与贡献步骤 | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| 历史流水与早期版本说明（按需检索，默认不读） | [`docs/archive/handoff/`](docs/archive/handoff/) |
