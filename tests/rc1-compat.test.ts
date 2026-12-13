/**
 * REAL-composition compatibility tests for DSH 0.3.0-rc.1:
 *  - Native root (`@deepseek-ai/dsh-tool-registry-native`):
 *    - 5 memory tools registered with `host: 'independent'`
 *    - `read_memory` and `search_memory` opt into `isConcurrencySafe`, 3 write tools stay exclusive
 *    - `restrict({ deny: ['read_memory'] })` suppresses catalog injection
 *    - `origin`-wrapped copy (simulating `dsh-tool-exec-host` `copyDefinition`) permits catalog injection
 *  - PTC root (`@deepseek-ai/dsh-tool-registry-ptc`):
 *    - `ctx.tools.get('read_memory', agent) === undefined` and `ctx.tools.get('run_code', agent) !== undefined`
 *    - `agent/pre-step` injects BOTH L0 catalog and Global Charter
 *    - all 5 memory tools enter the PTC bindings / TypeScript SDK
 * @module dsh-memory-lite/tests/rc1-compat
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolRegistry } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { MemoryStore } from '../src/memory-store.js'
import { catalogMessage } from '../src/catalog.js'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PROJECT_BASE_URL = pathToFileURL(PROJECT_ROOT).href + '/'
const PLUGIN_ENTRY = join(PROJECT_ROOT, 'lib', 'index.js')
const FAKE_PTC_RUNTIME_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-ptc-runtime.ts')
const FAKE_SESSION_DATA_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-session-data.ts')

const ALL_TOOL_NAMES = ['read_memory', 'search_memory', 'remember', 'update_memory', 'forget_memory'] as const

function makeAgent(id: string, cwd: string): Agent {
  return {
    id,
    model: {
      current: () => ({ provider: 'cliproxy', model: 'claude-sonnet' }),
    },
    session: {
      id,
      firstLiveSeq: 0,
      header: { cwd },
      surface: { nodes: new Set<number>() },
      readEvents: async () => [],
      requestHeader: () => ({ config: { provider: 'cliproxy', model: 'claude-sonnet' } }),
    },
  } as unknown as Agent
}

async function seedVault(memoryRoot: string): Promise<void> {
  const store = new MemoryStore(memoryRoot)
  await store.writeNewMemory('infra/cpa.md', 'CPA', 'CPA reverse proxy on port 8317')
  await store.refreshIndexEntry('infra/cpa.md', 'CPA reverse proxy handbook')
  await writeFile(join(memoryRoot, 'AGENTS.md'), '# Custom Global Charter\nAlways verify before mutating.\n', 'utf8')
}

async function triggerPreStep(
  ctx: Awaited<ReturnType<typeof boot>>,
  agent: Agent,
): Promise<PreStepDecision> {
  const userMsg = createUserMessage({ content: [{ type: 'text', text: 'hello' }] })
  const payload = {
    agent,
    messages: [userMsg],
    turn: 1,
    step: 1,
    signal: new AbortController().signal,
    modelSelection: { provider: 'cliproxy', model: 'claude-sonnet' },
  }
  return await (ctx as any).waterfall(
    scopeTarget(ctx.agents, agent),
    'agent/pre-step',
    payload,
    async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [userMsg] }),
  )
}

/** Mimics `dsh-tool-exec-host`'s `copyDefinition`: creates a distinct wrapper with `origin` pointing to `definition`. */
function wrapDefinitionLikeExecHost(definition: ToolDefinition): ToolDefinition {
  const descriptors = Object.getOwnPropertyDescriptors(definition)
  descriptors.origin = { value: definition, enumerable: true, configurable: true, writable: false }
  return Object.create(Object.getPrototypeOf(definition) as object | null, descriptors) as ToolDefinition
}

/** A minimal host registry that wraps every entry from the included root via `origin`. */
function createWrappingHostRegistry(): ToolRegistry {
  let rootView: Pick<ToolRegistry, 'get' | 'getAll'> | undefined
  const cache = new WeakMap<ToolDefinition, ToolDefinition>()
  const wrap = (def: ToolDefinition): ToolDefinition => {
    let wrapped = cache.get(def)
    if (wrapped === undefined) {
      wrapped = wrapDefinitionLikeExecHost(def)
      cache.set(def, wrapped)
    }
    return wrapped
  }
  return {
    register(): () => void {
      throw new Error('wrapping host registry has no tools of its own')
    },
    include(view) {
      rootView = view
      return () => { if (rootView === view) rootView = undefined }
    },
    get(name, scope) {
      const def = rootView?.get(name, scope)
      return def === undefined ? undefined : wrap(def)
    },
    getAll(scope) {
      return (rootView?.getAll(scope) ?? []).map(wrap)
    },
  }
}

test('rc.1 Native root: host=independent, concurrency safety, restrict skip, and exec-host origin pass-through', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-rc1-native-'))
  try {
    const memoryRoot = join(cwd, 'memory')
    await seedVault(memoryRoot)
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
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '  config:',
      `    root: ${memoryRoot}`,
      '',
    ].join('\n'))

    const ctx = await boot('dsh-rc1-native-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      // 1. All 5 tools registered with host: 'independent'
      for (const toolName of ALL_TOOL_NAMES) {
        const tool = ctx.tools.get(toolName)
        assert.ok(tool, `expected tool ${toolName} under native root`)
        assert.equal(tool.host, 'independent', `${toolName} must declare host: 'independent'`)
      }

      // 2. Read-only tools opt into concurrency safety; write/delete tools stay exclusive
      assert.equal(ctx.tools.get('read_memory')!.isConcurrencySafe?.({ path: 'infra/cpa.md' }), true)
      assert.equal(ctx.tools.get('search_memory')!.isConcurrencySafe?.({ query: 'cpa' }), true)
      assert.equal(ctx.tools.get('remember')!.isConcurrencySafe, undefined)
      assert.equal(ctx.tools.get('update_memory')!.isConcurrencySafe, undefined)
      assert.equal(ctx.tools.get('forget_memory')!.isConcurrencySafe, undefined)

      // 3. Normal agent gets catalog + global charter injected
      const agentAllowed = makeAgent('native-allowed', cwd)
      const allowedDecision = await triggerPreStep(ctx, agentAllowed)
      assert.equal(allowedDecision.kind, 'enter')
      const allowedCatalog = catalogMessage(allowedDecision.messages)
      assert.ok(allowedCatalog, 'native root injects catalog for unrestricted agent')
      assert.match(allowedCatalog!.text, /Custom Global Charter/)
      assert.match(allowedCatalog!.text, /infra\/cpa\.md/)

      // 4. Agent with restrict({ deny: ['read_memory'] }) skips catalog injection
      const agentDenied = makeAgent('native-denied', cwd)
      const deniedScope = createScope(ctx, agentDenied)
      try {
        deniedScope.ctx.get('tools')!.restrict({ deny: ['read_memory'] })
        assert.equal(ctx.tools.get('read_memory', agentDenied), undefined)
        const deniedDecision = await triggerPreStep(ctx, agentDenied)
        assert.equal(deniedDecision.kind, 'enter')
        assert.equal(catalogMessage(deniedDecision.messages), undefined, 'denied read_memory must skip catalog injection')
      } finally {
        await deniedScope.dispose()
      }

      // 5. Exec-host wrapped copy (origin -> original read_memory) still injects catalog
      const rawReadTool = ctx.tools.get('read_memory')!
      const agentWrapped = makeAgent('native-wrapped', cwd)
      const wrappedScope = createScope(ctx, agentWrapped)
      try {
        wrappedScope.ctx.get('tools')!.setHosts(createWrappingHostRegistry())
        const resolved = ctx.tools.get('read_memory', agentWrapped)
        assert.ok(resolved, 'wrapped read_memory resolves')
        assert.notEqual(resolved, rawReadTool, 'wrapped copy has distinct identity')
        assert.equal(resolved!.origin, rawReadTool, 'wrapped copy preserves origin link')

        const wrappedDecision = await triggerPreStep(ctx, agentWrapped)
        assert.equal(wrappedDecision.kind, 'enter')
        const wrappedCatalog = catalogMessage(wrappedDecision.messages)
        assert.ok(wrappedCatalog, 'origin-wrapped read_memory must permit catalog injection')
        assert.match(wrappedCatalog!.text, /Custom Global Charter/)
        assert.match(wrappedCatalog!.text, /infra\/cpa\.md/)
      } finally {
        await wrappedScope.dispose()
      }
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('rc.1 PTC root: injects L0 catalog + Global Charter and binds all 5 tools into PTC SDK', async () => {
  await access(PLUGIN_ENTRY, constants.F_OK)
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-rc1-ptc-'))
  try {
    const memoryRoot = join(cwd, 'memory')
    await seedVault(memoryRoot)
    const configPath = join(cwd, 'cordis.yml')
    await writeFile(configPath, [
      '- id: fake-session-data',
      `  name: "${FAKE_SESSION_DATA_ENTRY}"`,
      '- name: "@deepseek-ai/dsh-session-projection"',
      '- name: "@deepseek-ai/dsh-system-prompt"',
      '- name: "@deepseek-ai/dsh-tools"',
      '- id: fake-ptc-runtime',
      `  name: "${FAKE_PTC_RUNTIME_ENTRY}"`,
      '- name: "@deepseek-ai/dsh-tool-registry-ptc"',
      '- name: "@deepseek-ai/dsh-agent"',
      '- name: "@deepseek-ai/dsh-llm"',
      '- name: "@deepseek-ai/cordis-plugin-timer"',
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '  config:',
      `    root: ${memoryRoot}`,
      '',
    ].join('\n'))

    const ctx = await boot('dsh-rc1-ptc-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const agent = makeAgent('ptc-agent', cwd)

      // 1. Under PTC root, direct lookup hides read_memory and exposes run_code
      assert.equal(ctx.tools.get('read_memory', agent), undefined)
      assert.ok(ctx.tools.get('run_code', agent), 'run_code entry must exist under PTC root')

      // 2. agent/pre-step still injects BOTH L0 catalog and Global Charter
      const decision = await triggerPreStep(ctx, agent)
      assert.equal(decision.kind, 'enter')
      const catalog = catalogMessage(decision.messages)
      assert.ok(catalog, 'PTC root must inject memory catalog')
      assert.match(catalog!.text, /Custom Global Charter/, 'Global Charter must be present under PTC root')
      assert.match(catalog!.text, /infra\/cpa\.md/, 'L0 catalog entries must be present under PTC root')

      // 3. All 5 memory tools enter the PTC bindings / TypeScript SDK rendered into the system prompt
      const toolStep = ToolStep.capture(ctx.tools, agent)
      const assembled = await ctx.systemPrompt.assemble({ agent, scope: agent, toolStep })
      const sdkSection = assembled.sections.find(s => s.name === 'tools:sdk')
      assert.ok(sdkSection, 'PTC tools:sdk section rendered in system prompt')
      for (const toolName of ALL_TOOL_NAMES) {
        assert.match(sdkSection!.text, new RegExp(`\\b${toolName}\\b`), `PTC SDK must declare ${toolName}`)
      }
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
