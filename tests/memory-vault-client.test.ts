/**
 * Unit and integration tests for the settings-page Memory Vault browser/editor
 * (`lib/client.js`) and the FieldRow reasoning-effort route regression fix.
 * @module dsh-memory-lite/tests/memory-vault-client
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_ENTRY = join(PROJECT_ROOT, 'lib', 'client.js')

interface ModuleLoaderEntry {
  id: string
  factory: (require: (name: string) => unknown) => unknown
}

interface JsxElement {
  type: unknown
  props: Record<string, unknown>
}

interface HostNode {
  type: string
  props: Record<string, unknown>
  children: RenderChild[]
}

type RenderChild = HostNode | string | number

interface ClientTestExports {
  renderMarkdown: (content: string) => unknown
  renderInline: (text: string, keyPrefix: string) => unknown
  formatBytes: (bytes: number) => string
  formatDateTime: (ms: number) => string
  stripStale: (summary: string) => string
  isStaleSummary: (summary: string) => boolean
  basenameNoExt: (filePath: string) => string
  normalizeSavedContent: (text: string) => string
}

function loadClientEntry(): ModuleLoaderEntry {
  let registered: ModuleLoaderEntry | null = null
  ;(globalThis as Record<string, unknown>).window = {
    __ModuleLoader__: { load: (entry: ModuleLoaderEntry) => { registered = entry } },
    setInterval: () => 0,
    clearInterval: () => {},
  }
  ;(globalThis as Record<string, unknown>).document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
  }
  const src = readFileSync(CLIENT_ENTRY, 'utf8')
  // eslint-disable-next-line no-eval
  ;(0, eval)(src)
  assert.ok(registered, 'client.js must register via window.__ModuleLoader__.load')
  return registered!
}

function depsEqual(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false
  }
  return true
}

interface EffectCell {
  kind: 'effect'
  deps: unknown[] | undefined
  cleanup: (() => void) | null
}

interface StateCell {
  kind: 'state'
  value: unknown
  setter: (next: unknown) => void
}

interface CallbackCell {
  kind: 'callback'
  fn: unknown
  deps: unknown[] | undefined
}

type HookCell = StateCell | EffectCell | CallbackCell

interface ComponentInstance {
  fn: (props: Record<string, unknown>) => unknown
  cells: HookCell[]
  cursor: number
}

interface PendingEffect {
  inst: ComponentInstance
  cell: EffectCell
  fn: () => unknown
}

/**
 * Lightweight React reconciler supporting per-component hook state,
 * stable setters, useCallback/useEffect deps, cleanup on unmount, and async flush.
 */
function createMiniReact() {
  const instances = new Map<string, ComponentInstance>()
  let current: ComponentInstance | null = null
  let pendingEffects: PendingEffect[] = []
  let dirty = false

  const useState = (init: unknown): [unknown, (next: unknown) => void] => {
    assert.ok(current, 'useState called outside render')
    const inst = current!
    const idx = inst.cursor
    inst.cursor += 1
    let cell = inst.cells[idx] as StateCell | undefined
    if (!cell) {
      const initialVal = typeof init === 'function' ? (init as () => unknown)() : init
      const stateCell: StateCell = {
        kind: 'state',
        value: initialVal,
        setter: (next: unknown) => {
          const resolved = typeof next === 'function'
            ? (next as (prev: unknown) => unknown)(stateCell.value)
            : next
          if (Object.is(resolved, stateCell.value)) return
          stateCell.value = resolved
          dirty = true
        },
      }
      inst.cells[idx] = stateCell
      cell = stateCell
    }
    return [cell.value, cell.setter]
  }

  const useCallback = (fn: unknown, deps?: unknown[]): unknown => {
    assert.ok(current, 'useCallback called outside render')
    const inst = current!
    const idx = inst.cursor
    inst.cursor += 1
    const prev = inst.cells[idx] as CallbackCell | undefined
    if (prev && depsEqual(prev.deps, deps)) {
      return prev.fn
    }
    const nextCell: CallbackCell = { kind: 'callback', fn, deps }
    inst.cells[idx] = nextCell
    return fn
  }

  const useEffect = (fn: () => unknown, deps?: unknown[]): void => {
    assert.ok(current, 'useEffect called outside render')
    const inst = current!
    const idx = inst.cursor
    inst.cursor += 1
    const prev = inst.cells[idx] as EffectCell | undefined
    if (!prev) {
      const cell: EffectCell = { kind: 'effect', deps, cleanup: null }
      inst.cells[idx] = cell
      pendingEffects.push({ inst, cell, fn })
      return
    }
    if (!depsEqual(prev.deps, deps)) {
      prev.deps = deps
      pendingEffects.push({ inst, cell: prev, fn })
    }
  }

  const jsx = (type: unknown, props: Record<string, unknown> = {}): JsxElement => ({ type, props })

  function cleanupInstance(inst: ComponentInstance): void {
    for (const cell of inst.cells) {
      if (cell && cell.kind === 'effect' && typeof cell.cleanup === 'function') {
        cell.cleanup()
        cell.cleanup = null
      }
    }
  }

  function renderNode(node: unknown, path: string, seen: Set<string>): RenderChild[] {
    if (node === null || node === undefined || typeof node === 'boolean') return []
    if (typeof node === 'string' || typeof node === 'number') return [node]
    if (Array.isArray(node)) {
      const out: RenderChild[] = []
      for (let i = 0; i < node.length; i += 1) {
        const item = node[i]
        const keyPart = item && typeof item === 'object' && 'props' in item
          && (item as JsxElement).props && (item as JsxElement).props.key !== undefined
          ? String((item as JsxElement).props.key)
          : String(i)
        out.push(...renderNode(item, path + '/' + keyPart, seen))
      }
      return out
    }
    if (typeof node === 'object') {
      const el = node as JsxElement
      if (typeof el.type === 'function') {
        const fn = el.type as (props: Record<string, unknown>) => unknown
        const instKey = path + ':' + (fn.name || 'anon')
        seen.add(instKey)
        let inst = instances.get(instKey)
        if (!inst || inst.fn !== fn) {
          if (inst) cleanupInstance(inst)
          inst = { fn, cells: [], cursor: 0 }
          instances.set(instKey, inst)
        }
        inst.cursor = 0
        const prevCurrent = current
        current = inst
        let output: unknown
        try {
          output = fn(el.props || {})
        } finally {
          current = prevCurrent
        }
        return renderNode(output, instKey, seen)
      }
      if (typeof el.type === 'string') {
        const props = el.props || {}
        const children = renderNode(props.children, path + '/' + el.type, seen)
        return [{ type: el.type, props, children }]
      }
    }
    return []
  }

  function mount(rootComponent: (props: Record<string, unknown>) => unknown, props: Record<string, unknown>) {
    let tree: RenderChild[] = []

    const renderOnce = (): RenderChild[] => {
      dirty = false
      pendingEffects = []
      const seen = new Set<string>()
      tree = renderNode(jsx(rootComponent, props), 'root', seen)
      for (const [key, inst] of Array.from(instances.entries())) {
        if (!seen.has(key)) {
          cleanupInstance(inst)
          instances.delete(key)
        }
      }
      const effectsToRun = pendingEffects
      pendingEffects = []
      for (const eff of effectsToRun) {
        if (typeof eff.cell.cleanup === 'function') {
          eff.cell.cleanup()
          eff.cell.cleanup = null
        }
        const ret = eff.fn()
        eff.cell.cleanup = typeof ret === 'function' ? (ret as () => void) : null
      }
      return tree
    }

    const flush = async (ticks = 4): Promise<HostNode[]> => {
      let guard = 0
      if (tree.length === 0 || dirty) {
        renderOnce()
      }
      for (let t = 0; t < ticks; t += 1) {
        while (dirty && guard < 30) {
          guard += 1
          renderOnce()
        }
        await new Promise((r) => setTimeout(r, 0))
        while (dirty && guard < 30) {
          guard += 1
          renderOnce()
        }
      }
      return collectHostNodes(tree)
    }

    const unmount = (): void => {
      for (const inst of instances.values()) {
        cleanupInstance(inst)
      }
      instances.clear()
      tree = []
    }

    renderOnce()
    return {
      flush,
      nodes: () => collectHostNodes(tree),
      unmount,
    }
  }

  return {
    react: { useState, useEffect, useCallback },
    jsxRuntime: { jsx, jsxs: jsx },
    mount,
  }
}

function collectHostNodes(children: RenderChild[], out: HostNode[] = []): HostNode[] {
  for (const child of children) {
    if (typeof child === 'object' && child !== null) {
      out.push(child)
      collectHostNodes(child.children, out)
    }
  }
  return out
}

function textOf(node: RenderChild): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node.children.map(textOf).join('')
}

function findButton(nodes: HostNode[], match: string | ((label: string) => boolean)): HostNode | undefined {
  return nodes.find((n) => {
    if (n.type !== 'button') return false
    const label = textOf(n)
    return typeof match === 'string' ? label === match : match(label)
  })
}

function click(node: HostNode | undefined, labelForErr: string): void {
  assert.ok(node, `expected clickable node: ${labelForErr}`)
  assert.notEqual(node!.props.disabled, true, `expected node not disabled: ${labelForErr}`)
  const onClick = node!.props.onClick as (() => void) | undefined
  assert.equal(typeof onClick, 'function', `expected onClick handler on: ${labelForErr}`)
  onClick!()
}

function changeValue(node: HostNode | undefined, value: string, labelForErr: string): void {
  assert.ok(node, `expected input node: ${labelForErr}`)
  const onChange = node!.props.onChange as ((e: { target: { value: string } }) => void) | undefined
  assert.equal(typeof onChange, 'function', `expected onChange handler on: ${labelForErr}`)
  onChange!({ target: { value } })
}

interface RpcCallRecord {
  path: string
  method: string
  payload: unknown
}

function setupSettingsApp(opts: {
  scopeValue?: Record<string, unknown>
  defaultModel?: { provider: string; model: string }
  rpcHandler: (method: string, payload: unknown) => Promise<unknown> | unknown
  pageProps?: Record<string, unknown>
}) {
  const mini = createMiniReact()
  const { factory } = loadClientEntry()
  const customRequire = (name: string): unknown => {
    if (name === 'react') return mini.react
    if (name === 'react/jsx-runtime') return mini.jsxRuntime
    throw new Error('unexpected require: ' + name)
  }
  const plugin = factory(customRequire) as {
    apply: (ctx: unknown, config: unknown) => void
    __test?: ClientTestExports
  }

  const rpcCalls: RpcCallRecord[] = []
  const connection = {
    rpc: {
      call: async (path: string, method: string, payload: unknown) => {
        rpcCalls.push({ path, method, payload })
        return opts.rpcHandler(method, payload)
      },
    },
    api: { settings: { mutate: async () => ({ result: { ok: true } }) } },
  }

  const scope = {
    getSnapshot: () => ({
      status: 'ready',
      value: opts.scopeValue ?? {},
      revision: 1,
      writable: true,
    }),
    subscribe: () => () => {},
    mutate: async () => {},
  }

  const agentDefaultScope = {
    getSnapshot: () => ({
      status: 'ready',
      value: opts.defaultModel ?? { provider: 'huoshan', model: 'deepseek-v4.1-flash' },
    }),
    subscribe: () => () => {},
  }

  let SettingsPage: ((props: Record<string, unknown>) => unknown) | null = null
  const fakeCtx = {
    get: (name: string) => {
      if (name === 'connection') return connection
      if (name === 'settingsScope') return { bind: () => scope }
      return null
    },
    slots: {
      inject: (_name: string, fn: () => unknown) => { fn() },
      register: (slotOpts: { name?: string }, component: unknown) => {
        if (slotOpts.name === 'settings.section') {
          SettingsPage = component as (props: Record<string, unknown>) => unknown
        }
        return { ...slotOpts, component }
      },
    },
  }
  plugin.apply(fakeCtx, {})
  assert.ok(SettingsPage, 'SettingsPage must be registered in settings.section')

  const mounted = mini.mount(SettingsPage!, { scope, connection, agentDefaultScope, ...opts.pageProps })
  return {
    ...mounted,
    rpcCalls,
    testExports: plugin.__test!,
  }
}

const SAMPLE_LIST = {
  charter: { path: 'AGENTS.md', kind: 'charter', sizeBytes: 512, mtimeMs: 1700000000000 },
  index: { path: '_index.md', kind: 'index', sizeBytes: 1024, mtimeMs: 1700000001000 },
  files: [
    {
      path: 'infra/cpa.md',
      topic: 'infra',
      isPrivate: false,
      summary: 'CPA 代理集群部署记录 ⚠stale',
      indexed: true,
      stale: true,
      sizeBytes: 2560,
      mtimeMs: 1700000002000,
    },
    {
      path: 'private/health/sleep.md',
      topic: 'health',
      isPrivate: true,
      summary: '睡眠作息观察',
      indexed: true,
      stale: false,
      sizeBytes: 800,
      mtimeMs: 1700000003000,
    },
    {
      path: 'infra/unindexed.md',
      topic: 'infra',
      isPrivate: false,
      summary: '',
      indexed: false,
      stale: false,
      sizeBytes: 320,
      mtimeMs: 1700000004000,
    },
  ],
  total: 3,
}

test('tab bar switches to Memory Vault, calls memory-files/list, and renders meta + private + stale + unindexed items', async () => {
  const app = setupSettingsApp({
    rpcHandler: (method) => {
      if (method === 'memory-vault/snapshot') return { ok: true, value: { topics: [], totalMemories: 3, privacy: null } }
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [] } }
      if (method === 'memory-files/list') return { ok: true, value: SAMPLE_LIST }
      return { ok: false, error: { code: 'unknown', message: 'unexpected: ' + method, details: {} } }
    },
  })

  try {
    let nodes = await app.flush()
    const tabs = nodes.filter((n) => n.type === 'button' && n.props.role === 'tab')
    assert.equal(tabs.length, 2, 'two tabs rendered')
    assert.equal(textOf(tabs[0]), '设置')
    assert.equal(tabs[0].props['aria-selected'], true)
    assert.ok(textOf(tabs[1]).startsWith('记忆库'), 'second tab is 记忆库')
    assert.equal(tabs[1].props['aria-selected'], false)

    // Switch to Memory Vault tab
    click(tabs[1], '记忆库 tab')
    nodes = await app.flush()

    const listCalls = app.rpcCalls.filter((c) => c.method === 'memory-files/list')
    assert.equal(listCalls.length, 1, 'memory-files/list called once')
    assert.deepEqual(listCalls[0].payload, {}, 'list payload is {}')

    const allText = nodes.map(textOf).join('\n')
    assert.ok(allText.includes('全局行动宪章 AGENTS.md'), 'charter entry rendered')
    assert.ok(allText.includes('记忆目录 _index.md（只读）'), 'index entry rendered')
    assert.ok(allText.includes('infra/cpa.md'), 'normal file rendered')
    assert.ok(allText.includes('private/health/sleep.md'), 'private file rendered (not hidden)')
    assert.ok(allText.includes('private'), 'private badge rendered')
    assert.ok(allText.includes('⚠stale'), 'stale badge rendered')
    assert.ok(allText.includes('未索引'), 'unindexed badge/fallback rendered')

    // Search filters client-side
    const searchInput = nodes.find((n) => n.type === 'input' && n.props['aria-label'] === '搜索记忆文件')
    changeValue(searchInput, 'sleep', 'search input')
    nodes = await app.flush()
    const filteredText = nodes.map(textOf).join('\n')
    assert.ok(filteredText.includes('private/health/sleep.md'), 'matched file visible')
    assert.ok(!filteredText.includes('infra/cpa.md'), 'non-matching file filtered out')
  } finally {
    app.unmount()
  }
})

test('read file -> preview / raw / edit -> save with set & keep summary updates revision and refreshes list', async () => {
  let saveCount = 0
  const fileContent = '# CPA 集群\n\n## Current\n- 节点 A 正常\n'
  const app = setupSettingsApp({
    rpcHandler: (method, payload) => {
      if (method === 'memory-vault/snapshot') return { ok: true, value: { topics: [], totalMemories: 3, privacy: null } }
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [] } }
      if (method === 'memory-files/list') return { ok: true, value: SAMPLE_LIST }
      if (method === 'memory-files/read') {
        const p = payload as { path: string }
        return {
          ok: true,
          value: {
            path: p.path,
            kind: 'memory',
            content: fileContent,
            revision: 'sha256:rev1',
            mtimeMs: 1700000002000,
            sizeBytes: 120,
            editable: true,
            truncated: false,
            topic: 'infra',
            isPrivate: false,
            indexed: true,
            summary: 'CPA 代理集群部署记录 ⚠stale',
            stale: true,
            warnings: [],
          },
        }
      }
      if (method === 'memory-files/save') {
        saveCount += 1
        const p = payload as { path: string; summary?: { kind: string; text?: string } }
        const after = p.summary && p.summary.kind === 'set' ? p.summary.text! : '新摘要'
        return {
          ok: true,
          value: {
            path: p.path,
            revision: saveCount === 1 ? 'sha256:rev2' : 'sha256:rev3',
            mtimeMs: 1700000099000,
            sizeBytes: 140,
            archived: true,
            warnings: ['缺少 ## History 小节'],
            summary: { before: 'CPA 代理集群部署记录 ⚠stale', after, action: p.summary?.kind === 'set' ? 'changed' : 'kept' },
          },
        }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    let nodes = await app.flush()
    click(nodes.find((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n).startsWith('记忆库')), 'vault tab')
    nodes = await app.flush()

    // Click infra/cpa.md
    click(findButton(nodes, (t) => t.includes('infra/cpa.md')), 'open infra/cpa.md')
    nodes = await app.flush()

    const readCall = app.rpcCalls.find((c) => c.method === 'memory-files/read')
    assert.deepEqual(readCall?.payload, { path: 'infra/cpa.md' })
    assert.ok(nodes.some((n) => n.type === 'h1' && textOf(n) === 'CPA 集群'), 'preview renders h1 heading')

    // Switch to raw mode
    click(findButton(nodes, '原文'), 'raw mode button')
    nodes = await app.flush()
    const pre = nodes.find((n) => n.type === 'pre')
    assert.ok(pre, 'raw mode renders <pre>')
    assert.equal(textOf(pre!), fileContent)

    // Switch to edit mode
    click(findButton(nodes, '编辑'), 'edit mode button')
    nodes = await app.flush()
    const textarea = nodes.find((n) => n.type === 'textarea')
    assert.ok(textarea, 'edit mode renders textarea')
    assert.equal(textarea!.props.value, fileContent)
    const summaryInput = nodes.find((n) => n.type === 'input' && n.props['aria-label'] === '目录摘要')
    assert.ok(summaryInput, 'summary input rendered for memory file')
    assert.equal(summaryInput!.props.value, 'CPA 代理集群部署记录', 'trailing ⚠stale stripped from initial summary')

    // Modify body + summary -> save sends summary: { kind: 'set', text: '新摘要' }
    const editedBody = '# CPA 集群\n\n## Current\n- 节点 A + B 正常'
    changeValue(textarea, editedBody, 'editor textarea')
    changeValue(summaryInput, '新摘要', 'summary input')
    nodes = await app.flush()
    assert.ok(nodes.some((n) => textOf(n) === '未保存'), 'dirty badge shown')

    click(findButton(nodes, '保存'), 'save button')
    nodes = await app.flush()

    const saveCalls1 = app.rpcCalls.filter((c) => c.method === 'memory-files/save')
    assert.equal(saveCalls1.length, 1)
    assert.deepEqual(saveCalls1[0].payload, {
      path: 'infra/cpa.md',
      content: editedBody,
      expectedRevision: 'sha256:rev1',
      summary: { kind: 'set', text: '新摘要' },
    })

    const afterSaveText = nodes.map(textOf).join('\n')
    assert.ok(afterSaveText.includes('已保存（旧版本已归档）'), 'archived save feedback shown')
    assert.ok(afterSaveText.includes('缺少 ## History 小节'), 'save warnings rendered')
    assert.equal(app.rpcCalls.filter((c) => c.method === 'memory-files/list').length, 2, 'list refreshed after save')

    // Re-enter edit, change ONLY body (leave summary unchanged) -> expectedRevision updated to sha256:rev2 and summary is keep
    click(findButton(nodes, '编辑'), 're-enter edit')
    nodes = await app.flush()
    const textarea2 = nodes.find((n) => n.type === 'textarea')
    changeValue(textarea2, editedBody + '\n- 节点 C 正常\n', 'editor textarea 2')
    nodes = await app.flush()
    click(findButton(nodes, '保存'), 'second save')
    nodes = await app.flush()

    const saveCalls2 = app.rpcCalls.filter((c) => c.method === 'memory-files/save')
    assert.equal(saveCalls2.length, 2)
    assert.deepEqual(saveCalls2[1].payload, {
      path: 'infra/cpa.md',
      content: editedBody + '\n- 节点 C 正常\n',
      expectedRevision: 'sha256:rev2',
      summary: { kind: 'keep' },
    })
  } finally {
    app.unmount()
  }
})

test('memory/conflict renders conflict banner; supports both force overwrite and reload latest', async () => {
  let readVersion = 1
  const app = setupSettingsApp({
    rpcHandler: (method, payload) => {
      if (method === 'memory-vault/snapshot') return { ok: true, value: { topics: [], totalMemories: 1, privacy: null } }
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [] } }
      if (method === 'memory-files/list') return { ok: true, value: SAMPLE_LIST }
      if (method === 'memory-files/read') {
        if (readVersion === 1) {
          return {
            ok: true,
            value: {
              path: 'infra/cpa.md',
              kind: 'memory',
              content: '# Old\n',
              revision: 'sha256:old',
              mtimeMs: 1700000001000,
              sizeBytes: 6,
              editable: true,
              truncated: false,
              topic: 'infra',
              isPrivate: false,
              indexed: true,
              summary: '旧摘要',
              stale: false,
              warnings: [],
            },
          }
        }
        return {
          ok: true,
          value: {
            path: 'infra/cpa.md',
            kind: 'memory',
            content: '# Disk Latest\n',
            revision: 'sha256:disk-latest',
            mtimeMs: 1700000009000,
            sizeBytes: 14,
            editable: true,
            truncated: false,
            topic: 'infra',
            isPrivate: false,
            indexed: true,
            summary: '磁盘最新摘要',
            stale: false,
            warnings: [],
          },
        }
      }
      if (method === 'memory-files/save') {
        const p = payload as { force?: boolean }
        if (!p.force) {
          return {
            ok: false,
            error: {
              code: 'memory/conflict',
              message: 'file changed on disk',
              details: { revision: 'sha256:disk-latest', mtimeMs: 1700000009000 },
            },
          }
        }
        return {
          ok: true,
          value: {
            path: 'infra/cpa.md',
            revision: 'sha256:forced',
            mtimeMs: 1700000010000,
            sizeBytes: 12,
            archived: true,
            warnings: [],
            summary: { before: '旧摘要', after: '旧摘要', action: 'kept' },
          },
        }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    let nodes = await app.flush()
    click(nodes.find((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n).startsWith('记忆库')), 'vault tab')
    nodes = await app.flush()
    click(findButton(nodes, (t) => t.includes('infra/cpa.md')), 'open file')
    nodes = await app.flush()
    click(findButton(nodes, '编辑'), 'edit')
    nodes = await app.flush()

    changeValue(nodes.find((n) => n.type === 'textarea'), '# Local Draft\n', 'textarea')
    nodes = await app.flush()
    click(findButton(nodes, '保存'), 'save triggers conflict')
    nodes = await app.flush()

    // Conflict banner appears with both buttons
    assert.ok(nodes.some((n) => textOf(n).includes('文件已被其他操作')), 'conflict alert rendered')
    const reloadBtn = findButton(nodes, '重新加载最新')
    const forceBtn = findButton(nodes, '强制覆盖')
    assert.ok(reloadBtn, 'reload latest button present')
    assert.ok(forceBtn, 'force overwrite button present')

    // First test: click 重新加载最新 -> re-reads disk content and updates editor
    readVersion = 2
    click(reloadBtn, 'reload latest')
    nodes = await app.flush()
    assert.equal(app.rpcCalls.filter((c) => c.method === 'memory-files/read').length, 2, 'read called again')
    const reloadedTextarea = nodes.find((n) => n.type === 'textarea')
    assert.equal(reloadedTextarea?.props.value, '# Disk Latest\n', 'editor replaced with latest disk content')

    // Second test: edit again, hit conflict, then click 强制覆盖 -> sends force: true
    changeValue(reloadedTextarea, '# Forced Content\n', 'textarea 2')
    nodes = await app.flush()
    click(findButton(nodes, '保存'), 'save 2 triggers conflict')
    nodes = await app.flush()
    click(findButton(nodes, '强制覆盖'), 'force overwrite')
    nodes = await app.flush()

    const saveCalls = app.rpcCalls.filter((c) => c.method === 'memory-files/save')
    const lastSave = saveCalls[saveCalls.length - 1]
    assert.deepEqual(lastSave.payload, {
      path: 'infra/cpa.md',
      content: '# Forced Content\n',
      expectedRevision: 'sha256:disk-latest',
      force: true,
      summary: { kind: 'keep' },
    })
  } finally {
    app.unmount()
  }
})

test('AGENTS.md saves without summary; _index.md and truncated files are read-only with no edit button', async () => {
  const app = setupSettingsApp({
    rpcHandler: (method, payload) => {
      if (method === 'memory-vault/snapshot') return { ok: true, value: { topics: [], totalMemories: 1, privacy: null } }
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [] } }
      if (method === 'memory-files/list') return { ok: true, value: SAMPLE_LIST }
      if (method === 'memory-files/read') {
        const p = payload as { path: string }
        if (p.path === 'AGENTS.md') {
          return {
            ok: true,
            value: {
              path: 'AGENTS.md',
              kind: 'charter',
              content: '# Charter\n- Rule 1\n',
              revision: 'sha256:charter1',
              mtimeMs: 1700000000000,
              sizeBytes: 20,
              editable: true,
              truncated: false,
            },
          }
        }
        if (p.path === '_index.md') {
          return {
            ok: true,
            value: {
              path: '_index.md',
              kind: 'index',
              content: '# Index\n',
              revision: 'sha256:idx1',
              mtimeMs: 1700000001000,
              sizeBytes: 8,
              editable: false,
              truncated: false,
            },
          }
        }
        return {
          ok: true,
          value: {
            path: p.path,
            kind: 'memory',
            content: '# Huge truncated...',
            revision: 'sha256:huge',
            mtimeMs: 1700000002000,
            sizeBytes: 300 * 1024,
            editable: false,
            truncated: true,
            topic: 'infra',
            isPrivate: false,
            indexed: true,
            summary: '超大文件',
            stale: false,
            warnings: [],
          },
        }
      }
      if (method === 'memory-files/save') {
        return {
          ok: true,
          value: {
            path: 'AGENTS.md',
            revision: 'sha256:charter2',
            mtimeMs: 1700000011000,
            sizeBytes: 25,
            archived: true,
            warnings: [],
          },
        }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    let nodes = await app.flush()
    click(nodes.find((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n).startsWith('记忆库')), 'vault tab')
    nodes = await app.flush()

    // 1) AGENTS.md: editable, no summary input, save payload omits summary
    click(findButton(nodes, (t) => t.includes('AGENTS.md')), 'open AGENTS.md')
    nodes = await app.flush()
    const editBtn = findButton(nodes, '编辑')
    assert.ok(editBtn, 'AGENTS.md has edit button')
    click(editBtn, 'edit AGENTS.md')
    nodes = await app.flush()
    assert.equal(
      nodes.find((n) => n.type === 'input' && n.props['aria-label'] === '目录摘要'),
      undefined,
      'AGENTS.md does not render summary input',
    )
    changeValue(nodes.find((n) => n.type === 'textarea'), '# Charter\n- Rule 1\n- Rule 2\n', 'charter textarea')
    nodes = await app.flush()
    click(findButton(nodes, '保存'), 'save AGENTS.md')
    nodes = await app.flush()

    const saveCall = app.rpcCalls.find((c) => c.method === 'memory-files/save')
    assert.ok(saveCall, 'save called for AGENTS.md')
    const savePayload = saveCall!.payload as Record<string, unknown>
    assert.equal(savePayload.path, 'AGENTS.md')
    assert.equal('summary' in savePayload, false, 'AGENTS.md save payload must NOT include summary')

    // 2) _index.md: editable=false -> no edit button
    click(findButton(nodes, '← 返回列表'), 'back to list')
    nodes = await app.flush()
    click(findButton(nodes, (t) => t.includes('_index.md')), 'open _index.md')
    nodes = await app.flush()
    assert.equal(findButton(nodes, '编辑'), undefined, '_index.md must not show edit button')
    assert.ok(nodes.map(textOf).join('\n').includes('只读'), 'read-only notice displayed for _index.md')

    // 3) Truncated >256 KiB memory file: editable=false, truncated=true -> no edit button + 256 KiB notice
    click(findButton(nodes, '← 返回列表'), 'back to list 2')
    nodes = await app.flush()
    click(findButton(nodes, (t) => t.includes('infra/cpa.md')), 'open truncated file')
    nodes = await app.flush()
    assert.equal(findButton(nodes, '编辑'), undefined, 'truncated file must not show edit button')
    assert.ok(nodes.map(textOf).join('\n').includes('256 KiB'), 'truncated notice mentions 256 KiB')
  } finally {
    app.unmount()
  }
})

test('dirty guard shows inline confirmation before leaving and supports Cmd+S / Esc shortcuts', async () => {
  const app = setupSettingsApp({
    rpcHandler: (method) => {
      if (method === 'memory-vault/snapshot') return { ok: true, value: { topics: [], totalMemories: 1, privacy: null } }
      if (method === 'memory-models/snapshot') return { ok: true, value: { groups: [] } }
      if (method === 'memory-model-efforts/snapshot') return { ok: true, value: { efforts: [] } }
      if (method === 'memory-files/list') return { ok: true, value: SAMPLE_LIST }
      if (method === 'memory-files/read') {
        return {
          ok: true,
          value: {
            path: 'infra/cpa.md',
            kind: 'memory',
            content: '# Initial\n',
            revision: 'sha256:r1',
            mtimeMs: 1700000001000,
            sizeBytes: 10,
            editable: true,
            truncated: false,
            topic: 'infra',
            isPrivate: false,
            indexed: true,
            summary: '摘要',
            stale: false,
            warnings: [],
          },
        }
      }
      if (method === 'memory-files/save') {
        return {
          ok: true,
          value: {
            path: 'infra/cpa.md',
            revision: 'sha256:r2',
            mtimeMs: 1700000005000,
            sizeBytes: 12,
            archived: false,
            warnings: [],
            summary: { before: '摘要', after: '摘要', action: 'kept' },
          },
        }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    let nodes = await app.flush()
    click(nodes.find((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n).startsWith('记忆库')), 'vault tab')
    nodes = await app.flush()
    click(findButton(nodes, (t) => t.includes('infra/cpa.md')), 'open file')
    nodes = await app.flush()
    click(findButton(nodes, '编辑'), 'edit')
    nodes = await app.flush()

    // Make editor dirty
    changeValue(nodes.find((n) => n.type === 'textarea'), '# Changed\n', 'textarea')
    nodes = await app.flush()

    // Trying to switch to Settings tab triggers inline confirmation instead of leaving
    click(nodes.find((n) => n.type === 'button' && n.props.role === 'tab' && textOf(n) === '设置'), 'settings tab while dirty')
    nodes = await app.flush()
    assert.ok(nodes.find((n) => n.type === 'textarea'), 'still in editor until confirmed')
    assert.ok(findButton(nodes, '放弃并离开'), 'inline confirm bar rendered')
    click(findButton(nodes, '取消'), 'cancel tab switch')
    nodes = await app.flush()

    // Pressing Esc while dirty shows inline confirmation
    const ta = nodes.find((n) => n.type === 'textarea')!
    const onKeyDown = ta.props.onKeyDown as (e: Record<string, unknown>) => void
    let prevented = false
    onKeyDown({ key: 'Escape', preventDefault: () => { prevented = true } })
    nodes = await app.flush()
    assert.equal(prevented, true)
    assert.ok(findButton(nodes, '放弃并离开'), 'Esc while dirty opens inline confirm')
    click(findButton(nodes, '取消'), 'cancel esc confirm')
    nodes = await app.flush()

    // Pressing Cmd+S while dirty saves
    const ta2 = nodes.find((n) => n.type === 'textarea')!
    let savedPrevented = false
    ;(ta2.props.onKeyDown as (e: Record<string, unknown>) => void)({
      key: 's',
      metaKey: true,
      preventDefault: () => { savedPrevented = true },
    })
    nodes = await app.flush()
    assert.equal(savedPrevented, true)
    assert.equal(app.rpcCalls.filter((c) => c.method === 'memory-files/save').length, 1, 'Cmd+S triggered save')
  } finally {
    app.unmount()
  }
})

test('Markdown preview renderer is safe: no dangerouslySetInnerHTML, neutralizes <script> and javascript: links', () => {
  const mini = createMiniReact()
  const { factory } = loadClientEntry()
  const plugin = factory((name) => {
    if (name === 'react') return mini.react
    if (name === 'react/jsx-runtime') return mini.jsxRuntime
    throw new Error('unexpected require: ' + name)
  }) as { __test: ClientTestExports }

  const md = [
    '# 安全测试',
    '',
    '<script>alert(1)</script> <img src=x onerror=alert(1)>',
    '恶意链接：[x](javascript:alert(1)) 和 [d](data:text/html,hi)',
    '合法链接：[文档](https://example.com/docs) 与 **粗体** *斜体* `code`',
    '',
    '> 引用行',
    '',
    '- 列表项 1',
    '1. 有序项 1',
    '',
    '---',
    '',
    '```js',
    'const x = "<script>";',
    '```',
  ].join('\n')

  const PreviewWrapper = () => plugin.__test.renderMarkdown(md)
  const mounted = mini.mount(PreviewWrapper, {})
  const nodes = mounted.nodes()

  for (const node of nodes) {
    assert.equal('dangerouslySetInnerHTML' in node.props, false, 'must never use dangerouslySetInnerHTML')
    assert.notEqual(node.type, 'script', 'must never emit <script> element')
    assert.notEqual(node.type, 'img', 'must never emit raw <img> element')
  }

  const allText = nodes.map(textOf).join('\n')
  assert.ok(allText.includes('<script>alert(1)</script>'), 'raw HTML kept as inert plain text')
  assert.ok(allText.includes('[x](javascript:alert(1))'), 'javascript: link rendered as plain text')
  assert.ok(allText.includes('[d](data:text/html,hi)'), 'data: link rendered as plain text')

  const links = nodes.filter((n) => n.type === 'a')
  assert.equal(links.length, 1, 'only the https:// link is rendered as <a>')
  assert.equal(links[0].props.href, 'https://example.com/docs')
  assert.equal(links[0].props.target, '_blank')
  assert.equal(links[0].props.rel, 'noopener noreferrer')

  assert.ok(nodes.some((n) => n.type === 'h1' && textOf(n) === '安全测试'))
  assert.ok(nodes.some((n) => n.type === 'strong' && textOf(n) === '粗体'))
  assert.ok(nodes.some((n) => n.type === 'em' && textOf(n) === '斜体'))
  assert.ok(nodes.some((n) => n.type === 'blockquote'))
  assert.ok(nodes.some((n) => n.type === 'ul'))
  assert.ok(nodes.some((n) => n.type === 'ol'))
  assert.ok(nodes.some((n) => n.type === 'hr'))
  assert.ok(nodes.some((n) => n.type === 'pre' && textOf(n).includes('const x = "<script>";')))

  mounted.unmount()
})

test('FieldRow effort dropdown uses selectedRoute instead of effort value (regression fix)', async () => {
  const customRoute = 'claude-official/claude-haiku-5-5'
  const app = setupSettingsApp({
    scopeValue: {
      extraction: {
        llm: {
          route: customRoute,
          reasoningEffort: 'medium',
        },
      },
    },
    defaultModel: { provider: 'huoshan', model: 'deepseek-v4.1-flash' },
    rpcHandler: (method, payload) => {
      if (method === 'memory-models/snapshot') {
        return {
          ok: true,
          value: {
            groups: [
              { id: 'claude-official', name: 'Claude', models: [{ id: 'claude-haiku-5-5', name: 'claude-haiku-5-5' }] },
            ],
          },
        }
      }
      if (method === 'memory-model-efforts/snapshot') {
        const p = payload as { route?: string }
        if (p.route === customRoute) {
          return {
            ok: true,
            value: {
              efforts: [
                { id: 'low', name: '低' },
                { id: 'medium', name: '中' },
                { id: 'high', name: '高' },
              ],
              defaultEffort: 'medium',
            },
          }
        }
        return { ok: true, value: { efforts: [], defaultEffort: undefined } }
      }
      if (method === 'memory-vault/snapshot') {
        return { ok: true, value: { topics: [], totalMemories: 0, privacy: null } }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    const nodes = await app.flush()
    const effortSelect = nodes.find((n) => n.type === 'select' && n.props.value === 'medium')
    assert.ok(effortSelect, 'reasoningEffort select rendered with value=medium')
    const optionValues = effortSelect!.children
      .filter((c): c is HostNode => typeof c === 'object' && c.type === 'option')
      .map((opt) => opt.props.value)
    assert.deepEqual(optionValues, ['', 'low', 'medium', 'high'], 'options include all efforts of the custom route')
    assert.equal(
      nodes.some((n) => textOf(n).includes('不在所选模型的可用列表中')),
      false,
      'valid stored effort must not trigger stale warning',
    )
  } finally {
    app.unmount()
  }
})

test('FieldRow effort dropdown flags stale effort when custom route does not support stored effort', async () => {
  const customRoute = 'claude-official/claude-haiku-5-5'
  const app = setupSettingsApp({
    scopeValue: {
      extraction: {
        llm: {
          route: customRoute,
          reasoningEffort: 'ultra',
        },
      },
    },
    defaultModel: { provider: 'huoshan', model: 'deepseek-v4.1-flash' },
    rpcHandler: (method, payload) => {
      if (method === 'memory-models/snapshot') {
        return {
          ok: true,
          value: {
            groups: [
              { id: 'claude-official', name: 'Claude', models: [{ id: 'claude-haiku-5-5', name: 'claude-haiku-5-5' }] },
            ],
          },
        }
      }
      if (method === 'memory-model-efforts/snapshot') {
        const p = payload as { route?: string }
        if (p.route === customRoute) {
          return {
            ok: true,
            value: {
              efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }],
              defaultEffort: 'low',
            },
          }
        }
        return { ok: true, value: { efforts: [], defaultEffort: undefined } }
      }
      if (method === 'memory-vault/snapshot') {
        return { ok: true, value: { topics: [], totalMemories: 0, privacy: null } }
      }
      return { ok: false, error: { code: 'unknown', message: method, details: {} } }
    },
  })

  try {
    const nodes = await app.flush()
    const effortSelect = nodes.find((n) => n.type === 'select' && n.props.value === 'ultra')
    assert.ok(effortSelect, 'stale effort stays selected')
    const options = effortSelect!.children.filter((c): c is HostNode => typeof c === 'object' && c.type === 'option')
    assert.ok(
      options.some((opt) => opt.props.value === 'ultra' && textOf(opt).includes('已失效')),
      'stale effort option flagged 已失效',
    )
    assert.ok(
      nodes.some((n) => textOf(n).includes('不在所选模型的可用列表中')),
      'stale effort warning text rendered',
    )
  } finally {
    app.unmount()
  }
})

test('整理记忆 opens a prefilled session and leaves settings; hidden on hosts without startSession', async () => {
  const rpcHandler = (method: string): unknown => method === 'memory-files/list'
    ? { ok: true, value: SAMPLE_LIST }
    : { ok: true, value: { topics: [], totalMemories: 3, privacy: null, groups: [], efforts: [] } }
  const openVault = async (pageProps: Record<string, unknown>) => {
    const app = setupSettingsApp({ rpcHandler, pageProps })
    const tabs = (await app.flush()).filter((n) => n.props.role === 'tab')
    click(tabs[1], '记忆库 tab')
    return { app, nodes: await app.flush() }
  }
  const started: unknown[][] = []
  let closed = 0
  const modern = await openVault({
    workspaceUi: () => ({ startSession: (...args: unknown[]) => { started.push(args) } }),
    close: () => { closed += 1 },
  })
  click(findButton(modern.nodes, '整理记忆'), '整理记忆')
  assert.equal(closed, 1)
  const [workspaceId, options] = started[0] as [unknown, { prompt: string; whenDraftExists: string }]
  assert.equal(workspaceId, undefined)
  assert.match(options.prompt, /organize_memory/)
  assert.equal(options.whenDraftExists, 'append', 'an unsent draft is never discarded')
  modern.app.unmount()

  for (const pageProps of [{}, { workspaceUi: () => undefined }, { workspaceUi: () => ({}) }]) {
    const old = await openVault(pageProps)
    assert.equal(findButton(old.nodes, '整理记忆'), undefined)
    old.app.unmount()
  }
})

test('organize instructions use a multi-line field', async () => {
  const app = setupSettingsApp({
    scopeValue: { organize: { instructions: 'line 1\nline 2' } },
    rpcHandler: () => ({ ok: true, value: { topics: [], totalMemories: 0, privacy: null, groups: [], efforts: [] } }),
  })
  const field = (await app.flush()).find((n) => n.type === 'textarea')
  assert.equal(field?.props.value, 'line 1\nline 2')
  app.unmount()
})

test('整理记忆 stays put while settings have unsaved changes', async () => {
  let started = 0
  const app = setupSettingsApp({
    rpcHandler: (method) => method === 'memory-files/list'
      ? { ok: true, value: SAMPLE_LIST }
      : { ok: true, value: { topics: [], totalMemories: 3, privacy: null, groups: [], efforts: [] } },
    pageProps: { workspaceUi: () => ({ startSession: () => { started += 1 } }), close: () => { started += 1 } },
  })
  let nodes = await app.flush()
  changeValue(nodes.find((n) => n.type === 'textarea'), 'new rule', 'instructions')
  nodes = await app.flush()
  click(nodes.filter((n) => n.props.role === 'tab')[1], '记忆库 tab')
  click(findButton(await app.flush(), '整理记忆'), '整理记忆')
  nodes = await app.flush()
  assert.equal(started, 0)
  assert.ok(nodes.some((n) => n.props.role === 'alert' && textOf(n).includes('未保存')))
  app.unmount()
})
