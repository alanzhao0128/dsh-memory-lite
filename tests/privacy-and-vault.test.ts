/**
 * Comprehensive v1.0 tests for the Unified Topic Vault:
 * - Trust-boundary gate (hidePrivate, restrictedProviders, restrictedPaths, privatePaths)
 * - Topic validation & `read_memory("<topic>/")` directory listing
 * - Automatic `TopicAffinityStore` learning & hot-topic ranking
 * - End-to-end extraction dual trust gate (session provider + extraction model provider)
 * - Cross-topic personal linkage (insurance <-> health) vs corporate isolation
 * @module dsh-memory-lite/tests/privacy-and-vault
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import { resolveConfig } from '../src/config.js'
import { evaluateTrust, isPrivatePath, matchPathPattern, normalizeTopic, topicOfPath } from '../src/privacy.js'
import { MemoryStore } from '../src/memory-store.js'
import { TopicAffinityStore } from '../src/affinity.js'
import { applyDecisionDetailed } from '../src/extract/index.js'
import { extractionSystem } from '../src/extract/prompt.js'
import { MemoryPathError } from '../src/path.js'
import { applyMemoryCatalogInjection } from '../src/inject.js'
import { catalogMessage } from '../src/catalog.js'
import { trustForExec, type MemoryDeps } from '../src/tool-utils.js'

test('privacy: normalizeTopic, isPrivatePath, topicOfPath, and matchPathPattern', () => {
  assert.equal(normalizeTopic('infra'), 'infra')
  assert.equal(normalizeTopic('private/health'), 'private/health')
  assert.equal(normalizeTopic('/private/insurance/'), 'private/insurance')
  assert.throws(() => normalizeTopic('private'), /subtopic/)
  assert.throws(() => normalizeTopic('private/health/deep'), /<subtopic>/)
  assert.throws(() => normalizeTopic('../etc'), /invalid topic/)

  assert.equal(isPrivatePath('private/health/zhao.md'), true)
  assert.equal(isPrivatePath('private'), true)
  assert.equal(isPrivatePath('infra/cpa.md'), false)
  assert.equal(topicOfPath('private/health/zhao.md'), 'private/health')
  assert.equal(topicOfPath('infra/cpa.md'), 'infra')

  const home = homedir()
  assert.equal(matchPathPattern(join(home, 'Documents/G7'), '~/Documents/G7/**'), true)
  assert.equal(matchPathPattern(join(home, 'Documents/G7/双胞胎'), '~/Documents/G7/**'), true)
  assert.equal(matchPathPattern(join(home, 'Documents/G7项目'), '~/Documents/G7/**'), false)
})

test('privacy: evaluateTrust enforces hidePrivate, restrictedProviders, restrictedPaths, and privatePaths', () => {
  const home = homedir()
  const privacy = resolveConfig({
    privacy: {
      restrictedProviders: ['llm-g7', 'g7e6ai'],
      restrictedPaths: ['~/Documents/G7/**'],
      privatePaths: [
        { pattern: '~/Documents/健康分析/**', topic: 'private/health' },
        { pattern: '~/Documents/保险分析/**', topic: 'private/insurance' },
      ],
    },
  }).privacy

  // Personal provider + personal dir -> unrestricted (insurance <-> health freely connected)
  assert.deepEqual(
    evaluateTrust({ cwd: join(home, 'Documents/保险分析'), provider: 'cliproxy', privacy }),
    { restricted: false, forcedPrivateTopic: 'private/insurance' },
  )

  // Corporate provider in ANY dir (even inside 保险分析!) -> restricted!
  assert.deepEqual(
    evaluateTrust({ cwd: join(home, 'Documents/保险分析'), provider: 'llm-g7', privacy }),
    { restricted: true, reason: 'provider' },
  )

  // Personal provider in corporate dir -> restricted!
  assert.deepEqual(
    evaluateTrust({ cwd: join(home, 'Documents/G7/双胞胎'), provider: 'cliproxy', privacy }),
    { restricted: true, reason: 'path' },
  )

  // Extra provider (extraction LLM route) being restricted -> restricted!
  assert.deepEqual(
    evaluateTrust({ cwd: join(home, 'code/dsh-test'), provider: 'cliproxy', extraProviders: ['g7e6ai'], privacy }),
    { restricted: true, reason: 'provider' },
  )

  // One-click hidePrivate -> always restricted!
  assert.deepEqual(
    evaluateTrust({ cwd: join(home, 'code/dsh-test'), provider: 'cliproxy', privacy: { ...privacy, hidePrivate: true } }),
    { restricted: true, reason: 'hidePrivate' },
  )
})

test('MemoryStore: hard trust boundary blocks private/ across index, listTopic, read, search, and writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vault-trust-'))
  try {
    const store = new MemoryStore(root)
    await store.writeNewMemory('g7/gateway.md', 'G7 Gateway', 'aicoding.chinawayltd.com')
    await store.refreshIndexEntry('g7/gateway.md', 'G7 corporate model gateway')
    await store.writeNewMemory('private/health/zhao.md', 'Zhao Health', '2026 blood test normal')
    await store.refreshIndexEntry('private/health/zhao.md', 'Zhao 2026 medical exam')
    await store.writeNewMemory('private/insurance/aia.md', 'AIA Policy', 'C894 critical illness contract')
    await store.refreshIndexEntry('private/insurance/aia.md', 'AIA C894 policy')

    // Personal mode: insurance & health & g7 are all visible and cross-searchable!
    const allIndex = await store.readIndex({ restricted: false })
    assert.equal(allIndex.length, 3)
    const healthList = await store.listTopic('private/health', { restricted: false })
    assert.equal(healthList.entries.length, 1)
    assert.equal((await store.search('blood', { trust: { restricted: false } })).length, 1)

    // Restricted mode: private/* disappears from index, search, listTopic, read, and write!
    const restricted = { restricted: true as const, reason: 'provider' as const }
    const pubIndex = await store.readIndex(restricted)
    assert.deepEqual(pubIndex.map(e => e.path), ['g7/gateway.md'])
    assert.deepEqual(await store.search('blood', { trust: restricted }), [])
    assert.deepEqual(await store.search('C894', { trust: restricted }), [])
    await assert.rejects(() => store.readFile('private/health/zhao.md', restricted), MemoryPathError)
    await assert.rejects(() => store.listTopic('private/health', restricted), MemoryPathError)
    await assert.rejects(() => store.listTopic('private', restricted), MemoryPathError)
    await assert.rejects(() => store.search('exam', { topic: 'private/health', trust: restricted }), MemoryPathError)
    await assert.rejects(() => store.writeNewMemory('private/health/new.md', 'X', 'y', restricted), MemoryPathError)
    await assert.rejects(() => store.softDelete('private/health/zhao.md', restricted), MemoryPathError)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('TopicAffinityStore: learns cross-topic affinity per cwd automatically', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-affinity-'))
  try {
    const affinity = new TopicAffinityStore(root)
    const dir = '/Users/alan/Documents/保险分析'
    await affinity.record(dir, 'private/insurance')
    await affinity.record(dir, 'private/insurance')
    await affinity.record(dir, 'private/health')
    const hot = await affinity.hotTopicsFor(dir)
    assert.deepEqual(hot, ['private/insurance', 'private/health'])
    assert.deepEqual(await affinity.hotTopicsFor('/Users/alan/unknown'), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('extract: applyDecisionDetailed enforces restricted skip and privatePaths forced routing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-extract-trust-'))
  try {
    const store = new MemoryStore(root)

    // 1. Restricted mode prompt explicitly forbids private/
    assert.ok(extractionSystem({ restricted: true }).includes('RESTRICTED MODE ACTIVE'))
    assert.ok(extractionSystem({ restricted: false }).includes('TOPIC & PRIVACY ROUTING'))

    // 2. Restricted mode drops any create/merge targeting private/
    const skippedCreate = await applyDecisionDetailed(store, {
      kind: 'create', topic: 'private/health', title: 'Exam', content: 'sensitive',
    }, { trust: { restricted: true, reason: 'provider' } })
    assert.equal(skippedCreate.applied, 'skip')

    // 3. Inside privatePaths (unrestricted), a misclassified non-private topic is auto-routed to forcedPrivateTopic!
    const forced = await applyDecisionDetailed(store, {
      kind: 'create', topic: 'dev', title: 'Checkup', content: 'cholesterol 4.2', summary: '2026 checkup',
    }, { trust: { restricted: false, forcedPrivateTopic: 'private/health' } })
    assert.equal(forced.applied, 'create')
    assert.equal(forced.path, 'private/health/checkup.md')
    assert.equal((await store.readIndex())[0]!.topic, 'private/health')

    // 4. Inside privatePaths, an explicit private subtopic (e.g. private/insurance while in 保险分析 reading health) is respected!
    const keptPrivate = await applyDecisionDetailed(store, {
      kind: 'create', topic: 'private/insurance', title: 'Policy', content: 'H169 medical',
    }, { trust: { restricted: false, forcedPrivateTopic: 'private/health' } })
    assert.equal(keptPrivate.path, 'private/insurance/policy.md')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('privacy: matchPathPattern on win32 is case-insensitive, slash-agnostic, and drive-agnostic for drive-less patterns', () => {
  const win = 'win32' as const
  const pattern = 'C:\\Users\\Alan\\Documents\\G7\\**'
  assert.equal(matchPathPattern('C:\\Users\\Alan\\Documents\\G7\\proj', pattern, win), true)
  // drive letter / directory case differences must still hit (a miss would fail open)
  assert.equal(matchPathPattern('c:\\users\\alan\\documents\\g7\\proj', pattern, win), true)
  assert.equal(matchPathPattern('C:/Users/Alan/Documents/G7', pattern, win), true)
  // sibling with the same prefix and other drives stay outside
  assert.equal(matchPathPattern('C:\\Users\\Alan\\Documents\\G7-other', pattern, win), false)
  assert.equal(matchPathPattern('D:\\Users\\Alan\\Documents\\G7\\proj', pattern, win), false)
  // exact (non-glob) pattern
  assert.equal(matchPathPattern('c:\\work\\G7', 'C:\\Work\\g7', win), true)
  // drive-less pattern matches on any drive
  assert.equal(matchPathPattern('D:\\work\\G7\\x', '/work/G7/**', win), true)
  assert.equal(matchPathPattern('C:\\work\\g7', '/work/G7/**', win), true)
  assert.equal(matchPathPattern('D:\\work\\G7-other', '/work/G7/**', win), false)
  // POSIX stays case-sensitive
  assert.equal(matchPathPattern('/work/g7/x', '/work/G7/**', 'linux'), false)
  assert.equal(matchPathPattern('/work/G7/x', '/work/G7/**', 'darwin'), true)
})

test('agent/pre-step enforces immediate privacy gating from modelSelection.provider even before requestHeader updates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-prestep-model-sel-'))
  try {
    const store = new MemoryStore(root)
    await store.writeNewMemory('infra/vps.md', 'VPS', 'public infra')
    await store.refreshIndexEntry('infra/vps.md', 'Public VPS note')
    await store.writeNewMemory('private/health/exam.md', 'Exam', 'private medical')
    await store.refreshIndexEntry('private/health/exam.md', 'Private health note')

    const config = resolveConfig({
      root,
      privacy: { restrictedProviders: ['llm-g7'] },
    })
    const deps: MemoryDeps = {
      config: () => config,
      store,
      defaultModel: () => ({ provider: 'cliproxy', model: 'claude-sonnet' }),
    }
    const readTool = { name: 'read_memory' } as unknown as ToolDefinition
    let preStepListener: ((payload: any, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>) | undefined
    const fakeCtx = {
      tools: { get: (name: string) => (name === 'read_memory' ? readTool : undefined) },
      on: (event: string, listener: any) => {
        if (event === 'agent/pre-step') preStepListener = listener
      },
    } as unknown as Context

    applyMemoryCatalogInjection(fakeCtx, deps, readTool)
    assert.ok(preStepListener, 'agent/pre-step listener registered')

    // Case 1: first step (requestHeader() is undefined) with restricted modelSelection
    const agentFirstStep = {
      session: {
        id: 'sess-1',
        header: { cwd: '/tmp/personal' },
        surface: { nodes: new Set<number>() },
        readEvents: async () => [],
        requestHeader: () => undefined,
      },
    }
    const baseMsg = createUserMessage({ content: [{ type: 'text', text: 'hello' }] })
    const res1 = await preStepListener!(
      {
        agent: agentFirstStep,
        signal: new AbortController().signal,
        modelSelection: { provider: 'llm-g7', model: 'deepseek-v4' },
      },
      async () => ({ kind: 'enter', messages: [baseMsg] }),
    )
    assert.equal(res1.kind, 'enter')
    const cat1 = catalogMessage(res1.messages)
    assert.ok(cat1, 'catalog injected in restricted mode')
    assert.match(cat1!.text, /restricted mode: private memories are hidden/)
    assert.match(cat1!.text, /infra\/vps\.md/)
    assert.doesNotMatch(cat1!.text, /private\/health\/exam\.md/)

    // Case 2: mid-session switch (requestHeader() still holds old unrestricted 'cliproxy', modelSelection is now 'llm-g7')
    const agentSwitched = {
      session: {
        id: 'sess-2',
        header: { cwd: '/tmp/personal' },
        surface: { nodes: new Set<number>() },
        readEvents: async () => [],
        requestHeader: () => ({ config: { provider: 'cliproxy', model: 'claude-sonnet' } }),
      },
    }
    const res2 = await preStepListener!(
      {
        agent: agentSwitched,
        signal: new AbortController().signal,
        modelSelection: { provider: 'llm-g7', model: 'deepseek-v4' },
      },
      async () => ({ kind: 'enter', messages: [baseMsg] }),
    )
    assert.equal(res2.kind, 'enter')
    const cat2 = catalogMessage(res2.messages)
    assert.ok(cat2, 'catalog injected after mid-session provider switch')
    assert.match(cat2!.text, /restricted mode: private memories are hidden/)
    assert.doesNotMatch(cat2!.text, /private\/health\/exam\.md/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('trustForExec returns restricted: true when either current requestHeader or next agent.model.current() is restricted', () => {
  const config = resolveConfig({
    privacy: { restrictedProviders: ['llm-g7'] },
  })
  const deps = {
    config: () => config,
    defaultModel: () => ({ provider: 'cliproxy', model: 'claude-sonnet' }),
  }

  // Case 1: requestHeader is still unrestricted ('cliproxy'), but next step is switched to restricted ('llm-g7')
  const execNextRestricted = {
    agent: {
      model: { current: () => ({ provider: 'llm-g7', model: 'deepseek-v4' }) },
      session: {
        header: { cwd: '/tmp/personal' },
        requestHeader: () => ({ config: { provider: 'cliproxy', model: 'claude-sonnet' } }),
      },
    },
  } as unknown as ToolExecution
  assert.deepEqual(trustForExec(execNextRestricted, deps), { restricted: true, reason: 'provider' })

  // Case 2: requestHeader is restricted ('llm-g7'), while next step is switched back to unrestricted ('cliproxy')
  const execCurrentRestricted = {
    agent: {
      model: { current: () => ({ provider: 'cliproxy', model: 'claude-sonnet' }) },
      session: {
        header: { cwd: '/tmp/personal' },
        requestHeader: () => ({ config: { provider: 'llm-g7', model: 'deepseek-v4' } }),
      },
    },
  } as unknown as ToolExecution
  assert.deepEqual(trustForExec(execCurrentRestricted, deps), { restricted: true, reason: 'provider' })

  // Case 3: both unrestricted -> allowed
  const execBothUnrestricted = {
    agent: {
      model: { current: () => ({ provider: 'cliproxy', model: 'claude-sonnet' }) },
      session: {
        header: { cwd: '/tmp/personal' },
        requestHeader: () => ({ config: { provider: 'cliproxy', model: 'claude-sonnet' } }),
      },
    },
  } as unknown as ToolExecution
  assert.deepEqual(trustForExec(execBothUnrestricted, deps), { restricted: false })
})

test('privacy: matchPathPattern supports multi-segment mid-path /**/ and ** globs without leaking siblings', () => {
  const pattern = '/Users/alan/Documents/**/G7/**'
  assert.equal(matchPathPattern('/Users/alan/Documents/G7', pattern, 'darwin'), true)
  assert.equal(matchPathPattern('/Users/alan/Documents/G7/x', pattern, 'darwin'), true)
  assert.equal(matchPathPattern('/Users/alan/Documents/a/G7/x', pattern, 'darwin'), true)
  assert.equal(matchPathPattern('/Users/alan/Documents/a/b/G7/x', pattern, 'darwin'), true)
  assert.equal(matchPathPattern('/Users/alan/Documents/a/b/c/G7/y/z', pattern, 'darwin'), true)
  // Sibling directories must NOT match
  assert.equal(matchPathPattern('/Users/alan/Documents/a/b/G7-other/x', pattern, 'darwin'), false)
  assert.equal(matchPathPattern('/Users/alan/Documents/a/G7other', pattern, 'darwin'), false)
  assert.equal(matchPathPattern('/Users/alan/Documents-other/a/G7/x', pattern, 'darwin'), false)

  // Single-segment * still matches only one segment
  const singleStar = '/Users/alan/Documents/*/G7/**'
  assert.equal(matchPathPattern('/Users/alan/Documents/a/G7/x', singleStar, 'darwin'), true)
  assert.equal(matchPathPattern('/Users/alan/Documents/a/b/G7/x', singleStar, 'darwin'), false)

  // Windows mid-path /**/ preserves case-insensitivity and drive-less matching
  assert.equal(matchPathPattern('C:\\Users\\Alan\\Documents\\a\\b\\g7\\x', 'C:\\Users\\Alan\\Documents\\**\\G7\\**', 'win32'), true)
  assert.equal(matchPathPattern('D:\\work\\a\\b\\g7\\x', '/work/**/G7/**', 'win32'), true)
  assert.equal(matchPathPattern('D:\\work\\a\\b\\g7-other\\x', '/work/**/G7/**', 'win32'), false)
})

test('extract: applyDecisionDetailed skips merge/update targeting public files under privatePaths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-extract-forced-private-'))
  try {
    const store = new MemoryStore(root)
    await store.writeNewMemory('dev/proj.md', 'Proj', 'public fact')
    await store.refreshIndexEntry('dev/proj.md', 'public project')
    await store.writeNewMemory('private/health/zhao.md', 'Zhao', 'baseline exam')
    await store.refreshIndexEntry('private/health/zhao.md', 'health baseline')

    const pubBefore = (await store.readFile('dev/proj.md')).content
    const trust = { restricted: false as const, forcedPrivateTopic: 'private/health' }

    // merge targeting a public file must be skipped, leaving the public file untouched
    const mergedPublic = await applyDecisionDetailed(store, {
      kind: 'merge', path: 'dev/proj.md', content: 'sensitive medical fact',
    }, { trust })
    assert.deepEqual(mergedPublic, { path: 'dev/proj.md', applied: 'skip' })
    assert.equal((await store.readFile('dev/proj.md')).content, pubBefore)

    // update targeting a public file must also be skipped
    const updatedPublic = await applyDecisionDetailed(store, {
      kind: 'update', path: 'dev/proj.md', content: 'overwrite with sensitive info', summaryVerdict: { kind: 'set', text: 'overwritten' },
    }, { trust })
    assert.deepEqual(updatedPublic, { path: 'dev/proj.md', applied: 'skip' })
    assert.equal((await store.readFile('dev/proj.md')).content, pubBefore)

    // merge and update targeting private files continue to succeed
    const mergedPrivate = await applyDecisionDetailed(store, {
      kind: 'merge', path: 'private/health/zhao.md', content: 'follow-up lab normal',
    }, { trust })
    assert.equal(mergedPrivate.applied, 'merge')
    assert.match((await store.readFile('private/health/zhao.md')).content, /follow-up lab normal/)

    const updatedPrivate = await applyDecisionDetailed(store, {
      kind: 'update', path: 'private/health/zhao.md', content: '2026 annual exam all normal', summaryVerdict: { kind: 'set', text: '2026 annual exam' },
    }, { trust })
    assert.equal(updatedPrivate.applied, 'update')
    assert.match((await store.readFile('private/health/zhao.md')).content, /2026 annual exam all normal/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
