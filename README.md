# dsh-memory-lite

[English](README.en.md) | 简体中文

**给你的 DeepSeek Harness（dsh）agent 一份跨会话的长期记忆。** 记忆是本机上的普通 Markdown 文件：能自动记、能手动改，积多了还能一键整理。

dsh 的每个会话都从空白开始。装上这个插件后，你的偏好、决策和约束会保存下来，新会话开始时自动带上目录，需要细节时模型再去读正文。

- **自动记**：后台从对话里提取值得长期保留的内容，也可以直接说「记住：……」
- **看得见、改得了**：在设置页浏览、搜索、编辑每一篇记忆
- **一键整理**：精简、合并、处理冲突和过时内容，逐项确认后才写入，可回滚
- **隐私边界**：敏感内容放在 `private/`，指定的模型或目录看不到

<p align="center">
  <img src="docs/preview/vault-list.png" alt="设置页的记忆库：按主题分组的记忆文件列表" width="620">
</p>

## 快速开始

```sh
dsh plugin --profile web add @alanzhao/dsh-memory-lite   # 换成你自己的 profile 名
# 然后重启 dsh
```

装好后检查三处：

1. 会话标题栏出现 <img src="docs/preview/header-indicator.png" alt="memory-lite 指示器" height="20"> ：绿点 = 最近一次提取正常，灰 = 提取关闭，红 = 最近一次提取失败
2. **设置 → memory-lite** 能打开
3. 对模型说「记住：我用 pnpm 作为包管理器」，`~/.agent-memory/memories/preferences/` 下会多出一个文件

需要 Node ≥ 22、dsh 0.4.x（≥ 0.4.0-rc.1），已在 dsh 0.4.0-rc.1 桌面版上使用。「整理记忆」在缺少所需接口的旧版 dsh 上会自动隐藏，其他功能不受影响。

## 日常使用

### 记住和查找

| 你说 | 模型调用 |
|---|---|
| 「记住：……」 | `remember` 新建或追加 |
| 「之前关于 X 是怎么定的？」 | `search_memory` / `read_memory` |
| 「这条过时了，改成……」 | `update_memory`，旧版本自动存快照 |
| 「忘掉这条」 | `forget_memory`，移到 `.trash/`，不是彻底删除 |

不说也可以：后台提取会在新消息累积到一定数量或会话空闲时运行，判断有没有值得记的内容，大多数时候的结论是「跳过」。

### 浏览和编辑

打开 **设置 → memory-lite → 记忆库**（上图）：

- 按路径或摘要搜索，按主题筛选
- 点开一篇可看 Markdown 预览或原文，也可以编辑正文和它在目录里的一句话摘要
- `AGENTS.md`（全局宪章，注入每个会话）可以编辑；`_index.md`（记忆目录）只读
- 编辑期间文件被后台改过，保存时会提示冲突，由你选择重新加载或覆盖；旧版本都会保留在 `.history/`

<p align="center">
  <img src="docs/preview/vault-edit.png" alt="编辑一篇记忆：目录摘要和 Markdown 正文" width="620">
</p>

这里是给你本人用的，所以会显示 `private/`，不受下面的隐私屏蔽影响。投屏时请注意。目前不支持在此新建、删除或重命名。

### 一键整理

记忆会越积越多，也会过时。点记忆库里的 **整理记忆**，或在任意会话里说「整理记忆」：

1. **打开新会话**：指令已经填好，选个模型发送即可。整理质量主要取决于模型，建议选强一些的。
2. **扫描和核实**：找出过大、有重复行、带「待确认 / TODO」字样或索引异常的文件，默认最多 10 个。模型逐篇阅读、核实，每篇存成一份草稿，此时记忆不变。
3. **逐项确认**：先在会话里挑选，再逐张看确认卡。一个提案一张，写明改了什么、依据是什么、哪些网址、路径、版本号会消失。每张可以选「写入」「跳过」，或直接填修改意见。
4. **不满意就回滚**：说「回滚上次整理」。写入前会整批备份，保留最近 10 批。

<p align="center">
  <img src="docs/preview/organize-card.png" alt="确认卡：改动、依据、不再保留的信息和写入后的全文路径" width="620">
</p>

卡片内容较长时，向下滚动可以看到「跳过」和填写意见的输入框。

几点保证：没有你在卡片上同意，不会写入；提案之后又变过的文件会跳过；整理后又有新改动的文件，回滚时不会覆盖；`AGENTS.md` 只报告冲突，不修改。

模型说某条「过时」或「与实际不符」时必须附依据，但依据对不对仍要你在卡片上判断。整理过的会话不再参与后台提取，建议用单独的会话来做。

核实范围和你自己的规则可以在设置里写：

<p align="center">
  <img src="docs/preview/settings-organize.png" alt="整理记忆的设置：核实范围和补充说明" width="520">
</p>

「核实范围」是给模型的指令，不是权限隔离。补充说明只存在本机配置里，不要填写密码或密钥。

## 设置

都在 **设置 → memory-lite**，保存后立即生效，只有「记忆根目录」需要重启。

<p align="center">
  <img src="docs/preview/settings-extraction.png" alt="设置 → memory-lite：提取模式与触发方式" width="620">
</p>

多数人只需要看这几项：

| 设置 | 默认 | 建议 |
|---|---|---|
| 提取模式 | `incremental` | 只想手动记就选 `explicit_only` |
| 提取模型 | 跟随全局默认 | 换成便宜的小模型可以省钱 |
| 推理强度 | 跟随全局默认 | 提取不太需要推理，**建议选低档或 off**，否则更慢也更贵 |
| 回合边界触发 / 会话落盘触发 | 开 | 想省调用就关掉，只留消息数和空闲触发 |
| 一键隐藏隐私记忆 | 关 | 投屏或演示前打开，模型看不到 `private/` |

<details>
<summary><b>设置页的全部字段</b></summary>

| 分组 | 字段 | 说明 |
|---|---|---|
| 提取 | 提取模式 | `incremental` 自动提取 / `explicit_only` 只手动记 / `off` 关闭提取 |
| 触发方式 | 窗口触发（消息数） | 新消息达到此数触发一次，默认 50；0 = 每条都触发 |
| | 空闲兜底（分钟） | 空闲多久后处理剩余消息，默认 30 |
| | 回合边界触发 / 会话落盘触发 | 默认开 |
| | 回合边界最小消息数 / 回合防抖 | 上面两项的门槛，默认 5 条 / 30000 毫秒 |
| 提取内容 | 单次消息上限 | 一次最多交给模型多少条，默认 20 |
| | 计入窗口的消息类型 | 默认用户 + 助手；工具结果默认不计 |
| | 工具结果截断 | 勾选工具结果时才生效，默认 2048 字节 |
| | 携带会话摘要 / 去重检索 | 默认开 |
| 提取模型 | 提取模型 / 推理强度 | 默认跟随全局默认模型 |
| 可靠性 | 解析失败重试 / 审计日志 | 默认开 |
| 整理记忆 | 核实范围 | `off` 只看文本 / `local`（默认）只读检查本机 / `remote` 还可只读查看远程系统 |
| | 补充说明 | 原样交给整理会话，默认空 |
| 目录注入 | 目录 token 上限 | 默认 3500；超出后只展开偏好和常用主题，其余折叠 |
| 存储与隐私 | 记忆根目录 | 默认 `~/.agent-memory`，**重启生效** |
| | 一键隐藏隐私记忆 / 隐私命名空间 | 默认关 / `private` |

「并发提取上限」和「指示器位置」是预留字段，目前不起作用。

</details>

<details>
<summary><b>只能写在配置文件里的字段</b></summary>

写在当前 profile 的 `cordis.patch.yml` 中 `memory-lite` 这一行的 `config` 下：

```yaml
privacy:
  restrictedProviders: [work-gateway]      # 用这些模型渠道时屏蔽 private/
  restrictedPaths: ["~/work/**"]           # 在这些目录里工作时屏蔽 private/
  privatePaths:                            # 在这些目录里记的内容强制归入私密主题
    - pattern: ~/Documents/health/**
      topic: private/health
extraction:
  reconcile: true            # 写入已有文件前先逐行对照，避免重复和矛盾
  reconcileMaxBytes: 24576   # 超过此大小就跳过对照，直接追加
history:
  maxEntries: 5              # 每个文件保留几行历史记录
  entryMaxChars: 240
  archiveKeep: 5             # 每个文件保留几份完整旧版本，0 = 不存
index:
  hotBudgetRatio: 0.7        # 目录折叠时，常用主题可占的预算比例
```

完整定义见 [`src/config.ts`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/src/config.ts)。

</details>

## 隐私

记忆文件都在本机，但**模型读到的内容会发给你所用的模型服务商**，后台提取也一样。敏感内容放在 `private/<子主题>/`，再按需要屏蔽：

- **一键隐藏**：设置里打开后，所有会话的模型都看不到 `private/`
- **按渠道或目录屏蔽**：用公司模型或在公司目录里工作时自动生效，见上面的 `restrictedProviders` 和 `restrictedPaths`

屏蔽对目录注入、所有记忆工具、整理和后台提取都有效。它管不到模型用其他工具（比如 shell）直接读取文件。

## 费用

| 时机 | 大约消耗 |
|---|---|
| 每个会话 | 一条记忆目录，默认不超过 3500 tokens，之后基本命中缓存 |
| 每一步 | 工具定义：5 个记忆工具约 300–800 tokens，整理工具约 500 tokens |
| 每次后台提取 | 通常 1 次模型调用；要写入已有文件时多 1 次，偶尔再加一次重试或摘要更新 |
| 每次整理 | 相当于一次较长的普通会话 |

## 文件结构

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

每个记忆文件分三段：`## Current` 是当前内容，`## History` 是最近几次改动的一句话记录，`## Related` 是相关链接。它们就是普通 Markdown，可以用任何编辑器打开，也可以自己做 Git 备份。

<details>
<summary><b>目录摘要怎样保持准确</b></summary>

`_index.md` 里每个文件的一行摘要不会再在正文变化后悄悄过时：**每次正文变化，摘要必有一次显式判定**——要么 `keep`（现有摘要仍完全准确），要么给出新文本。分三层保证：

1. **显式工具（`remember` / `update_memory`）**：`summary` 是必填参数——一句话新摘要，或 `"keep"`。缺失/为空会在**任何写入之前**报错（`remember` 新建文件时 `keep` 也会报错：新文件没有旧摘要可留）。工具返回里多一行 `Index summary: kept «…»` 或 `Index summary: «旧» → «新»`，可当场复核。
2. **隐式提取**：`update` 决策与对账补丁（patch）都要带 `summary`（`keep` 或新文本）；对账提示词里会显示该文件当前的目录摘要。`create` 仍必填摘要。
3. **兜底（重摘要）**：提取模型漏给判定时，**绝不拒绝或回退正文写入**；正文照常写入后，多一次小调用单独判定摘要。这次调用也失败时，摘要末尾会被标上 ` ⚠stale`，表示「正文已变、摘要未经确认」。

`⚠stale` 是可见标记，不会静默过时：下一次提取触及该文件时，对账/重摘要提示词会看到它，判定为 `keep` 或重写后标记即被清除；你也可以直接编辑 `_index.md`。本机制保证「每次变化都有一次判定」，不保证判定本身一定正确（模型可能错选 `keep`），所以输出做了可见化。提取日志（`extraction.log`）新增 `summaryResummarized`（重摘要调用次数）与 `summaryStaleMarked`（打标次数），重摘要失败会在 `failed-answers.log` 记 `stage: "summary"`。

</details>

## 故障排查

| 现象 | 处理 |
|---|---|
| 装完没反应，模型看不到记忆工具 | 重启 dsh；用 `dsh plugin --profile <名称> ls` 确认装在当前 profile 里 |
| 标题栏没有 memory-lite | 刷新页面 |
| 红点 | 看 `~/.agent-memory/sessions/extraction.log` 最后一行的 `note` |
| 从不自动提取 | 依次检查提取模式、窗口触发消息数、消息类型、单次消息上限（0 = 不提取） |
| 提示 `no configured model` 或「已失效」 | 所选提取模型已改名或删除，重新选一个 |
| 提取很慢，或总是 `parse-error-recovered` | 把推理强度调低或设为 off |
| 没有「整理记忆」按钮 | dsh 版本较旧，需要升级 |
| 目录里出现 `⚠stale` | 正文变了但摘要没确认；在记忆库里改一下摘要，或整理一次 |

## 已知限制

- `forget_memory` 没有确认步骤，误删可从 `.trash/` 找回
- 记忆库页面不能新建、删除或重命名；超过 256 KiB 的文件只读
- 提取质量取决于所选模型
- 提取失败后，要等新消息再次达到触发条件才会重试
- 没有命令行或 MCP 入口；没有网页界面的 profile 里只有工具和后台提取可用

## 卸载

```sh
dsh plugin --profile web remove @alanzhao/dsh-memory-lite   # 然后重启 dsh
```

记忆文件不会被删除，仍在 `~/.agent-memory`。

## 更多

- [变更历史](CHANGELOG.md)
- [实现细节与设计取舍](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/IMPLEMENTATION.md)
- 开发：`npm install`、`npm run build`、`npm test`

## License

MIT
