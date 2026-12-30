# Changelog

English | [简体中文](CHANGELOG.md)

## v2.4.4 (2026-12-30)
- **Fixed a failed extraction write**: when creating a memory, the extraction model sometimes put a file path into `topic` (e.g. `g7/foo.md`), which failed the whole run with `apply-error`. The topic directory is now recovered; the file name still comes from the title.

## v2.4.3 (2026-12-28)
- **DSH 0.4 compatibility**: Changed the `timer` service key in `inject` to `std:timer` (the `ctx.timeout()` helpers still work), updated `engines.dsh` to `^0.4.0-rc.1`, and removed the removed client dependency declaration `@deepseek-ai/dsh-client-runtime`. Fixes the plugin never activating on DSH 0.4, which made the L0 catalog injection and all memory tools disappear.
- **Status tooltip**: the no-runs-yet incremental extractor now reads “等待提取” in Chinese and `ready to extract` in English, instead of the old wording that sounded like an error.

## v2.4.2 (2026-12-23)
- **Docs**: rewrote both READMEs, replaced the UI screenshots, corrected outdated defaults and leftover peer notes, and moved the changelog into its own file. No functional changes.

## v2.4.1 (2026-12-23)
- **Organize memories: one confirmation card per proposal**. Write, skip, or comment on each one; comments go back to the model with their item id.
- **A batch can be applied in several passes**: drafts that were not written stay available and can be revised in the same batch; a rollback undoes every pass. Batches written by 2.4.0 remain supported.

## v2.4.0 (2026-12-23)
- **Organize memories**: new `organize_memory` tool (`scan` / `propose` / `apply` / `rollback`) and a "整理记忆" button in the Memory Vault. Drafting and writing are separate; the plugin itself asks for confirmation before writing or rolling back; batch backups, revision checks, lost-literal comparison, per-item rollback.
- **Configuration**: new `organize.verification` (default `local`) and `organize.instructions` (default empty), both editable in Settings.
- **Extraction**: sessions that organized are no longer extracted from.
- **Prompts and tool descriptions**: example topics and paths are now neutral instead of user-specific.
- **Store**: new `runExclusive` (multi-file operations inside the write queue); two same-named files deleted within one millisecond no longer overwrite each other in `.trash/`.

## v2.3.0 (2026-12-21)
- **Settings-page Memory Vault**: new `/api/memory-files/list|read|save` RPCs and a "设置 | 记忆库" two-tab settings page; single-column list → detail with search / topic filter, safe Markdown preview (plain React elements, no `dangerouslySetInnerHTML`) and `<pre>` raw view; hand-edit whole raw Markdown plus a separate summary field (`keep` / `set`, clears `⚠stale`); `AGENTS.md` editable, `_index.md` read-only; SHA-256 revision CAS with reload-latest or `force` overwrite on conflict; pre-save `.history/` snapshots; 256 KiB per-file cap; **the manual editor is not gated by `hidePrivate` / restricted rules** (model-side gates unchanged).
- **Store**: new `listVaultFiles` / `readVaultFile` / `saveVaultFile` (all inside the single `MutationQueue`, with a lock-free `applySummaryVerdictNow` extracted to avoid re-entrant deadlock); `resolve()` rejects `_index.md` and top-level topic-less paths; structural warnings never rewrite the body; `AGENTS.md` snapshots go to `.history/AGENTS.md/`.
- **P0 security / compatibility fixes**: `matchPathPattern` resolves mid-pattern `/**/` and `**` with a single token pass (no more fail-open misses); `privatePaths` forcing now covers extraction merge/update; `applyExtraction` no longer returns early when booted with `mode: off` (hot-switching to incremental works); `extraction.includeDigest` wired; CJK `extractKeywords` uses 2-grams; invalid live config updates are caught; `remember` strips a trailing `.md` from the title; the reasoning-effort dropdown uses `selectedRoute` (fixes lost options with a custom route).
- Tests 191 → 220 (new host vault/RPC, regression and client UI tests).
- Compatibility: verified on DSH 0.3.0-rc.4 (Desktop).

## v2.2.0 (2026-12-13)
- **Full dsh 0.3.0-rc.1 compatibility (backward compatible with dsh ≥ 0.1.5)**:
  - **PTC root & `dsh-tool-exec-host` support**: fixed silent skipping of L0 catalog and global charter injection under PTC tool roots (`run_code`) and execution-host wrapped copies (following the `origin` chain), while preserving `restrict` / same-name shadow filtering under native roots.
  - **Execution-host isolation & concurrency safety**: all 5 memory tools declare `host: 'independent'` so they run cleanly under any execution-host selection; read-only tools (`read_memory` / `search_memory`) opt into `isConcurrencySafe`, while write/delete tools stay exclusive.
  - **Immediate `modelSelection` privacy gating**: `agent/pre-step` reads `modelSelection.provider` (falling back to `agent.model.current()`) immediately on the step, and `trustForExec` checks both the current request provider and the next-step selected provider so mid-session switches enforce `private/` isolation without a 1-step lag; `applyCatalogDecision` preserves `startsRequestSeries` and other decision fields.
  - **Async `readEvents()` & client specifier alignment**: migrated session history reads to async `readEvents()` (with `snapshotEvents()` / `events` fallbacks), removed deleted `dsh-settings` type imports, widened `header.origin`, and updated browser `Tooltip` loading to prefer `@deepseek-ai/dsh-client-ui-primitives/client` with fallback.

## v2.1.0 (2026-11-30)
- **Default global charter**: on first catalog injection into a fresh vault, if `<root>/AGENTS.md` does not exist, a generic default is written (communication principles + plan-before-acting / destructive-action guardrails; template at [`docs/AGENTS.default.md`](docs/AGENTS.default.md)). It **never overwrites an existing file**; a `.charter-seeded` marker is left so deleting or emptying AGENTS.md later does not bring it back. A write failure never breaks the session.
- **Windows privacy path matching fix**: `restrictedPaths` / `privatePaths` are now case-insensitive on Windows (drive letter and directory names), `\` and `/` are interchangeable, and a drive-less pattern (e.g. `/work/acme/**`) matches on any drive. Previously a drive/case mismatch with the config missed the rule, and a miss **fails open** (the session is treated as unrestricted). macOS / Linux behaviour is unchanged (still case-sensitive). `matchPathPattern` gained an injectable `platform` argument.
- On Windows, prefer drive-qualified patterns (`C:\Users\me\Documents\work\**`) or `~/...` for privacy paths.

## v2.0.0 (2026-11-24)
- **Catalog summaries can no longer silently go stale (hard guarantee)**: every body change gets one explicit summary judgement (`keep` or new text); a failed judgement leaves a visible `⚠stale` marker.
- **Breaking — tool parameters**: `remember` and `update_memory` gain a **required** `summary` parameter (a one-line catalog summary, or `"keep"`). A missing/blank value throws before any write; `remember` cannot pass `keep` when it creates a new file. Callers/prompts built against the old parameter set must be updated. Results gain `summary: { before?, after, action: 'kept' | 'changed' }` and an `Index summary:` render line.
- **Implicit extraction**: `update` decisions and reconcile patches must carry `summary` (`keep` / new text), and the reconcile prompt gets a "Current catalog summary" section; a missing judgement triggers one extra re-summarize LLM call (`resummarize`), and if that fails the summary is flagged `⚠stale` — a missing summary never rejects or rolls back the body write. Append paths (merge without reconcile / reconcile fallback / create colliding with an existing file) always re-summarize.
- New metrics `summaryResummarized` / `summaryStaleMarked` (`extraction.log`); failed re-summarizes land in `failed-answers.log` (`stage: "summary"`).
- New `src/summary.ts` and `MemoryStore.readIndexEntry` / `applySummaryVerdict` / `markIndexStale` (all serialized through the mutation queue); `appendCurrent` now resolves whether the body changed.

## v1.0.0 (2026-11-22)
- **Unified Topic Vault**: replaces directory-hashed `peers/` and `sharing.mounts` with one human-readable `~/.agent-memory/memories/<topic>/` tree so cross-directory tasks and cross-topic links (e.g. insurance ↔ health) connect with zero manual sharing rules.
- **Adaptive two-tier L0 catalog (KV-cache friendly)**: expands all visible memories under `index.maxTokens` (default `3500`), and seamlessly switches to `preferences/` + auto-learned `topic-affinity.json` hot topics + 1-line collapsed Topic Map above the cap, pinning per-session hot order to protect prompt cache.
- **Hard trust-boundary gate (`privacy`)**: adds a `private/<subtopic>` namespace enforced across L0 injection, all 5 tools, and background extraction (checking both session and extraction model providers) via `hidePrivate`, `restrictedProviders`, `restrictedPaths`, and optional `privatePaths` safety nets.
- **Tool upgrades**: `read_memory("<topic>/")` lists entries of collapsed topics; `search_memory(query, topic?)` searches filenames, summaries, and bodies with optional topic filtering; checkpoints & logs consolidate under `~/.agent-memory/sessions/`.

## v0.5.2 (2026-11-21)
- **Collapse stacked bullets**: incoming lines with stacked markers (`- - x`, `  - * x`, `1. - x`) keep only the first marker (→ `- x` / `  - x` / `1. x`); negative numbers like `-1` and `- 1. step` are untouched. Applies to merge / create / update and reconcile patch insert / append.
- **Drop empty entries**: marker-only lines (`-`, `- -`, `* `, `1.`) are no longer written; previously a lone `-` became `- -`. `lineKey` now treats them as empty too.
- Existing nested lines are left as they are (no automatic rewrite). Thanks to #1 for the root-cause analysis and #2 for the approach.

## v0.5.1 (2026-11-15)
- **Higher extraction output budget & truncation guard**: bumped `EXTRACTION_MAX_TOKENS` from `4096` to `32768` so reasoning models and the `reconcile` pass do not exhaust the budget on heavier windows; `collectStream` now also rejects `finish.kind === 'max-tokens'` as an explicit `llm-error` instead of letting truncated JSON enter tolerant parsing or repair.

## v0.5.0 (2026-11-13)
- **No more nested bullets**: lines that already carry `-` / `1.` / `#` / table / indentation keep their shape; only plain lines get a `- `. Duplicate detection now ignores list markers.
- **Capped History**: only the newest `history.maxEntries` lines survive, each truncated; the full previous file goes to `peers/{peer}/.history/` (never searched or injected), pruned by `history.archiveKeep`.
- **Stable catalog summaries**: `create` asks the extractor for a one-sentence `summary`; `merge` / `remember` appends no longer overwrite an existing summary; `update` may carry a new one.
- **Reconcile**: merge / update / create onto an existing file costs one extra LLM call in which the model sees the file's numbered lines and answers with line edits or noop; a rejected patch or failed call falls back to append (with reconcile on, an update is no longer a blind whole-file replace). Turn off with `extraction.reconcile: false`.
- Audit entries and `extraction.log` gain the outcomes `patch` / `noop`, plus a `reconcileFallback` field when reconcile gave up.

## v0.4.1
- **DSH 0.2.1-rc.2 Specification & Engines Alignment**: Declared `"engines": { "dsh": ">=0.1.2-rc.1" }` in `package.json`, adhering to the official priority evaluation of `engines.dsh`.
- **Fixed Volatile Reference Validation Bug**: Resolved `ValidationError` during `installSettingsCompat` by cleanly unwrapping volatile references with `unwrapConfig`.
- **L0 Catalog Category Priority & Anti-Truncation**: Enforced stable output priority in `renderIndex` (`preferences -> entities -> experiences -> events`) and expanded default `index.maxTokens` to 2000, preventing core rules and assets from being dropped by token budgets.
- **Triple Gate for Background Extraction**: Overhauled `extractionSystem` with a strict negative exclusion list, 30-day durability test, and aggressive merge requirement to eliminate over-extraction and memory fragmentation.
