/**
 * The organize engine: scan → draft items → apply with a batch backup →
 * rollback. The model only supplies judgement; revision checks, backups, and
 * writes happen here, inside one exclusive store transaction per operation.
 * @module dsh-memory-lite/src/organize/engine
 */

import { randomBytes } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { containWithin } from '../path.js'
import {
  inspectMemoryStructure, normalizeContent, parseMemoryFile, renderMemoryFile, sha256Revision, summaryOf, MAX_VAULT_FILE_BYTES,
  type MemoryStore, type VaultTransaction,
} from '../memory-store.js'
import { isPrivatePath, normalizeTopic, topicOfPath, UNRESTRICTED_TRUST } from '../privacy.js'
import { isStale, stripStale } from '../summary.js'
import type { TrustContext } from '../types.js'
import { analyzeFile, currentKeys, lostLiterals } from './analyze.js'
import {
  EVIDENCE_REQUIRED,
  type ApplyOutcome, type OrganizeBatch, type OrganizeItem, type ProposeInput, type ScanFile, type ScanResult,
} from './types.js'

export const SUGGESTED_FILES = 10
const MAX_LISTED_FILES = 200
const MAX_SHARED_LINES = 20
/** Finished batches kept with their backups. */
export const KEEP_BATCHES = 10
/** Unapplied drafts kept (each scan opens one). */
export const KEEP_DRAFTS = 5
const MAX_SESSIONS = 1000

const BATCH_ID = /^\d{8}T\d{6}-[0-9a-f]{6}$/

/** A request the engine refuses; the message is written for the model. */
export class OrganizeError extends Error {
  override readonly name = 'OrganizeError'
}

const revisionOf = (text: string): string => sha256Revision(Buffer.from(text, 'utf8'))
const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8')
/** Case- and normalization-insensitive identity, matching the least strict file systems. */
const pathKey = (path: string): string => path.normalize('NFC').toLowerCase()
const touched = (item: Pick<OrganizeItem, 'sources' | 'target'>): string[] =>
  [...new Set([...item.sources, ...(item.target === undefined ? [] : [item.target])])]

/** Whether the item's writes are (possibly partly) in the vault. */
const isLive = (item: OrganizeItem): boolean => item.state === 'applied' || item.state === 'applying'

function batchId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15)
  return `${stamp}-${randomBytes(3).toString('hex')}`
}

export class OrganizeEngine {
  constructor(private readonly store: MemoryStore) {}

  private batchDir(id: string): string {
    if (!BATCH_ID.test(id)) throw new OrganizeError(`invalid batch id ${JSON.stringify(id)}`)
    return join(this.store.organizeDir(), id)
  }

  /** Where the drafted full texts of a batch live, for showing to the user. */
  draftsDir(id: string): string {
    return join(this.batchDir(id), 'proposed')
  }

  private async load(id: string): Promise<OrganizeBatch> {
    try {
      return JSON.parse(await this.get(id, 'manifest.json')) as OrganizeBatch
    } catch (error) {
      if (error instanceof OrganizeError) throw error
      throw new OrganizeError(`unknown batch ${JSON.stringify(id)}; run action "scan" first`)
    }
  }

  private async save(batch: OrganizeBatch): Promise<void> {
    await this.put(batch.id, 'manifest.json', JSON.stringify(batch, null, 2) + '\n')
  }

  private async put(id: string, name: string, text: string): Promise<void> {
    await writeFileAtomic(await containWithin(this.batchDir(id), name), text, { mode: 0o600, dirMode: 0o700 })
  }

  private async get(id: string, name: string): Promise<string> {
    return readFile(await containWithin(this.batchDir(id), name), 'utf8')
  }

  /** All readable batches, most recently applied (or, for drafts, created) first. */
  private async batches(): Promise<OrganizeBatch[]> {
    const names = await readdir(this.store.organizeDir()).catch(() => [] as string[])
    const found: OrganizeBatch[] = []
    for (const name of names.filter(n => BATCH_ID.test(n))) {
      const batch = await this.load(name).catch(() => undefined)
      if (batch !== undefined) found.push(batch)
    }
    // By apply time, not by id: a draft applied late must not count as the oldest and lose its backup.
    const time = (batch: OrganizeBatch): string => batch.appliedAt ?? batch.createdAt
    return found.sort((a, b) => time(b).localeCompare(time(a)) || b.id.localeCompare(a.id))
  }

  private async prune(): Promise<void> {
    const all = await this.batches()
    const stale = [
      ...all.filter(b => b.status === 'draft').slice(KEEP_DRAFTS),
      ...all.filter(b => b.status !== 'draft').slice(KEEP_BATCHES),
    ]
    for (const batch of stale) await rm(this.batchDir(batch.id), { recursive: true, force: true })
  }

  // ---- sessions excluded from background extraction ------------------------

  private sessionsPath(): Promise<string> {
    return containWithin(this.store.organizeDir(), 'sessions.json')
  }

  private async sessions(): Promise<string[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(await this.sessionsPath(), 'utf8'))
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }

  /** Whether this session organized memories (and must not be extracted from). */
  async isOrganizingSession(sessionId: string): Promise<boolean> {
    return (await this.sessions()).includes(sessionId)
  }

  /** Exclude a session from background extraction from now on. */
  async markSession(sessionId: string): Promise<void> {
    if (sessionId === '') return
    await this.store.runExclusive(UNRESTRICTED_TRUST, async () => {
      const known = await this.sessions()
      if (known.includes(sessionId)) return
      const next = [...known, sessionId].slice(-MAX_SESSIONS)
      await writeFileAtomic(await this.sessionsPath(), JSON.stringify(next) + '\n', { mode: 0o600, dirMode: 0o700 })
    })
  }

  // ---- scan ----------------------------------------------------------------

  /**
   * Open a draft batch and list candidates. `scope`: `suggested` (default),
   * `all`, a topic, or one file path.
   */
  async scan(rawScope: string | undefined, sessionId: string, trust: TrustContext, now = new Date()): Promise<ScanResult> {
    const scope = (rawScope ?? '').trim() === '' ? 'suggested' : rawScope!.trim()
    return this.store.runExclusive(trust, async (tx) => {
      const paths = await tx.list()
      const index = new Map((await tx.readIndex()).map(entry => [entry.path, entry.summary]))
      const select = this.selector(scope, paths)
      const organized = await this.organizedRevisions()
      const fileKeys = new Set(paths.map(pathKey))

      const seen: Record<string, string> = {}
      const rows: (ScanFile & { score: number })[] = []
      const lineOwners = new Map<string, Set<string>>()
      let totalBytes = 0
      let unchanged = 0
      for (const path of paths) {
        const text = await tx.read(path)
        if (text === undefined) continue
        const revision = revisionOf(text)
        seen[path] = revision
        totalBytes += bytesOf(text)
        for (const key of currentKeys(text)) {
          const owners = lineOwners.get(key) ?? new Set<string>()
          owners.add(path)
          lineOwners.set(key, owners)
        }
        if (!select(path)) continue
        const summary = index.get(path)
        const { score, signals } = analyzeFile(text, { indexed: summary !== undefined, stale: summary !== undefined && isStale(summary) })
        if (scope === 'suggested') {
          if (score === 0) continue
          if (organized.has(`${path}\0${revision}`)) {
            unchanged += 1
            continue
          }
        }
        rows.push({ path, sizeBytes: bytesOf(text), summary: stripStale(summary ?? ''), signals, score })
      }
      rows.sort((a, b) => b.score - a.score || b.sizeBytes - a.sizeBytes || a.path.localeCompare(b.path))
      const listed = rows.slice(0, scope === 'suggested' ? SUGGESTED_FILES : MAX_LISTED_FILES)

      const batch: OrganizeBatch = {
        version: 1, id: batchId(now), sessionId, createdAt: now.toISOString(), status: 'draft', seen, nextId: 1, items: [],
      }
      await this.save(batch)
      await this.prune()
      return {
        batch: batch.id,
        scope,
        files: listed.map(({ score: _score, ...file }) => file),
        totalFiles: paths.length,
        totalBytes,
        unchanged,
        omitted: rows.length - listed.length,
        // An entry that differs only by letter case still names a real file on some disks.
        dangling: [...index.keys()].filter(path => !fileKeys.has(pathKey(path))),
        sharedLines: [...lineOwners]
          .filter(([, owners]) => owners.size > 1)
          .slice(0, MAX_SHARED_LINES)
          .map(([line, owners]) => ({ line: summaryOf(line, 160), paths: [...owners] })),
      }
    })
  }

  private selector(scope: string, paths: readonly string[]): (path: string) => boolean {
    if (scope === 'suggested' || scope === 'all') return () => true
    if (scope.toLowerCase().endsWith('.md')) {
      if (!paths.includes(scope)) throw new OrganizeError(`no memory file ${JSON.stringify(scope)}`)
      return path => path === scope
    }
    const topic = scope.replace(/^\/+|\/+$/g, '')
    const matches = (path: string): boolean => path.startsWith(topic + '/')
    if (topic === '' || !paths.some(matches)) {
      throw new OrganizeError(`scope must be "suggested", "all", an existing topic, or a memory file path; got ${JSON.stringify(scope)}`)
    }
    return matches
  }

  /** `path\0revision` pairs that a past organize produced. */
  private async organizedRevisions(): Promise<Set<string>> {
    const done = new Set<string>()
    for (const batch of await this.batches()) {
      if (batch.status !== 'applied') continue
      for (const item of batch.items) {
        if (item.state === 'applied' && item.target !== undefined) done.add(`${item.target}\0${item.afterRevision}`)
      }
    }
    return done
  }

  // ---- propose -------------------------------------------------------------

  /** Validate and store one draft item. Returns it plus the ids of drafts it replaced. */
  async propose(input: ProposeInput, trust: TrustContext, now = new Date()): Promise<{ item: OrganizeItem; replaced: number[] }> {
    return this.store.runExclusive(trust, async (tx) => {
      const batch = await this.load(input.batch)
      if (batch.status === 'rolled-back') throw new OrganizeError(`batch ${batch.id} was rolled back; run "scan" to start a new one`)
      this.checkChanges(input)
      const { sources, target } = await this.resolvePaths(tx, input, trust)

      const base: Record<string, string | null> = {}
      const texts = new Map<string, string>()
      const reread: string[] = []
      for (const path of [...new Set([...sources, ...(target === undefined ? [] : [target])])]) {
        const text = await tx.read(path)
        base[path] = text === undefined ? null : revisionOf(text)
        if (text === undefined) continue
        texts.set(path, text)
        if (batch.seen[path] !== base[path]) {
          batch.seen[path] = base[path]!
          reread.push(path)
        }
      }
      if (reread.length > 0) {
        await this.save(batch)
        throw new OrganizeError(`changed since it was scanned: ${reread.join(', ')}. Read it again, then propose again.`)
      }

      const after = target === undefined ? undefined : this.renderTarget(input, sources, target, texts, now)
      const before = [...texts.values()]
      const summaryBase = target === undefined ? undefined : (await tx.readIndex()).find(entry => entry.path === target)?.summary ?? null
      if (input.kind === 'rewrite' && currentOf(after!) === currentOf(texts.get(target!)!)
        && input.summary === undefined && (input.title ?? '').trim() === ''
        // Rewriting with the same body is how structure problems and a stale flag get repaired.
        && inspectMemoryStructure(texts.get(target!)!).length === 0 && summaryBase !== null && !isStale(summaryBase!)) {
        throw new OrganizeError('the proposal does not change anything')
      }
      const paths = new Set(touched({ sources, ...(target === undefined ? {} : { target }) }).map(pathKey))
      const replaced = batch.items.filter(item => item.state === 'draft' && touched(item).some(path => paths.has(pathKey(path)))).map(item => item.id)
      const item: OrganizeItem = {
        id: batch.nextId,
        kind: input.kind,
        sources,
        ...(target === undefined ? {} : { target }),
        changes: input.changes,
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...((input.title ?? '').trim() === '' ? {} : { title: input.title!.replace(/\s+/g, ' ').trim() }),
        ...(summaryBase === undefined ? {} : { summaryBase }),
        lost: lostLiterals(before.map(withoutHistory).join('\n'), after === undefined ? '' : withoutHistory(after)),
        bytesBefore: before.reduce((sum, text) => sum + bytesOf(text), 0),
        bytesAfter: after === undefined ? 0 : bytesOf(after),
        base,
        ...(after === undefined ? {} : { afterRevision: revisionOf(after) }),
        state: 'draft',
      }
      if (after !== undefined) await this.put(batch.id, `proposed/${item.id}.md`, after)
      batch.items = [...batch.items.filter(existing => !replaced.includes(existing.id)), item]
      batch.nextId += 1
      await this.save(batch)
      return { item, replaced }
    })
  }

  private checkChanges(input: ProposeInput): void {
    if (input.changes.length === 0) throw new OrganizeError('changes must list at least one entry explaining the edit')
    for (const change of input.changes) {
      if (change.note.trim() === '') throw new OrganizeError('every change needs a non-empty note')
      if (EVIDENCE_REQUIRED.has(change.type) && (change.evidence ?? '').trim() === '') {
        throw new OrganizeError(`a "${change.type}" change needs evidence (a newer statement, a file, or a command result); without it, keep the fact and report it as unverified`)
      }
    }
  }

  private async resolvePaths(
    tx: VaultTransaction, input: ProposeInput, trust: TrustContext,
  ): Promise<{ sources: string[]; target?: string }> {
    const ns = this.store.privateNamespace
    const known = new Set(await tx.list())
    const indexed = new Set((await tx.readIndex()).map(entry => entry.path))
    const sources: string[] = []
    for (const raw of input.paths) {
      const path = raw.trim()
      await tx.normalize(path) // containment and trust
      // Compare the path as given: resolving first would turn a case variant into another, real file.
      const dangling = input.kind === 'delete' && indexed.has(path) && await tx.read(path) === undefined
      if (!known.has(path) && !dangling) throw new OrganizeError(`no memory file ${JSON.stringify(raw)}`)
      if (!sources.includes(path)) sources.push(path)
    }
    if (sources.length === 0) throw new OrganizeError('paths must name at least one memory file')

    if (input.kind === 'delete') return { sources }
    if (input.kind === 'rewrite') {
      if (sources.length !== 1) throw new OrganizeError('rewrite takes exactly one path; use merge for several files')
      if (input.target !== undefined && input.target.trim() !== sources[0]) throw new OrganizeError('rewrite keeps the path; use merge with one path to move or rename')
      return { sources, target: sources[0]! }
    }

    if (input.target === undefined || input.target.trim() === '') throw new OrganizeError('merge needs a target path')
    const target = input.target.trim()
    // A symlink or a differently cased directory would write somewhere other than the path being recorded.
    const canonical = await tx.normalize(target)
    if (canonical !== target) throw new OrganizeError(`target ${JSON.stringify(target)} resolves to ${JSON.stringify(canonical)}; use that path`)
    if (known.has(target)) {
      if (!sources.includes(target)) throw new OrganizeError(`target ${JSON.stringify(target)} already exists; list it in paths too and fold its content in`)
    } else {
      const topic = topicOfPath(target)
      if (normalizeTopic(topic, ns) !== topic) throw new OrganizeError(`illegal topic in target ${JSON.stringify(target)}`)
      if ([...known].some(path => pathKey(path) === pathKey(target))) {
        throw new OrganizeError(`target ${JSON.stringify(target)} differs from an existing file only by letter case`)
      }
      if (trust.forcedPrivateTopic !== undefined && !isPrivatePath(target, ns)) {
        throw new OrganizeError(`new memories from this directory must stay under ${trust.forcedPrivateTopic}/`)
      }
    }
    if (sources.length === 1 && sources[0] === target) throw new OrganizeError('merge needs another source, or a different target; use rewrite for one file')
    // Never let sensitive content leave the private namespace through a merge.
    if (!isPrivatePath(target, ns) && sources.some(path => isPrivatePath(path, ns))) {
      throw new OrganizeError(`content under ${ns}/ cannot be merged into a public file`)
    }
    return { sources, target }
  }

  private renderTarget(
    input: ProposeInput, sources: readonly string[], target: string, texts: ReadonlyMap<string, string>, now: Date,
  ): string {
    const content = normalizeContent((input.content ?? '').replace(/\r\n?/g, '\n'))
    if (content === '') throw new OrganizeError('content must hold the complete new Current section')
    if (/^## /m.test(content)) throw new OrganizeError('content is the Current section only; use ### or deeper for headings inside it')
    const existing = texts.get(target)
    const parsed = parseMemoryFile(foldSections(existing ?? ''))
    const others = sources.filter(path => path !== target).map(path => parseMemoryFile(foldSections(texts.get(path)!)))
    const title = (input.title ?? '').replace(/\s+/g, ' ').trim()
    if (title !== '') parsed.title = title
    if (parsed.title === '') parsed.title = others.find(other => other.title !== '')?.title ?? target.split('/').at(-1)!.replace(/\.md$/i, '')
    const union = (parts: readonly string[]): string => [...new Set(parts.filter(part => part !== ''))].join('\n\n')
    parsed.related = union([parsed.related, ...others.map(other => other.related)])
    parsed.extra = union([parsed.extra, ...others.map(other => other.extra)])
    parsed.current = content
    const day = now.toISOString().slice(0, 10)
    const from = others.length === 0 ? '' : `（并入 ${sources.filter(path => path !== target).join('、')}）`
    parsed.history = this.store.pushHistory(parsed.history, `- ${day}: 整理${from}：${input.changes.map(change => change.note.replace(/\s+/g, ' ').trim()).join('；')}`)
    // Merged files may each bring a section of the same name; a repeated heading would lose content on the next edit.
    const text = foldSections(renderMemoryFile(parsed))
    if (bytesOf(text) > MAX_VAULT_FILE_BYTES) throw new OrganizeError(`the result exceeds ${MAX_VAULT_FILE_BYTES} bytes`)
    if (existing === undefined && input.summary === undefined) throw new OrganizeError('a new target file needs a catalog summary')
    return text
  }

  // ---- apply ---------------------------------------------------------------

  /** The drafted items for the given ids, checked against the caller's trust. */
  async select(id: string, ids: readonly number[], trust: TrustContext): Promise<OrganizeItem[]> {
    const batch = await this.load(id)
    if (batch.status === 'rolled-back') throw new OrganizeError(`batch ${id} was rolled back; run "scan" to start a new one`)
    const wanted = [...new Set(ids)]
    if (wanted.length === 0) throw new OrganizeError('items must list the ids the user chose')
    return wanted.map((itemId) => {
      const item = batch.items.find(candidate => candidate.id === itemId)
      if (item === undefined || !this.isVisible(item, trust)) {
        throw new OrganizeError(`batch ${id} has no item ${itemId}; it may have been replaced by a newer proposal`)
      }
      if (item.state !== 'draft') throw new OrganizeError(`item ${itemId} is already ${item.state}`)
      return item
    })
  }

  /** Restricted sessions must not even learn that private items exist, so callers report these as missing. */
  private isVisible(item: OrganizeItem, trust: TrustContext): boolean {
    return !trust.restricted || !touched(item).some(path => isPrivatePath(path, this.store.privateNamespace))
  }

  /**
   * Back up everything the items touch, then write them one by one. A batch can
   * be applied in several passes; items left out stay drafts.
   */
  async apply(id: string, ids: readonly number[], trust: TrustContext, now = new Date()): Promise<ApplyOutcome> {
    return this.store.runExclusive(trust, async (tx) => {
      const chosen = new Set((await this.select(id, ids, trust)).map(item => item.id))
      const batch = await this.load(id)
      const items = batch.items.filter(item => chosen.has(item.id))
      const index = new Map((await tx.readIndex()).map(entry => [entry.path, entry.summary]))

      // Everything recoverable first: a failure here leaves the vault untouched.
      const ready: OrganizeItem[] = []
      for (const item of items) {
        const conflict = await this.firstChanged(tx, item, index)
        if (conflict !== undefined) {
          item.state = 'skipped'
          item.reason = `${conflict} changed after the proposal`
          continue
        }
        item.indexBefore = {}
        for (const path of touched(item)) {
          item.indexBefore[path] = index.get(path) ?? null
          const text = await tx.read(path)
          if (text !== undefined) await this.put(id, `before/${item.id}/${path}`, text)
        }
        ready.push(item)
      }
      if (ready.length > 0) {
        batch.status = 'applied'
        batch.appliedAt = now.toISOString()
      }
      await this.save(batch)

      for (const item of ready) {
        item.state = 'applying'
        await this.save(batch)
        try {
          await this.writeItem(tx, batch.id, item)
          item.state = 'applied'
          // The model wrote this text, so a follow-up proposal need not read it again.
          if (item.target !== undefined) batch.seen[item.target] = item.afterRevision!
        } catch (error) {
          item.reason = `write failed: ${error instanceof Error ? error.message : String(error)}`
          const stuck = await this.restore(tx, batch.id, item).catch(e => String(e))
          item.state = stuck === undefined ? 'skipped' : 'applying'
          if (stuck !== undefined) item.reason += `; automatic undo failed (${stuck}), use rollback`
        }
        await this.save(batch)
      }
      await this.prune()
      return { batch: id, items }
    })
  }

  private async firstChanged(tx: VaultTransaction, item: OrganizeItem, index: ReadonlyMap<string, string>): Promise<string | undefined> {
    for (const path of touched(item)) {
      const text = await tx.read(path)
      if ((text === undefined ? null : revisionOf(text)) !== item.base[path]) return path
    }
    if (item.summary !== undefined && (index.get(item.target!) ?? null) !== item.summaryBase) return `the catalog summary of ${item.target}`
    return undefined
  }

  private async writeItem(tx: VaultTransaction, id: string, item: OrganizeItem): Promise<void> {
    const summaries = new Map<string, string | undefined>()
    if (item.target !== undefined) {
      const text = await this.get(id, `proposed/${item.id}.md`)
      if (revisionOf(text) !== item.afterRevision) throw new Error('the stored proposal was modified')
      await tx.write(item.target, text)
      const kept = item.indexBefore?.[item.target]
      item.summaryAfter = item.summary ?? (kept == null ? summaryOf(currentOf(text)) : stripStale(kept))
      summaries.set(item.target, item.summaryAfter)
    }
    for (const path of item.sources) {
      if (path === item.target) continue
      if (item.base[path] !== null) await tx.trash(path)
      summaries.set(path, undefined)
    }
    await tx.setSummaries(summaries)
  }

  // ---- rollback ------------------------------------------------------------

  /** The batch a rollback would undo: the given one, or the latest applied. */
  async rollbackTarget(id: string | undefined, trust: TrustContext): Promise<{ batch: string; appliedAt: string; items: OrganizeItem[] }> {
    const visible = (candidate: OrganizeBatch): boolean => candidate.items.every(item => this.isVisible(item, trust))
    const batch = id === undefined || id.trim() === ''
      ? (await this.batches()).find(candidate => candidate.status === 'applied' && candidate.items.some(isLive) && visible(candidate))
      : await this.load(id.trim())
    if (batch !== undefined && !visible(batch)) throw new OrganizeError(`unknown batch ${JSON.stringify(id)}; run action "scan" first`)
    if (batch === undefined) throw new OrganizeError('there is no applied batch to roll back')
    if (batch.status !== 'applied') throw new OrganizeError(`batch ${batch.id} is ${batch.status}, not applied`)
    const items = batch.items.filter(isLive)
    if (items.length === 0) throw new OrganizeError(`batch ${batch.id} has nothing left to roll back`)
    return { batch: batch.id, appliedAt: batch.appliedAt ?? batch.createdAt, items }
  }

  /** Undo a batch, leaving alone any item whose files changed since. */
  async rollback(id: string, trust: TrustContext): Promise<ApplyOutcome> {
    return this.store.runExclusive(trust, async (tx) => {
      await this.rollbackTarget(id, trust)
      const batch = await this.load(id)
      const items = batch.items.filter(isLive).reverse()
      for (const item of items) {
        const blocked = await this.restore(tx, id, item)
        if (blocked === undefined) {
          item.state = 'rolled-back'
          delete item.reason
        } else {
          item.reason = blocked
        }
        await this.save(batch)
      }
      if (!batch.items.some(isLive)) batch.status = 'rolled-back'
      await this.save(batch)
      return { batch: id, items }
    })
  }

  /** Put one item's files back; returns why not when a file holds newer content. */
  private async restore(tx: VaultTransaction, id: string, item: OrganizeItem): Promise<string | undefined> {
    const paths = touched(item)
    // Check and load everything first so an item is never half restored.
    const restored = new Map<string, string>()
    for (const path of paths) {
      const text = await tx.read(path)
      const revision = text === undefined ? null : revisionOf(text)
      // Finding the original in place is only normal when the write was cut short;
      // after a finished apply it means the user has since changed things back.
      const untouched = item.state === 'applying' && revision === item.base[path]
      if (!untouched && revision !== (path === item.target ? item.afterRevision : null)) return `${path} was changed after organizing`
      if (item.base[path] !== null && revision !== item.base[path]) {
        const backup = await this.get(id, `before/${item.id}/${path}`)
          .catch(() => this.get(id, `before/${path}`)) // layout of 2.4.0 batches
          .catch(() => undefined)
        if (backup === undefined || revisionOf(backup) !== item.base[path]) return `the backup of ${path} is missing or damaged`
        restored.set(path, backup)
      }
    }
    if (item.state === 'applied' && item.target !== undefined) {
      const summary = (await tx.readIndex()).find(entry => entry.path === item.target)?.summary
      if (summary !== item.summaryAfter) return `the catalog summary of ${item.target} was changed after organizing`
    }
    const summaries = new Map<string, string | undefined>()
    for (const path of paths) {
      const backup = restored.get(path)
      if (backup !== undefined) await tx.write(path, backup)
      else if (item.base[path] === null && await tx.read(path) !== undefined) await tx.remove(path)
      summaries.set(path, item.indexBefore?.[path] ?? undefined)
    }
    await tx.setSummaries(summaries)
    return undefined
  }
}

/** Append the bodies of repeated `## ` sections to the first one; other text is returned unchanged. */
function foldSections(text: string): string {
  const parts = text.split(/^(?=## )/m)
  const order: string[] = []
  const bodies = new Map<string, string>()
  let repeated = false
  for (const [index, part] of parts.entries()) {
    const heading = /^## (.+)$/m.exec(part.split('\n', 1)[0]!)
    const key = heading === null ? `\0${index}` : heading[1]!.trim()
    const known = bodies.get(key)
    if (known === undefined) {
      order.push(key)
      bodies.set(key, part)
    } else {
      repeated = true
      bodies.set(key, `${known.trimEnd()}\n${part.split('\n').slice(1).join('\n').trim()}\n\n`)
    }
  }
  return repeated ? order.map(key => bodies.get(key)!).join('').trimEnd() + '\n' : text
}

const currentOf = (text: string): string => parseMemoryFile(text).current

/** History lines are bookkeeping; their literals are not facts to protect. */
function withoutHistory(text: string): string {
  // Works on the raw text: parsing would silently drop duplicated sections, which is exactly what must be reported.
  let inHistory = false
  return text.split('\n').filter((line) => {
    if (/^## /.test(line)) inHistory = /^## History\s*$/.test(line)
    return !inHistory
  }).join('\n')
}
