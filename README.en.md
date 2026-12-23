# dsh-memory-lite

English | [简体中文](README.md)

**Cross-session long-term memory for your dsh agent.** Plain Markdown files, zero dependencies: preferences, decisions and constraints from a session survive restarts, upgrades and profile switches.

> Every dsh session starts from a blank page — transcripts are persisted for audit, but the model never sees them again. This plugin adds that layer back: one resident memory catalog + 5 memory tools + background extraction.

<p align="center">
  <img src="docs/preview/header-indicator.png" alt="The memory-lite indicator in the session header" height="44">
</p>

## Quick start (3 steps)

```sh
# 1. Install (= pnpm add inside the profile; the package is added to
#    dsh.profile.bundles automatically)
dsh plugin --profile web add @alanzhao/dsh-memory-lite

# 2. Restart dsh (the host half and the browser half load at boot)

# 3. Verify — the three checks below
```

After installing you should see:

- a `memory-lite` capsule in the session header: **green** = last extraction ok, gray = extraction off, red = last extraction failed
- a full settings page under **Settings → memory-lite** (screenshot below)
- ask the model to remember something ("remember that I use pnpm") — it calls `remember` and a file lands under `~/.agent-memory/memories/preferences/` (directories are created on first use)

Compatibility: **dsh ≥ 0.1.5** (tested on **dsh 0.3.0-rc.4**; full compatibility with 0.3.0-rc.1: PTC tool root, `dsh-tool-exec-host` execution-host isolation, immediate session-level `modelSelection` privacy gating, async `readEvents()`, and `read_memory`/`search_memory` concurrency safety; dual-track compatibility for 0.1.7+ SettingsForms/configForms, backward compatible to 0.1.5), Node ≥ 22.

<p align="center">
  <img src="docs/preview/settings-extraction.png" alt="Settings → memory-lite: extraction mode and triggers" width="560">
</p>

## Features

| What | Notes |
|---|---|
| Explicit memory (5 tools) | `read_memory` / `search_memory` / `remember` / `update_memory` / `forget_memory`; `update` archives the previous content into `## History`, `forget` is a soft delete into `.trash/`; `remember` / `update_memory` take a **required** `summary` parameter (a one-line catalog summary, or `"keep"`) — see "Catalog summary consistency" below |
| L0 catalog injection | one resident catalog message per session (rendered from `_index.md`); re-published when the index changes or compaction moves it off the visible surface |
| Implicit extraction | a background run feeds the new conversation window to the model and applies a create / merge / update / skip decision, with dedup search and parse-failure repair; before landing on an existing file the model is shown that file's numbered lines for a reconcile pass (replace / delete / insert / noop) instead of a blind append |
| Settings-page Memory Vault (v2.3.0+) | Settings → memory-lite → "记忆库": browse / search / filter memory files by topic, Markdown preview + raw text, and hand-edit existing memories (whole raw Markdown + a separate summary field); `AGENTS.md` is editable, `_index.md` is read-only; saves use SHA-256 conflict detection and `.history/` snapshots |
| Organize memories (v2.4.0+) | click "整理记忆" in the Memory Vault or just ask the model to organize your memories: shorten, merge, and settle conflicting or outdated entries; drafts first, **written only after you approve a confirmation card**, with a batch backup and rollback. See "Organize memories" below |
| Header indicator | capsule + three-state dot in the session header, polling the run status every 10 s |
| Unified topic vault | every session shares one `~/.agent-memory/memories/<topic>/` tree; no peer isolation, cross-directory tasks just work |

<p align="center">
  <img src="docs/preview/settings-model.png" alt="Settings → memory-lite: message scope, extraction model, reasoning effort" width="560">
</p>

## What it costs

| When | Cost |
|---|---|
| Every step | tool schemas are injected: ~300–800 tokens for the 5 memory tools, ~500 for `organize_memory` |
| Every session | one resident catalog message, capped at 3500 tokens by default; near-zero incremental cost once the KV cache hits |
| Every explicit remember | one tool call; the index rebuild costs no LLM |
| Every organize run | an ordinary conversation: reading candidates, checking facts, drafting; uses the model you pick for that session |
| Every implicit extraction | **one LLM call** (two when the answer needs a repair); when the model gave no summary judgement and the body really changed, **one more small "re-summarize" call**; using your default model or a pinned one |

Default triggers: 50 new conversation messages (`windowTurns`) or 30 minutes idle (`idleTimeoutMin`). The turn-boundary and flush triggers are enabled in the schema by default (`minTurnExtract: 5`, `turnDebounceMs: 30000`); they cost more, so turn them off in Settings if you don't need them.

> **Tip**: extraction is a structured JSON task and needs no reasoning. Set **reasoning effort = off** — otherwise the model can spend the whole output budget thinking (two calls and 20–80 s per run).

## Configuration

Everything is edited in **Settings → memory-lite** (persisted into the `config` of the `memory-lite` row in the active profile's Cordis configuration). Apart from `root`, which needs a restart, fields apply on save (`history.*` and `tools.*` are only configurable through `cordis.patch.yml` and are not shown in Settings).

| Group | Field | Notes |
|---|---|---|
| Extraction | Mode | `incremental` (default, implicit extraction on) / `explicit_only` / `off` |
| Triggers | Window turns | one run once this many new messages accumulate; default 50; 0 = trigger on every message (not a disable) |
| | Idle timeout (min) | extract the remaining window after N idle minutes; default 30 |
| | Turn-boundary / flush triggers | enabled in the schema by default (more expensive; turn off to save cost) |
| | Min messages / debounce | thresholds for the two triggers above |
| Content | Max messages | most messages fed to the model per run; default 20 |
| | Message scope | default user + assistant; raw tool results excluded (cost and noise only); all three unchecked = the default |
| | Tool-result truncation (bytes) | only used when "tool results" is checked |
| | Include digest / dedup search | both on by default |
| Model | Extraction model | follows the live global default model unless pinned to a provider/model |
| | Reasoning effort | read from the selected model's declaration; **off is recommended** |
| Reliability | Parse retry | one cheap repair call when the answer is not valid JSON (on by default) |
| Reconcile | `extraction.reconcile` | before a merge / update lands on an existing file, show the model its numbered Current lines and let it answer with line edits or noop; falls back to append on failure. On by default; one extra call per merge / update |
| | `extraction.reconcileMaxBytes` | byte budget for the numbered Current shown to the reconcile call, default 24576; larger files skip reconcile and append |
| History | `history.maxEntries` / `entryMaxChars` | keep only the newest N History lines per file (default 5), each at most M characters (default 240). Set in `cordis.patch.yml` only, **restart to apply** |
| | `history.archiveKeep` | save the whole previous file as a snapshot before every update / patch (newest 5 kept by default, 0 = off). **Restart to apply** |
| | Audit log | writes `~/.agent-memory/sessions/{session-id}.json` and `extraction.log` |
| Organize | Verification (`organize.verification`) | `off` = memory text only / `local` (default) = read-only checks on this machine / `remote` = remote systems too, read-only. An instruction to the model, not a sandbox |
| | Instructions (`organize.instructions`) | your own rules, handed verbatim to the organizing session (reachable hosts, forbidden actions, …). Empty by default; never put secrets here |
| Catalog | Token cap | L0 catalog cap (default 3500): full expansion under cap, adaptive Topic Map over cap |
| | `index.hotBudgetRatio` | share of post-preferences budget given to expanded hot topics (default `0.7`) |
| UI | Indicator order | reserved, not wired yet (indicator is fixed at `order: -20`) |
| Storage & Privacy | Memory root | `~/.agent-memory` by default, **restart to apply** |
| | Hide private (`privacy.hidePrivate`) | one-click screen-share shield hiding `private/` from the model side (L0 injection, all 5 tools, background extraction; live). **The settings-page Memory Vault manual editor does not hide `private/*`** — the human editor has full access to memory contents |
| | Private namespace (`privacy.namespace`) | top-level directory for sensitive topics (default `private`, live) |
| | Restricted exits (`privacy.restrictedProviders` / `restrictedPaths`) | automatically hides & blocks `private/` whenever using restricted providers or directories |
| | Forced private paths (`privacy.privatePaths`) | optional safety net forcing writes/extractions under matching cwds into `private/<subtopic>` |

Full schema and defaults: [`src/config.ts`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/src/config.ts).

## What the memory looks like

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

Each memory file uses `## Current` / `## History` / `## Related`. Before an update the complete previous file is saved under `.history/`, and `## History` itself keeps only the newest few one-line notes instead of piling up old bodies. The catalog summary describes the whole file, and every body change gets an explicit summary judgement (next section). Topics are the retrieval paths for the model: `preferences/` is always expanded, the rest are organised by topic (`infra/`, `dev/`, `work/`, …), and sensitive content goes under `private/<subtopic>/`.

### Browse & edit from Settings (v2.3.0+)

**Settings → memory-lite → "记忆库"**:

- The list is grouped by topic with path/summary search and a topic filter; `AGENTS.md` (global charter, editable) and `_index.md` (memory catalog, read-only) are pinned at the top.
- Open a file for a Markdown preview or the raw text; edit the whole raw Markdown verbatim (no re-flowing, no automatic bullet rewriting) and, for memory files, a separate catalog summary field (leave as-is = keep; change it = set, updating `_index.md` and clearing `⚠stale`).
- Saves are CAS-protected with `revision = sha256:<hex>`: if the model / background extraction changed the file meanwhile, you get a conflict and can either "reload latest" or "force overwrite" (the previous version is still archived to `.history/`).
- 256 KiB per file (larger files are read-only); `_index.md` cannot be saved; v2.3.0 has **no create / delete / rename**.
- The manual editor is not constrained by `hidePrivate` / `restrictedProviders` / `restrictedPaths` (those only constrain the model side); extraction and the 5 tools keep their original gates.

### Organize memories (v2.4.0+)

Memories pile up and go stale. Organizing is always started by you:

1. **Settings → memory-lite → 记忆库 → 整理记忆** opens a new session with a prefilled prompt; pick a model and send. Asking for it in any session works too.
2. The model calls `organize_memory`: `scan` finds files that are large, repeat lines, carry unsettled markers (TODO, …), or have catalog problems (at most 10 by default; or everything, one topic, or one file). It then reads, checks, and stores one draft per `propose`. Memory files are untouched so far.
3. You choose items in the conversation, and the plugin shows **one confirmation card per proposal** with the changes, the evidence, and the **key literals that would disappear** (URLs, paths, versions, dates; compared by code), plus the path of the full draft. Pick "写入" (write), "跳过" (skip), or type a comment. After the last card only the approved items are written; commented ones go back to the model for revision.
4. Not happy? Ask to roll back the last organize run.

Guarantees and limits:

- Calling a memory conflicting, outdated, or incorrect requires evidence, or the tool refuses. Whether the evidence holds is still the model's judgement; check it on the card.
- Affected files are backed up to `.organize/<batch>/` before writing. Files changed after the proposal are skipped; files changed after organizing are not overwritten by a rollback.
- `AGENTS.md` conflicts are reported, never edited. Restricted sessions can neither see nor change `private/`, and `private/` content cannot be merged into a public file.
- A session that organized is no longer used for background extraction, so removed facts are not learned again (explicit "remember" still works). Prefer a dedicated session.
- Requires the host's `userQuestions` service (interface checked on DSH 0.3.0-rc.4). Without it the tool is not registered and everything else works as before.

Example (belongs in your own profile only):

```yaml
organize:
  verification: remote
  instructions: |
    - You may use ssh app.example.com '<cmd>' to look at service state, read-only.
    - Do not change files or restart services.
```

### Catalog summary consistency

The one-line summary of each file in `_index.md` no longer goes quietly stale after the body changes: **every body change gets exactly one explicit judgement of the summary** — either `keep` (the current summary is still fully accurate) or new text. Three layers enforce it:

1. **Explicit tools (`remember` / `update_memory`)**: `summary` is a required parameter — a new one-line summary, or `"keep"`. A missing/blank value throws **before any write** (`remember` creating a new file also rejects `keep`: a new file has no old summary to keep). The tool result gains an `Index summary: kept «…»` or `Index summary: «old» → «new»` line so the call can be checked on the spot.
2. **Implicit extraction**: `update` decisions and reconcile patches must carry `summary` (`keep` or new text); the reconcile prompt now shows the file's current catalog summary. `create` still requires a summary.
3. **Fallback (re-summarize)**: when the extractor omits the judgement it **never rejects or rolls back the body write**; the body is written as usual and a small extra call judges the summary on its own. If that call also fails, the summary is suffixed with ` ⚠stale` — "body changed, summary not confirmed".

`⚠stale` is a visible marker, not a silent state: the next extraction that touches the file shows it to the reconcile/re-summarize prompt, and once the model answers `keep` or rewrites it the marker is cleared; you can also edit `_index.md` by hand. The mechanism guarantees a judgement per change, not that the judgement is right (a model can still wrongly pick `keep`), which is why the output is made visible. `extraction.log` gains `summaryResummarized` (re-summarize calls) and `summaryStaleMarked` (files flagged), and a failed re-summarize is recorded in `failed-answers.log` with `stage: "summary"`.

## How it works (short version)

- **Catalog injection**: in the `agent/pre-step` waterfall the peer's `_index.md` is rendered into one `user/message` carrying the official `plugin` source kind with the `catalog` form; subagent sessions get none.
- **Extraction**: triggered by `windowTurns` or idle → select the window → grep existing memories for dedup → one LLM decision → (when it lands on an existing file) a second LLM reconcile call that sees the file's numbered lines and answers with replace / delete / insert / append or noop; out-of-range lines, heavily shortened lines and mass deletions are rejected and fall back to append → write files → settle the catalog summary (one extra re-summarize call when needed) → advance the per-session bookmark. **A failed run keeps the bookmark**; however the current implementation resets the pending counter, so new messages must reach the trigger threshold again before a retry (see Known limits).
- **Safety**: every file access goes through a containment boundary (relative paths only; `..`, absolute paths and symlink escapes are rejected at the executor).
- **Concurrency**: all writes go through a serial queue with atomic tmp+rename replacement.

Details (design tradeoffs, incident notes, known deviations) live in [`IMPLEMENTATION.md`](https://github.com/alanzhao0128/dsh-memory-lite/blob/main/IMPLEMENTATION.md).

## Troubleshooting

| Symptom | What to do |
|---|---|
| Nothing happens after installing; the model has no memory tools | **Restart dsh**; check that `dsh plugin --profile web ls` lists the package and that it is in `dsh.profile.bundles` |
| No memory-lite capsule in the header | Refresh the page; the slot lives in the header utilities row (order is configurable) |
| The capsule is red | The last extraction failed: read the `note` of the last line in `~/.agent-memory/sessions/extraction.log` |
| Extraction never fires | Check, in order: extraction mode, window turns, message scope, max messages (0 = nothing is extracted) |
| The log says `no configured model`, or the panel shows 已失效 (stale) | The extraction model was renamed or removed — pick another one |
| Extraction is slow / always `parse-error-recovered` | Reasoning effort is eating the output budget: set it to off |
| Memories land under an unexpected topic | Topics are written by what the tool/extractor passes (`remember(topic=…)`, create decisions, `privatePaths` forcing); check the catalog and the audit log |

## Uninstall

```sh
dsh plugin --profile web remove @alanzhao/dsh-memory-lite
# restart dsh
```

Your memories are not deleted: `~/.agent-memory` is left for you to keep or remove.

## Known limits

- `forget_memory` has no approval gate (the model can soft-delete directly).
- `## Related` auto-maintenance is not implemented.
- No CLI / MCP entry point.
- The browser half (indicator + settings page) needs the web profile's `connection` service; under a headless profile the plugin still loads (tools + extraction work) and simply has no browser surfaces.
- Extraction quality depends on the model you pick; small models produce JSON that needs repair more often.
- The settings-page Memory Vault has no create / delete / rename in v2.3.0; files over 256 KiB are read-only previews.
- `ui.headerOrder` and `extraction.maxConcurrentRequests` are not wired yet (flagged as reserved in Settings).
- After an extraction failure or an in-flight run the pending counter is reset, which can delay retries; with `includeDigest: false` the old digest stays in the checkpoint but is not sent to the model.
- `privatePaths` now also blocks extraction merge/update into public files; `restrictedPaths` supports mid-path `/**/` and `**` globs.

## Changelog

### v2.4.1 (2026-12-23)
- **Organize memories: one confirmation card per proposal**. Write, skip, or comment on each one; comments go back to the model with their item id.
- **A batch can be applied in several passes**: drafts that were not written stay available and can be revised in the same batch; a rollback undoes every pass. Batches written by 2.4.0 remain supported.

### v2.4.0 (2026-12-23)
- **Organize memories**: new `organize_memory` tool (`scan` / `propose` / `apply` / `rollback`) and a "整理记忆" button in the Memory Vault. Drafting and writing are separate; the plugin itself asks for confirmation before writing or rolling back; batch backups, revision checks, lost-literal comparison, per-item rollback.
- **Configuration**: new `organize.verification` (default `local`) and `organize.instructions` (default empty), both editable in Settings.
- **Extraction**: sessions that organized are no longer extracted from.
- **Prompts and tool descriptions**: example topics and paths are now neutral instead of user-specific.
- **Store**: new `runExclusive` (multi-file operations inside the write queue); two same-named files deleted within one millisecond no longer overwrite each other in `.trash/`.

### v2.3.0 (2026-12-21)
- **Settings-page Memory Vault**: new `/api/memory-files/list|read|save` RPCs and a "设置 | 记忆库" two-tab settings page; single-column list → detail with search / topic filter, safe Markdown preview (plain React elements, no `dangerouslySetInnerHTML`) and `<pre>` raw view; hand-edit whole raw Markdown plus a separate summary field (`keep` / `set`, clears `⚠stale`); `AGENTS.md` editable, `_index.md` read-only; SHA-256 revision CAS with reload-latest or `force` overwrite on conflict; pre-save `.history/` snapshots; 256 KiB per-file cap; **the manual editor is not gated by `hidePrivate` / restricted rules** (model-side gates unchanged).
- **Store**: new `listVaultFiles` / `readVaultFile` / `saveVaultFile` (all inside the single `MutationQueue`, with a lock-free `applySummaryVerdictNow` extracted to avoid re-entrant deadlock); `resolve()` rejects `_index.md` and top-level topic-less paths; structural warnings never rewrite the body; `AGENTS.md` snapshots go to `.history/AGENTS.md/`.
- **P0 security / compatibility fixes**: `matchPathPattern` resolves mid-pattern `/**/` and `**` with a single token pass (no more fail-open misses); `privatePaths` forcing now covers extraction merge/update; `applyExtraction` no longer returns early when booted with `mode: off` (hot-switching to incremental works); `extraction.includeDigest` wired; CJK `extractKeywords` uses 2-grams; invalid live config updates are caught; `remember` strips a trailing `.md` from the title; the reasoning-effort dropdown uses `selectedRoute` (fixes lost options with a custom route).
- Tests 191 → 220 (new host vault/RPC, regression and client UI tests).
- Compatibility: verified on DSH 0.3.0-rc.4 (Desktop).

### v2.2.0 (2026-12-13)
- **Full dsh 0.3.0-rc.1 compatibility (backward compatible with dsh ≥ 0.1.5)**:
  - **PTC root & `dsh-tool-exec-host` support**: fixed silent skipping of L0 catalog and global charter injection under PTC tool roots (`run_code`) and execution-host wrapped copies (following the `origin` chain), while preserving `restrict` / same-name shadow filtering under native roots.
  - **Execution-host isolation & concurrency safety**: all 5 memory tools declare `host: 'independent'` so they run cleanly under any execution-host selection; read-only tools (`read_memory` / `search_memory`) opt into `isConcurrencySafe`, while write/delete tools stay exclusive.
  - **Immediate `modelSelection` privacy gating**: `agent/pre-step` reads `modelSelection.provider` (falling back to `agent.model.current()`) immediately on the step, and `trustForExec` checks both the current request provider and the next-step selected provider so mid-session switches enforce `private/` isolation without a 1-step lag; `applyCatalogDecision` preserves `startsRequestSeries` and other decision fields.
  - **Async `readEvents()` & client specifier alignment**: migrated session history reads to async `readEvents()` (with `snapshotEvents()` / `events` fallbacks), removed deleted `dsh-settings` type imports, widened `header.origin`, and updated browser `Tooltip` loading to prefer `@deepseek-ai/dsh-client-ui-primitives/client` with fallback.

### v2.1.0 (2026-11-30)
- **Default global charter**: on first catalog injection into a fresh vault, if `<root>/AGENTS.md` does not exist, a generic default is written (communication principles + plan-before-acting / destructive-action guardrails; template at [`docs/AGENTS.default.md`](docs/AGENTS.default.md)). It **never overwrites an existing file**; a `.charter-seeded` marker is left so deleting or emptying AGENTS.md later does not bring it back. A write failure never breaks the session.
- **Windows privacy path matching fix**: `restrictedPaths` / `privatePaths` are now case-insensitive on Windows (drive letter and directory names), `\` and `/` are interchangeable, and a drive-less pattern (e.g. `/work/acme/**`) matches on any drive. Previously a drive/case mismatch with the config missed the rule, and a miss **fails open** (the session is treated as unrestricted). macOS / Linux behaviour is unchanged (still case-sensitive). `matchPathPattern` gained an injectable `platform` argument.
- On Windows, prefer drive-qualified patterns (`C:\Users\me\Documents\work\**`) or `~/...` for privacy paths.

### v2.0.0 (2026-11-24)
- **Catalog summaries can no longer silently go stale (hard guarantee)**: every body change gets one explicit summary judgement (`keep` or new text); a failed judgement leaves a visible `⚠stale` marker.
- **Breaking — tool parameters**: `remember` and `update_memory` gain a **required** `summary` parameter (a one-line catalog summary, or `"keep"`). A missing/blank value throws before any write; `remember` cannot pass `keep` when it creates a new file. Callers/prompts built against the old parameter set must be updated. Results gain `summary: { before?, after, action: 'kept' | 'changed' }` and an `Index summary:` render line.
- **Implicit extraction**: `update` decisions and reconcile patches must carry `summary` (`keep` / new text), and the reconcile prompt gets a "Current catalog summary" section; a missing judgement triggers one extra re-summarize LLM call (`resummarize`), and if that fails the summary is flagged `⚠stale` — a missing summary never rejects or rolls back the body write. Append paths (merge without reconcile / reconcile fallback / create colliding with an existing file) always re-summarize.
- New metrics `summaryResummarized` / `summaryStaleMarked` (`extraction.log`); failed re-summarizes land in `failed-answers.log` (`stage: "summary"`).
- New `src/summary.ts` and `MemoryStore.readIndexEntry` / `applySummaryVerdict` / `markIndexStale` (all serialized through the mutation queue); `appendCurrent` now resolves whether the body changed.

### v1.0.0 (2026-11-22)
- **Unified Topic Vault**: replaces directory-hashed `peers/` and `sharing.mounts` with one human-readable `~/.agent-memory/memories/<topic>/` tree so cross-directory tasks and cross-topic links (e.g. insurance ↔ health) connect with zero manual sharing rules.
- **Adaptive two-tier L0 catalog (KV-cache friendly)**: expands all visible memories under `index.maxTokens` (default `3500`), and seamlessly switches to `preferences/` + auto-learned `topic-affinity.json` hot topics + 1-line collapsed Topic Map above the cap, pinning per-session hot order to protect prompt cache.
- **Hard trust-boundary gate (`privacy`)**: adds a `private/<subtopic>` namespace enforced across L0 injection, all 5 tools, and background extraction (checking both session and extraction model providers) via `hidePrivate`, `restrictedProviders`, `restrictedPaths`, and optional `privatePaths` safety nets.
- **Tool upgrades**: `read_memory("<topic>/")` lists entries of collapsed topics; `search_memory(query, topic?)` searches filenames, summaries, and bodies with optional topic filtering; checkpoints & logs consolidate under `~/.agent-memory/sessions/`.

### v0.5.2 (2026-11-21)
- **Collapse stacked bullets**: incoming lines with stacked markers (`- - x`, `  - * x`, `1. - x`) keep only the first marker (→ `- x` / `  - x` / `1. x`); negative numbers like `-1` and `- 1. step` are untouched. Applies to merge / create / update and reconcile patch insert / append.
- **Drop empty entries**: marker-only lines (`-`, `- -`, `* `, `1.`) are no longer written; previously a lone `-` became `- -`. `lineKey` now treats them as empty too.
- Existing nested lines are left as they are (no automatic rewrite). Thanks to #1 for the root-cause analysis and #2 for the approach.

### v0.5.1 (2026-11-15)
- **Higher extraction output budget & truncation guard**: bumped `EXTRACTION_MAX_TOKENS` from `4096` to `32768` so reasoning models and the `reconcile` pass do not exhaust the budget on heavier windows; `collectStream` now also rejects `finish.kind === 'max-tokens'` as an explicit `llm-error` instead of letting truncated JSON enter tolerant parsing or repair.

### v0.5.0 (2026-11-13)
- **No more nested bullets**: lines that already carry `-` / `1.` / `#` / table / indentation keep their shape; only plain lines get a `- `. Duplicate detection now ignores list markers.
- **Capped History**: only the newest `history.maxEntries` lines survive, each truncated; the full previous file goes to `peers/{peer}/.history/` (never searched or injected), pruned by `history.archiveKeep`.
- **Stable catalog summaries**: `create` asks the extractor for a one-sentence `summary`; `merge` / `remember` appends no longer overwrite an existing summary; `update` may carry a new one.
- **Reconcile**: merge / update / create onto an existing file costs one extra LLM call in which the model sees the file's numbered lines and answers with line edits or noop; a rejected patch or failed call falls back to append (with reconcile on, an update is no longer a blind whole-file replace). Turn off with `extraction.reconcile: false`.
- Audit entries and `extraction.log` gain the outcomes `patch` / `noop`, plus a `reconcileFallback` field when reconcile gave up.

### v0.4.1
- **DSH 0.2.1-rc.2 Specification & Engines Alignment**: Declared `"engines": { "dsh": ">=0.1.2-rc.1" }` in `package.json`, adhering to the official priority evaluation of `engines.dsh`.
- **Fixed Volatile Reference Validation Bug**: Resolved `ValidationError` during `installSettingsCompat` by cleanly unwrapping volatile references with `unwrapConfig`.
- **L0 Catalog Category Priority & Anti-Truncation**: Enforced stable output priority in `renderIndex` (`preferences -> entities -> experiences -> events`) and expanded default `index.maxTokens` to 2000, preventing core rules and assets from being dropped by token budgets.
- **Triple Gate for Background Extraction**: Overhauled `extractionSystem` with a strict negative exclusion list, 30-day durability test, and aggressive merge requirement to eliminate over-extraction and memory fragmentation.

## Development

```sh
npm install
npm run build     # tsc -> lib/
npm test          # node:test + tsx, including a real Loader boot smoke test
```

## License

MIT
