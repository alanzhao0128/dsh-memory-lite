/**
 * REAL-composition smoke for the settings-backed config source (方案 A §16):
 * boots dsh-memory-lite with fake connection + fake settings services, then
 * simulates a user edit through the settings namespace and asserts the change
 * takes effect live — while root/sharing stay pinned to the store snapshot
 * (restart-applies semantics).
 * @module dsh-memory-lite/tests/settings-boot
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boot } from '@deepseek-ai/dsh-app-boot'
import type { FakeSettingsProvider } from './fixtures/fake-settings.js'
import type { FakeSettingsForms } from './fixtures/fake-settings-forms.js'
import { FakeConnectionService } from './fixtures/fake-connection.js'

const PROJECT_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PROJECT_BASE_URL = pathToFileURL(PROJECT_ROOT).href + '/'
const PLUGIN_ENTRY = join(PROJECT_ROOT, 'lib', 'index.js')
const FAKE_CONNECTION_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-connection.ts')
const FAKE_SESSION_DATA_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-session-data.ts')
const FAKE_SETTINGS_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-settings.ts')
const FAKE_SETTINGS_FORMS_ENTRY = join(PROJECT_ROOT, 'tests', 'fixtures', 'fake-settings-forms.ts')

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

test('settings edits apply live to extraction.mode but root/sharing stay pinned', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-settings-boot-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const memoryRoot = join(cwd, 'memory')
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
      '    defaultPeer: boot-test',
      '',
    ].join('\n'))
    const ctx = await boot('dsh-memory-lite-settings-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const connection = ctx.get('connection') as FakeConnectionService
      const settings = ctx.get('settings') as FakeSettingsProvider

      // Baseline: incremental mode.
      const before = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(before.value.mode, 'incremental')

      // Simulate a user edit in the settings panel: mode -> off.
      await settings.update('dsh-memory-lite', { extraction: { mode: 'off' } })

      // The RPC handler reads the live config, so the mode flips without a restart.
      const after = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(after.value.mode, 'off')

      // The user edit persisted into the fake document.
      const section = settings.sections.get('dsh-memory-lite')
      assert.deepEqual(section?.extraction, { mode: 'off' })

      // root/sharing are restart-applies: editing them in settings must NOT
      // move the live config (the store snapshot stays authoritative).
      await settings.update('dsh-memory-lite', { root: join(cwd, 'other-root') })
      const afterRoot = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(afterRoot.value.mode, 'off', 'root edit must not disturb live config')
      const section2 = settings.sections.get('dsh-memory-lite')
      assert.equal(section2?.root, join(cwd, 'other-root'), 'root edit persisted for the next restart')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('a pre-seeded settings document is the config source when the row config is empty', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-settings-seed-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const memoryRoot = join(cwd, 'memory')
    const configPath = join(cwd, 'cordis.yml')
    // No config on the plugin row (migration shape): settings carry everything.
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
      '  config:',
      '    seed:',
      '      dsh-memory-lite:',
      '        root: ' + JSON.stringify(memoryRoot),
      '        extraction:',
      '          mode: explicit_only',
      '',
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '',
    ].join("\n"))
    const ctx = await boot('dsh-memory-lite-seed-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const connection = ctx.get('connection') as FakeConnectionService
      // The seeded settings value (explicit_only) wins over the schema default
      // (incremental) because the row config carries nothing.
      const snap = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(snap.value.mode, 'explicit_only')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('settings-provided root and privacy apply on the boot that reads them', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-settings-bootcfg-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const rowRoot = join(cwd, 'row-root')
    const settingsRoot = join(cwd, 'settings-root')
    // Seed one memory under the SETTINGS root only so we verify the store uses it from first read.
    await mkdir(join(settingsRoot, 'memories', 'infra'), { recursive: true })
    await writeFile(join(settingsRoot, 'memories', 'infra', 'vps.md'), '# VPS\n\n## Current\n- box\n')
    await writeFile(join(settingsRoot, 'memories', '_index.md'), '# Memory Index\n\n## infra\n- infra/vps.md: vps box\n')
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
      '  config:',
      '    seed:',
      '      dsh-memory-lite:',
      '        root: ' + JSON.stringify(settingsRoot),
      '        privacy:',
      '          hidePrivate: true',
      '          restrictedProviders:',
      '            - llm-g7',
      '',
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '  config:',
      `    root: ${rowRoot}`,
      '',
    ].join('\n'))
    const ctx = await boot('dsh-memory-lite-bootcfg-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const connection = ctx.get('connection') as FakeConnectionService
      const snap = await callRpc(connection, 'memory-vault/snapshot', {}) as {
        value: { totalMemories: number; topics: { topic: string }[]; privacy: { hidePrivate: boolean; restrictedProviders: string[] } }
      }
      assert.equal(snap.value.totalMemories, 1, 'the store must use the settings-provided root from the first read')
      assert.deepEqual(snap.value.topics.map(t => t.topic), ['infra'])
      assert.equal(snap.value.privacy.hidePrivate, true)
      assert.deepEqual(snap.value.privacy.restrictedProviders, ['llm-g7'])
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('dsh >= 0.1.7 SettingsForms: disables auto-generated form and applies config-reload', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-settings-forms-boot-'))
  try {
    await access(PLUGIN_ENTRY, constants.F_OK)
    const memoryRoot = join(cwd, 'memory')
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
      '- id: fake-settings-forms',
      `  name: "${FAKE_SETTINGS_FORMS_ENTRY}"`,
      '- id: memory-lite',
      `  name: "${PLUGIN_ENTRY}"`,
      '  config:',
      `    root: ${memoryRoot}`,
      '    defaultPeer: boot-test',
      '    extraction:',
      '      mode: explicit_only',
      '',
    ].join('\n'))

    const ctx = await boot('dsh-memory-lite-forms-test', configPath, [], undefined, PROJECT_BASE_URL)
    try {
      const settings = ctx.get('settings') as FakeSettingsForms
      assert.ok(settings, 'SettingsForms mounted')
      assert.equal(settings.configured.length, 1, 'configure() must be called once')
      assert.equal(settings.configured[0]?.auto, false, 'must request auto: false to disable auto-generated form')

      const connection = ctx.get('connection') as FakeConnectionService
      const beforeSnap = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(beforeSnap.value.mode, 'explicit_only')

      // Simulate a config update applied to the entry options and notify config-reload
      const entry = [...ctx.loader.entries()].find(e => e.options.id === 'memory-lite')
      assert.ok(entry, 'memory-lite loader entry found')
      entry.options.config = {
        root: memoryRoot,
        defaultPeer: 'boot-test',
        extraction: { mode: 'incremental' },
      }

      ctx.emit('app-boot/config-reload')

      const afterSnap = await callRpc(connection, 'memory-status/snapshot', {}) as { value: { mode: string } }
      assert.equal(afterSnap.value.mode, 'incremental', 'mode must update to incremental following config-reload')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

