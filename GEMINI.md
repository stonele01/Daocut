# Daocut 双工具协作与交接

本文件供 Codex 和 Google Antigravity 使用。根目录 `AGENTS.md` 与 `GEMINI.md` 的内容须逐字一致，修改时同步更新。后续开发与验证进度记入 `docs/HANDOFF-CURRENT.md`。

## 工作树、分支与发布基线

- 外层 `D:\CodexWork\Daocut` 位于 `codex/daocut-0-2-9`，提交 `fa6b2ab`。保持原状，禁止在这里清理、重置、覆盖或批量暂存。
- 历史发布工作树 `D:\CodexWork\Daocut\.p29` 位于 `codex/combined-export-0.2.77`（`242032a`），对应 `origin/main` 的 `4d4f9fd`；禁止在 `.p29` 上直接开发。
- 并行工作树：`D:\CodexWork\Daocut\.fix-asr`（`fix/transcription-read-status`，`ac64798`）；`D:\CodexWork\Daocut\.feat-packaging`（模块 1A 包装开发线，基于 `2bc48f6`）；`D:\CodexWork\Daocut\.fix278`（`release/structure-input-0.2.79`，`30864d6` 本地未提交线上应急发布工作树，含 `0.2.82–0.2.88` 发布补丁与 `0.2.83` 开发草稿）。
- **当前稳定性修复工作树**：`D:\CodexWork\Daocut\.fix286`，分支 `fix/production-0.2.86`，基于 `30864d6` -> `54dc2c3` -> `f00870d`（打包代码基线 `0.2.89`，含 `0.2.82 / 0.2.84 / 0.2.85 / 0.2.86 / 0.2.87 / 0.2.88` 增量修复与 `54dc2c3` 稳定性/导出补丁，彻底剥离 `0.2.83` 付费重试草稿与模块 1A 包装/封面改动）。`0.2.89` 安装包已于 2026-11-24 发布至公司 Windows 稳定更新通道（`https://192.168.10.32:4715/updates/win/x64`），完成 HTTPS 校验、隔离 `0.2.88 -> 0.2.89` 更新器下载核验并留存 `.release/checkpoints/0.2.89.zip`（详见 `docs/HANDOFF-CURRENT.md`）。
- 启用独立功能或发布工作树时，需同步确认根目录规则文件与 `docs/HANDOFF-CURRENT.md` 已随分支或提交带入；仅在本地 `.tmp/` 创建的隔离测试产物不纳入提交。

## 架构与开发入口

| 路径 | 职责 |
|---|---|
| `packages/daocut/` | Node.js ES Modules 主包和 CLI。`studio/ui/` 使用 React 19、TypeScript、Vite 7、Tailwind CSS 4；`studio/server/` 负责本地工程、分析、拼结构和导出。 |
| `apps/desktop/` | Electron 桌面应用、系统文件访问、公司连接、更新机制和 Windows 安装包。音视频切片依赖 FFmpeg 和 ffprobe。 |
| `apps/company-service/` | 独立 npm 包。Better Auth、SQLite 和 better-sqlite3 支撑员工账号、共享任务、反馈与公司更新分发。 |
| `packages/shared/src/` | 共用数据契约、消息和视频类型。 |
| `docs/`、`.github/workflows/` | 产品交接、发布记录、CI 和打包流程。 |

## 工具链与生产数据隔离

主项目固定使用 `pnpm@9.15.9`，本机默认 `pnpm` 曾实测为 `11.25.0`。使用 Corepack 调用仓库声明的版本，或在命令中显式使用 `npx pnpm@9.15.9`。先核对 `--version`，避免重写锁文件。主包要求 Node `>=22.18`，公司服务要求 Node `>=24.15.0`，本机核查版本为 `24.16.0`。公司服务使用自己的 `package-lock.json`。

开发、审查和测试期间，严禁读取或写入以下生产位置，包括读取数据库做样例、导入客户端配置以及扫描真实媒体：

- `D:\Daocut\CompanyData\company.sqlite`
- `D:\Daocut\App\resources\company-profile.json`
- `D:\OpenFilm\` 整个目录，包括 `StudioData`、`Projects`、`Exports`。

在当前功能工作树的数据盘 `.tmp/` 下按任务建立独立测试目录。启动 Studio、桌面端或公司服务前按 `CONTRIBUTING.md` 设置 `DAOCUT_HOME`、`DAOCUT_STUDIO_HOME`、`DAOCUT_SHARED_HOME`、`DAOCUT_LIBRARY`、`DAOCUT_EXPORTS`、`DAOCUT_TRASH_DIR`、`TEMP`、`TMP` 及测试端口。桌面端尤其需要 `DAOCUT_HOME`。公司服务测试需显式设置 `DAOCUT_COMPANY_TEST_ROOT` 指向工作树 `.tmp/` 并保持回环地址与空闲端口；启动独立公司服务另设 `DAOCUT_COMPANY_DATA`、`DAOCUT_COMPANY_UPDATES` 为测试路径。使用合成素材、隔离草稿库和模拟模型响应。

本机继承的 `OPENFILM_HOME`、`OPENFILM_LIBRARY`、`OPENFILM_EXPORTS` 会指向生产目录，应用优先读取对应的 `DAOCUT_*` 变量。公司服务部署目录为 `D:\Daocut\CompanyService`；部署使用的 `DAOCUT_COMPANY_URL`、TLS 证书和私钥配置应与测试环境隔离。模型密钥、账号、客户素材、生产配置和本地记录不得写入提交。跨机器安装时还应核对根 `.npmrc` 的 D 盘缓存路径。

| 操作 | 从已隔离的功能工作树运行 |
|---|---|
| 安装依赖 | `npx pnpm@9.15.9 install --frozen-lockfile` |
| Studio / 桌面开发 | `npx pnpm@9.15.9 dev` / `npx pnpm@9.15.9 dev:desktop` |
| 构建 / 类型检查 / 工作区测试 | `npx pnpm@9.15.9 build` / `npx pnpm@9.15.9 typecheck` / `npx pnpm@9.15.9 test` |
| 公司服务安装 / 测试 / 启动 | `npm --prefix apps/company-service ci` / `npm --prefix apps/company-service test` / `npm --prefix apps/company-service start` |
| Windows 安装包 | 先构建，再执行 `node apps/desktop/scripts/prepare-daocut-runtime.mjs` 和 `node apps/desktop/scripts/build-daocut.mjs --nsis`。打包、发布和安装是独立操作。 |

## 双工具分工与阶段审查

1. Antigravity 负责架构设计、新功能开发与优化重构，主力使用 `Orchestrator (Neon)` 或 `Claude Opus 5.5`。先复用项目或合适的现有实现，在隔离环境用最小样例验证。前端沿用白、黑、蓝色调、开源图标和连贯的动效。
2. 每次完成阶段性代码修改后，必须调用只读 MCP 工具 `codex`，或交由 Codex 桌面版独立审查。交给审查方实际功能工作树的绝对路径、基线提交、修改目标、验收标准及测试入口。全局 MCP 的启动目录固定在 `.p29`，在工具调用中显式指定本次功能工作树为 `cwd`，并选择 `read-only`。核对 `git rev-parse --show-toplevel` 和当前分支后再审查。
3. 审查覆盖完整修改集。用 `git status --short` 识别未跟踪的新文件，只阅读本任务新增文件；用 `git diff HEAD` 检查暂存和未暂存的修改，有功能提交时另查 `git diff <基线提交>...HEAD`。独立检查边缘用例、失败及重试、旧工程兼容、数据隔离和可能的回归。
4. Codex 核验针对本次风险的回归测试及结果。只读 MCP 可以执行适合只读环境的检查；需要写缓存、临时媒体或数据库的测试，由 Antigravity 或 Codex 桌面版在独立测试目录运行，再由审查方核对命令、退出状态和覆盖范围。审查发现须修复后复核，注明仍待确认的事项。
5. 每阶段由有写权限的一方更新 `docs/HANDOFF-CURRENT.md`，记录分支、基线、修改清单、审查发现及处理结果、实测命令和结果、遗留边界。区分本阶段实测、历史发布记录和未验证项。

## 0.2.89 稳定性与 v10 合并修复线边界

- `fix/production-0.2.86`（`D:\CodexWork\Daocut\.fix286`，包版本 `0.2.89`，已发布代码提交 `f00870d`）已合入 `0.2.82 / 0.2.84 / 0.2.85 / 0.2.86 / 0.2.87 / 0.2.88` 线上修复以及 `54dc2c3` 稳定性与导出补丁（合并导出非整数帧率漂移、剪映缓存与并发去重、`A → B → A` 与范围恢复、并发 `409` 刷新、大工程性能/坏文件隔离、只读恢复提示）；继续保持 `0.2.85` 剪映草稿输出结构，不包含模块 1A（封面模板 / 字体花字 / 5 轨扩展）与未发布的 `0.2.83` 跨机付费重试草稿，且已发布到公司 Windows 更新通道 `https://192.168.10.32:4715/updates/win/x64` 并通过隔离 `0.2.88 -> 0.2.89` 下载与 SHA-512 校验（快照 `.release/checkpoints/0.2.89.zip`）。
- 已修复合入期审查出的 4 类代码隐患：`ai-structure-plans.mjs` `withReviewed` 改用 `isFlexibleVersion(m.version)` 并覆盖 `status/reuse/recover` 入口、`retryOne` 互斥替换 `AI_PRICE_AUDIT_INCOMPLETE` / `AI_PRICE_REPLACEMENT_EVIDENCE` 避免旧反馈残留、`checkedPrices` 对 `evidence` / `replacedBy` 去重及 `Set`/`Map` O(1) 查找、`reviewed-structure-plans.mjs` 对 `null`/数组 JSON 与空 `perOpening` 防护。

## 0.2.77 历史发布记录与当时边界

- 主流程包括直播转写、拆品、校正商品讲解范围、按已保存的完整范围分析、拼结构、预览、个人草稿，以及分别或合并导出剪映工程。合并遵循方案显示顺序，个人草稿优先。
- **重新分析与多人读取。** 重分析成功并完成共享发布后，新结果成为默认，旧分析和旧结构留在历史中。失败或发布中断时沿用原先有效结果。产品卡使用已保存的完整商品范围，可直接分析。新结构仍需执行“拼结构”。已打开旧工程的同事可刷新共享分析读取新版，空闲客户端没有后台推送。
- **合并导出。** 对实际封装为 TS 的素材，即使扩展名为 `.mp4`，0.2.77 也会从选段起点之前开始解码，分别校验音轨和画面是否覆盖选段。恢复导出时会修复已有的起画过晚片段。相邻方案之间留 1 秒。PR #12 记录了 56 项导出回归通过；真实录播的 12 条方案合为 1 个剪映草稿，共 87 个片段、386 条字幕、11 个一秒间隔。另一台员工电脑上的实际播放验收仍需单列。
- **共享拆品恢复。** 等待中的客户端可以刷新共享状态；符合条件时，原账号可在原工程核查任务后恢复。输入或设置与原共享任务不同，须回原工程确认。长时间等待本身不足以判定失败，也不足以授权重新发送可能计费的请求。
- **明确暂缓三项。** 成功分析后彻底禁止再次请求；只补未分析区间并跳过已分析区间；自动补齐历史上只分析了一半的商品。三项均未实现。
- **历史文档。** `docs/DEVELOPMENT.md` 的版本说明停在 0.2.70；0.2.77 发布记录可与 `README.md`、`docs/HANDOFF-0.2.75.md` 和 [0.2.77 发布 PR](https://github.com/stonele01/Daocut/pull/12) 交叉核对。

## 本机 Codex 接入快照

桌面客户端版本为 `26.1111.2228.0`。终端默认命中的 `C:\Users\A\AppData\Local\OpenAI\Codex\bin\c38161ad8494f88c\codex.exe` 版本为 `0.169.0-alpha.11.1`，已移除 `mcp-server` 子命令。全局 MCP 条目 `codex` 使用单独安装的 npm 版 `0.144.4`：

```text
command  C:\Users\A\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe
args     ["mcp-server", "-c", "sandbox_mode=\"read-only\""]
cwd      D:\CodexWork\Daocut\.p29
```

该版本通过 stdio 提供 `codex` 和 `codex-reply`。注意本机 ChatGPT OAuth 账号下，若全局 `C:\Users\A\.codex\config.toml` 配置了不被 ChatGPT 账号支持的实验模型别名（如 `gpt-6.2-astra`），通过 MCP 调用时需显式传入受支持模型（本次实测可用 `gpt-5.6-sol` / `gpt-5.6-terra`，来自 `C:\Users\A\.codex\models_cache.json`）并传入当前工作树 `cwd`。环境设置了 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`；`CODEX_HOME`、`OPENAI_BASE_URL`、`OPENAI_API_KEY` 未设置。不在交接文档保存任何凭证值。
