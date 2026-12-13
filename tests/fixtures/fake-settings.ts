/**
 * Test double for the legacy dsh <= 0.1.5 host 'settings' service (which used
 * `installSection` and `update`). Kept as a plain Cordis `Service` now that
 * `SettingsProvider` has been removed from `@deepseek-ai/dsh-settings` in 0.3.0-rc.1,
 * so legacy compatibility tests in `tests/settings-boot.test.ts` continue to run.
 * @module dsh-memory-lite/tests/fixtures/fake-settings
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fake-settings'

interface LegacySectionHooks<T> {
  setSource(get: () => T): void
  onChange(): void
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function mergeLayers(under: unknown, over: unknown): unknown {
  if (over === undefined) return under
  if (!isPlainObject(under) || !isPlainObject(over)) return over
  const merged: Record<string, unknown> = { ...under }
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue
    merged[key] = Object.hasOwn(merged, key) ? mergeLayers(merged[key], value) : value
  }
  return merged
}

/** In-memory legacy settings service: every namespace section lives in a map. */
export class FakeSettingsProvider extends Service {
  /** Raw document: namespace -> user section. Tests read this to assert persistence. */
  readonly sections = new Map<string, Record<string, unknown>>()
  private readonly hooksByNs = new Map<string, LegacySectionHooks<unknown>>()

  constructor(ctx: Context) {
    super(ctx, 'settings')
  }

  get writable(): boolean {
    return true
  }

  /** Seed a section as if the document already carried it (pre-boot state). */
  seed(ns: string, section: Record<string, unknown>): void {
    this.sections.set(ns, structuredClone(section))
  }

  /** Register a legacy settings section (dsh <= 0.1.5 contract). */
  installSection<T>(
    sctx: Context,
    ns: string,
    _schema: unknown,
    entry: T,
    hooks: LegacySectionHooks<T>,
  ): void {
    this.hooksByNs.set(ns, hooks as LegacySectionHooks<unknown>)
    hooks.setSource(() => mergeLayers(entry, this.sections.get(ns)) as T)
    hooks.onChange()
    sctx.effect(() => () => {
      if (this.hooksByNs.get(ns) === hooks) this.hooksByNs.delete(ns)
    }, 'fake-settings.installSection')
  }

  /** Merge a user edit into a namespace section and notify live listeners. */
  async update(ns: string, patch: Record<string, unknown>): Promise<void> {
    const prev = this.sections.get(ns) ?? {}
    const next = mergeLayers(prev, structuredClone(patch)) as Record<string, unknown>
    this.sections.set(ns, next)
    this.hooksByNs.get(ns)?.onChange()
  }

  /** Notify all installed sections of the current seeded document. */
  publishNow(): void {
    for (const hooks of this.hooksByNs.values()) hooks.onChange()
  }
}

/** Plugin config: an optional pre-seeded document (namespace -> section),
 *  simulating a settings.yaml that already carries values before boot. */
export interface FakeSettingsConfig {
  seed?: Record<string, Record<string, unknown>>
}

export function apply(ctx: Context, config: FakeSettingsConfig = {}): void {
  const provider = new FakeSettingsProvider(ctx)
  if (config.seed !== undefined) {
    for (const [ns, section] of Object.entries(config.seed)) {
      provider.seed(ns, section)
    }
  }
  provider.publishNow()
}
