/**
 * Tests for the v2.3.0 Memory Vault backend:
 * - MemoryStore: `listVaultFiles`, `readVaultFile`, `saveVaultFile`, `inspectMemoryStructure`
 * - RPC handlers: `memory-files/list`, `memory-files/read`, `memory-files/save`
 * - End-to-end boot via FakeConnectionService (including `hidePrivate: true` unrestricted access
 *   and unchanged `memory-vault/snapshot` behavior)
 * @module dsh-memory-lite/tests/memory-vault
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boot } from '@deepseek-ai/dsh-app-boot'
import {
  MAX_VAULT_FILE_BYTES,
  MemoryStore,
  MemoryVaultError,
  inspectMemoryStructure,
  sha256Revision,
} from '../src/memory-store.js'
import {
  handleMemoryFilesList,
  handleMemoryFilesRead,
  handleMemoryFilesSave,
} from '../src/rpc/memory-vault.js'
import { FakeConnectionService } from './fixtures/fake-connection.js'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PROJECT_BASE_URL = pathToFileURL(PROJECT_ROOT).href + '/'
const PLUGIN_ENTRY = join(PROJECT_ROOT, 'lib', 'index.js')
const FAKE_CONNECTION_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-connection.ts')
const FAKE_SESSION_DATA_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-session-data.ts')
const FAKE_SETTINGS_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-settings.ts')

async function makeStore(): Promise<{ store: MemoryStore; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mem-vault-'))
  return { store: new MemoryStore(root), root }
}

async function callRpc(conn: FakeConnectionService, endpoint: string, payload: unknown): Promise<any> {
  const route = conn.fetchRoutes.get('/api/' + endpoint)
  assert.ok(route, 'memory-lite registered /api/' + endpoint)
  const response = await route!.fetch(new Request('http://host/api/' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'vault-rpc', method: endpoint, payload }),
  }))
  const body = await response.json() as { result: unknown }
  return body.result
}

// ---- listVaultFiles --------------------------------------------------------

test('listVaultFiles returns empty result and null meta files for an empty/missing vault', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vault-empty-'))
  try {
    const store = new MemoryStore(join(base, 'nonexistent-root'))
    const result = await store.listVaultFiles()
    assert.equal(result.charter, null)
    assert.equal(result.index, null)
    assert.deepEqual(result.files, [])
    assert.equal(result.total, 0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('listVaultFiles returns charter, index, public & private files, orphans, and stale flags', async () => {
  const { store, root } = await makeStore()
  try {
    await writeFile(join(root, 'AGENTS.md'), '# Global Charter\n- Be concise\n', 'utf8')
    await store.writeNewMemory('infra/vps.md', 'VPS', 'contabo box')
    await store.refreshIndexEntry('infra/vps.md', 'Contabo VPS')
    await store.writeNewMemory('private/health/exam.md', 'Exam', '2026 normal')
    await store.refreshIndexEntry('private/health/exam.md', '2026 exam')
    await store.markIndexStale('private/health/exam.md', 'fallback')
    // Unindexed orphan on disk under a valid topic
    await store.writeNewMemory('dev/orphan.md', 'Orphan', 'not in index yet')

    const list = await store.listVaultFiles()
    assert.ok(list.charter !== null)
    assert.equal(list.charter.path, 'AGENTS.md')
    assert.equal(list.charter.kind, 'charter')
    assert.ok(list.charter.sizeBytes > 0)
    assert.ok(list.charter.mtimeMs > 0)

    assert.ok(list.index !== null)
    assert.equal(list.index.path, '_index.md')
    assert.equal(list.index.kind, 'index')
    assert.ok(list.index.sizeBytes > 0)

    assert.equal(list.total, 3)
    assert.equal(list.files.length, 3)

    const vps = list.files.find(f => f.path === 'infra/vps.md')
    assert.ok(vps)
    assert.equal(vps.topic, 'infra')
    assert.equal(vps.isPrivate, false)
    assert.equal(vps.summary, 'Contabo VPS')
    assert.equal(vps.indexed, true)
    assert.equal(vps.stale, false)

    const exam = list.files.find(f => f.path === 'private/health/exam.md')
    assert.ok(exam)
    assert.equal(exam.topic, 'private/health')
    assert.equal(exam.isPrivate, true)
    assert.equal(exam.indexed, true)
    assert.equal(exam.stale, true)
    assert.match(exam.summary, /⚠stale/)

    const orphan = list.files.find(f => f.path === 'dev/orphan.md')
    assert.ok(orphan)
    assert.equal(orphan.topic, 'dev')
    assert.equal(orphan.isPrivate, false)
    assert.equal(orphan.indexed, false)
    assert.equal(orphan.stale, false)
    assert.equal(orphan.summary, '')

    // Optional topic & limit filters
    const onlyPrivate = await store.listVaultFiles({ topic: 'private' })
    assert.deepEqual(onlyPrivate.files.map(f => f.path), ['private/health/exam.md'])
    const limited = await store.listVaultFiles({ limit: 1 })
    assert.equal(limited.files.length, 1)
    assert.equal(limited.total, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- readVaultFile ---------------------------------------------------------

test('readVaultFile reads memory, AGENTS.md (editable), and _index.md (read-only) with stable sha256 revisions', async () => {
  const { store, root } = await makeStore()
  try {
    await writeFile(join(root, 'AGENTS.md'), '# Charter\n- Rule 1\n', 'utf8')
    await store.writeNewMemory('private/health/zhao.md', 'Zhao', 'blood pressure normal')
    await store.refreshIndexEntry('private/health/zhao.md', 'Annual health record')

    const mem = await store.readVaultFile('private/health/zhao.md')
    const rawMem = await readFile(join(root, 'memories', 'private', 'health', 'zhao.md'))
    assert.equal(mem.path, 'private/health/zhao.md')
    assert.equal(mem.kind, 'memory')
    assert.equal(mem.content, rawMem.toString('utf8'))
    assert.equal(mem.revision, sha256Revision(rawMem))
    assert.match(mem.revision, /^sha256:[0-9a-f]{64}$/)
    assert.equal(mem.sizeBytes, rawMem.length)
    assert.equal(mem.editable, true)
    assert.equal(mem.truncated, false)
    assert.equal(mem.topic, 'private/health')
    assert.equal(mem.isPrivate, true)
    assert.equal(mem.indexed, true)
    assert.equal(mem.summary, 'Annual health record')
    assert.equal(mem.stale, false)
    assert.deepEqual(mem.warnings, [])

    const charter = await store.readVaultFile('AGENTS.md')
    assert.equal(charter.path, 'AGENTS.md')
    assert.equal(charter.kind, 'charter')
    assert.equal(charter.content, '# Charter\n- Rule 1\n')
    assert.equal(charter.editable, true)
    assert.equal(charter.truncated, false)
    assert.match(charter.revision, /^sha256:[0-9a-f]{64}$/)

    const index = await store.readVaultFile('_index.md')
    assert.equal(index.path, '_index.md')
    assert.equal(index.kind, 'index')
    assert.equal(index.editable, false)
    assert.equal(index.truncated, false)
    assert.match(index.content, /private\/health\/zhao\.md: Annual health record/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('readVaultFile rejects escapes, invalid paths, symlink escapes, and missing files', async () => {
  const { store, root } = await makeStore()
  const outside = await mkdtemp(join(tmpdir(), 'dsh-vault-outside-'))
  try {
    await writeFile(join(outside, 'secret.md'), '# Secret\n', 'utf8')
    await mkdir(join(root, 'memories', 'infra'), { recursive: true })
    await symlink(join(outside, 'secret.md'), join(root, 'memories', 'infra', 'escape.md'))

    const expectCode = async (p: string, code: string): Promise<void> => {
      await assert.rejects(
        () => store.readVaultFile(p),
        (err: unknown) => err instanceof MemoryVaultError && err.code === code,
      )
    }

    await expectCode('../outside.md', 'memory/invalid-path')
    await expectCode('/etc/passwd', 'memory/invalid-path')
    await expectCode('infra/escape.md', 'memory/invalid-path')
    await expectCode('top-level.md', 'memory/invalid-path')
    await expectCode('infra/not-markdown.txt', 'memory/invalid-path')
    await expectCode('AGENTS.md', 'memory/not-found')
    await expectCode('_index.md', 'memory/not-found')
    await expectCode('infra/missing.md', 'memory/not-found')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('readVaultFile truncates files larger than 256 KiB safely on UTF-8 boundaries and marks editable=false', async () => {
  const { store, root } = await makeStore()
  try {
    await mkdir(join(root, 'memories', 'infra'), { recursive: true })
    // 3-byte CJK chars repeated so byte length exceeds 256 KiB and boundary lands mid-codepoint
    const unit = '中文记录内容测试\n'
    const big = '# Big\n\n## Current\n' + unit.repeat(Math.ceil((MAX_VAULT_FILE_BYTES + 2048) / Buffer.byteLength(unit, 'utf8')))
    const abs = join(root, 'memories', 'infra', 'big.md')
    await writeFile(abs, big, 'utf8')
    const rawBuf = await readFile(abs)
    assert.ok(rawBuf.length > MAX_VAULT_FILE_BYTES)

    const res = await store.readVaultFile('infra/big.md')
    assert.equal(res.truncated, true)
    assert.equal(res.editable, false)
    assert.equal(res.sizeBytes, rawBuf.length)
    assert.equal(res.revision, sha256Revision(rawBuf))
    assert.ok(Buffer.byteLength(res.content, 'utf8') <= MAX_VAULT_FILE_BYTES)
    assert.ok(!res.content.includes('\uFFFD'), 'truncation must not split a UTF-8 code point')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- saveVaultFile ---------------------------------------------------------

test('saveVaultFile saves raw Markdown verbatim (with CRLF->LF), archives snapshot, updates summary and clears stale', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('infra/cpa.md', 'CPA', 'port 8317')
    await store.refreshIndexEntry('infra/cpa.md', 'CPA old summary')
    await store.markIndexStale('infra/cpa.md', 'fallback')

    const before = await store.readVaultFile('infra/cpa.md')
    assert.equal(before.stale, true)

    // Raw Markdown with custom prose, unbulleted paragraph, custom section, and CRLF line endings
    const rawInput = '# CPA Custom Title\r\n\r\n## Current\r\nPlain paragraph without bullet\r\n- item 1\r\n\r\n## Notes\r\nCustom section kept verbatim\r\n\r\n## History\r\n- manual note\r\n\r\n## Related\r\n- infra/vps.md'
    const expectedOnDisk = rawInput.replace(/\r\n/g, '\n') + '\n'

    const saved = await store.saveVaultFile('infra/cpa.md', {
      content: rawInput,
      expectedRevision: before.revision,
      summary: { kind: 'set', text: '  CPA   updated summary ⚠stale  ' },
    })

    assert.equal(saved.path, 'infra/cpa.md')
    assert.equal(saved.archived, true)
    assert.equal(saved.sizeBytes, Buffer.byteLength(expectedOnDisk, 'utf8'))
    assert.equal(saved.revision, sha256Revision(Buffer.from(expectedOnDisk, 'utf8')))
    assert.deepEqual(saved.summary, {
      before: 'CPA old summary ⚠stale',
      after: 'CPA updated summary',
      action: 'changed',
    })
    assert.deepEqual(saved.warnings, [])

    // Disk matches normalized raw bytes verbatim (no bulletLines / renderMemoryFile reformatting)
    const onDisk = await readFile(join(root, 'memories', 'infra', 'cpa.md'), 'utf8')
    assert.equal(onDisk, expectedOnDisk)

    // .history/<rel>/ contains the archived pre-change snapshot
    const histDir = join(root, '.history', 'infra', 'cpa.md')
    const snaps = (await readdir(histDir)).filter(f => f.endsWith('.md'))
    assert.equal(snaps.length, 1)
    assert.equal(await readFile(join(histDir, snaps[0]!), 'utf8'), before.content)

    // Index updated and stale cleared
    const idxEntry = await store.readIndexEntry('infra/cpa.md')
    assert.equal(idxEntry?.summary, 'CPA updated summary')

    // Saving identical content with keep is a no-op (no write, no archive)
    const noop = await store.saveVaultFile('infra/cpa.md', {
      content: expectedOnDisk,
      expectedRevision: saved.revision,
      summary: { kind: 'keep' },
    })
    assert.equal(noop.archived, false)
    assert.equal(noop.revision, saved.revision)
    assert.deepEqual(noop.summary, {
      before: 'CPA updated summary',
      after: 'CPA updated summary',
      action: 'kept',
    })
    assert.equal((await readdir(histDir)).filter(f => f.endsWith('.md')).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('saveVaultFile keep clears stale on indexed file and creates fallback summary for unindexed orphan', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('infra/a.md', 'A', 'fact a')
    await store.refreshIndexEntry('infra/a.md', 'Summary A')
    await store.markIndexStale('infra/a.md', 'fb')

    const readA = await store.readVaultFile('infra/a.md')
    const savedA = await store.saveVaultFile('infra/a.md', {
      content: readA.content,
      expectedRevision: readA.revision,
      summary: { kind: 'keep' },
    })
    assert.equal(savedA.archived, false)
    assert.deepEqual(savedA.summary, { before: 'Summary A ⚠stale', after: 'Summary A', action: 'kept' })
    assert.equal((await store.readIndexEntry('infra/a.md'))?.summary, 'Summary A')

    // Orphan file not yet in _index.md
    await store.writeNewMemory('dev/orphan.md', 'Orphan', 'orphan current fact')
    const readOrphan = await store.readVaultFile('dev/orphan.md')
    assert.equal(readOrphan.indexed, false)
    const savedOrphan = await store.saveVaultFile('dev/orphan.md', {
      content: '# Orphan\n\n## Current\n- orphan updated fact\n',
      expectedRevision: readOrphan.revision,
      summary: { kind: 'keep' },
    })
    assert.equal(savedOrphan.summary?.action, 'changed')
    assert.equal(savedOrphan.summary?.after, '- orphan updated fact')
    assert.equal((await store.readIndexEntry('dev/orphan.md'))?.summary, '- orphan updated fact')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('saveVaultFile enforces CAS conflict without modifying disk or archiving, and force overwrites while archiving remote', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('infra/cas.md', 'CAS', 'version 1')
    await store.refreshIndexEntry('infra/cas.md', 'v1')
    const v1 = await store.readVaultFile('infra/cas.md')

    // External modification advances on-disk content to v2
    const remoteText = '# CAS\n\n## Current\n- version 2 from background\n'
    await writeFile(join(root, 'memories', 'infra', 'cas.md'), remoteText, 'utf8')
    const v2 = await store.readVaultFile('infra/cas.md')
    assert.notEqual(v1.revision, v2.revision)

    // Saving with stale revision fails with memory/conflict and leaves disk + .history untouched
    await assert.rejects(
      () => store.saveVaultFile('infra/cas.md', {
        content: '# CAS\n\n## Current\n- version 3 local\n',
        expectedRevision: v1.revision,
        summary: { kind: 'keep' },
      }),
      (err: unknown) => {
        if (!(err instanceof MemoryVaultError)) return false
        return err.code === 'memory/conflict'
          && err.details.revision === v2.revision
          && typeof err.details.mtimeMs === 'number'
      },
    )
    assert.equal(await readFile(join(root, 'memories', 'infra', 'cas.md'), 'utf8'), remoteText)
    await assert.rejects(() => access(join(root, '.history', 'infra', 'cas.md'), constants.F_OK))

    // force: true overwrites disk AND archives the remote (v2) content
    const forced = await store.saveVaultFile('infra/cas.md', {
      content: '# CAS\n\n## Current\n- version 3 forced\n',
      expectedRevision: v1.revision,
      force: true,
      summary: { kind: 'set', text: 'v3 forced' },
    })
    assert.equal(forced.archived, true)
    assert.equal(await readFile(join(root, 'memories', 'infra', 'cas.md'), 'utf8'), '# CAS\n\n## Current\n- version 3 forced\n')
    const histDir = join(root, '.history', 'infra', 'cas.md')
    const snaps = (await readdir(histDir)).filter(f => f.endsWith('.md'))
    assert.equal(snaps.length, 1)
    assert.equal(await readFile(join(histDir, snaps[0]!), 'utf8'), remoteText)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('saveVaultFile handles AGENTS.md (readGlobalCharter sees update, index untouched), rejects _index.md and >256KiB', async () => {
  const { store, root } = await makeStore()
  try {
    await writeFile(join(root, 'AGENTS.md'), '# Old Charter\n- rule 1\n', 'utf8')
    await store.writeNewMemory('infra/x.md', 'X', 'fact')
    await store.refreshIndexEntry('infra/x.md', 'X summary')
    const indexBefore = await readFile(join(root, 'memories', '_index.md'), 'utf8')

    // _index.md is strictly read-only
    await assert.rejects(
      () => store.saveVaultFile('_index.md', {
        content: '# Hacked Index\n',
        expectedRevision: 'sha256:0000',
      }),
      (err: unknown) => err instanceof MemoryVaultError && err.code === 'memory/read-only',
    )

    // AGENTS.md saves with CAS, updates readGlobalCharter(), archives old charter, does not touch _index.md
    const beforeCharter = await store.readVaultFile('AGENTS.md')
    const savedCharter = await store.saveVaultFile('AGENTS.md', {
      content: '# New Charter\r\n- rule 1\r\n- rule 2',
      expectedRevision: beforeCharter.revision,
    })
    assert.equal(savedCharter.path, 'AGENTS.md')
    assert.equal(savedCharter.summary, undefined)
    assert.equal(savedCharter.archived, true)
    assert.deepEqual(savedCharter.warnings, [])
    assert.equal(await store.readGlobalCharter(), '# New Charter\n- rule 1\n- rule 2')
    assert.equal(await readFile(join(root, 'memories', '_index.md'), 'utf8'), indexBefore)

    // Oversized content (>256 KiB) rejected before touching disk
    const xRead = await store.readVaultFile('infra/x.md')
    await assert.rejects(
      () => store.saveVaultFile('infra/x.md', {
        content: 'a'.repeat(MAX_VAULT_FILE_BYTES + 1),
        expectedRevision: xRead.revision,
        summary: { kind: 'keep' },
      }),
      (err: unknown) => err instanceof MemoryVaultError && err.code === 'memory/too-large',
    )
    assert.equal((await store.readVaultFile('infra/x.md')).revision, xRead.revision)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('saveVaultFile reports structural warnings without modifying raw content', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('dev/warn.md', 'Warn', 'initial')
    await store.refreshIndexEntry('dev/warn.md', 'warn summary')

    // Missing title + missing Current
    const r1 = await store.readVaultFile('dev/warn.md')
    const s1 = await store.saveVaultFile('dev/warn.md', {
      content: 'Just plain notes without headings\n',
      expectedRevision: r1.revision,
      summary: { kind: 'keep' },
    })
    assert.ok(s1.warnings.some(w => w.includes('一级标题')))
    assert.ok(s1.warnings.some(w => w.includes('缺少 "## Current"')))
    assert.equal(await readFile(join(root, 'memories', 'dev', 'warn.md'), 'utf8'), 'Just plain notes without headings\n')

    // Duplicate Current/History/Related + empty effective Current
    const dupContent = [
      '# Warn',
      '',
      '## Current',
      '- first current',
      '',
      '## Current',
      '',
      '## History',
      '- h1',
      '',
      '## History',
      '- h2',
      '',
      '## Related',
      '- a.md',
      '',
      '## Related',
      '- b.md',
      '',
    ].join('\n')
    const s2 = await store.saveVaultFile('dev/warn.md', {
      content: dupContent,
      expectedRevision: s1.revision,
      summary: { kind: 'keep' },
    })
    assert.ok(s2.warnings.some(w => w.includes('重复的 "## Current"')))
    assert.ok(s2.warnings.some(w => w.includes('"## Current" 段落为空')))
    assert.ok(s2.warnings.some(w => w.includes('重复的 "## History"')))
    assert.ok(s2.warnings.some(w => w.includes('重复的 "## Related"')))
    assert.equal(await readFile(join(root, 'memories', 'dev', 'warn.md'), 'utf8'), dupContent)

    // Direct helper check on valid canonical file
    assert.deepEqual(inspectMemoryStructure('# Clean\n\n## Current\n- ok\n\n## History\n\n## Related\n'), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('concurrent saveVaultFile and patchCurrent serialize through MutationQueue without deadlock or lost updates', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('infra/concurrent.md', 'Concurrent', '- line 1\n- line 2')
    await store.refreshIndexEntry('infra/concurrent.md', 'initial')
    const initial = await store.readVaultFile('infra/concurrent.md')

    // Order 1: saveVaultFile queued first, patchCurrent queued second
    const [saved, patched] = await Promise.all([
      store.saveVaultFile('infra/concurrent.md', {
        content: '# Concurrent\n\n## Current\n- line 1\n- line 2 edited\n\n## History\n\n## Related\n',
        expectedRevision: initial.revision,
        summary: { kind: 'set', text: 'after manual edit' },
      }),
      store.patchCurrent('infra/concurrent.md', [
        { op: 'append', content: '- line 3 from patch' },
      ]),
    ])
    assert.equal(saved.archived, true)
    assert.equal(patched.changed, true)

    const after1 = await readFile(join(root, 'memories', 'infra', 'concurrent.md'), 'utf8')
    assert.match(after1, /- line 2 edited/)
    assert.match(after1, /- line 3 from patch/)
    assert.equal((await store.readIndexEntry('infra/concurrent.md'))?.summary, 'after manual edit')

    // Order 2: patchCurrent queued first, force saveVaultFile queued second
    const [patched2, forcedSave] = await Promise.all([
      store.patchCurrent('infra/concurrent.md', [
        { op: 'append', content: '- line 4 from patch' },
      ]),
      store.saveVaultFile('infra/concurrent.md', {
        content: '# Concurrent\n\n## Current\n- final forced body\n\n## History\n\n## Related\n',
        expectedRevision: initial.revision,
        force: true,
        summary: { kind: 'set', text: 'final forced' },
      }),
    ])
    assert.equal(patched2.changed, true)
    assert.equal(forcedSave.archived, true)
    assert.match(await readFile(join(root, 'memories', 'infra', 'concurrent.md'), 'utf8'), /- final forced body/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- Direct RPC handler payload validation ---------------------------------

test('RPC handlers validate payloads and return structured { ok: false, error } without throwing', async () => {
  const { store, root } = await makeStore()
  try {
    await store.writeNewMemory('infra/a.md', 'A', 'body')
    const r = await store.readVaultFile('infra/a.md')

    const badList = await handleMemoryFilesList(store, 'not-an-object')
    assert.equal(badList.ok, false)
    if (!badList.ok) assert.equal(badList.error.code, 'memory/invalid-payload')

    const badLimit = await handleMemoryFilesList(store, { limit: 0 })
    assert.equal(badLimit.ok, false)
    if (!badLimit.ok) assert.equal(badLimit.error.code, 'memory/invalid-payload')

    const badRead = await handleMemoryFilesRead(store, { path: '' })
    assert.equal(badRead.ok, false)
    if (!badRead.ok) assert.equal(badRead.error.code, 'memory/invalid-payload')

    // Missing summary for memory file -> memory/invalid-payload
    const missingSummary = await handleMemoryFilesSave(store, {
      path: 'infra/a.md',
      content: r.content,
      expectedRevision: r.revision,
    })
    assert.equal(missingSummary.ok, false)
    if (!missingSummary.ok) assert.equal(missingSummary.error.code, 'memory/invalid-payload')

    // Blank summary.text -> memory/invalid-payload
    const blankSummary = await handleMemoryFilesSave(store, {
      path: 'infra/a.md',
      content: r.content,
      expectedRevision: r.revision,
      summary: { kind: 'set', text: '   ' },
    })
    assert.equal(blankSummary.ok, false)
    if (!blankSummary.ok) assert.equal(blankSummary.error.code, 'memory/invalid-payload')

    // _index.md save -> memory/read-only
    const roIndex = await handleMemoryFilesSave(store, {
      path: '_index.md',
      content: '# nope\n',
      expectedRevision: 'sha256:0000',
    })
    assert.equal(roIndex.ok, false)
    if (!roIndex.ok) assert.equal(roIndex.error.code, 'memory/read-only')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- End-to-end boot RPC tests ---------------------------------------------

test('booted plugin exposes memory-files/list|read|save (unrestricted even with hidePrivate=true) and keeps memory-vault/snapshot intact', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-vault-rpc-boot-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const memoryRoot = join(cwd, 'memory')
    await mkdir(memoryRoot, { recursive: true })
    const seedStore = new MemoryStore(memoryRoot)
    await writeFile(join(memoryRoot, 'AGENTS.md'), '# Global Charter\n- Initial rule\n', 'utf8')
    await seedStore.writeNewMemory('infra/vps.md', 'VPS', 'contabo vps')
    await seedStore.refreshIndexEntry('infra/vps.md', 'Public VPS note')
    await seedStore.writeNewMemory('private/health/zhao.md', 'Zhao', '2026 exam normal')
    await seedStore.refreshIndexEntry('private/health/zhao.md', 'Private health exam')
    await seedStore.markIndexStale('private/health/zhao.md', 'fallback')

    const configPath = join(cwd, 'cordis.yml')
    await writeFile(configPath, [
      '- id: fake-session-data',
      `  name: "${FAKE_SESSION_DATA_ENTRY}"`,
      '- name: "@deepseek-ai/dsh-session-projection"',
      '- name: "@deepseek-ai/dsh-system-prompt"',
      '- name: "@deepseek-ai/dsh-tools"',
      '- name: "@deepseek-ai/dsh-tool-registry-native"',
      '- name: "@deepseek-ai/dsh-agent"',
      '- name: "@deepseek-ai/dsh-llm"',
      '- name: "@deepseek-ai/cordis-plugin-timer"',
      '- id: fake-connection',
      `  name: "${FAKE_CONNECTION_ENTRY}"`,
      '- id: fake-settings',
      `  name: "${FAKE_SETTINGS_ENTRY}"`,
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '  config:',
      `    root: ${memoryRoot}`,
      '    privacy:',
      '      hidePrivate: true',
      '      restrictedProviders:',
      '        - llm-g7',
      '',
    ].join('\n'))

    const ctx = await boot('dsh-memory-lite-vault-rpc-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const conn = ctx.get('connection') as FakeConnectionService

      // 1. memory-vault/snapshot keeps existing behavior (lists private even when hidePrivate=true)
      const snapshot = await callRpc(conn, 'memory-vault/snapshot', {}) as {
        ok: boolean
        value: { totalMemories: number; topics: Array<{ topic: string; isPrivate: boolean }>; privacy: { hidePrivate: boolean } }
      }
      assert.equal(snapshot.ok, true)
      assert.equal(snapshot.value.privacy.hidePrivate, true)
      assert.equal(snapshot.value.totalMemories, 2)
      assert.ok(snapshot.value.topics.some(t => t.topic === 'private/health' && t.isPrivate))

      // 2. memory-files/list lists charter, index, public AND private files despite hidePrivate=true
      const listRes = await callRpc(conn, 'memory-files/list', {}) as {
        ok: boolean
        value: {
          charter: { path: string; kind: string } | null
          index: { path: string; kind: string } | null
          files: Array<{ path: string; topic: string; isPrivate: boolean; stale: boolean; indexed: boolean }>
          total: number
        }
      }
      assert.equal(listRes.ok, true)
      assert.equal(listRes.value.charter?.path, 'AGENTS.md')
      assert.equal(listRes.value.index?.path, '_index.md')
      assert.equal(listRes.value.total, 2)
      assert.ok(listRes.value.files.some(f => f.path === 'infra/vps.md' && !f.isPrivate))
      assert.ok(listRes.value.files.some(f => f.path === 'private/health/zhao.md' && f.isPrivate && f.stale))

      // 3. memory-files/read can read private memory, AGENTS.md, and _index.md
      const privRead = await callRpc(conn, 'memory-files/read', { path: 'private/health/zhao.md' }) as {
        ok: boolean
        value: { path: string; kind: string; content: string; revision: string; editable: boolean; stale: boolean }
      }
      assert.equal(privRead.ok, true)
      assert.equal(privRead.value.kind, 'memory')
      assert.equal(privRead.value.editable, true)
      assert.equal(privRead.value.stale, true)

      const idxRead = await callRpc(conn, 'memory-files/read', { path: '_index.md' }) as {
        ok: boolean
        value: { kind: string; editable: boolean; content: string }
      }
      assert.equal(idxRead.ok, true)
      assert.equal(idxRead.value.kind, 'index')
      assert.equal(idxRead.value.editable, false)

      const charterRead = await callRpc(conn, 'memory-files/read', { path: 'AGENTS.md' }) as {
        ok: boolean
        value: { kind: string; editable: boolean; revision: string }
      }
      assert.equal(charterRead.ok, true)
      assert.equal(charterRead.value.kind, 'charter')
      assert.equal(charterRead.value.editable, true)

      // 4. memory-files/save saves private memory + clears stale, and saves AGENTS.md
      const privSave = await callRpc(conn, 'memory-files/save', {
        path: 'private/health/zhao.md',
        content: '# Zhao\n\n## Current\n- 2026 exam normal, cholesterol improved\n',
        expectedRevision: privRead.value.revision,
        summary: { kind: 'set', text: '2026 health exam updated' },
      }) as {
        ok: boolean
        value: { revision: string; archived: boolean; summary: { after: string; action: string }; warnings: string[] }
      }
      assert.equal(privSave.ok, true)
      assert.equal(privSave.value.archived, true)
      assert.equal(privSave.value.summary.after, '2026 health exam updated')
      assert.equal(privSave.value.summary.action, 'changed')

      const charterSave = await callRpc(conn, 'memory-files/save', {
        path: 'AGENTS.md',
        content: '# Global Charter\n- Updated rule\n',
        expectedRevision: charterRead.value.revision,
      }) as { ok: boolean; value: { path: string; revision: string } }
      assert.equal(charterSave.ok, true)
      assert.equal(charterSave.value.path, 'AGENTS.md')
      assert.equal(await seedStore.readGlobalCharter(), '# Global Charter\n- Updated rule')

      // 5. Errors return structured { ok: false, error: { code, message, details } }
      const conflictRes = await callRpc(conn, 'memory-files/save', {
        path: 'private/health/zhao.md',
        content: '# Stale edit\n',
        expectedRevision: privRead.value.revision, // outdated
        summary: { kind: 'keep' },
      }) as { ok: boolean; error: { code: string; details: { revision: string; mtimeMs: number } } }
      assert.equal(conflictRes.ok, false)
      assert.equal(conflictRes.error.code, 'memory/conflict')
      assert.equal(conflictRes.error.details.revision, privSave.value.revision)

      const roRes = await callRpc(conn, 'memory-files/save', {
        path: '_index.md',
        content: '# Nope\n',
        expectedRevision: 'sha256:0000',
      }) as { ok: boolean; error: { code: string } }
      assert.equal(roRes.ok, false)
      assert.equal(roRes.error.code, 'memory/read-only')

      const escapeRes = await callRpc(conn, 'memory-files/read', { path: '../AGENTS.md' }) as {
        ok: boolean
        error: { code: string }
      }
      assert.equal(escapeRes.ok, false)
      assert.equal(escapeRes.error.code, 'memory/invalid-path')

      const notFoundRes = await callRpc(conn, 'memory-files/read', { path: 'infra/does-not-exist.md' }) as {
        ok: boolean
        error: { code: string }
      }
      assert.equal(notFoundRes.ok, false)
      assert.equal(notFoundRes.error.code, 'memory/not-found')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
