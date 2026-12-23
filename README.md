# dsh-memory-lite

[English](README.en.md) | 简体中文

**给你的 dsh agent 一份跨会话的长期记忆。** 纯 Markdown 文件、零依赖：会话里的偏好、决策、约束会被记下来，重启、升级、换 profile 之后依然在。

> dsh 的每个会话都是白纸开局 —— 转录落盘是为了审计，模型再也看不到它。这个插件补上那一层：一条常驻的记忆目录 + 5 个记忆工具 + 后台自动提取。

<p align="center">
  <img src="docs/preview/header-indicator.png" alt="会话标题栏里的 memory-lite 指示器" height="44">
</p>

## 快速开始（3 步）

```sh
# 1. 安装（= 在 profile 里 pnpm add，并自动把包加进 dsh.profile.bundles）
dsh plugin --profile web add @alanzhao/dsh-memory-lite

# 2. 重启 dsh（宿主插件与浏览器半边都在启动时加载）

# 3. 验证：见下面三条
```

装好后你应该看到：

- 会话标题栏出现 `memory-lite` 胶囊：**绿点** = 最近一次提取正常，灰 = 提取关闭，红 = 最近一次提取失败
- **设置 → memory-lite** 出现完整配置页（下图）
- 对模型说「记住：我用 pnpm 作为包管理器」，它会调用 `remember`，文件落到 `~/.agent-memory/memories/preferences/`（首次使用会自动建目录）

兼容性：**dsh ≥ 0.1.5**（已在 **dsh 0.3.0-rc.4** 上实测；完整兼容 0.3.0-rc.1：PTC 工具根、`dsh-tool-exec-host` 执行宿主隔离、会话级 `modelSelection` 即时隐私门控、异步 `readEvents()`、`read_memory`/`search_memory` 并发安全；双轨适配 0.1.7+ SettingsForms/configForms，向后兼容 0.1.5），Node ≥ 22。

<p align="center">
  <img src="docs/preview/settings-extraction.png" alt="设置 → memory-lite：提取模式与触发方式" width="560">
</p>

## 功能

| 能力 | 说明 |
|---|---|
| 显式记忆（5 个工具） | `read_memory` / `search_memory` / `remember` / `update_memory` / `forget_memory`；`update` 把旧内容归档进 `## History`，`forget` 是软删除（进 `.trash/`）；`remember` / `update_memory` 新增**必填**参数 `summary`（一句话目录摘要，或 `"keep"`），见下文「目录摘要一致性」 |
| L0 目录注入 | 每个会话注入一条常驻的记忆目录消息（`_index.md` 渲染）；目录变化、或压缩把它挤出可见面时自动重发 |
| 隐式提取 | 后台把新增对话窗口喂给模型，产出 create / merge / update / skip 决策，带去重检索与解析失败重试；落到已有文件前会再让模型对照该文件的编号行做一次「对账」（replace / delete / insert / noop），而不是盲目追加 |
| 设置页「记忆库」（v2.3.0+） | 设置 → memory-lite →「记忆库」：浏览 / 搜索 / 按主题筛选记忆文件，Markdown 预览 + 原文，手动编辑已有记忆（整篇 raw Markdown + 独立摘要框）；`AGENTS.md` 可读可写，`_index.md` 只读；保存带 SHA-256 冲突检测与 `.history/` 归档 |
| 整理记忆（v2.4.0+） | 点「记忆库 → 整理记忆」或直接对模型说「整理记忆」：精简、合并、解决冲突和过时内容；先出草稿，**你在确认卡上同意后才写入**，写入前整批备份，可回滚。见下文「整理记忆」 |
| 头部指示器 | 标题栏胶囊 + 三色点，每 10 秒轮询一次运行状态 |
| 统一主题库 | 所有会话共用一份 `~/.agent-memory/memories/<topic>/`；跨目录同任务天然互通，不再有 peer 隔离 |

<p align="center">
  <img src="docs/preview/settings-model.png" alt="设置 → memory-lite：计入窗口的消息类型、提取模型、推理强度" width="560">
</p>

## 它会花多少钱

| 时机 | 成本 |
|---|---|
| 每一步 | 工具 schema 注入：5 个记忆工具约 300–800 tokens，`organize_memory` 约 500 tokens |
| 每个会话 | L0 目录一条常驻消息，默认上限 3500 tokens；命中 KV cache 后增量接近 0 |
| 每次显式 remember | 一次工具调用；索引重建不花 LLM |
| 每次整理 | 一次普通会话的用量：读候选文件、核实、写草稿；用你为该会话选的模型 |
| 每次隐式提取 | **1 次 LLM 调用**（解析失败重试时 2 次）；若模型没给出摘要判定且正文确实变了，**再加 1 次轻量「重摘要」调用**；用你的默认模型或指定模型 |

默认触发条件：新增 50 条会话消息（`windowTurns`）或空闲 30 分钟（`idleTimeoutMin`）；回合边界与落盘触发在 schema 里默认开启（`minTurnExtract: 5`、`turnDebounceMs: 30000`，成本更高，可在设置里关闭）。

> **建议**：提取是结构化 JSON 任务，不需要推理。把「推理强度」设为 **off** —— 否则模型可能把输出预算全花在思考上（表现为每次跑两次、耗时 20–80 秒）。

## 配置

全部在 **设置 → memory-lite** 里改（持久化到当前 profile 的 Cordis 配置中 `memory-lite` 行的 config）。除 `root` 需要重启外，其余字段保存后即时生效（`history.*`、`tools.*` 只通过 `cordis.patch.yml` 配置，设置页未暴露）。

| 分组 | 字段 | 说明 |
|---|---|---|
| 提取 | 提取模式 | `incremental`（默认，隐式提取开）/ `explicit_only` / `off` |
| 触发方式 | 窗口触发（消息数） | 新增消息数 ≥ 此值触发一次；默认 50；0 = 每条消息触发（不是禁用） |
| | 空闲兜底（分钟） | 空闲 N 分钟后提取剩余窗口；默认 30 |
| | 回合边界触发 / 会话落盘触发 | 默认关闭（成本更高） |
| | 回合边界最小消息数 / 回合防抖（毫秒） | 上面两个触发器的门槛 |
| 提取内容 | 单次消息上限 | 一次喂给模型的最大消息数；默认 20 |
| | 计入窗口的消息类型 | 默认 用户 + 助手；工具结果原文默认排除（只增成本与噪声）；三项全不勾 = 用默认 |
| | 工具结果截断（字节） | 仅勾选「工具结果原文」时生效 |
| | 携带会话摘要 / 去重检索 | 默认都开 |
| 提取模型 | 提取模型 | 默认跟随全局默认模型（活值）；也可固定到某个 provider/model |
| | 推理强度 | 按所选模型声明的强度读取；**建议 off** |
| 可靠性 | 解析失败重试 | JSON 解析失败时一次廉价 repair 调用（默认开） |
| 对账 | `extraction.reconcile` | merge / update 落到已有文件前，把该文件 Current 的编号行给模型，让它输出行级编辑或 noop；失败自动退回追加。默认开，每次 merge / update 多一次调用 |
| | `extraction.reconcileMaxBytes` | 展示给对账调用的 Current 字节上限，默认 24576；更大的文件跳过对账、直接追加 |
| History | `history.maxEntries` / `entryMaxChars` | 每个文件 History 只留最新 N 行（默认 5），每行最多 M 字符（默认 240）。仅在 `cordis.patch.yml` 里配置，**重启生效** |
| | `history.archiveKeep` | 每次 update / patch 前把整个旧文件存成快照（默认保留最近 5 份，0 = 不存）。**重启生效** |
| | 审计日志 | 写 `~/.agent-memory/sessions/{session-id}.json` 与 `extraction.log` |
| 整理记忆 | 核实范围 (`organize.verification`) | `off` 只看记忆文本 / `local`（默认）只读检查本机 / `remote` 还可只读查看远程系统。这是给模型的指令，不是权限隔离 |
| | 补充说明 (`organize.instructions`) | 原样交给整理会话的自定义规则，如可访问的主机、禁止的操作。默认空；不要写密码或密钥 |
| 目录注入 | 目录 token 上限 | L0 目录近似 token 上限（默认 3500）：低于上限全展开，超出自动切为「preferences + 热主题 + 折叠地图」 |
| | `index.hotBudgetRatio` | 自适应地图模式下热主题展开的预算比例（默认 `0.7`） |
| 界面 | 指示器位置 | 预留字段，当前未接线（指示器固定 `order: -20`） |
| 存储与隐私 | 记忆根目录 | 默认 `~/.agent-memory`，**重启生效** |
| | 一键隐藏隐私 (`privacy.hidePrivate`) | 投屏/演示模式：模型侧（L0 注入、5 个工具、后台提取）硬屏蔽 `private/`，保存即生效。**设置页「记忆库」手动编辑端不隐藏** `private/*`（不可查看时也可在此读取/编辑——手动编辑方对记忆内容有最高权限） |
| | 隐私命名空间 (`privacy.namespace`) | 敏感记忆顶层目录名（默认 `private`），保存即生效 |
| | 受限模型/目录 (`privacy.restrictedProviders` / `restrictedPaths`) | 命中公司模型或公司目录时自动硬屏蔽 `private/`（L0 注入、5 个工具、后台提取全链路生效） |
| | 强制私密目录 (`privacy.privatePaths`) | 可选保险丝：命中目录下写入/提取的记忆自动归入对应 `private/<subtopic>` |

完整 schema 与默认值见 [`src/config.ts`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/src/config.ts)。

## 记忆长什么样

```
~/.agent-memory/
├── AGENTS.md                       # 全局行动宪章（首次使用自动写入默认版，可随意改；所有会话置顶注入）
├── .charter-seeded                 # 标记：默认宪章已处理过，删掉 AGENTS.md 也不会被重新生成
├── memories/
│   ├── _index.md                   # 统一 L0 主题索引（生成；可人工编辑）
│   ├── preferences/                # 永远展开的跨主题硬偏好
│   ├── infra/  dev/  work/         # 按主题组织的公开记忆（1 级目录）
│   └── private/                    # 隐私边界：受限环境物理隐身，个人环境完全互通
│       ├── health/  insurance/     # 按敏感子主题组织（2 级目录）
│       └── family/  finance/
├── .history/{topic}/{slug}.md/     # update / patch 前的完整旧文件快照
├── .organize/{batch}/              # 整理批次：草稿、写入前备份、manifest（保留最近 10 批）
├── sessions/                       # 统一提取书签 + 审计 + extraction.log
├── topic-affinity.json             # 自动学习的 cwd ↔ topic 亲和度（用于大库热展开）
└── .trash/                         # forget 的软删除（按日期分目录）
```

每个记忆文件用 `## Current` / `## History` / `## Related` 三段。更新前会把完整旧文件存进 `.history/` 快照，`## History` 本身只留最新几行一句话记录，不再整段堆旧内容。目录里的摘要描述整个文件，正文每变一次都会有一次显式判定（见下节）。主题目录是给模型的检索路径：`preferences/` 总是展开，其余按主题组织（如 `infra/`、`dev/`、`work/`），敏感内容放 `private/<subtopic>/`。

### 在设置页手动浏览/编辑（v2.3.0+）

**设置 → memory-lite →「记忆库」**：

- 列表按主题分组，支持按路径/摘要搜索与主题筛选；顶部固定 `AGENTS.md`（全局宪章，可读可写）与 `_index.md`（记忆目录，只读）。
- 点开可看 Markdown 预览或原文；可编辑整篇 raw Markdown（不重排、不自动 bullet 化），并为记忆文件填写独立「目录摘要」（不改=keep；改动=set，更新 `_index.md` 并清 `⚠stale`）。
- 保存用 `revision = sha256:<hex>` 做 CAS：期间被模型/后台提取改过会提示冲突，可选择「重新加载最新」或「强制覆盖」（旧版本仍会归档到 `.history/`）。
- 单文件上限 256 KiB（超限只读）；`_index.md` 不可保存；一期**不支持新建、删除、重命名**。
- 手动编辑端不受 `hidePrivate` / `restrictedProviders` / `restrictedPaths` 约束（这些只约束模型侧）；后台提取与 5 个工具仍受原门控保护。

### 整理记忆（v2.4.0+）

记忆会越积越多，也会过时。整理由你触发，流程如下：

1. **设置 → memory-lite → 记忆库 → 整理记忆**，会打开一个预填好指令的新会话，选好模型后发送；也可以在任意会话里直接说「整理记忆」。
2. 模型调用 `organize_memory`：`scan` 找出过大、有重复行、带「待确认 / TODO」等字样或索引异常的文件（默认最多 10 个；也可指定全部、某个主题或某个文件），然后阅读、核实，用 `propose` 逐项存草稿。此时记忆文件不变。
3. 你在会话里挑选要采用的项，插件再逐项弹确认卡，**一个提案一张**，列出改动、依据和**不再保留的关键信息**（网址、路径、版本号、日期等，由代码比对得出），并给出写入后全文的草稿路径。每张可选「写入」「跳过」，或直接填写修改意见；答完全部卡片后，只写入你同意的项，有意见的由模型改好再提交。
4. 不满意就说「回滚上次整理」。

保证与限制：

- 说某条记忆「冲突 / 过时 / 与实际不符」必须附依据，否则工具拒收；依据是否成立仍取决于模型，请在确认卡上核对。
- 写入前把涉及的文件备份到 `.organize/<批次>/`；提案后又被改过的文件会跳过，整理后又有新改动的文件在回滚时不会被覆盖。
- `AGENTS.md` 只报告冲突，不修改。受限会话看不到也改不了 `private/`；`private/` 的内容不能合并到公开文件。
- 整理过的会话不再参与后台提取，避免删掉的旧内容又被记回来（显式「记住」不受影响），建议用单独的会话整理。
- 需要宿主提供 `userQuestions` 服务（已在 DSH 0.3.0-rc.4 核对接口）；没有时不注册该工具，其余功能照常。

配置示例（只写在你自己的 profile 里）：

```yaml
organize:
  verification: remote
  instructions: |
    - 可用 ssh app.example.com '<cmd>' 只读查看服务状态。
    - 不修改文件、不重启服务。
```

### 目录摘要一致性

`_index.md` 里每个文件的一行摘要不会再在正文变化后悄悄过时：**每次正文变化，摘要必有一次显式判定**——要么 `keep`（现有摘要仍完全准确），要么给出新文本。分三层保证：

1. **显式工具（`remember` / `update_memory`）**：`summary` 是必填参数——一句话新摘要，或 `"keep"`。缺失/为空会在**任何写入之前**报错（`remember` 新建文件时 `keep` 也会报错：新文件没有旧摘要可留）。工具返回里多一行 `Index summary: kept «…»` 或 `Index summary: «旧» → «新»`，可当场复核。
2. **隐式提取**：`update` 决策与对账补丁（patch）都要带 `summary`（`keep` 或新文本）；对账提示词里会显示该文件当前的目录摘要。`create` 仍必填摘要。
3. **兜底（重摘要）**：提取模型漏给判定时，**绝不拒绝或回退正文写入**；正文照常写入后，多一次小调用单独判定摘要。这次调用也失败时，摘要末尾会被标上 ` ⚠stale`，表示「正文已变、摘要未经确认」。

`⚠stale` 是可见标记，不会静默过时：下一次提取触及该文件时，对账/重摘要提示词会看到它，判定为 `keep` 或重写后标记即被清除；你也可以直接编辑 `_index.md`。本机制保证「每次变化都有一次判定」，不保证判定本身一定正确（模型可能错选 `keep`），所以输出做了可见化。提取日志（`extraction.log`）新增 `summaryResummarized`（重摘要调用次数）与 `summaryStaleMarked`（打标次数），重摘要失败会在 `failed-answers.log` 记 `stage: "summary"`。

## 工作原理（简版）

- **目录注入**：在 `agent/pre-step` 瀑布里把 `_index.md` 渲染成一条带官方 `plugin` + `catalog` 形式的 `user/message`；子代理会话不注入。
- **提取**：按 `windowTurns` 或空闲触发 → 取窗口内消息 → grep 已有记忆去重 → 一次 LLM 决策 → （落到已有文件时）第二次 LLM「对账」：看着该文件的编号行输出 replace / delete / insert / append 或 noop，行号越界、整行被大幅缩写、一次删太多都会被拒绝并退回追加 → 写文件 → 摘要判定（必要时再来一次重摘要调用）→ 推进每会话书签。**失败不推进书签**；但当前实现会清零 pending 计数，需要新的消息再次达到触发阈值才会重试（见「已知限制」）。
- **安全**：所有文件访问过包含边界（只允许相对路径；`..`、绝对路径、symlink 逃逸在执行层拒绝）。
- **并发**：所有写入走串行队列 + 原子替换（tmp + rename）。

细节（设计取舍、事故记录、实现偏差）在 [`IMPLEMENTATION.md`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/IMPLEMENTATION.md)。

## 故障排查

| 现象 | 处理 |
|---|---|
| 装完没反应、模型看不到记忆工具 | 必须**重启 dsh**；确认 `dsh plugin --profile web ls` 里有这个包，且 `dsh.profile.bundles` 里也有它 |
| 标题栏没有 memory-lite 胶囊 | 刷新页面；槽位在标题栏 utilities 区（位置可在设置里调） |
| 胶囊红点 | 最近一次提取失败：看 `~/.agent-memory/sessions/extraction.log` 最后一行的 `note` |
| 提取从不触发 | 依次检查：提取模式、窗口触发消息数、计入窗口的消息类型、单次消息上限（0 = 不提取） |
| 日志出现 `no configured model`，或设置页显示「已失效」 | 提取模型指向了已改名/删除的模型，重新选一个 |
| 提取很慢 / 总是 `parse-error-recovered` | 推理强度太高吃光输出预算：把「推理强度」设为 off |
| 记忆写到了别的 peer | peer 由会话 cwd 推导；无 cwd 的会话用 `defaultPeer`（设置里可改） |

## 卸载

```sh
dsh plugin --profile web remove @alanzhao/dsh-memory-lite
# 重启 dsh
```

记忆文件不会被删：`~/.agent-memory` 留着自己处理（想清空直接删目录）。

## 已知限制

- `forget_memory` 没有审批门控（模型可以直接软删除）。
- `## Related` 的自动维护还没做。
- 没有 CLI / MCP 入口。
- 浏览器半边（指示器 + 设置页）需要 web profile 的 `connection` 服务；headless profile 下插件照常加载（工具 + 提取可用），只是没有这两个界面。
- 隐式提取的质量取决于你选的模型；小模型更容易产出需要 repair 的 JSON。
- 设置页「记忆库」一期不支持新建、删除、重命名；超过 256 KiB 的文件只能只读预览。
- `ui.headerOrder`、`extraction.maxConcurrentRequests` 尚未接线（设置页已标预留）。
- 提取失败或 in-flight 后 pending 计数会被清零，可能延迟重试；`includeDigest: false` 时旧 digest 仍留在 checkpoint 中但不会再传给模型。
- `privatePaths` 强制归私现已覆盖提取的 merge/update（不再写入公开文件）；`restrictedPaths` 支持路径中段的 `/**/` 与 `**`。

## 变更历史 (Changelog)

### v2.4.1（2026-12-23）
- **整理记忆：一个提案一张确认卡**。每张单独选「写入」「跳过」或填写修改意见，意见会带着对应的项号返回给模型。
- **批次可分多次写入**：没写入的草稿继续保留，改好后在同一批里再提交；回滚会撤销该批的全部写入。兼容 2.4.0 写入的批次。

### v2.4.0（2026-12-23）
- **整理记忆**：新增 `organize_memory` 工具（`scan` / `propose` / `apply` / `rollback`）和记忆库页的「整理记忆」按钮。草稿与写入分离，写入和回滚都由插件弹确认卡；整批备份、版本校验、丢失信息比对、逐项回滚。
- **配置**：新增 `organize.verification`（默认 `local`）与 `organize.instructions`（默认空），设置页可改。
- **提取**：整理过的会话不再参与后台提取。
- **提示词与工具说明**：示例主题和路径换成中性示例，不再带特定用户的内容。
- **Store**：新增 `runExclusive`（在写队列内执行多文件操作）；同一毫秒删除两个同名文件时，`.trash/` 里不再互相覆盖。

### v2.3.0（2026-12-21）
- **设置页「记忆库」**：新增 `/api/memory-files/list|read|save` RPC 与设置页「设置 | 记忆库」双 Tab；单栏列表 → 详情，搜索/主题筛选、Markdown 安全预览（纯 React 元素渲染，无 `dangerouslySetInnerHTML`）与 `<pre>` 原文；手动编辑整篇 raw Markdown + 独立摘要框（`keep` / `set`，清 `⚠stale`）；`AGENTS.md` 可读可写、`_index.md` 只读；SHA-256 revision CAS，冲突可重新加载或 `force` 覆盖；保存前快照到 `.history/`；单文件 256 KiB 上限；**手动编辑端不受 `hidePrivate` / restricted 门控**（模型侧不变）。
- **Store**：新增 `listVaultFiles` / `readVaultFile` / `saveVaultFile`（全部在同一 `MutationQueue` 内，抽出无锁 `applySummaryVerdictNow` 防重入死锁）；`resolve()` 拒绝 `_index.md` 与无 topic 的顶层路径；结构告警不改写原文；`AGENTS.md` 也归档到 `.history/AGENTS.md/`。
- **P0 安全/兼容修复**：`matchPathPattern` 单次 token 替换修复中段 `/**/`、`**` 漏匹配；`privatePaths` 强制归私覆盖提取 merge/update；`applyExtraction` 不再因初始 `mode: off` 早退（热切 incremental 生效）；`extraction.includeDigest` 接线；中文 `extractKeywords` 改为 2-gram；`onChange` 捕获非法配置；`remember` 剥离 title 末尾 `.md`；设置页推理强度下拉改用 `selectedRoute`（修掉自定义 route 时选项丢失）。
- 测试 191 → 220（新增 host vault/RPC、回归与 client UI 测试）。
- 兼容性：在 DSH 0.3.0-rc.4（Desktop）实测。

### v2.2.0（2026-12-13）
- **完整兼容 dsh 0.3.0-rc.1（向后兼容 dsh ≥ 0.1.5）**：
  - **PTC 工具根与 `dsh-tool-exec-host` 兼容**：修复在 PTC 根（`run_code`）与执行宿主包装副本（`origin` 链）下 L0 目录与全局宪章被静默跳过的问题；原生根继续保留 `restrict` / 同名 shadow 过滤。
  - **执行宿主隔离与并发安全**：全部 5 个记忆工具显式声明 `host: 'independent'`，在任意远程/隔离执行宿主选择下均正常执行；只读工具 `read_memory` / `search_memory` 开启 `isConcurrencySafe`，写/删工具保持互斥。
  - **会话级 `modelSelection` 即时隐私门控**：`agent/pre-step` 优先读取当步 `modelSelection.provider`（及 `agent.model.current()`），工具执行同时校验当前请求与下一步选中 provider，模型切换当步即生效，不再滞后一拍；`applyCatalogDecision` 保留 `startsRequestSeries` 等决策字段。
  - **异步事件读取与客户端对齐**：优先使用异步 `session.readEvents()`（向后回退 `snapshotEvents()` / `events`），移除已删除的 `dsh-settings` 旧类型导入并放宽 `header.origin` 类型；浏览器端 `Tooltip` 优先加载 `@deepseek-ai/dsh-client-ui-primitives/client` 并保留旧路径回退。

### v2.1.0（2026-11-30）
- **默认全局宪章**：新库首次注入时，若 `<root>/AGENTS.md` 不存在，自动写入一份通用默认版（沟通与灵魂 + 先方案再动手/破坏性红线；模板见 [`docs/AGENTS.default.md`](docs/AGENTS.default.md)）。**绝不覆盖已有文件**；写入后留下 `.charter-seeded` 标记，之后你删除或清空 AGENTS.md 也不会被重新生成。写入失败不影响会话。
- **Windows 隐私路径匹配修复**：`restrictedPaths` / `privatePaths` 在 Windows 上改为大小写不敏感（盘符与目录名），`\` 与 `/` 等价；不带盘符的模式（如 `/work/acme/**`）匹配任意盘符。此前盘符/大小写与配置不一致会漏匹配，而漏匹配是**失败即放行**（会话被当作不受限）。macOS / Linux 行为不变（仍区分大小写）。`matchPathPattern` 新增可注入的 `platform` 参数。
- Windows 上写隐私路径建议用带盘符形式（`C:\Users\me\Documents\work\**`）或 `~/...`。

### v2.0.0（2026-11-24）
- **目录摘要防过时（硬约束）**：正文每变一次，目录摘要必有一次显式判定（`keep` 或新文本）；判定失败留下可见的 `⚠stale` 标记，绝不静默过时。
- **Breaking — 工具参数**：`remember` 与 `update_memory` 新增**必填**参数 `summary`（一句话目录摘要，或 `"keep"`）。缺失/为空会在写入前报错；`remember` 新建文件时不能传 `keep`。依赖旧参数集的调用方/提示词需要更新。输出新增 `summary: { before?, after, action: 'kept' | 'changed' }` 与 `Index summary:` 渲染行。
- **隐式提取**：`update` 决策与对账补丁必须带 `summary`（`keep` / 新文本），对账提示词新增「Current catalog summary」段；缺判定时新增一次「重摘要」LLM 调用（`resummarize`），再失败则打 `⚠stale`——缺 summary 永远不会拒绝或回退正文写入。追加路径（merge 无对账 / 对账退回 / create 撞已存在文件）一律重摘要。
- 新增指标 `summaryResummarized` / `summaryStaleMarked`（`extraction.log`）；重摘要失败记入 `failed-answers.log`（`stage: "summary"`）。
- 新增 `src/summary.ts`、`MemoryStore.readIndexEntry` / `applySummaryVerdict` / `markIndexStale`（均走串行队列）；`appendCurrent` 现返回「正文是否变化」。

### v1.0.0（2026-11-22）
- **架构跃迁 — 统一主题库（Unified Topic Vault）**：彻底废除按工作目录哈希切碎的 `peers/` 与 `sharing.mounts` 拼接，改为单一 `~/.agent-memory/memories/<topic>/` 人类可读主题树；跨目录同任务（如文档与代码分处不同目录）与跨主题关联（如保单 ↔ 体检）天然零配置互通。
- **自适应两档 L0 目录（护 KV Cache）**：可见记忆低于 `index.maxTokens`（默认 `3500`）时全展开零额外跳数；超出上限后自动切为「`preferences/` 必展 + 自动学习 `topic-affinity.json` 热主题展开 + 冷主题 1 行折叠地图」，并通过每会话锁定热主题顺序避免中途打爆 Prompt Cache。
- **硬信任边界门控（`privacy`）**：引入 `private/<subtopic>` 隐私命名空间，支持 `hidePrivate` 一键投屏屏蔽、`restrictedProviders`（模型通道出口门控）、`restrictedPaths`（公司目录门控）与可选 `privatePaths` 强制归私保险丝，在 L0 注入、全部 5 个工具及后台提取器（含提取模型本身）全链路硬拦截。
- **工具体验升级**：`read_memory("<topic>/")` 支持直接列出折叠主题清单；`search_memory(query, topic?)` 支持按主题过滤并同时检索文件名、索引摘要与正文；提取日志与书签统一收口到 `~/.agent-memory/sessions/`。

### v0.5.2（2026-11-21）
- **折叠叠层项目符号**：新写入的行若带叠层标记（`- - x`、`  - * x`、`1. - x`），只保留首个标记（→ `- x` / `  - x` / `1. x`）；`-1` 这类负数、`- 1. 步骤` 不受影响。作用于 merge / create / update 与对账补丁的 insert / append。
- **丢弃空条目**：只有标记的行（`-`、`- -`、`* `、`1.`）不再写入；此前单独的 `-` 会被补成 `- -`。`lineKey` 同步把这类行视为空。
- 已存在的嵌套行保持原样，不做自动改写。感谢 #1 的根因分析与 #2 的思路。

### v0.5.1（2026-11-15）
- **放宽提取输出上限并拦截截断**：`EXTRACTION_MAX_TOKENS` 由 `4096` 提高到 `32768`，避免思考模型与 `reconcile` 阶段在长窗口下耗尽输出配额；同时在 `collectStream` 中将 `finish.kind === 'max-tokens'` 显式按 `llm-error` 抛出，杜绝截断后的半截 JSON 流入容错解析或修复流程。

### v0.5.0（2026-11-13）
- **不再嵌套项目符号**：已带 `-` / `1.` / `#` / 表格 / 缩进的行保持原样，只给普通行补 `- `；去重改为忽略列表标记后比较。
- **History 有上限**：只留最新 `history.maxEntries` 行、每行截断；完整旧文件存进 `peers/{peer}/.history/`（不检索、不注入），按 `history.archiveKeep` 保留。
- **目录摘要稳定**：`create` 要求提取模型给一句话 `summary`；`merge` / `remember` 追加不再覆盖已有摘要；`update` 可选带新摘要。
- **对账（reconcile）**：merge / update / create 落到已有文件前，多一次 LLM 调用，模型对照该文件的编号行输出行级补丁或 noop；补丁校验失败或调用失败退回追加（update 在对账开启时不再盲目整体替换）。可用 `extraction.reconcile: false` 关闭。
- 审计与 `extraction.log` 新增结果类型 `patch` / `noop`，对账退回时带 `reconcileFallback` 字段。

### v0.4.1
- **DSH 0.2.1-rc.2 规范与 engines 对齐**：在 `package.json` 中声明 `"engines": { "dsh": ">=0.1.2-rc.1" }`，契合官方优先识别 `engines.dsh` 的最新兼容性机制。
- **修复 Volatile 配置二次校验缺陷**：修复了在注入底层 `installSettingsCompat` 时未解包 Volatile Ref 导致的 `ValidationError`。
- **L0 目录分类优先级固化与防截断**：`renderIndex` 强制按 `preferences -> entities -> experiences -> events` 优先级输出，并将默认 `index.maxTokens` 扩容至 2000，杜绝核心行为准则和资产信息被挤出上下文。
- **后台提取三重硬门禁（Triple Gate）**：重构 `extractionSystem`，设立排他性负面清单（否决单次排错与临时工具抄录）、30天耐久度法则与激进 Merge 约束，彻底根除过度提取与记忆粉尘化。

## 开发

```sh
npm install
npm run build     # tsc -> lib/
npm test          # node:test + tsx（含真实 Loader 启动冒烟）
```

## License

MIT
