# dsh-memory-lite

English | [简体中文](README.md)

**Long-term, cross-session memory for your DeepSeek Harness (dsh) agent.** Memories are plain Markdown files on your machine: captured automatically, editable by hand, and tidied in one click when they pile up.

Every dsh session starts blank. With this plugin, your preferences, decisions, and constraints are kept. New sessions start with a catalog of them, and the model reads the full text when it needs detail.

- **Captures on its own**: a background pass picks out what is worth keeping; or just say "remember: …"
- **Visible and editable**: browse, search, and edit every memory in Settings
- **One-click organizing**: shorten, merge, and settle conflicts or outdated entries; nothing is written until you confirm each item, and it can be rolled back
- **A privacy boundary**: sensitive memories live under `private/`, hidden from the models or directories you name

The settings page is currently in Chinese only; the screenshots show it as is.

<p align="center">
  <img src="docs/preview/vault-list.png" alt="The Memory Vault in Settings: memory files grouped by topic" width="620">
</p>

## Quick start

```sh
dsh plugin --profile web add @alanzhao/dsh-memory-lite   # use your own profile name
# then restart dsh
```

Check three things:

1. The session header shows <img src="docs/preview/header-indicator.png" alt="memory-lite indicator" height="20">: green = last extraction ok, gray = extraction off, red = last extraction failed
2. **Settings → memory-lite** opens
3. Tell the model "remember that I use pnpm"; a file appears under `~/.agent-memory/memories/preferences/`

Requires Node ≥ 22 and dsh ≥ 0.1.5; in use on dsh 0.3.0-rc.4 (Desktop). Organizing needs a recent dsh. On older versions without the required interfaces it stays hidden and everything else works.

## Everyday use

### Remember and look up

| You say | The model calls |
|---|---|
| "Remember: …" | `remember`, creating or appending |
| "What did we decide about X?" | `search_memory` / `read_memory` |
| "That's outdated, change it to …" | `update_memory`; the old version is snapshotted |
| "Forget that" | `forget_memory`; moved to `.trash/`, not erased |

You don't have to ask. Background extraction runs when enough new messages accumulate or the session goes idle, and decides whether anything is worth keeping. Most of the time the answer is "skip".

### Browse and edit

Open **Settings → memory-lite → 记忆库** (Memory Vault, pictured above):

- Search by path or summary, filter by topic
- Open a file for a Markdown preview or the raw text; edit the body and its one-line catalog summary
- `AGENTS.md` (the global charter, injected into every session) is editable; `_index.md` (the catalog) is read-only
- If a file changed in the background while you were editing, saving reports a conflict and lets you reload or overwrite; old versions are kept in `.history/`

<p align="center">
  <img src="docs/preview/vault-edit.png" alt="Editing a memory: catalog summary and Markdown body" width="620">
</p>

This page is for you, so it shows `private/` regardless of the privacy settings below. Mind that when sharing your screen. Creating, deleting, and renaming are not supported here yet.

### Organize in one click

Memories pile up and go stale. Click **整理记忆** (Organize) in the vault, or ask for it in any session:

1. **A new session opens** with the prompt filled in; pick a model and send. Quality depends mostly on the model, so choose a strong one.
2. **Scan and check**: it finds files that are large, repeat lines, carry TODO-style markers, or have catalog problems, 10 at most by default. The model reads and checks each one and stores a draft. Memories are untouched so far.
3. **Confirm item by item**: choose in the conversation, then go through the cards, one per proposal. Each states what changes, on what evidence, and which URLs, paths, or versions would disappear. Pick "写入" (write), "跳过" (skip), or type a comment.
4. **Roll back** if you don't like it: just ask. Every batch is backed up before writing; the newest 10 are kept.

<p align="center">
  <img src="docs/preview/organize-card.png" alt="A confirmation card: changes, evidence, information that would be dropped, and the path of the full result" width="620">
</p>

On a long card, scroll down for the skip option and the comment box.

What you can rely on: nothing is written without your approval on a card; files that changed after the proposal are skipped; a rollback never overwrites newer edits; `AGENTS.md` conflicts are reported, never edited.

The model must give evidence before calling something outdated or wrong, but whether that evidence holds is yours to judge on the card. A session that organized is no longer used for background extraction, so prefer a dedicated one.

Set how far checking may go, and your own rules, in Settings:

<p align="center">
  <img src="docs/preview/settings-organize.png" alt="Organize settings: verification scope and extra instructions" width="520">
</p>

The verification scope is an instruction to the model, not a sandbox. Your instructions stay in your local configuration; never put passwords or keys there.

## Settings

Everything is under **Settings → memory-lite** and applies on save. Only the memory root needs a restart.

<p align="center">
  <img src="docs/preview/settings-extraction.png" alt="Settings → memory-lite: extraction mode and triggers" width="620">
</p>

Most people only need these:

| Setting | Default | Advice |
|---|---|---|
| Extraction mode | `incremental` | `explicit_only` if you only want to save things by hand |
| Extraction model | global default | a small, cheap model saves money |
| Reasoning effort | global default | extraction hardly needs reasoning; **pick a low level or off**, otherwise it is slower and costs more |
| Turn-boundary / flush triggers | on | turn off to save calls and keep only the message-count and idle triggers |
| Hide private memories | off | turn on before sharing your screen; models can't see `private/` |

<details>
<summary><b>All fields on the settings page</b></summary>

| Group | Field | Notes |
|---|---|---|
| Extraction | Mode | `incremental` automatic / `explicit_only` by hand only / `off` |
| Triggers | Window (messages) | run once this many new messages arrive, default 50; 0 = every message |
| | Idle (minutes) | process what is left after this long idle, default 30 |
| | Turn-boundary / flush triggers | on by default |
| | Minimum messages / debounce | thresholds for the two above, default 5 / 30000 ms |
| Content | Max messages | most messages handed to the model per run, default 20 |
| | Message types | user + assistant by default; tool results excluded |
| | Tool-result truncation | only when tool results are included, default 2048 bytes |
| | Session digest / dedup search | on by default |
| Model | Extraction model / reasoning effort | follow the global default model |
| Reliability | Parse retry / audit log | on by default |
| Organize | Verification scope | `off` text only / `local` (default) read-only checks on this machine / `remote` remote systems too, read-only |
| | Instructions | handed verbatim to the organizing session, empty by default |
| Catalog | Token cap | default 3500; above it only preferences and frequently used topics are expanded |
| Storage & privacy | Memory root | `~/.agent-memory` by default, **restart to apply** |
| | Hide private memories / private namespace | off / `private` |

"并发提取上限" (concurrent extractions) and "指示器位置" (indicator position) are reserved and have no effect yet.

</details>

<details>
<summary><b>Fields available only in the configuration file</b></summary>

Put these under `config` of the `memory-lite` row in the active profile's `cordis.patch.yml`:

```yaml
privacy:
  restrictedProviders: [work-gateway]      # hide private/ when using these model providers
  restrictedPaths: ["~/work/**"]           # hide private/ when working in these directories
  privatePaths:                            # force memories from these directories into a private topic
    - pattern: ~/Documents/health/**
      topic: private/health
extraction:
  reconcile: true            # compare line by line before writing to an existing file
  reconcileMaxBytes: 24576   # larger files skip the comparison and are appended to
history:
  maxEntries: 5              # history lines kept per file
  entryMaxChars: 240
  archiveKeep: 5             # full old versions kept per file, 0 = none
index:
  hotBudgetRatio: 0.7        # share of the catalog budget for frequently used topics when collapsed
```

Full schema: [`src/config.ts`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/src/config.ts).

</details>

## Privacy

The files stay on your machine, but **whatever a model reads is sent to that model's provider**, background extraction included. Keep sensitive content under `private/<subtopic>/` and hide it as needed:

- **Hide all**: one switch in Settings hides `private/` from the model in every session
- **By provider or directory**: takes effect automatically when you use a work model or work in a work directory; see `restrictedProviders` and `restrictedPaths` above

This covers catalog injection, all memory tools, organizing, and background extraction. It cannot stop a model from reading the files directly with other tools, such as a shell.

## Cost

| When | Roughly |
|---|---|
| Every session | one catalog message, 3500 tokens at most by default, mostly cached afterwards |
| Every step | tool definitions: about 300–800 tokens for the 5 memory tools, about 500 for organizing |
| Every background extraction | usually 1 model call; 1 more when writing to an existing file, occasionally another for a retry or a summary update |
| Every organize run | like one longish ordinary session |

## Files

```
~/.agent-memory/
├── AGENTS.md                       # global agent charter (default seeded on first use, edit freely; injected everywhere)
├── .charter-seeded                 # marker: default charter already handled; deleting AGENTS.md will not re-create it
├── memories/
│   ├── _index.md                   # unified L0 topic index (generated; hand-editable)
│   ├── preferences/                # always-expanded cross-topic preferences
│   ├── infra/  dev/  work/         # public topic folders (1 level)
│   └── private/                    # trust boundary: hidden in restricted mode, connected in personal mode
│       ├── health/  insurance/     # sensitive subtopics (2 levels)
│       └── family/  finance/
├── .history/{topic}/{slug}.md/     # full pre-change snapshots
├── .organize/{batch}/              # organize batches: drafts, pre-write backups, manifest (newest 10 kept)
├── sessions/                       # unified extraction checkpoints + audit + extraction.log
├── topic-affinity.json             # auto-learned cwd <-> topic affinity for adaptive expansion
└── .trash/                         # soft-deleted memories (dated folders)
```

Each memory has three sections: `## Current` is the content, `## History` holds one-line notes on recent changes, and `## Related` holds links. It is ordinary Markdown: open it in any editor, or back it up with Git yourself.

<details>
<summary><b>How catalog summaries stay accurate</b></summary>

The one-line summary of each file in `_index.md` no longer goes quietly stale after the body changes: **every body change gets exactly one explicit judgement of the summary** — either `keep` (the current summary is still fully accurate) or new text. Three layers enforce it:

1. **Explicit tools (`remember` / `update_memory`)**: `summary` is a required parameter — a new one-line summary, or `"keep"`. A missing/blank value throws **before any write** (`remember` creating a new file also rejects `keep`: a new file has no old summary to keep). The tool result gains an `Index summary: kept «…»` or `Index summary: «old» → «new»` line so the call can be checked on the spot.
2. **Implicit extraction**: `update` decisions and reconcile patches must carry `summary` (`keep` or new text); the reconcile prompt now shows the file's current catalog summary. `create` still requires a summary.
3. **Fallback (re-summarize)**: when the extractor omits the judgement it **never rejects or rolls back the body write**; the body is written as usual and a small extra call judges the summary on its own. If that call also fails, the summary is suffixed with ` ⚠stale` — "body changed, summary not confirmed".

`⚠stale` is a visible marker, not a silent state: the next extraction that touches the file shows it to the reconcile/re-summarize prompt, and once the model answers `keep` or rewrites it the marker is cleared; you can also edit `_index.md` by hand. The mechanism guarantees a judgement per change, not that the judgement is right (a model can still wrongly pick `keep`), which is why the output is made visible. `extraction.log` gains `summaryResummarized` (re-summarize calls) and `summaryStaleMarked` (files flagged), and a failed re-summarize is recorded in `failed-answers.log` with `stage: "summary"`.

</details>

## Troubleshooting

| Symptom | Fix |
|---|---|
| Nothing happens after installing; the model has no memory tools | restart dsh; run `dsh plugin --profile <name> ls` to confirm it is in the active profile |
| No memory-lite in the header | refresh the page |
| Red dot | see `note` on the last line of `~/.agent-memory/sessions/extraction.log` |
| Extraction never runs | check, in order: mode, window message count, message types, max messages (0 = never) |
| `no configured model`, or a model marked "已失效" (unavailable) | the extraction model was renamed or removed; pick another |
| Extraction is slow or always `parse-error-recovered` | lower the reasoning effort or set it to off |
| No 整理记忆 button | your dsh is too old; upgrade |
| `⚠stale` in the catalog | the body changed but the summary was not confirmed; edit the summary in the vault, or organize |

## Known limits

- `forget_memory` has no confirmation step; recover mistakes from `.trash/`
- The vault page cannot create, delete, or rename; files over 256 KiB are read-only
- Extraction quality depends on the model you pick
- After a failed extraction, a retry waits until new messages meet a trigger again
- No CLI or MCP entry point; in profiles without the web UI only the tools and background extraction are available

## Uninstall

```sh
dsh plugin --profile web remove @alanzhao/dsh-memory-lite   # then restart dsh
```

Your memories are not deleted; they stay in `~/.agent-memory`.

## More

- [Changelog](CHANGELOG.en.md)
- [Implementation notes and design decisions](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/IMPLEMENTATION.md) (Chinese)
- Development: `npm install`, `npm run build`, `npm test`

## License

MIT
