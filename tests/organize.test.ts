/**
 * organize_memory: scanning, drafting, the confirmation card, batch backups,
 * conflict handling, rollback, privacy, and exclusion from extraction. All
 * memory contents here are fictional.
 * @module dsh-memory-lite/tests/organize
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryStore, parseMemoryFile } from '../src/memory-store.js'
import { resolveConfig } from '../src/config.js'
import { OrganizeEngine, KEEP_BATCHES, KEEP_DRAFTS } from '../src/organize/engine.js'
import { analyzeFile, lostLiterals } from '../src/organize/analyze.js'
import { organizeRules } from '../src/organize/rules.js'
import type { ProposeInput } from '../src/organize/types.js'
import type { MemoryDeps } from '../src/tool-utils.js'
import { applyOrganizeMemoryTool } from '../src/tools/organize-memory.js'
import { extractOnce } from '../src/extract/index.js'
import { UNRESTRICTED_TRUST } from '../src/privacy.js'

const FREE = UNRESTRICTED_TRUST
const HIDDEN = { restricted: true } as const
const APPROVE = '写入'

interface Card { question: string; detail: string; options: { label: string }[] }

async function harness(privacy: Record<string, unknown> = {}, organize: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-organize-'))
  const store = new MemoryStore(root)
  let config = resolveConfig({ root, privacy, organize })
  const engine = new OrganizeEngine(store)
  const deps: MemoryDeps = { config: () => config, store, organize: engine }
  const cards: Card[] = []
  const asks: number[] = []
  let reply: (card: Card) => unknown = () => ({ selected: [APPROVE] })
  const userQuestions = {
    ask: async (request: any) => {
      asks.push(request.questions.length)
      const answers: object[] = []
      for (const question of request.questions) {
        cards.push(question)
        answers.push({ id: question.id, ...(await reply(question)) as object })
      }
      return { answers }
    },
  }
  let definition: any
  const ctx = {
    inject: (_names: string[], fn: (c: unknown) => void) => fn({ userQuestions, tools: { register: (d: any) => { definition = d } } }),
  } as unknown as Context
  applyOrganizeMemoryTool(ctx, deps, () => engine)
  const exec = { agent: { session: { id: 'session-organize', header: {} } }, signal: new AbortController().signal }
  return {
    root, store, engine, deps, cards, asks, definition,
    setReply: (fn: typeof reply) => { reply = fn },
    setPrivacy: (next: Record<string, unknown>) => { config = resolveConfig({ root, privacy: next, organize }) },
    run: async (args: Record<string, unknown>, e: unknown = exec): Promise<string> => (await definition.execute(args, e)).text,
    done: () => rm(root, { recursive: true, force: true }),
  }
}
type Harness = Awaited<ReturnType<typeof harness>>

const abs = (h: Harness, rel: string): string => join(h.root, 'memories', rel)
const body = (h: Harness, rel: string): Promise<string> => readFile(abs(h, rel), 'utf8')

async function add(h: Harness, rel: string, current: string, summary = `summary of ${rel}`): Promise<void> {
  await h.store.writeNewMemory(rel, rel, current)
  await h.store.refreshIndexEntry(rel, summary)
}

/** Every memory file plus index entries, for byte-exact comparison. */
async function snapshot(h: Harness): Promise<{ files: Record<string, string>; index: string[] }> {
  const files: Record<string, string> = {}
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(dir, entry.name), `${prefix}${entry.name}/`)
      else if (entry.name !== '_index.md') files[prefix + entry.name] = await readFile(join(dir, entry.name), 'utf8')
    }
  }
  await walk(join(h.root, 'memories'), '')
  return { files, index: (await h.store.readIndex()).map(e => `${e.path}: ${e.summary}`).sort() }
}

const rewrite = (batch: string, path: string, content: string, extra: Partial<ProposeInput> = {}): ProposeInput =>
  ({ batch, kind: 'rewrite', paths: [path], content, changes: [{ type: 'verbose', note: 'shorter' }], ...extra })

// ---- analysis --------------------------------------------------------------

test('lostLiterals reports vanished URLs, paths, versions, dates, and code; kept ones stay silent', () => {
  const before = 'See https://example.org/docs/a and `run --fast` in /opt/app/bin, host 192.0.2.10, v1.2.3 on 2026-01-02. Keep 1.4'
  assert.deepEqual(lostLiterals(before, before), [])
  assert.deepEqual(
    lostLiterals(before, 'Keep 1.4').sort(),
    ['/opt/app/bin', '192.0.2.10', '2026-01-02', 'https://example.org/docs/a', 'run --fast', 'v1.2.3'].sort(),
  )
  assert.deepEqual(lostLiterals('port 1.2', 'version 1.2.3 and 11.2'), ['1.2'], 'part of a longer number is not a match')
  assert.deepEqual(lostLiterals('v1.2.3-rc.1', 'v1.2.3-rc.10'), ['v1.2.3-rc.1'])
  assert.deepEqual(lostLiterals('macOS/Linux/Windows 与 读写/增删/修改', ''), [], 'slash-separated words are not paths')
  assert.deepEqual(lostLiterals('use `cp /srv/a/b /tmp/x/y`', 'now: cp /srv/a/b /tmp/x/y'), [], 'dropping only the backticks loses nothing')
})

test('analyzeFile scores symptoms and stays at zero for a clean file', () => {
  const clean = '# T\n\n## Current\n- a short and settled fact\n'
  assert.equal(analyzeFile(clean, { indexed: true, stale: false }).score, 0)
  const messy = `# T\n\n## Current\n- ${'x'.repeat(9000)}\n- the very same line twice\n- the very same line twice\n- TODO check this\n`
  const { score, signals } = analyzeFile(messy, { indexed: false, stale: true })
  assert.ok(score > 3)
  assert.equal(signals.length, 6)
})

// ---- rules and configuration ----------------------------------------------

test('rules follow the verification level and append user instructions verbatim', () => {
  const rules = (organize: Record<string, unknown>) => organizeRules(resolveConfig({ organize }).organize)
  assert.match(rules({}), /Verification is LOCAL/)
  assert.doesNotMatch(rules({}), /# User rules/)
  assert.match(rules({ verification: 'off' }), /Verification is OFF/)
  assert.match(rules({ verification: 'remote', instructions: '  - host a.example read-only\n- no restarts ' }), /REMOTE[\s\S]*# User rules\n- host a\.example read-only\n- no restarts$/)
  assert.throws(() => resolveConfig({ organize: { verification: 'always' as never } }), /organize\.verification/)
})

// ---- scan ------------------------------------------------------------------

test('scan suggests only files with symptoms, writes nothing to the vault, and honours scopes', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/big.md', 'fact '.repeat(2000))
    await add(h, 'infra/ok.md', 'a clean little fact')
    await add(h, 'dev/dup.md', 'one identical statement here')
    await add(h, 'dev/dup2.md', 'one identical statement here')
    await h.store.refreshIndexEntry('dev/ghost.md', 'gone')
    const before = await snapshot(h)
    const result = await h.engine.scan(undefined, 's1', FREE)
    assert.deepEqual(result.files.map(f => f.path), ['infra/big.md'])
    assert.deepEqual(result.dangling, ['dev/ghost.md'])
    assert.deepEqual(result.sharedLines[0]!.paths, ['dev/dup.md', 'dev/dup2.md'])
    assert.deepEqual(await snapshot(h), before)
    assert.equal((await h.engine.scan('all', 's1', FREE)).files.length, 4)
    assert.deepEqual((await h.engine.scan('dev', 's1', FREE)).files.map(f => f.path).sort(), ['dev/dup.md', 'dev/dup2.md'])
    assert.deepEqual((await h.engine.scan('infra/ok.md', 's1', FREE)).files.map(f => f.path), ['infra/ok.md'])
    await assert.rejects(h.engine.scan('nope', 's1', FREE), /scope must be/)
    await assert.rejects(h.engine.scan('../x.md', 's1', FREE), /no memory file/)
  } finally { await h.done() }
})

// ---- propose ---------------------------------------------------------------

test('claims that a fact is wrong need evidence; malformed proposals are refused', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'infra/b.md', 'gamma')
    const { batch } = await h.engine.scan('all', 's', FREE)
    for (const type of ['conflict', 'outdated', 'incorrect'] as const) {
      await assert.rejects(h.engine.propose(rewrite(batch, 'infra/a.md', '- beta', { changes: [{ type, note: 'n', evidence: ' ' }] }), FREE), /needs evidence/)
    }
    const bad: [Partial<ProposeInput>, RegExp][] = [
      [{ changes: [] }, /at least one entry/],
      [{ content: '' }, /complete new Current/],
      [{ content: '- a\n## Extra\n- b' }, /Current section only/],
      [{ content: '- alpha\n- beta' }, /does not change anything/],
      [{ paths: ['infra/missing.md'] }, /no memory file/],
      [{ paths: ['INFRA/a.md'] }, /no memory file/],
      [{ paths: ['../../etc/x.md'] }, /escapes/],
      [{ paths: [] }, /at least one memory file/],
      [{ paths: ['infra/a.md', 'infra/b.md'] }, /exactly one path/],
      [{ kind: 'merge' }, /needs a target/],
      [{ kind: 'merge', target: 'infra/b.md' }, /already exists; list it/],
      [{ kind: 'merge', target: 'infra/a.md' }, /another source/],
      [{ kind: 'merge', target: 'infra/A.md', summary: 's' }, /letter case|resolves to/],
      [{ kind: 'merge', target: 'infra/new.md' }, /needs a catalog summary/],
      [{ kind: 'merge', target: 'a/b/c.md', summary: 's' }, /topic must be/],
    ]
    for (const [patch, expected] of bad) {
      await assert.rejects(h.engine.propose(rewrite(batch, 'infra/a.md', '- x', patch), FREE), expected, JSON.stringify(patch))
    }
    await assert.rejects(h.engine.propose(rewrite('20260101T000000-abcdef', 'infra/a.md', '- x'), FREE), /unknown batch/)
    await assert.rejects(h.engine.propose(rewrite('../../x', 'infra/a.md', '- x'), FREE), /invalid batch id/)
  } finally { await h.done() }
})

test('a file changed since the scan must be read again before proposing', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.store.appendCurrent('infra/a.md', 'new fact from elsewhere')
    await assert.rejects(h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE), /changed since it was scanned/)
    const { item } = await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    assert.equal(item.id, 1)
  } finally { await h.done() }
})

test('a newer proposal for the same file replaces the older one under a new id', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- one'), FREE)
    const second = await h.engine.propose(rewrite(batch, 'infra/a.md', '- two'), FREE)
    assert.deepEqual([second.item.id, second.replaced], [2, [1]])
    await assert.rejects(h.engine.select(batch, [1], FREE), /no item 1/)
  } finally { await h.done() }
})

test('duplicated sections, which parsing would drop, are reported as lost', async () => {
  const h = await harness()
  try {
    await mkdir(join(h.root, 'memories', 'infra'), { recursive: true })
    await writeFile(abs(h, 'infra/a.md'), '# A\n\n## Current\n- see /opt/first/path\n\n## Current\n- second\n\n## History\n- 2020-01-01: old\n')
    const { batch } = await h.engine.scan('all', 's', FREE)
    const { item } = await h.engine.propose(rewrite(batch, 'infra/a.md', '- short'), FREE)
    assert.deepEqual(item.lost, ['/opt/first/path'], 'history literals do not count')
  } finally { await h.done() }
})

// ---- apply and rollback ----------------------------------------------------

test('rewrite, merge, move, and delete apply together and roll back byte for byte', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta', 'A summary')
    await writeFile(abs(h, 'infra/a.md'), (await body(h, 'infra/a.md')) + '- infra/b.md\n\n## Notes\nkept extra\n')
    await add(h, 'dev/x.md', 'x fact')
    await add(h, 'dev/y.md', 'y fact')
    await add(h, 'dev/misplaced.md', 'belongs to infra')
    await add(h, 'dev/old.md', 'retired service')
    await h.store.refreshIndexEntry('dev/ghost.md', 'gone')
    const before = await snapshot(h)
    const { batch } = await h.engine.scan('all', 's', FREE)
    const change = [{ type: 'duplicate' as const, note: 'same' }]
    const ids = [
      await h.engine.propose(rewrite(batch, 'infra/a.md', '### Now\n- alpha only', { summary: 'A new summary' }), FREE),
      await h.engine.propose({ batch, kind: 'merge', paths: ['dev/x.md', 'dev/y.md'], target: 'dev/x.md', content: '- x and y', changes: change }, FREE),
      await h.engine.propose({ batch, kind: 'merge', paths: ['dev/misplaced.md'], target: 'infra/placed.md', title: 'Placed', content: '- belongs to infra', summary: 'placed', changes: change }, FREE),
      await h.engine.propose({ batch, kind: 'delete', paths: ['dev/old.md'], changes: [{ type: 'outdated', note: 'gone', evidence: 'service list' }] }, FREE),
      await h.engine.propose({ batch, kind: 'delete', paths: ['dev/ghost.md'], changes: change }, FREE),
    ].map(r => r.item.id)
    assert.deepEqual(await snapshot(h), before, 'drafts do not touch the vault')

    const outcome = await h.engine.apply(batch, ids, FREE)
    assert.deepEqual(outcome.items.map(i => i.state), Array(5).fill('applied'))
    const a = parseMemoryFile(await body(h, 'infra/a.md'))
    assert.equal(a.current, '### Now\n- alpha only')
    assert.match(a.related, /infra\/b\.md/)
    assert.match(a.extra, /kept extra/)
    assert.match(a.history, /整理：shorter/)
    assert.match(await body(h, 'infra/placed.md'), /^# Placed\n/)
    const index = new Map((await h.store.readIndex()).map(e => [e.path, e.summary]))
    assert.deepEqual([...index.keys()].sort(), ['dev/x.md', 'infra/a.md', 'infra/placed.md'])
    assert.equal(index.get('infra/a.md'), 'A new summary')
    assert.equal(index.get('dev/x.md'), 'summary of dev/x.md', 'no summary given keeps the present one')
    const day = (await readdir(join(h.root, '.trash')))[0]!
    assert.equal((await readdir(join(h.root, '.trash', day))).length, 3, 'retired files also stay in the trash')

    const undone = await h.engine.rollback(batch, FREE)
    assert.ok(undone.items.every(i => i.state === 'rolled-back'))
    assert.deepEqual(await snapshot(h), before)
    await assert.rejects(h.engine.rollbackTarget(undefined, FREE), /no applied batch/)
  } finally { await h.done() }
})

test('files changed after the proposal are skipped; the rest still applies', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'infra/b.md', 'gamma\ndelta')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await h.engine.propose(rewrite(batch, 'infra/b.md', '- gamma'), FREE)
    await h.store.appendCurrent('infra/a.md', 'late extraction')
    const outcome = await h.engine.apply(batch, [1, 2], FREE)
    assert.deepEqual(outcome.items.map(i => i.state), ['skipped', 'applied'])
    assert.match(outcome.items[0]!.reason!, /infra\/a\.md changed/)
    assert.match(await body(h, 'infra/a.md'), /late extraction/)
  } finally { await h.done() }
})

test('rollback keeps content written after organizing and restores the rest', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'infra/b.md', 'gamma\ndelta')
    const original = await body(h, 'infra/b.md')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await h.engine.propose(rewrite(batch, 'infra/b.md', '- gamma'), FREE)
    await h.engine.apply(batch, [1, 2], FREE)
    await h.store.appendCurrent('infra/a.md', 'newer fact')
    const outcome = await h.engine.rollback(batch, FREE)
    const byId = new Map(outcome.items.map(i => [i.id, i]))
    assert.equal(byId.get(1)!.state, 'applied')
    assert.match(byId.get(1)!.reason!, /changed after organizing/)
    assert.equal(byId.get(2)!.state, 'rolled-back')
    assert.match(await body(h, 'infra/a.md'), /newer fact/)
    assert.equal(await body(h, 'infra/b.md'), original)
  } finally { await h.done() }
})

test('a write failure undoes that item and leaves the others applied', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'dev/b.md', 'gamma\ndelta')
    const original = await body(h, 'dev/b.md')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await h.engine.propose({ batch, kind: 'merge', paths: ['dev/b.md'], target: 'dev/c.md', content: '- gamma', summary: 'c', changes: [{ type: 'verbose', note: 'n' }] }, FREE)
    // The target gets written, then retiring the source fails.
    await rm(join(h.root, '.trash'), { recursive: true, force: true })
    await writeFile(join(h.root, '.trash'), 'not a directory')
    const outcome = await h.engine.apply(batch, [1, 2], FREE)
    assert.deepEqual(outcome.items.map(i => i.state), ['applied', 'skipped'])
    assert.match(outcome.items[1]!.reason!, /write failed/)
    assert.equal(await body(h, 'dev/b.md'), original)
    assert.equal(await h.store.fileExists('dev/c.md'), false)
  } finally { await h.done() }
})

test('a crash in the middle of an item is recoverable by rollback', async () => {
  const h = await harness()
  try {
    await add(h, 'dev/x.md', 'x fact')
    await add(h, 'dev/y.md', 'y fact')
    const before = await snapshot(h)
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose({ batch, kind: 'merge', paths: ['dev/x.md', 'dev/y.md'], target: 'dev/x.md', content: '- both', changes: [{ type: 'duplicate', note: 'n' }] }, FREE)
    await h.engine.apply(batch, [1], FREE)
    // Rewind to the instant after the target write: source still there, item marked in flight.
    const manifestPath = join(h.root, '.organize', batch, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.items[0].state = 'applying'
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(abs(h, 'dev/y.md'), before.files['dev/y.md']!)
    const outcome = await new OrganizeEngine(new MemoryStore(h.root)).rollback(batch, FREE)
    assert.equal(outcome.items[0]!.state, 'rolled-back')
    assert.deepEqual(await snapshot(h), before)
  } finally { await h.done() }
})

test('a failing backup aborts before anything is written', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root ignores permissions')
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    const before = await snapshot(h)
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    const dir = join(h.root, '.organize', batch)
    await chmod(dir, 0o500)
    await assert.rejects(h.engine.apply(batch, [1], FREE))
    await chmod(dir, 0o700)
    assert.deepEqual(await snapshot(h), before)
  } finally { await h.done() }
})

test('files organized before are not suggested again until they change', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', `${'long '.repeat(3000)}\nTODO`)
    const first = await h.engine.scan(undefined, 's', FREE)
    await h.engine.propose(rewrite(first.batch, 'infra/a.md', `- ${'still long '.repeat(1000)}`), FREE)
    await h.engine.apply(first.batch, [1], FREE)
    const second = await h.engine.scan(undefined, 's', FREE)
    assert.deepEqual([second.files.length, second.unchanged], [0, 1])
    assert.equal((await h.engine.scan('infra/a.md', 's', FREE)).files.length, 1, 'asking for it by name still works')
    await h.store.appendCurrent('infra/a.md', 'news')
    assert.equal((await h.engine.scan(undefined, 's', FREE)).files.length, 1)
  } finally { await h.done() }
})

test('old drafts and finished batches are pruned separately', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'v0')
    let clock = Date.UTC(2026, 0, 1)
    const tick = (): Date => new Date(clock += 60_000)
    for (let n = 1; n <= KEEP_BATCHES + 2; n += 1) {
      const { batch } = await h.engine.scan('all', 's', FREE, tick())
      await h.engine.propose(rewrite(batch, 'infra/a.md', `- v${n}`), FREE)
      await h.engine.apply(batch, [1], FREE)
    }
    for (let n = 0; n < KEEP_DRAFTS + 3; n += 1) await h.engine.scan('all', 's', FREE, tick())
    const names = (await readdir(join(h.root, '.organize'))).filter(name => name !== 'sessions.json')
    assert.equal(names.length, KEEP_BATCHES + KEEP_DRAFTS)
  } finally { await h.done() }
})

test('a draft applied after many newer batches keeps its backup', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/old.md', 'alpha\nbeta')
    await add(h, 'infra/a.md', 'v0')
    let clock = Date.UTC(2026, 0, 1)
    const tick = (): Date => new Date(clock += 60_000)
    const early = await h.engine.scan('all', 's', FREE, tick())
    await h.engine.propose(rewrite(early.batch, 'infra/old.md', '- alpha'), FREE)
    for (let n = 1; n <= KEEP_BATCHES + 1; n += 1) {
      const { batch } = await h.engine.scan('all', 's', FREE, tick())
      await h.engine.propose(rewrite(batch, 'infra/a.md', `- v${n}`), FREE)
      await h.engine.apply(batch, [1], FREE, tick())
    }
    await h.engine.apply(early.batch, [1], FREE, tick())
    assert.equal((await h.engine.rollbackTarget(undefined, FREE)).batch, early.batch, 'latest means latest applied')
    await h.engine.rollback(early.batch, FREE)
    assert.match(await body(h, 'infra/old.md'), /beta/)
  } finally { await h.done() }
})

test('rollback does not revive memories the user deleted after organizing', async () => {
  const h = await harness()
  try {
    await add(h, 'dev/a.md', 'a fact')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose({ batch, kind: 'merge', paths: ['dev/a.md'], target: 'infra/a.md', content: '- a fact', summary: 'a', changes: [{ type: 'verbose', note: 'n' }] }, FREE)
    await h.engine.apply(batch, [1], FREE)
    await h.store.softDelete('infra/a.md')
    await h.store.removeIndexEntry('infra/a.md')
    const { items } = await h.engine.rollback(batch, FREE)
    assert.match(items[0]!.reason!, /changed after organizing/)
    assert.deepEqual(await snapshot(h), { files: {}, index: [] })
  } finally { await h.done() }
})

test('a damaged backup blocks the whole item instead of restoring half of it', async () => {
  const h = await harness()
  try {
    await add(h, 'dev/x.md', 'x fact')
    await add(h, 'dev/y.md', 'y fact')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose({ batch, kind: 'merge', paths: ['dev/x.md', 'dev/y.md'], target: 'dev/x.md', content: '- both', changes: [{ type: 'duplicate', note: 'n' }] }, FREE)
    await h.engine.apply(batch, [1], FREE)
    const organized = await snapshot(h)
    await writeFile(join(h.root, '.organize', batch, 'before', '1', 'dev', 'y.md'), 'damaged')
    const { items } = await h.engine.rollback(batch, FREE)
    assert.match(items[0]!.reason!, /backup of dev\/y\.md is missing or damaged/)
    assert.deepEqual(await snapshot(h), organized)
  } finally { await h.done() }
})

test('catalog summaries edited in the meantime are not overwritten', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'infra/b.md', 'gamma\ndelta')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha', { summary: 'model summary' }), FREE)
    await h.engine.propose(rewrite(batch, 'infra/b.md', '- gamma'), FREE)
    await h.store.refreshIndexEntry('infra/a.md', 'hand-written')
    const applied = await h.engine.apply(batch, [1, 2], FREE)
    assert.deepEqual(applied.items.map(i => i.state), ['skipped', 'applied'])
    await h.store.refreshIndexEntry('infra/b.md', 'hand-written too')
    assert.match((await h.engine.rollback(batch, FREE)).items[0]!.reason!, /catalog summary/)
    assert.deepEqual((await snapshot(h)).index, ['infra/a.md: hand-written', 'infra/b.md: hand-written too'])
  } finally { await h.done() }
})

test('a catalog entry that differs only by letter case never leads to deleting the real file', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha')
    await h.store.refreshIndexEntry('infra/A.md', 'case variant')
    const { batch, dangling } = await h.engine.scan('all', 's', FREE)
    assert.deepEqual(dangling, [])
    // Refused where the disk ignores case; elsewhere only the catalog entry goes.
    await h.engine.propose({ batch, kind: 'delete', paths: ['infra/A.md'], changes: [{ type: 'duplicate', note: 'n' }] }, FREE)
      .then(() => h.engine.apply(batch, [1], FREE), (error: Error) => assert.match(error.message, /no memory file/))
    assert.match(await body(h, 'infra/a.md'), /alpha/)
  } finally { await h.done() }
})

test('a merge target reached through a symlink is refused', async () => {
  const h = await harness()
  try {
    await add(h, 'dev/x.md', 'x fact')
    await add(h, 'dev/existing.md', 'must survive')
    await mkdir(join(h.root, 'memories', 'infra'), { recursive: true })
    await symlink(abs(h, 'dev/existing.md'), abs(h, 'infra/link.md'))
    const { batch } = await h.engine.scan('all', 's', FREE)
    await assert.rejects(h.engine.propose({ batch, kind: 'merge', paths: ['dev/x.md'], target: 'infra/link.md', content: '- x', summary: 's', changes: [{ type: 'duplicate', note: 'n' }] }, FREE), /resolves to "dev\/existing\.md"/)
    assert.match(await body(h, 'dev/existing.md'), /must survive/)
  } finally { await h.done() }
})

test('merging files that share a custom section keeps both bodies through later edits', async () => {
  const h = await harness()
  try {
    for (const [rel, note] of [['dev/x.md', 'first note'], ['dev/y.md', 'second note']] as const) {
      await add(h, rel, 'some fact')
      await writeFile(abs(h, rel), `${(await body(h, rel)).trimEnd()}\n\n## Notes\n${note}\n`)
    }
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose({ batch, kind: 'merge', paths: ['dev/x.md', 'dev/y.md'], target: 'dev/x.md', content: '- some fact', changes: [{ type: 'duplicate', note: 'n' }] }, FREE)
    await h.engine.apply(batch, [1], FREE)
    await h.store.appendCurrent('dev/x.md', 'a later fact')
    const text = await body(h, 'dev/x.md')
    assert.equal(text.match(/^## Notes$/gm)?.length, 1)
    assert.match(text, /first note[\s\S]*second note/)
  } finally { await h.done() }
})

test('rewriting with the same body still repairs a stale flag or broken structure', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha')
    await h.store.markIndexStale('infra/a.md', 'x')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await h.engine.apply(batch, [1], FREE)
    assert.equal((await h.store.readIndexEntry('infra/a.md'))!.summary, 'summary of infra/a.md')
  } finally { await h.done() }
})

test('organizing interleaves with other writers without deadlock or lost writes', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    await add(h, 'infra/b.md', 'gamma')
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await Promise.all([
      h.engine.apply(batch, [1], FREE),
      h.store.appendCurrent('infra/a.md', 'concurrent fact'),
      h.store.appendCurrent('infra/b.md', 'another fact'),
      h.engine.scan('all', 's2', FREE),
      h.engine.markSession('s3'),
    ])
    assert.match(await body(h, 'infra/a.md'), /concurrent fact/)
    assert.match(await body(h, 'infra/b.md'), /another fact/)
  } finally { await h.done() }
})

// ---- privacy ---------------------------------------------------------------

test('private memories stay invisible and untouchable in restricted sessions, and never merge into public files', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'public one')
    await add(h, 'private/health/p.md', 'secret one')
    const hidden = await h.engine.scan('all', 's', HIDDEN)
    assert.deepEqual([hidden.files.map(f => f.path), hidden.totalFiles, hidden.dangling], [['infra/a.md'], 1, []])
    await assert.rejects(h.engine.propose(rewrite(hidden.batch, 'private/health/p.md', '- x'), HIDDEN), /private namespace/)

    const { batch } = await h.engine.scan('all', 's', FREE)
    await assert.rejects(h.engine.propose({ batch, kind: 'merge', paths: ['private/health/p.md', 'infra/a.md'], target: 'infra/a.md', content: '- x', changes: [{ type: 'duplicate', note: 'n' }] }, FREE), /cannot be merged into a public file/)
    await h.engine.propose(rewrite(batch, 'private/health/p.md', '- shorter secret'), FREE)
    await assert.rejects(h.engine.apply(batch, [1], HIDDEN), /has no item 1/, 'worded like an item that never existed')
    await h.engine.apply(batch, [1], FREE)
    await assert.rejects(h.engine.rollback(batch, HIDDEN), /unknown batch/)
    await assert.rejects(h.engine.rollbackTarget(undefined, HIDDEN), /no applied batch/)

    // An older public batch stays reachable behind the hidden one.
    const later = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(later.batch, 'infra/a.md', '- public'), FREE)
    await h.engine.apply(later.batch, [1], FREE, new Date(0))
    assert.equal((await h.engine.rollbackTarget(undefined, HIDDEN)).batch, later.batch)
    assert.equal((await h.engine.rollbackTarget(undefined, FREE)).batch, batch)
  } finally { await h.done() }
})

// ---- tool and card ---------------------------------------------------------

async function drafted(h: Harness): Promise<string> {
  await add(h, 'infra/a.md', 'alpha at /opt/one/two\nbeta')
  const batch = /^Batch: (\S+)/.exec(await h.run({ action: 'scan', scope: 'all' }))![1]!
  await h.run({ action: 'propose', batch, kind: 'rewrite', paths: ['infra/a.md'], content: '- beta', summary: 'only beta', changes: [{ type: 'outdated', note: '服务已下线', evidence: '列表里没有它' }] })
  return batch
}

test('apply shows a card built from the drafts and writes only on the approve option', async () => {
  const h = await harness()
  try {
    const batch = await drafted(h)
    const before = await snapshot(h)
    for (const answer of [{ selected: ['跳过'] }, { selected: [] }, { selected: [], custom: '先等等' }, { selected: [APPROVE], custom: '但别删第一条' }]) {
      h.setReply(() => answer)
      const text = await h.run({ action: 'apply', batch, items: [1] })
      assert.match(text, /^Nothing was written/)
      if (answer.custom !== undefined) assert.ok(text.includes(answer.custom))
      assert.deepEqual(await snapshot(h), before)
    }
    const card = h.cards[0]!
    assert.match(card.question, /重写 `infra\/a\.md`（第 1 项/)
    assert.match(card.detail, /过时：服务已下线（依据：列表里没有它）/)
    assert.match(card.detail, /写入后的全文：`.*\/proposed\/1\.md`/)
    assert.match(card.detail, /目录摘要改为：only beta/)
    assert.match(card.detail, /不再保留的信息：`\/opt\/one\/two`/)

    h.setReply(() => ({ selected: [APPROVE] }))
    assert.match(await h.run({ action: 'apply', batch, items: [1] }), /item 1 rewrite infra\/a\.md: applied/)
    h.setReply(() => ({ selected: ['回滚'] }))
    assert.match(await h.run({ action: 'rollback' }), /rolled-back/)
    assert.deepEqual(await snapshot(h), before)
  } finally { await h.done() }
})

test('each proposal gets its own card; approved ones apply, commented and skipped ones stay drafts', async () => {
  const h = await harness()
  try {
    for (const name of ['a', 'b', 'c']) await add(h, `infra/${name}.md`, `keep ${name}\ndrop ${name}`)
    const before = await snapshot(h)
    const batch = /^Batch: (\S+)/.exec(await h.run({ action: 'scan', scope: 'all' }))![1]!
    const propose = (path: string, content: string) => h.run({ action: 'propose', batch, kind: 'rewrite', paths: [path], content, summary: 'keep', changes: [{ type: 'verbose', note: 'n' }] })
    for (const name of ['a', 'b', 'c']) await propose(`infra/${name}.md`, `- keep ${name}`)
    h.setReply(card => card.question.includes('a.md') ? { selected: [APPROVE] } : card.question.includes('b.md') ? { selected: [], custom: '保留 drop b' } : { selected: ['跳过'] })
    const text = await h.run({ action: 'apply', batch, items: [1, 2, 3] })
    assert.deepEqual(h.asks, [3], 'one request, one card per item')
    assert.match(text, /item 1 rewrite infra\/a\.md: applied/)
    assert.match(text, /commented[^\n]*\n- item 2 rewrite infra\/b\.md: 保留 drop b\n/)
    assert.match(text, /Skipped by the user[^\n]*\n- item 3 rewrite infra\/c\.md/)
    assert.equal(await body(h, 'infra/b.md'), before.files['infra/b.md'])

    // Revise the commented one in the same batch, plus a second pass over an already written file.
    await assert.rejects(h.run({ action: 'apply', batch, items: [1] }), /already applied/)
    await propose('infra/b.md', '- keep b, and drop b')
    await propose('infra/a.md', '- keep a, better')
    h.setReply(() => ({ selected: [APPROVE] }))
    await h.run({ action: 'apply', batch, items: [4, 5] })
    assert.match(await body(h, 'infra/a.md'), /keep a, better/)

    // One rollback undoes every pass, including both writes to the same file.
    h.setReply(() => ({ selected: ['回滚'] }))
    await h.run({ action: 'rollback', batch })
    assert.deepEqual(await snapshot(h), before)
    await assert.rejects(h.run({ action: 'apply', batch, items: [3] }), /was rolled back/)
  } finally { await h.done() }
})

test('batches written by 2.4.0 can still be rolled back', async () => {
  const h = await harness()
  try {
    await add(h, 'infra/a.md', 'alpha\nbeta')
    const before = await snapshot(h)
    const { batch } = await h.engine.scan('all', 's', FREE)
    await h.engine.propose(rewrite(batch, 'infra/a.md', '- alpha'), FREE)
    await h.engine.apply(batch, [1], FREE)
    const dir = join(h.root, '.organize', batch, 'before')
    await rename(join(dir, '1', 'infra'), join(dir, 'infra'))
    await h.engine.rollback(batch, FREE)
    assert.deepEqual(await snapshot(h), before)
  } finally { await h.done() }
})

test('a failed or aborted card writes nothing, and privacy is re-checked after the answer', async () => {
  const h = await harness()
  try {
    const batch = await drafted(h)
    const before = await snapshot(h)
    h.setReply(() => { throw new Error('ASK_ABORTED') })
    await assert.rejects(h.run({ action: 'apply', batch, items: [1] }), /ASK_ABORTED/)
    assert.deepEqual(await snapshot(h), before)

    await add(h, 'private/health/p.md', 'secret one')
    const next = /^Batch: (\S+)/.exec(await h.run({ action: 'scan', scope: 'all' }))![1]!
    await h.run({ action: 'propose', batch: next, kind: 'rewrite', paths: ['private/health/p.md'], content: '- s', summary: 'keep', changes: [{ type: 'verbose', note: 'n' }] })
    h.setReply(() => { h.setPrivacy({ hidePrivate: true }); return { selected: [APPROVE] } })
    await assert.rejects(h.run({ action: 'apply', batch: next, items: [1] }), /has no item 1/)
    assert.match(await body(h, 'private/health/p.md'), /secret one/)
  } finally { await h.done() }
})

test('the tool validates per-action arguments and refuses subagents', async () => {
  const h = await harness()
  try {
    const batch = await drafted(h)
    await assert.rejects(h.run({ action: 'propose', kind: 'rewrite', summary: 'keep' }), /needs the batch id/)
    await assert.rejects(h.run({ action: 'propose', batch }), /needs a kind/)
    await assert.rejects(h.run({ action: 'propose', batch, kind: 'rewrite', paths: ['infra/a.md'], content: '- x' }), /summary is required/)
    await assert.rejects(h.run({ action: 'apply', batch }), /items must list/)
    await assert.rejects(h.run({ action: 'scan' }, { agent: { session: { id: 'c', header: { origin: 'subagent' } } } }), /subagent/)
  } finally { await h.done() }
})

// ---- extraction exclusion --------------------------------------------------

test('a session that organized is never extracted from, also after a restart', async () => {
  const h = await harness()
  try {
    await h.run({ action: 'scan' })
    let calls = 0
    const ctx = { llm: { stream: () => { calls += 1; throw new Error('stop here') } }, logger: { info() {}, warn() {} } } as unknown as Context
    const deps: MemoryDeps = { ...h.deps, organize: new OrganizeEngine(new MemoryStore(h.root)), defaultModel: () => ({ provider: 'p', model: 'm' }) }
    const run = async (id: string): Promise<number> => {
      const state: any = { pending: 9, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }
      const session: any = { id, header: {}, requestHeader: () => undefined, events: [{ type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'hello there' }], source: { kind: 'user' } } }] }
      await extractOnce(session, state, ctx, deps, new AbortController().signal, { reportRun() {}, reportError() {} } as any)
      return state.pending
    }
    assert.equal(await run('session-organize'), 0)
    assert.equal(calls, 0)
    await run('session-other')
    assert.equal(calls, 1)
    // Rolling back quotes old contents as well, even without a scan in that conversation.
    await assert.rejects(h.run({ action: 'rollback' }, { agent: { session: { id: 'session-rollback', header: {} } }, signal: new AbortController().signal }), /no applied batch/)
    await run('session-rollback')
    assert.equal(calls, 1)
  } finally { await h.done() }
})
