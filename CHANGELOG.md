# 变更历史

[English](CHANGELOG.en.md) | 简体中文

## v2.4.4（2026-12-30）
- **修复自动提取写入失败**：提取模型新建记忆时偶尔把文件路径填进 `topic`（如 `g7/foo.md`），此前整轮报 `apply-error`。现在会还原出主题目录，文件名仍由标题生成。

## v2.4.3（2026-12-28）
- **兼容 DSH 0.4**：`inject` 中的 `timer` 服务键改为 `std:timer`（`ctx.timeout()` helper 仍可用），`engines.dsh` 更新为 `^0.4.0-rc.1`，并移除已不存在的客户端依赖声明 `@deepseek-ai/dsh-client-runtime`。修复在 DSH 0.4 下插件无法激活、L0 目录注入与全部记忆工具消失的问题。
- **状态提示**：从未运行过的增量提取由「尚无运行」改为「等待提取」，英文界面显示 `ready to extract`，避免被误读为异常或没有运行。

## v2.4.2（2026-12-23）
- **文档**：重写中英文 README，更新全部界面截图，改正过时的默认值和 peer 说明；变更历史移到独立的 CHANGELOG 文件。功能没有变化。

## v2.4.1（2026-12-23）
- **整理记忆：一个提案一张确认卡**。每张单独选「写入」「跳过」或填写修改意见，意见会带着对应的项号返回给模型。
- **批次可分多次写入**：没写入的草稿继续保留，改好后在同一批里再提交；回滚会撤销该批的全部写入。兼容 2.4.0 写入的批次。

## v2.4.0（2026-12-23）
- **整理记忆**：新增 `organize_memory` 工具（`scan` / `propose` / `apply` / `rollback`）和记忆库页的「整理记忆」按钮。草稿与写入分离，写入和回滚都由插件弹确认卡；整批备份、版本校验、丢失信息比对、逐项回滚。
- **配置**：新增 `organize.verification`（默认 `local`）与 `organize.instructions`（默认空），设置页可改。
- **提取**：整理过的会话不再参与后台提取。
- **提示词与工具说明**：示例主题和路径换成中性示例，不再带特定用户的内容。
- **Store**：新增 `runExclusive`（在写队列内执行多文件操作）；同一毫秒删除两个同名文件时，`.trash/` 里不再互相覆盖。

## v2.3.0（2026-12-21）
- **设置页「记忆库」**：新增 `/api/memory-files/list|read|save` RPC 与设置页「设置 | 记忆库」双 Tab；单栏列表 → 详情，搜索/主题筛选、Markdown 安全预览（纯 React 元素渲染，无 `dangerouslySetInnerHTML`）与 `<pre>` 原文；手动编辑整篇 raw Markdown + 独立摘要框（`keep` / `set`，清 `⚠stale`）；`AGENTS.md` 可读可写、`_index.md` 只读；SHA-256 revision CAS，冲突可重新加载或 `force` 覆盖；保存前快照到 `.history/`；单文件 256 KiB 上限；**手动编辑端不受 `hidePrivate` / restricted 门控**（模型侧不变）。
- **Store**：新增 `listVaultFiles` / `readVaultFile` / `saveVaultFile`（全部在同一 `MutationQueue` 内，抽出无锁 `applySummaryVerdictNow` 防重入死锁）；`resolve()` 拒绝 `_index.md` 与无 topic 的顶层路径；结构告警不改写原文；`AGENTS.md` 也归档到 `.history/AGENTS.md/`。
- **P0 安全/兼容修复**：`matchPathPattern` 单次 token 替换修复中段 `/**/`、`**` 漏匹配；`privatePaths` 强制归私覆盖提取 merge/update；`applyExtraction` 不再因初始 `mode: off` 早退（热切 incremental 生效）；`extraction.includeDigest` 接线；中文 `extractKeywords` 改为 2-gram；`onChange` 捕获非法配置；`remember` 剥离 title 末尾 `.md`；设置页推理强度下拉改用 `selectedRoute`（修掉自定义 route 时选项丢失）。
- 测试 191 → 220（新增 host vault/RPC、回归与 client UI 测试）。
- 兼容性：在 DSH 0.3.0-rc.4（Desktop）实测。

## v2.2.0（2026-12-13）
- **完整兼容 dsh 0.3.0-rc.1（向后兼容 dsh ≥ 0.1.5）**：
  - **PTC 工具根与 `dsh-tool-exec-host` 兼容**：修复在 PTC 根（`run_code`）与执行宿主包装副本（`origin` 链）下 L0 目录与全局宪章被静默跳过的问题；原生根继续保留 `restrict` / 同名 shadow 过滤。
  - **执行宿主隔离与并发安全**：全部 5 个记忆工具显式声明 `host: 'independent'`，在任意远程/隔离执行宿主选择下均正常执行；只读工具 `read_memory` / `search_memory` 开启 `isConcurrencySafe`，写/删工具保持互斥。
  - **会话级 `modelSelection` 即时隐私门控**：`agent/pre-step` 优先读取当步 `modelSelection.provider`（及 `agent.model.current()`），工具执行同时校验当前请求与下一步选中 provider，模型切换当步即生效，不再滞后一拍；`applyCatalogDecision` 保留 `startsRequestSeries` 等决策字段。
  - **异步事件读取与客户端对齐**：优先使用异步 `session.readEvents()`（向后回退 `snapshotEvents()` / `events`），移除已删除的 `dsh-settings` 旧类型导入并放宽 `header.origin` 类型；浏览器端 `Tooltip` 优先加载 `@deepseek-ai/dsh-client-ui-primitives/client` 并保留旧路径回退。

## v2.1.0（2026-11-30）
- **默认全局宪章**：新库首次注入时，若 `<root>/AGENTS.md` 不存在，自动写入一份通用默认版（沟通与灵魂 + 先方案再动手/破坏性红线；模板见 [`docs/AGENTS.default.md`](docs/AGENTS.default.md)）。**绝不覆盖已有文件**；写入后留下 `.charter-seeded` 标记，之后你删除或清空 AGENTS.md 也不会被重新生成。写入失败不影响会话。
- **Windows 隐私路径匹配修复**：`restrictedPaths` / `privatePaths` 在 Windows 上改为大小写不敏感（盘符与目录名），`\` 与 `/` 等价；不带盘符的模式（如 `/work/acme/**`）匹配任意盘符。此前盘符/大小写与配置不一致会漏匹配，而漏匹配是**失败即放行**（会话被当作不受限）。macOS / Linux 行为不变（仍区分大小写）。`matchPathPattern` 新增可注入的 `platform` 参数。
- Windows 上写隐私路径建议用带盘符形式（`C:\Users\me\Documents\work\**`）或 `~/...`。

## v2.0.0（2026-11-24）
- **目录摘要防过时（硬约束）**：正文每变一次，目录摘要必有一次显式判定（`keep` 或新文本）；判定失败留下可见的 `⚠stale` 标记，绝不静默过时。
- **Breaking — 工具参数**：`remember` 与 `update_memory` 新增**必填**参数 `summary`（一句话目录摘要，或 `"keep"`）。缺失/为空会在写入前报错；`remember` 新建文件时不能传 `keep`。依赖旧参数集的调用方/提示词需要更新。输出新增 `summary: { before?, after, action: 'kept' | 'changed' }` 与 `Index summary:` 渲染行。
- **隐式提取**：`update` 决策与对账补丁必须带 `summary`（`keep` / 新文本），对账提示词新增「Current catalog summary」段；缺判定时新增一次「重摘要」LLM 调用（`resummarize`），再失败则打 `⚠stale`——缺 summary 永远不会拒绝或回退正文写入。追加路径（merge 无对账 / 对账退回 / create 撞已存在文件）一律重摘要。
- 新增指标 `summaryResummarized` / `summaryStaleMarked`（`extraction.log`）；重摘要失败记入 `failed-answers.log`（`stage: "summary"`）。
- 新增 `src/summary.ts`、`MemoryStore.readIndexEntry` / `applySummaryVerdict` / `markIndexStale`（均走串行队列）；`appendCurrent` 现返回「正文是否变化」。

## v1.0.0（2026-11-22）
- **架构跃迁 — 统一主题库（Unified Topic Vault）**：彻底废除按工作目录哈希切碎的 `peers/` 与 `sharing.mounts` 拼接，改为单一 `~/.agent-memory/memories/<topic>/` 人类可读主题树；跨目录同任务（如文档与代码分处不同目录）与跨主题关联（如保单 ↔ 体检）天然零配置互通。
- **自适应两档 L0 目录（护 KV Cache）**：可见记忆低于 `index.maxTokens`（默认 `3500`）时全展开零额外跳数；超出上限后自动切为「`preferences/` 必展 + 自动学习 `topic-affinity.json` 热主题展开 + 冷主题 1 行折叠地图」，并通过每会话锁定热主题顺序避免中途打爆 Prompt Cache。
- **硬信任边界门控（`privacy`）**：引入 `private/<subtopic>` 隐私命名空间，支持 `hidePrivate` 一键投屏屏蔽、`restrictedProviders`（模型通道出口门控）、`restrictedPaths`（公司目录门控）与可选 `privatePaths` 强制归私保险丝，在 L0 注入、全部 5 个工具及后台提取器（含提取模型本身）全链路硬拦截。
- **工具体验升级**：`read_memory("<topic>/")` 支持直接列出折叠主题清单；`search_memory(query, topic?)` 支持按主题过滤并同时检索文件名、索引摘要与正文；提取日志与书签统一收口到 `~/.agent-memory/sessions/`。

## v0.5.2（2026-11-21）
- **折叠叠层项目符号**：新写入的行若带叠层标记（`- - x`、`  - * x`、`1. - x`），只保留首个标记（→ `- x` / `  - x` / `1. x`）；`-1` 这类负数、`- 1. 步骤` 不受影响。作用于 merge / create / update 与对账补丁的 insert / append。
- **丢弃空条目**：只有标记的行（`-`、`- -`、`* `、`1.`）不再写入；此前单独的 `-` 会被补成 `- -`。`lineKey` 同步把这类行视为空。
- 已存在的嵌套行保持原样，不做自动改写。感谢 #1 的根因分析与 #2 的思路。

## v0.5.1（2026-11-15）
- **放宽提取输出上限并拦截截断**：`EXTRACTION_MAX_TOKENS` 由 `4096` 提高到 `32768`，避免思考模型与 `reconcile` 阶段在长窗口下耗尽输出配额；同时在 `collectStream` 中将 `finish.kind === 'max-tokens'` 显式按 `llm-error` 抛出，杜绝截断后的半截 JSON 流入容错解析或修复流程。

## v0.5.0（2026-11-13）
- **不再嵌套项目符号**：已带 `-` / `1.` / `#` / 表格 / 缩进的行保持原样，只给普通行补 `- `；去重改为忽略列表标记后比较。
- **History 有上限**：只留最新 `history.maxEntries` 行、每行截断；完整旧文件存进 `peers/{peer}/.history/`（不检索、不注入），按 `history.archiveKeep` 保留。
- **目录摘要稳定**：`create` 要求提取模型给一句话 `summary`；`merge` / `remember` 追加不再覆盖已有摘要；`update` 可选带新摘要。
- **对账（reconcile）**：merge / update / create 落到已有文件前，多一次 LLM 调用，模型对照该文件的编号行输出行级补丁或 noop；补丁校验失败或调用失败退回追加（update 在对账开启时不再盲目整体替换）。可用 `extraction.reconcile: false` 关闭。
- 审计与 `extraction.log` 新增结果类型 `patch` / `noop`，对账退回时带 `reconcileFallback` 字段。

## v0.4.1
- **DSH 0.2.1-rc.2 规范与 engines 对齐**：在 `package.json` 中声明 `"engines": { "dsh": ">=0.1.2-rc.1" }`，契合官方优先识别 `engines.dsh` 的最新兼容性机制。
- **修复 Volatile 配置二次校验缺陷**：修复了在注入底层 `installSettingsCompat` 时未解包 Volatile Ref 导致的 `ValidationError`。
- **L0 目录分类优先级固化与防截断**：`renderIndex` 强制按 `preferences -> entities -> experiences -> events` 优先级输出，并将默认 `index.maxTokens` 扩容至 2000，杜绝核心行为准则和资产信息被挤出上下文。
- **后台提取三重硬门禁（Triple Gate）**：重构 `extractionSystem`，设立排他性负面清单（否决单次排错与临时工具抄录）、30天耐久度法则与激进 Merge 约束，彻底根除过度提取与记忆粉尘化。
