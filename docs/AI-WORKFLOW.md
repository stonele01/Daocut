# Daocut AI 协同开发与审查规范

本文件配合根目录 [`AGENTS.md`](../AGENTS.md) 使用，规定日常开发、防屎山纪律与 Codex 独立审查流程。

---

## 1. 任务单 4 要素模板（先规格，再写代码）

派发新任务或开新对话前，先明确 4 件事，不靠「一句话许愿」：

```markdown
- 目标：只解决哪一个具体问题 / 交付哪一个垂直切片
- 上下文：涉及的文件路径、相关模块、复现样例或报错
- 硬约束：不破坏哪些契约/缓存键、不新增版本特判、不改无关文件、新源码 <=400 行
- 验收命令：具体运行哪几条测试/类型检查/构建命令及预期结果
```

---

## 2. 防屎山 4 条日常纪律

1. **单会话单任务**：一个对话只做一件事；超过约 15 轮或切换大阶段时，执行 `/compact` 或重开新对话，避免上下文膨胀导致遗漏。
2. **重构与功能分开提交**：先做纯结构抽取（行为零变化、测试全绿、独立提交），再在新结构上加功能，便于精准回滚。
3. **测试按领域命名**：严禁再新建 `rescue-02xx.test.mjs`、`upgrade-02xx.test.mjs`、`milestone*.test.mjs` 这类按版本号/里程碑命名的测试；统一归入对应领域测试（如 `spoken-price.test.mjs`、`structure-plans.test.mjs`）。
4. **交接单一入口**：进度只写入 [`docs/HANDOFF-CURRENT.md`](../docs/HANDOFF-CURRENT.md)，严禁新建 `docs/STATE.md` 等平行看板。

---

## 3. 标准开发、发版与共享发布流程

### 日常开发 7 步
1. **读地图**：先读 [`docs/HANDOFF-CURRENT.md`](../docs/HANDOFF-CURRENT.md)「当前状态」，再读 [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) 相关章节。
2. **写任务单**：按第 1 节 4 要素写清目标、文件范围、硬约束和验收命令，再开写。
3. **隔离实现**：在工作树 `.tmp/` 隔离环境（清空 `OPENFILM_*`、设置 `DAOCUT_*`）改代码并本地自测。
4. **验证门禁**：运行定向测试 + `npx pnpm@9.15.9 typecheck`（涉及界面/打包加 `build`）+ `npx pnpm@9.15.9 check:arch`（即 `--strict`，若缩小了巨石文件或减少了硬编码生产路径，先跑 `node scripts/check-arch.mjs --update-baseline` 收紧基线）。
5. **独立审查**：交只读 Codex 审查全部 diff，问题关闭并复核。
6. **更新交接**：整篇覆盖重写 `docs/HANDOFF-CURRENT.md` 顶部「当前状态」，追加本阶段实测记录（超 300 行则归档旧记录）。
7. **原子提交**：按主题分批提交（见第 4 节 Git 纪律）。

### 发版流程（先提交打标，再打包推送）
1. **改版本号与发行说明**：同步提升 [`packages/daocut/package.json`](../packages/daocut/package.json)、[`apps/desktop/package.json`](../apps/desktop/package.json)，并在 [`whats-new.ts`](../packages/daocut/studio/ui/src/lib/whats-new.ts) 补齐五语更新说明。
2. **全量验证**：运行受影响回归测试、`npx pnpm@9.15.9 typecheck`、`npx pnpm@9.15.9 build`、`npx pnpm@9.15.9 audit:public --no-secrets` 与 `npx pnpm@9.15.9 check:arch`。
3. **Codex 审查**：完整变动集过只读 Codex 审查并放行。
4. **先提交打标**：执行 `git commit` 并 `git tag -a vX.Y.Z`（严禁发未提交的代码给同事）。
5. **构建安装包**：依次运行 `node apps/desktop/scripts/prepare-daocut-runtime.mjs` 与 `node apps/desktop/scripts/build-daocut.mjs --nsis`。
6. **局域网发布与验签**：先备份旧 `latest.yml` 到 `.tmp/`，再用 [`publish-lan-update.mjs`](../apps/desktop/scripts/publish-lan-update.mjs) 发布，随后通过 HTTPS 核对 `latest.yml` / `.exe` / `.blockmap` 的 SHA-512。
7. **更新交接文档**：把输出目录、SHA-512 核验与测试结论写入 `docs/HANDOFF-CURRENT.md` 并单独或随收尾提交。

### NAS 整场共享缓存发布
- 在隔离客户端运行 [`scripts/publish-live-cache.mjs`](../scripts/publish-live-cache.mjs)：新场次用 `--all-products --publish`，修订用 `--revision --publish`。
- 发布后必须另起一个全新空白隔离客户端只读打开该场次，实测确认 `requestCount: 0` 且 `warnings: []`。

---

## 4. Git 纪律

- **一次提交只放一个主题**；一律 `git add -- <明确路径>`，严禁 `git add -A` 或 `git add .`。
- **先提交再发版**：任何发给同事使用的安装包，必须已有对应 `git commit` 和 `vX.Y.Z` 标签。
- **未获明确授权不 `git push`**；只在本地提交。
- **单工作树单写手**：同一时间只允许一个对话写入同一工作树；不得 `git stash` 或 `reset` 别人的未提交改动。

---

## 5. 双工具分工与阶段审查

1. **Antigravity 负责设计与实现**：先复用现有模块，在 `.tmp/` 隔离环境用最小样例验证；前端沿用白、黑、蓝色调、开源图标和连贯动效。
2. **每阶段必须过 Codex 只读审查**：每次完成阶段性代码修改后，必须调用只读 MCP 工具 `codex`（或交由 Codex 桌面版）独立审查。向审查方提供：当前工作树绝对路径、基线提交、修改目标、验收标准及测试入口；显式传 `cwd` 为当前工作树并选 `read-only`，先核对 `git rev-parse --show-toplevel` 和当前分支。
3. **完整审查范围**：用 `git status --short` 识别未跟踪新文件，用 `git diff HEAD` 和 `git diff <基线提交>...HEAD` 覆盖全部修改，重点查边缘用例、失败重试、旧工程兼容、数据隔离与潜在回归。
4. **Codex 审查额外必查 3 项防屎山指标**：
   - 是否出现「补丁叠补丁」（能否收进既有抽象，而非在最外层再套条件分支）
   - 是否存在复制粘贴胶水代码
   - 是否污染公共数据契约、缓存键或破坏向后兼容
5. **实测与收尾**：只读 MCP 跑适合只读环境的检查；需写盘/写库/调用媒体的测试由写权限方在隔离 `.tmp/` 运行并由审查方核对命令、退出码与覆盖范围。审查问题修完复核后，更新 `docs/HANDOFF-CURRENT.md`（区分本阶段实测、历史发布与未验证项）。

---

## 6. 本机 Codex 接入快照

- 本机安装版本说明：桌面客户端自带有较高版本 CLI（`%LOCALAPPDATA%\OpenAI\Codex\...` 已移除 `mcp-server`）；全局 MCP 条目 `codex` 使用单独安装的 npm 版 `0.144.4`：
  - `command`：`%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`
  - `args`：`["mcp-server", "-c", "sandbox_mode=\"read-only\""]`
  - `cwd`：默认指向 `.p29`，调用时**必须**显式覆盖为当前工作树路径。
- 通过 stdio 提供 `codex` 与 `codex-reply`。若 `%USERPROFILE%\.codex\config.toml` 配了不被当前账号支持的实验模型别名，调用时显式传受支持模型（如 `gpt-5.6-sol` / `gpt-5.6-terra`）。代理变量见环境配置；严禁在仓库或文档保存任何密钥或凭证值。
