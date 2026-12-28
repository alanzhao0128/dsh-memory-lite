/**
 * REAL-composition integration for the Phase 2 extraction executor: boots the
 * built plugin through the Loader, mocks `llm/stream`, drives extractOnce with
 * a structural session, and asserts the memory file, index, and checkpoint.
 * @module dsh-memory-lite/tests/extract-boot
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { MemoryStore } from '../src/memory-store.js'
import { resolveConfig } from '../src/config.js'
import { extractKeywords, extractOnce, type ExtractionSessionLike } from '../src/extract/index.js'
import { createStatusTracker } from '../src/status.js'
import { FakeConnectionService } from './fixtures/fake-connection.js'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PROJECT_BASE_URL = pathToFileURL(PROJECT_ROOT).href + '/'
const PLUGIN_ENTRY = join(PROJECT_ROOT, 'lib', 'index.js')
const FAKE_CONNECTION_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-connection.ts')
const FAKE_SESSION_DATA_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-session-data.ts')

function sessionLike(id: string, seq: number): ExtractionSessionLike {
  return {
    id,
    // No cwd: the peer falls back to defaultPeer (test-peer) for deterministic paths.
    header: {},
    events: [
      { type: 'user/message', seq: seq - 2, data: { content: [{ type: 'text', text: '我用 pnpm 管理依赖' }], role: 'user', id: 'u1', source: { kind: 'user' } } },
      { type: 'assistant/message', seq: seq - 1, data: { message: { role: 'assistant', content: [{ type: 'text', text: '好的，已了解。' }], source: { kind: 'model' } } } },
      { type: 'tool/result', seq, data: { message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c1', content: [{ type: 'text', text: 'done' }], isError: false }], source: { kind: 'tool' } } } },
    ],
    requestHeader: () => ({ config: { provider: 'huoshan', model: 'deepseek-v4-flash' } }),
  }
}

/** Drive one registered fetch route as the browser rpc.call would. */
async function callRpc(conn: FakeConnectionService, endpoint: string, payload: unknown): Promise<any> {
  const route = conn.fetchRoutes.get('/api/' + endpoint)
  assert.ok(route, 'memory-lite registered /api/' + endpoint)
  const response = await route!.fetch(new Request('http://host/api/' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'test-rpc', method: endpoint, payload }),
  }))
  const body = await response.json() as { result: unknown }
  return body.result
}
async function bootCtx(memoryRoot: string): Promise<Awaited<ReturnType<typeof boot>>> {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-extract-boot-'))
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
    '- id: memory-lite',
    '  name: "' + PLUGIN_ENTRY + '"',
    '  config:',
    '    root: ' + memoryRoot,
    '    extraction:',
    '      windowTurns: 20',
    '',
  ].join('\n'))
  return boot('dsh-extract-boot', configPath, [], undefined, PROJECT_BASE_URL)
}

/** Mock llm/stream to emit an optional usage chunk, text, then a stop finish. */
function mockStreamText(text: string, usage?: { inputTokens: number; outputTokens: number }): AsyncIterable<any> {
  return (async function* () {
    if (usage !== undefined) yield { type: 'usage', usage }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

test('extractOnce writes a create decision, index, and checkpoint through a mocked llm', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText(
      '{"decision":"create","category":"preferences","title":"pnpm","summary":"用户的包管理器偏好：pnpm","content":"用户使用 pnpm 作为包管理器"}',
      { inputTokens: 1234, outputTokens: 42 },
    ))
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-abc123', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())

    const memoryPath = join(tmp, 'memories', 'preferences', 'pnpm.md')
    const memory = await readFile(memoryPath, 'utf8')
    assert.match(memory, /# pnpm/)
    assert.match(memory, /## Current/)
    assert.match(memory, /用户使用 pnpm/)

    const index = await readFile(join(tmp, 'memories', '_index.md'), 'utf8')
    assert.match(index, /preferences\/pnpm\.md: 用户的包管理器偏好：pnpm\n/)

    const checkpointText = await readFile(join(tmp, 'sessions', 'session-abc123.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.equal(checkpoint.checkpoint.seq, 30)
    assert.equal(checkpoint.audit.length, 1)
    assert.equal(checkpoint.audit[0].decision, 'create')
    assert.deepEqual(checkpoint.audit[0].route, { provider: 'huoshan', model: 'deepseek-v4-flash' })
    // Per-run metrics: real usage from the stream, one call, a wall-clock duration.
    assert.equal(checkpoint.audit[0].llmCalls, 1)
    assert.equal(checkpoint.audit[0].inputTokens, 1234)
    assert.equal(checkpoint.audit[0].outputTokens, 42)
    assert.ok(typeof checkpoint.audit[0].durationMs === 'number' && checkpoint.audit[0].durationMs >= 0)

    // Peer-level summary log records the same run as one JSON line.
    const logText = await readFile(join(tmp, 'sessions', 'extraction.log'), 'utf8')
    const logLine = JSON.parse(logText.trim().split('\n')[0])
    assert.equal(logLine.session, 'session-abc123')
    assert.equal(logLine.outcome, 'create')
    assert.equal(logLine.decision, 'create')
    assert.equal(logLine.llmCalls, 1)
    assert.equal(logLine.inputTokens, 1234)
    assert.equal(logLine.outputTokens, 42)
    assert.deepEqual(logLine.route, { provider: 'huoshan', model: 'deepseek-v4-flash' })
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('a create without a summary costs one re-summarize call and lands its answer in the index', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    const systems: string[] = []
    ctx.on('llm/stream', (options: any) => {
      systems.push(String(options.system))
      return String(options.system).includes('catalog summary of ONE memory file')
        ? mockStreamText('{"summary":"用户的包管理器偏好"}')
        : mockStreamText('{"decision":"create","category":"preferences","title":"pnpm","content":"用户使用 pnpm"}')
    })
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    await extractOnce(sessionLike('session-nosummary', 30), { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    assert.equal(systems.length, 2)
    assert.match(await readFile(join(tmp, 'memories', 'preferences', 'pnpm.md'), 'utf8'), /用户使用 pnpm/)
    assert.match(await readFile(join(tmp, 'memories', '_index.md'), 'utf8'), /preferences\/pnpm\.md: 用户的包管理器偏好\n/)
    const logLine = JSON.parse((await readFile(join(tmp, 'sessions', 'extraction.log'), 'utf8')).trim().split('\n')[0])
    assert.equal(logLine.llmCalls, 2)
    assert.equal(logLine.summaryResummarized, 1)
    assert.equal(logLine.summaryStaleMarked, 0)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce recovers a prose answer via one bounded repair call', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    let calls = 0
    ctx.on('llm/stream', () => {
      calls += 1
      return calls === 1
        ? mockStreamText('I think Alan uses pnpm as his package manager. Decision: create a preferences memory.')
        : mockStreamText('{"decision":"create","category":"preferences","title":"pnpm","summary":"pnpm 偏好","content":"用户使用 pnpm"}')
    })
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-abc789', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())

    // One repair call on top of the original call; the memory is written.
    assert.equal(calls, 2)
    await access(join(tmp, 'memories', 'preferences', 'pnpm.md'), constants.F_OK)
    const checkpointText = await readFile(join(tmp, 'sessions', 'session-abc789.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.equal(checkpoint.audit[0].decision, 'create')
    assert.equal(checkpoint.audit[0].note, 'parse-error-recovered')
    assert.equal(checkpoint.audit[0].llmCalls, 2)
    const logText = await readFile(join(tmp, 'sessions', 'extraction.log'), 'utf8')
    const logLine = JSON.parse(logText.trim().split('\n')[0])
    assert.equal(logLine.outcome, 'parse-error-recovered')
    assert.equal(logLine.decision, 'create')
    assert.equal(logLine.llmCalls, 2)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce records a parse-error audit but keeps the checkpoint for retry', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('not json at all'))
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-abc456', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())

    const checkpointText = await readFile(join(tmp, 'sessions', 'session-abc456.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    // A failed run must NOT advance the bookmark: the window is retried on the
    // next trigger instead of being silently dropped.
    assert.equal(checkpoint.checkpoint.seq, 0)
    assert.match(checkpoint.audit[0].note, /parse-error/)
    // Main call + one bounded repair call both failed to parse.
    assert.equal(checkpoint.audit[0].llmCalls, 2)
    assert.ok(checkpoint.audit[0].inputTokens > 0)
    // No memory file was written.
    await assert.rejects(() => access(join(tmp, 'memories', 'preferences', 'pnpm.md'), constants.F_OK))
    const logText = await readFile(join(tmp, 'sessions', 'extraction.log'), 'utf8')
    const logLine = JSON.parse(logText.trim().split('\n')[0])
    assert.equal(logLine.outcome, 'parse-error')
    assert.equal(logLine.llmCalls, 2)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('session/event window trigger fires extraction through the plugin listener (std:timer inject)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"skip"}', { inputTokens: 5, outputTokens: 3 }))
    // A live-ish session: 20 surface events in the log; no cwd -> defaultPeer test-peer.
    const events: any[] = []
    for (let i = 0; i < 20; i++) {
      events.push({ type: 'user/message', seq: i, data: { content: [{ type: 'text', text: 'msg ' + i }], role: 'user', id: 'u' + i, source: { kind: 'user' } } })
    }
    const sessionData = await (ctx as any).sessionData.create('session-listener-test')
    const session = {
      id: 'session-listener-test',
      header: {},
      events,
      readonlyView: () => sessionData.readonlyView(),
      requestHeader: () => ({ config: { provider: 'huoshan', model: 'deepseek-v4-flash' } }),
    }
    // Replay the events through the session/event firehose: the plugin listener
    // must bump pending and schedule an extraction on the 20th (which exercises
    // resetIdle -> ctx.timeout, i.e. the 'std:timer' inject that was previously missing).
    for (let i = 0; i < 20; i++) ctx.emit('session/event', session, events[i])
    await new Promise((resolve) => setTimeout(resolve, 300))
    const checkpointText = await readFile(join(tmp, 'sessions', 'session-listener-test.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.equal(checkpoint.checkpoint.seq, 19)
    assert.equal(checkpoint.audit.length, 1)
    assert.equal(checkpoint.audit[0].decision, 'skip')
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('/memory-status RPC channel serves the tracker snapshot', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    const conn = ctx.get('connection') as FakeConnectionService
    const result = await callRpc(conn, 'memory-status/snapshot', {}) as {
      ok: boolean
      value: { mode: string; status: string; last: unknown }
    }
    assert.equal(result.ok, true)
    assert.equal(result.value.mode, 'incremental')
    // Fresh tracker in the booted plugin: no data yet = ok (green).
    assert.equal(result.value.status, 'ok')
    assert.equal(result.value.last, null)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('/memory-vault RPC channel lists vault topics and privacy settings', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const store = new MemoryStore(tmp)
  await store.writeNewMemory('infra/vps.md', 'VPS', 'contabo')
  await store.refreshIndexEntry('infra/vps.md', 'Contabo VPS')
  await store.writeNewMemory('private/health/exam.md', 'Exam', '2026')
  await store.refreshIndexEntry('private/health/exam.md', '2026 health exam')
  const ctx = await bootCtx(tmp)
  try {
    const conn = ctx.get('connection') as FakeConnectionService
    const result = await callRpc(conn, 'memory-vault/snapshot', {}) as {
      ok: boolean
      value: { totalMemories: number; topics: Array<{ topic: string; isPrivate: boolean; count: number }>; privacy: { namespace: string; hidePrivate: boolean } }
    }
    assert.equal(result.ok, true)
    assert.equal(result.value.totalMemories, 2)
    assert.ok(result.value.topics.some(t => t.topic === 'infra' && !t.isPrivate && t.count === 1))
    assert.ok(result.value.topics.some(t => t.topic === 'private/health' && t.isPrivate && t.count === 1))
    assert.equal(result.value.privacy.namespace, 'private')
    assert.equal(result.value.privacy.hidePrivate, false)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})




test('/memory-status fetch route rejects bad requests like the official rpcFetchHandler', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-err-'))
  const ctx = await bootCtx(tmp)
  try {
    const conn = ctx.get('connection') as FakeConnectionService
    const route = conn.fetchRoutes.get('/api/memory-status/snapshot')
    assert.ok(route, 'memory-lite registered the /api/memory-status/snapshot route')
    // Non-POST -> 404 (official behavior).
    const notPost = await route!.fetch(new Request('http://host/api/memory-status/snapshot', { method: 'GET' }))
    assert.equal(notPost.status, 404)
    // Wrong content-type -> 415 (official behavior).
    const badMedia = await route!.fetch(new Request('http://host/api/memory-status/snapshot', {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
    }))
    assert.equal(badMedia.status, 415)
    // Body is not JSON -> 400.
    const badBody = await route!.fetch(new Request('http://host/api/memory-status/snapshot', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json',
    }))
    assert.equal(badBody.status, 400)
    // Malformed envelope -> 400 + gateway/bad-request.
    const badEnvelope = await route!.fetch(new Request('http://host/api/memory-status/snapshot', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'nope', rpcId: 7 }),
    }))
    assert.equal(badEnvelope.status, 400)
    const envelopeBody = await badEnvelope.json() as { result: { ok: boolean; error: { code: string } } }
    assert.equal(envelopeBody.result.ok, false)
    assert.equal(envelopeBody.result.error.code, 'gateway/bad-request')
    // Method mismatch -> 400 (official behavior).
    const badMethod = await route!.fetch(new Request('http://host/api/memory-status/snapshot', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'memory-other/snapshot', payload: {} }),
    }))
    assert.equal(badMethod.status, 400)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce recovers when a session-format migration renumbered the event seq', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"create","category":"preferences","title":"pnpm","content":"用户使用 pnpm"}'))
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-rebased', 30)
    // A bookmark written under the PREVIOUS numbering (v0 log, before the
    // v0->v1->v2->v3 migration renumbered events) sits past the log's end.
    const state = { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1 as const, checkpoint: { seq: 1720443 }, digest: '', audit: [] }, idleDispose: null, cancel: null }
    await extractOnce(session, state, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    // The stale bookmark was discarded and the recent window extracted.
    await access(join(tmp, 'memories', 'preferences', 'pnpm.md'), constants.F_OK)
    assert.equal(state.checkpoint.checkpoint.seq, 30)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce clears pending and records nothing when the window is empty', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-empty', 5)
    // Counter stuck above the threshold with an already-extracted log: the
    // bookmark is valid (seq 5 == last event), so nothing can be selected.
    const state = { pending: 120, lastExtractAt: null, inFlight: true, checkpoint: { version: 1 as const, checkpoint: { seq: 5 }, digest: '', audit: [] }, idleDispose: null, cancel: null }
    await extractOnce(session, state, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    assert.equal(state.pending, 0)
    // No run was recorded (no LLM call, no checkpoint file).
    await assert.rejects(() => access(join(tmp, 'sessions', 'session-empty.json'), constants.F_OK))
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce keeps the checkpoint when the llm stream fails', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => (async function* (): AsyncIterable<any> { throw new Error('provider down') })())
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-llmerr', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    const checkpoint = JSON.parse(await readFile(join(tmp, 'sessions', 'session-llmerr.json'), 'utf8'))
    assert.match(checkpoint.audit[0].note, /llm-error/)
    assert.equal(checkpoint.checkpoint.seq, 0)
    const logLine = JSON.parse((await readFile(join(tmp, 'sessions', 'extraction.log'), 'utf8')).trim().split('\n')[0])
    assert.equal(logLine.outcome, 'llm-error')
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce records the provider failure detail on a terminal error finish', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => (async function* (): AsyncIterable<any> {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { message: 'pi-ai provider "huoshan" has no configured model "deepseek-v4-flash"', code: 'UNKNOWN_MODEL' },
        },
      }
    })())
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-llmdetail', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    const checkpoint = JSON.parse(await readFile(join(tmp, 'sessions', 'session-llmdetail.json'), 'utf8'))
    // The note carries the provider's own wording, so a dead model route is
    // diagnosable from the audit log alone (it used to say only llm-error).
    assert.match(checkpoint.audit[0].note, /llm-error/)
    assert.match(checkpoint.audit[0].note, /no configured model/)
    assert.match(checkpoint.audit[0].note, /UNKNOWN_MODEL/)
    assert.equal(checkpoint.checkpoint.seq, 0)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce treats a max-tokens finish as llm-error instead of parsing truncated JSON', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    let seenMaxTokens: number | undefined
    ctx.on('llm/stream', (options: any) => {
      seenMaxTokens = options.maxTokens
      return (async function* (): AsyncIterable<any> {
        yield { type: 'text-delta', index: 0, text: '{"decision":"skip","reason":"truncated' }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
      })()
    })
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-maxtokens', 30)
    await extractOnce(session, { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null }, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())
    assert.equal(seenMaxTokens, 32768)
    const checkpoint = JSON.parse(await readFile(join(tmp, 'sessions', 'session-maxtokens.json'), 'utf8'))
    assert.equal(checkpoint.audit[0].maxTokens, 32768)
    assert.match(checkpoint.audit[0].note, /llm-error: Error: llm stream finished with max-tokens/)
    assert.equal(checkpoint.checkpoint.seq, 0)
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce uses the global default model when route is unset (§17)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"create","category":"preferences","title":"pnpm","content":"用户使用 pnpm"}'))
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-global-default', 30)
    // No extraction.llm.route; deps.defaultModel supplies the global default.
    const defaultModel = () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
    await extractOnce(
      session,
      { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null },
      ctx,
      { config: () => config, store, defaultModel },
      new AbortController().signal,
      createStatusTracker(),
    )

    const checkpointText = await readFile(join(tmp, 'sessions', 'session-global-default.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.deepEqual(checkpoint.audit[0].route, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce prefers an explicit route over the global default and passes the effort (§17)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"skip"}'))
    const store = new MemoryStore(tmp)
    // Route configured: fixed, ignores the global default.
    const config = resolveConfig({
      root: tmp,
      extraction: { llm: { route: 'huoshan/deepseek-v4-flash', reasoningEffort: 'high' } },
    })
    const session = sessionLike('session-explicit-route', 30)
    const defaultModel = () => ({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max' })
    await extractOnce(
      session,
      { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null },
      ctx,
      { config: () => config, store, defaultModel },
      new AbortController().signal,
      createStatusTracker(),
    )

    const checkpointText = await readFile(join(tmp, 'sessions', 'session-explicit-route.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.deepEqual(checkpoint.audit[0].route, { provider: 'huoshan', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce falls back to the session header when no route and no global default (§17)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"skip"}'))
    const store = new MemoryStore(tmp)
    const config = resolveConfig({ root: tmp, extraction: { messageScope: ['user', 'assistant', 'tool_result'] } })
    const session = sessionLike('session-header-fallback', 30)
    // defaultModel returns empty (e.g. service absent) -> falls back to requestHeader.
    const defaultModel = () => ({ provider: '', model: '' })
    await extractOnce(
      session,
      { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null },
      ctx,
      { config: () => config, store, defaultModel },
      new AbortController().signal,
      createStatusTracker(),
    )

    const checkpointText = await readFile(join(tmp, 'sessions', 'session-header-fallback.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.deepEqual(checkpoint.audit[0].route, { provider: 'huoshan', model: 'deepseek-v4-flash' })
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})


test('extractOnce splits a route whose model id contains a slash (§17, pi-ai style)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-mem-'))
  const ctx = await bootCtx(tmp)
  try {
    ctx.on('llm/stream', () => mockStreamText('{"decision":"skip"}'))
    const store = new MemoryStore(tmp)
    // commandcode provider, model id "deepseek/deepseek-v4-flash" — the provider is the
    // first segment, the model is everything after it.
    const config = resolveConfig({
      root: tmp,
      extraction: { llm: { route: 'commandcode/deepseek/deepseek-v4-flash', reasoningEffort: 'high' } },
    })
    const session = sessionLike('session-slash-route', 30)
    await extractOnce(
      session,
      { pending: 3, lastExtractAt: null, inFlight: true, checkpoint: { version: 1, checkpoint: { seq: 0 }, digest: '', audit: [] }, idleDispose: null, cancel: null },
      ctx,
      { config: () => config, store },
      new AbortController().signal,
      createStatusTracker(),
    )
    const checkpointText = await readFile(join(tmp, 'sessions', 'session-slash-route.json'), 'utf8')
    const checkpoint = JSON.parse(checkpointText)
    assert.deepEqual(checkpoint.audit[0].route, { provider: 'commandcode', model: 'deepseek/deepseek-v4-flash', reasoningEffort: 'high' })
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractOnce respects extraction.includeDigest = false (omits digest from prompt and skips rollDigest)', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const tmp = await mkdtemp(join(tmpdir(), 'dsh-extract-nodigest-'))
  const ctx = await bootCtx(tmp)
  try {
    const prompts: string[] = []
    ctx.on('llm/stream', (options: any) => {
      const firstMsg = options?.messages?.[0]?.content?.[0]?.text ?? ''
      prompts.push(String(firstMsg))
      return mockStreamText('{"decision":"skip"}')
    })
    const store = new MemoryStore(tmp)
    const config = resolveConfig({
      root: tmp,
      extraction: { includeDigest: false, messageScope: ['user', 'assistant', 'tool_result'] },
    })
    const session = sessionLike('session-no-digest', 30)
    const state = {
      pending: 3,
      lastExtractAt: null,
      inFlight: true,
      checkpoint: { version: 1 as const, checkpoint: { seq: 0 }, digest: 'PREVIOUS DIGEST SENTINEL', audit: [] },
      idleDispose: null,
      cancel: null,
    }
    await extractOnce(session, state, ctx, { config: () => config, store }, new AbortController().signal, createStatusTracker())

    assert.equal(prompts.length, 1)
    assert.ok(!prompts[0]!.includes('PREVIOUS DIGEST SENTINEL'), 'digest must not be sent when includeDigest is false')
    assert.ok(!prompts[0]!.includes('Session digest'), 'Session digest heading must be omitted when includeDigest is false')
    // Existing digest in checkpoint must remain untouched (rollDigest not called)
    const checkpoint = JSON.parse(await readFile(join(tmp, 'sessions', 'session-no-digest.json'), 'utf8'))
    assert.equal(checkpoint.digest, 'PREVIOUS DIGEST SENTINEL')
  } finally {
    await ctx.fiber.dispose()
    await rm(tmp, { recursive: true, force: true })
  }
})

test('extractKeywords produces CJK bigrams while filtering stop chars and keeping Latin words', () => {
  const zh = extractKeywords('请记住用户喜欢用深色主题', 8)
  assert.ok(zh.length > 0, 'pure Chinese text must produce non-empty keywords')
  assert.ok(zh.includes('深色') || zh.includes('主题') || zh.includes('喜欢'))

  const repeated = extractKeywords('用户喜欢深色主题，深色主题很护眼，喜欢深色', 8)
  assert.equal(repeated[0], '深色')

  // Single-char stop words (的, 是, 和, 我, 你, 不) must not form junk bigrams
  const withStop = extractKeywords('我的苹果是红色的和你的不同', 8)
  assert.ok(withStop.includes('苹果'))
  assert.ok(withStop.includes('红色'))
  assert.ok(!withStop.some(k => /[的是和我你不]/.test(k)))

  // Latin keywords continue to work alongside CJK
  const mixed = extractKeywords('Docker container 部署在 Contabo 上，使用 Docker', 8)
  assert.equal(mixed[0], 'docker')
  assert.ok(mixed.includes('container'))
  assert.ok(mixed.includes('contabo'))
  assert.ok(mixed.includes('部署'))
})
