/**
 * REAL-composition smoke: boots a real cordis.yml through the Cordis Loader
 * (the same path the `dsh` app uses) with the services dsh-memory-lite
 * depends on, and asserts the five tools register. This is the closest an
 * out-of-repo plugin can get to the repo's REAL-composition gate.
 * @module dsh-memory-lite/tests/boot
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boot } from '@deepseek-ai/dsh-app-boot'
import { MemoryStore } from '../src/memory-store.js'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PROJECT_BASE_URL = pathToFileURL(PROJECT_ROOT).href + '/'
// The Loader boots this plugin from its built artifact (as an installed
// consumer would), so the REAL-composition test requires a build first.
const PLUGIN_ENTRY = join(PROJECT_ROOT, 'lib', 'index.js')
/** Test double for the host 'connection' service the plugin injects. */
const FAKE_CONNECTION_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-connection.ts')
const FAKE_SESSION_DATA_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-session-data.ts')

/** The rows both boot tests share; the plugin row loads the built lib. */
function configRows(memoryRoot: string, extra: string[] = []): string[] {
  // Scoped names are quoted: a bare `@` is a reserved YAML indicator.
  return [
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
    `  name: "${PLUGIN_ENTRY}"`,
    '  config:',
    `    root: ${memoryRoot}`,
    ...extra,
    '',
  ]
}

test('boots through the Loader and registers the five memory tools', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-memory-boot-'))
  try {
    // This REAL-composition test boots the built plugin, so require the build.
    await access(PLUGIN_ENTRY, constants.F_OK)
    const configPath = join(cwd, 'cordis.yml')
    const memoryRoot = join(cwd, 'memory')
    await writeFile(configPath, configRows(memoryRoot, ['    defaultPeer: boot-test']).join('\n'))
    const ctx = await boot('dsh-memory-lite-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const tools = ctx.get('tools')
      assert.ok(tools, 'tools service mounted')
      for (const name of ['read_memory', 'search_memory', 'remember', 'update_memory', 'forget_memory']) {
        const tool = tools.get(name)
        assert.ok(tool, `expected tool ${name}`)
        assert.equal(tool.name, name)
      }
      assert.equal(tools.get('organize_memory'), undefined, 'no confirmation channel, no organizing')
      // The write tools must demand a catalog-summary judgement (a line or "keep").
      for (const name of ['remember', 'update_memory']) {
        const parameters = tools.get(name)!.parameters as { required?: readonly string[]; properties?: Record<string, { type?: string }> }
        assert.ok(parameters.required?.includes('summary'), `${name} requires summary`)
        assert.equal(parameters.properties?.summary?.type, 'string')
      }
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('misconfigured plugin fails loud at boot', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-memory-boot-'))
  try {
    const configPath = join(cwd, 'cordis.yml')
    await writeFile(configPath, configRows(join(cwd, 'memory'), ['    privacy:', '      namespace: "a/b"']).join('\n'))
    // In dsh 0.3.0-rc.1, optional plugin failures are isolated with a warning rather than
    // tearing down sibling services; the misconfigured plugin itself must fail activation
    // loudly with its validation error and register no tools.
    const ctx = await boot('dsh-memory-lite-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const entry = [...ctx.loader.entries()].find(e => e.options.id === 'memory-lite')
      assert.ok(entry, 'memory-lite entry present in loader')
      // FiberState.FAILED === 3
      assert.equal(entry!.fiber?.state, 3, 'misconfigured memory-lite must fail activation')
      assert.equal(ctx.get('tools')?.get('read_memory'), undefined, 'failed plugin must not register tools')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('activates without the web-only connection service (headless profile)', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-memory-boot-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const configPath = join(cwd, 'cordis.yml')
    // Same composition as the web profile minus `connection`: a headless app
    // provides no browser bridge, so the plugin must degrade to tools +
    // extraction instead of failing the whole profile boot on
    // "pending (waiting for service: connection)".
    const rows = [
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
      `    root: ${join(cwd, 'memory')}`,
      '    defaultPeer: boot-test',
      '',
    ]
    await writeFile(configPath, rows.join('\n'))
    const ctx = await boot('dsh-memory-lite-headless-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      assert.equal(ctx.get('connection'), undefined, 'this composition has no connection service')
      const tools = ctx.get('tools')
      for (const name of ['read_memory', 'search_memory', 'remember', 'update_memory', 'forget_memory']) {
        assert.ok(tools.get(name), `expected tool ${name} without connection`)
      }
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('organize_memory registers once the host offers userQuestions, and asks through it', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-memory-boot-organize-'))
  try {
    const configPath = join(cwd, 'cordis.yml')
    const fake = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-user-questions.ts')
    const rows = configRows(join(cwd, 'memory'), ['    organize:', '      verification: remote', '      instructions: only look at a.example'])
    await writeFile(configPath, [...rows, '- id: fake-user-questions', `  name: "${fake}"`, ''].join('\n'))
    const ctx = await boot('dsh-memory-lite-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const tool = ctx.get('tools')!.get('organize_memory') as any
      assert.ok(tool, 'registered')
      const exec = { signal: new AbortController().signal }
      const scan = (await tool.execute({ action: 'scan' }, exec)).text as string
      assert.match(scan, /REMOTE/)
      assert.match(scan, /# User rules\nonly look at a\.example/)
      const store = new MemoryStore(join(cwd, 'memory'))
      await store.writeNewMemory('dev/a.md', 'A', 'one\ntwo')
      const batch = /^Batch: (\S+)/.exec((await tool.execute({ action: 'scan', scope: 'all' }, exec)).text)![1]
      await tool.execute({ action: 'propose', batch, kind: 'rewrite', paths: ['dev/a.md'], content: '- one', summary: 'a', changes: [{ type: 'verbose', note: 'n' }] }, exec)
      const applied = (await tool.execute({ action: 'apply', batch, items: [1] }, exec)).text as string
      assert.match(applied, /applied/)
      assert.match((await store.readFile('dev/a.md')).content, /## Current\n- one\n/)
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
