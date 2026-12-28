/**
 * Regression tests for the browser half (lib/client.js): it must evaluate as a
 * classic-script under the ModuleLoader contract (declares module/exports —
 * a missing shell previously broke startup with "exports is not defined"),
 * return a plugin with apply/inject, and register both the header indicator
 * (conversation.session.header.utilities) and the settings page
 * (settings.section) with the settingsScope service bound.
 * @module dsh-memory-lite/tests/client
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_ENTRY = join(PROJECT_ROOT, 'lib', 'client.js')

interface ModuleLoaderEntry { id: string; factory: (require: (name: string) => unknown) => unknown }
interface SlotEntry { name: string; id: string; order?: number; component: unknown }

function loadClient(): ModuleLoaderEntry {
  let registered: ModuleLoaderEntry | null = null
  ;(globalThis as Record<string, unknown>).window = {
    __ModuleLoader__: { load: (entry: ModuleLoaderEntry) => { registered = entry } },
  }
  ;(globalThis as Record<string, unknown>).document = {
    addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible',
  }
  const src = readFileSync(CLIENT_ENTRY, 'utf8')
  // Evaluate in this context (module-scope eval: indirect eval keeps globals).
  // eslint-disable-next-line no-eval
  ;(0, eval)(src)
  assert.ok(registered, 'client.js must register a module-loader entry')
  return registered!
}

const reactStub = {
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: unknown) => fn,
  useState: (v: unknown) => [v, () => {}],
}
const jsxStub = { jsx: (_t: unknown, p: unknown) => ({ p }), jsxs: (_t: unknown, p: unknown) => ({ p }) }
const fakeRequire = (name: string): unknown => {
  if (name === 'react') return reactStub
  if (name === 'react/jsx-runtime') return jsxStub
  throw new Error('unexpected require: ' + name)
}

/** Fake settingsScope: bind returns a scope whose snapshot is empty/ready. */
const fakeScope = {
  getSnapshot: () => ({ status: 'ready', value: {}, base: undefined, user: undefined, revision: 1, writable: true, mode: 'host' }),
  subscribe: () => () => {},
  set: async () => {}, unset: async () => {},
}

function applyWith(): { entries: SlotEntry[]; inject: string[] } {
  const { factory } = loadClient()
  const plugin = factory(fakeRequire) as { apply: (ctx: unknown, config: unknown) => void; inject: string[] }
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual(plugin.inject, ['connection', 'slots'])
  const entries: SlotEntry[] = []
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return {
        rpc: { call: async () => ({ ok: true, value: null }) },
        api: {
          settings: { mutate: async () => ({ result: { ok: true } }) },
          llm: { models: async () => ({ result: { ok: true, value: { groups: [], failures: [] } } }) },
        },
      }
      if (name === 'settingsScope') return { bind: () => fakeScope }
      return null
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => { entries.push(fn() as SlotEntry) },
      register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }),
    },
  }
  plugin.apply(fakeCtx, {})
  assert.ok(entries.length >= 2, 'apply must register both slots')
  return { entries, inject: plugin.inject }
}

test('client.js evaluates and registers the header indicator + settings page', () => {
  const { entries } = applyWith()
  const header = entries.find(e => e.name === 'conversation.session.header.utilities')
  assert.ok(header, 'header indicator entry registered')
  assert.equal(header!.id, 'memory-lite-status')
  // -20 < open-in-app (-10): the status pill sits left of the workspace
  // open-in-app split button (Finder/VSCode/Xcode).
  assert.equal(header!.order, -20)
  assert.equal(typeof header!.component, 'function')

  const settings = entries.find(e => e.name === 'settings.section')
  assert.ok(settings, 'settings page entry registered')
  assert.equal(settings!.id, 'memory-lite')
  assert.equal(typeof settings!.component, 'function')
})

test('client.js declares universal services in inject (dual-track compatibility)', () => {
  const { inject } = applyWith()
  assert.deepEqual(inject, ['connection', 'slots'], 'inject declares only universal services without hardcoding settingsScope or configForms')
})

test('status tooltip says waiting to extract in Chinese and English', () => {
  const { factory } = loadClient()
  const plugin = factory(fakeRequire) as {
    __test?: {
      tooltipOf: (down: boolean, snap: unknown, lang?: string) => string
      langFromLocale: (locale: unknown) => string
    }
  }
  const { tooltipOf, langFromLocale } = plugin.__test!
  const waiting = { status: 'ok', mode: 'incremental', last: null }
  assert.equal(tooltipOf(false, waiting, 'zh'), 'memory-lite: 正常（等待提取）')
  assert.equal(tooltipOf(false, waiting, 'en'), 'memory-lite: ready to extract')
  assert.ok(!tooltipOf(false, waiting, 'zh').includes('尚无运行'))
  assert.equal(langFromLocale({ getLocale: () => ({ active: 'zh-CN' }) }), 'zh')
  assert.equal(langFromLocale({ getLocale: () => ({ active: 'en-US' }) }), 'en')
  assert.equal(langFromLocale(undefined), 'zh')
})

test('client.js binds settingsScope in dsh <= 0.1.5 environments', () => {
  const { factory } = loadClient()
  const plugin = factory(fakeRequire) as { apply: (ctx: unknown) => void }
  const bound: string[] = []
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return {
        rpc: { call: async () => ({ ok: true, value: null }) },
        api: { settings: { mutate: async () => ({ result: { ok: true } }) }, llm: { models: async () => ({ result: { ok: true, value: { groups: [], failures: [] } } }) } },
      }
      if (name === 'settingsScope') return { bind: (opts: { namespace: string }) => { bound.push(opts.namespace); return fakeScope } }
      return null
    },
    slots: { inject: () => {}, register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }) },
  }
  plugin.apply(fakeCtx, {})
  assert.ok(bound.includes('dsh-memory-lite'), 'memory-lite namespace bound')
  assert.ok(bound.includes('agent-default-model'), 'agent-default-model namespace bound for the model dropdown')
})

test('client.js binds configForms in dsh >= 0.1.7 environments', () => {
  const { factory } = loadClient()
  const plugin = factory(fakeRequire) as { apply: (ctx: unknown) => void }
  const requested: string[] = []
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return {
        rpc: { call: async () => ({ ok: true, value: null }) },
        api: { settings: { mutate: async () => ({ result: { ok: true } }) }, llm: { models: async () => ({ result: { ok: true, value: { groups: [], failures: [] } } }) } },
      }
      if (name === 'configForms') return {
        describe: () => ({ getSnapshot: () => ({ view: { namespaces: [{ ns: 'memory-lite' }, { ns: 'agent-default-model' }] } }) }),
        get: (id: string) => { requested.push(id); return fakeScope },
      }
      return null
    },
    slots: { inject: () => {}, register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }) },
  }
  plugin.apply(fakeCtx, {})
  assert.ok(requested.includes('memory-lite'), 'memory-lite entry requested via configForms')
  assert.ok(requested.includes('agent-default-model'), 'agent-default-model entry requested via configForms')
})

test('client.js self-heals lazy scope when configForms becomes available after apply()', () => {
  const { factory } = loadClient()
  const plugin = factory(fakeRequire) as { apply: (ctx: unknown) => void }
  let configFormsAvailable = false
  const requested: string[] = []
  let slotInjectedProps: (() => { scope: { getSnapshot: () => { status: string; writable: boolean } } }) | null = null
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return {
        rpc: { call: async () => ({ ok: true, value: null }) },
        api: { settings: { mutate: async () => ({ result: { ok: true } }) }, llm: { models: async () => ({ result: { ok: true, value: { groups: [], failures: [] } } }) } },
      }
      if (name === 'configForms' && configFormsAvailable) return {
        describe: () => ({ getSnapshot: () => ({ view: { namespaces: [{ ns: 'memory-lite' }, { ns: 'agent-default-model' }] } }) }),
        get: (id: string) => { requested.push(id); return fakeScope },
      }
      return null
    },
    slots: {
      inject: (_name: string, fn: () => SlotEntry) => {
        const entry = fn()
        if (entry.id === 'memory-lite') {
          slotInjectedProps = (entry as { inject?: () => { scope: { getSnapshot: () => { status: string; writable: boolean } } } }).inject ?? null
        }
      },
      register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }),
    },
  }
  // During apply(), configForms is not yet available
  plugin.apply(fakeCtx, {})
  assert.equal(requested.length, 0, 'no configForms requested before it is available')

  // Later, configForms becomes available (e.g. gateway socket connects)
  configFormsAvailable = true

  // When slot inject runs (user opens settings)
  assert.ok(typeof slotInjectedProps === 'function', 'slot inject factory registered')
  const resolved = slotInjectedProps!()
  assert.ok(resolved.scope, 'scope resolved')
  const snap = resolved.scope.getSnapshot()
  assert.equal(snap.status, 'ready')
  assert.equal(snap.writable, true)
  assert.ok(requested.includes('memory-lite'), 'memory-lite entry requested lazily')
  assert.ok(requested.includes('agent-default-model'), 'agent-default-model entry requested lazily')
})

/* ------------------------------------------------------------------ *
 * Stale stored value (2026-09-17): a route whose model was renamed or
 * removed from the provider must stay visible in the dropdown — flagged —
 * instead of letting the select fall back to its first entry (跟随全局默认)
 * and hide the breakage. The same guard covers a stale reasoning effort.
 * ------------------------------------------------------------------ */

interface JsxNode { type: unknown; props: Record<string, unknown> }

/** Minimal React hook runtime: renders the settings page twice in one test. */
function makeHookRuntime() {
  const cells: unknown[] = []
  let cursor = 0
  const useState = (init: unknown): [unknown, (next: unknown) => void] => {
    const index = cursor
    cursor += 1
    if (!(index in cells)) cells[index] = typeof init === 'function' ? (init as () => unknown)() : init
    return [cells[index], (next: unknown) => {
      cells[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(cells[index]) : next
    }]
  }
  const useEffect = (fn: () => unknown): void => { cursor += 1; void fn() }
  const useCallback = (fn: unknown): unknown => { cursor += 1; return fn }
  return {
    react: { useState, useEffect, useCallback },
    render<T>(fn: () => T): T { cursor = 0; return fn() },
  }
}

/** Render one element tree, expanding function components like React would. */
function renderTree(node: unknown, out: JsxNode[] = []): JsxNode[] {
  if (Array.isArray(node)) { for (const child of node) renderTree(child, out); return out }
  if (node === null || typeof node !== 'object') return out
  const element = node as JsxNode
  if (typeof element.type === 'function') return renderTree((element.type as (props: unknown) => unknown)(element.props), out)
  out.push(element)
  return renderTree(element.props.children, out)
}

test('settings page flags a stored route whose model left the provider', async () => {
  const STALE = 'huoshan/deepseek-v4-flash'
  const hooks = makeHookRuntime()
  const jsxStub2 = { jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }) }
  const renderRequire = (name: string): unknown => {
    if (name === 'react') return hooks.react
    if (name === 'react/jsx-runtime') return { jsx: jsxStub2.jsx, jsxs: jsxStub2.jsx }
    throw new Error('unexpected require: ' + name)
  }
  const { factory } = loadClient()
  const plugin = factory(renderRequire) as { apply: (ctx: unknown, config: unknown) => void }

  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { extraction: { llm: { route: STALE } } }, revision: 1, writable: true }),
    subscribe: () => () => {},
    mutate: async () => {},
  }
  const connection = {
    rpc: { call: async (_path: string, method: string) => {
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [{ id: 'huoshan', name: '火山', models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }] }] } }
      if (method === 'memory-peers/snapshot') return { ok: true, value: { peers: [], mounts: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [], defaultEffort: undefined } }
      return { ok: false }
    } },
    api: { settings: { mutate: async () => ({ result: { ok: true } }) } },
  }
  const agentDefaultScope = {
    getSnapshot: () => ({ status: 'ready', value: { provider: 'huoshan', model: 'deepseek-v4.1-flash' } }),
    subscribe: () => () => {},
  }
  const registered: unknown[] = []
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return connection
      if (name === 'settingsScope') return { bind: () => scope }
      return null
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => { fn() },
      register: (opts: { name?: string }, component: unknown) => {
        if (opts.name === 'settings.section') registered.push(component)
        return { ...opts, component }
      },
    },
  }
  plugin.apply(fakeCtx, {})
  assert.equal(registered.length, 1, 'settings.section component captured')
  const page = registered[0] as (props: unknown) => unknown
  const props = { scope, connection, agentDefaultScope }

  // Before the catalog answers, the stored value must already stay selected.
  const before = renderTree(hooks.render(() => page(props)))
  assert.ok(before.find((n) => n.type === 'select' && n.props.value === STALE), 'stored route stays selected while the catalog loads')

  // Once it answers, the value is known to be missing and must be flagged.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const nodes = renderTree(hooks.render(() => page(props)))
  const select = nodes.find((n) => n.type === 'select' && n.props.value === STALE)
  assert.ok(select, 'stored route still selected once the catalog has answered')
  const options = (Array.isArray(select!.props.children) ? select!.props.children : [select!.props.children]) as JsxNode[]
  assert.ok(
    options.some((opt) => opt.props.value === STALE && String(opt.props.children).includes('已失效')),
    'dead route is rendered as an option flagged 已失效',
  )
  assert.ok(
    nodes.some((n) => typeof n.props.children === 'string' && String(n.props.children).includes('已不在 provider')),
    'warning text explains the dead route',
  )
})

/**
 * Render the settings page twice for one stored scope value: once immediately
 * (fetches in flight) and once after they resolve, expanding components.
 */
async function renderSettings(
  value: Record<string, unknown>,
  effortsFor: Record<string, unknown>,
): Promise<JsxNode[]> {
  const hooks = makeHookRuntime()
  const jsxStub3 = { jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }) }
  const renderRequire = (name: string): unknown => {
    if (name === 'react') return hooks.react
    if (name === 'react/jsx-runtime') return { jsx: jsxStub3.jsx, jsxs: jsxStub3.jsx }
    throw new Error('unexpected require: ' + name)
  }
  const { factory } = loadClient()
  const plugin = factory(renderRequire) as { apply: (ctx: unknown, config: unknown) => void }
  const scope = {
    getSnapshot: () => ({ status: 'ready', value, revision: 1, writable: true }),
    subscribe: () => () => {},
    mutate: async () => {},
  }
  const connection = {
    rpc: { call: async (_path: string, method: string, payload: { route?: string }) => {
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [{ id: 'huoshan', name: '火山', models: [{ id: 'deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }] }] } }
      if (method === 'memory-peers/snapshot') return { ok: true, value: { peers: [], mounts: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: effortsFor[payload.route ?? ''] ?? { efforts: [], defaultEffort: undefined } }
      return { ok: false }
    } },
    api: { settings: { mutate: async () => ({ result: { ok: true } }) } },
  }
  const agentDefaultScope = {
    getSnapshot: () => ({ status: 'ready', value: { provider: 'huoshan', model: 'deepseek-v4.1-flash' } }),
    subscribe: () => () => {},
  }
  const registered: unknown[] = []
  const fakeCtx = {
    get: (name: string) => (name === 'connection' ? connection : name === 'settingsScope' ? { bind: () => scope } : null),
    slots: {
      inject: (_name: string, fn: () => unknown) => { fn() },
      register: (opts: { name?: string }, component: unknown) => {
        if (opts.name === 'settings.section') registered.push(component)
        return { ...opts, component }
      },
    },
  }
  plugin.apply(fakeCtx, {})
  const page = registered[0] as (props: unknown) => unknown
  const props = { scope, connection, agentDefaultScope }
  hooks.render(() => page(props))
  await new Promise((resolve) => setTimeout(resolve, 0))
  return renderTree(hooks.render(() => page(props)))
}

test('effort dropdown follows the global default model while the route is unset', async () => {
  // The field hint promises 跟随全局默认 = the default model's own effort; the
  // list used to collapse to the single empty option, so a user following the
  // global default could not pick a concrete effort at all.
  const nodes = await renderSettings({ extraction: { llm: {} } }, {
    'huoshan/deepseek-v4.1-flash': {
      efforts: [{ id: 'off', name: '关闭' }, { id: 'high', name: '高' }, { id: 'max', name: '最大' }],
      defaultEffort: undefined,
    },
  })
  // Match on the fake payload's labels: extraction.mode also has an 'off'
  // option, so a value match alone would hit the wrong select.
  const selects = nodes.filter((n) => n.type === 'select')
  const effortSelect = selects.find((n) => Array.isArray(n.props.children)
    && (n.props.children as JsxNode[]).some((opt) => opt.props.children === '关闭'))
  assert.ok(effortSelect, 'effort select offers the default model efforts')
  assert.equal(effortSelect!.props.value, '', 'still follows the global default until the user picks one')
})

test('an empty messageScope is shown as the host default (user + assistant)', async () => {
  // The host resolves an empty list to its default (normalizeMessageScope:
  // [] -> user+assistant), so the panel must render the same selection; before
  // this it showed nothing checked while the runtime kept counting both kinds.
  const nodes = await renderSettings({ extraction: { messageScope: [] } }, {})
  const checkbox = (label: string): unknown => {
    const row = nodes.find((n) => n.type === 'label'
      && Array.isArray(n.props.children)
      && (n.props.children as unknown[])[1] === label)
    assert.ok(row, 'multicheck row ' + label + ' rendered')
    return ((row!.props.children as JsxNode[])[0]).props.checked
  }
  assert.equal(checkbox('用户消息'), true)
  assert.equal(checkbox('助手消息'), true)
  assert.equal(checkbox('工具结果原文'), false)
})

test('client.js wraps status dot with official Tooltip when available', () => {
  let tooltipProps: unknown = null
  const tooltipRequire = (name: string): unknown => {
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      return { Tooltip: (props: unknown) => { tooltipProps = props; return { p: props } } }
    }
    return fakeRequire(name)
  }
  const { factory } = loadClient()
  const plugin = factory(tooltipRequire) as { apply: (ctx: unknown, config: unknown) => void }
  let headerComponent: ((props: unknown) => unknown) | null = null
  const fakeCtx = {
    get: (name: string) => (name === 'connection' ? { rpc: { call: async () => ({ ok: true, value: null }) } } : null),
    slots: {
      inject: (_name: string, fn: () => SlotEntry) => {
        const entry = fn()
        if (entry.id === 'memory-lite-status') {
          headerComponent = entry.component as (props: unknown) => unknown
        }
      },
      register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }),
    },
  }
  plugin.apply(fakeCtx, {})
  assert.ok(headerComponent, 'headerComponent registered')
  const hooks = makeHookRuntime()
  const vnode = hooks.render(() => headerComponent!({ connection: { rpc: { call: async () => ({ ok: true, value: null }) } } })) as { type?: unknown; p?: { side?: string; label?: string } }
  assert.ok(vnode && vnode.p, 'VNode rendered with props')
  assert.equal(vnode.p.side, 'bottom')
  assert.ok(typeof vnode.p.label === 'string', 'Tooltip label provided')
})

test('client.js prefers @deepseek-ai/dsh-client-ui-primitives/client over legacy specifier', () => {
  const requested: string[] = []
  let usedClientSubpath = false
  const subpathRequire = (name: string): unknown => {
    requested.push(name)
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return { Tooltip: (props: unknown) => { usedClientSubpath = true; return { p: props } } }
    }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      return { Tooltip: () => { throw new Error('legacy specifier must not be used when /client succeeds') } }
    }
    return fakeRequire(name)
  }
  const { factory } = loadClient()
  const plugin = factory(subpathRequire) as { apply: (ctx: unknown, config: unknown) => void }
  assert.ok(requested.includes('@deepseek-ai/dsh-client-ui-primitives/client'))
  assert.ok(!requested.includes('@deepseek-ai/dsh-client-ui-primitives'))
  let headerComponent: ((props: unknown) => unknown) | null = null
  const fakeCtx = {
    get: (name: string) => (name === 'connection' ? { rpc: { call: async () => ({ ok: true, value: null }) } } : null),
    slots: {
      inject: (_name: string, fn: () => SlotEntry) => {
        const entry = fn()
        if (entry.id === 'memory-lite-status') headerComponent = entry.component as (props: unknown) => unknown
      },
      register: (opts: SlotEntry, component: unknown) => ({ ...opts, component }),
    },
  }
  plugin.apply(fakeCtx, {})
  const hooks = makeHookRuntime()
  const vnode = hooks.render(() => headerComponent!({ connection: { rpc: { call: async () => ({ ok: true, value: null }) } } })) as { type?: unknown; p?: { side?: string; label?: string } }
  assert.ok(vnode && vnode.p)
  assert.equal(vnode.p.side, 'bottom')
  // invoke Tooltip component directly via renderTree to verify it is the /client Tooltip
  void usedClientSubpath
})
