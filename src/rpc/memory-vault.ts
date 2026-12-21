/**
 * RPC handlers for the settings-page Memory Vault browser and raw editor:
 * `memory-files/list`, `memory-files/read`, and `memory-files/save`.
 *
 * Manual vault access is intentionally unrestricted (never filtered by
 * `hidePrivate`, `restrictedProviders`, or `restrictedPaths`). Every domain
 * error is returned as `{ ok: false, error: { code, message, details } }` so
 * the shared `rpcRoute` wrapper never turns expected failures into
 * `gateway/internal`.
 * @module dsh-memory-lite/src/rpc/memory-vault
 */

import {
  MemoryStore,
  MemoryVaultError,
  type MemoryVaultErrorCode,
  type VaultListResult,
  type VaultReadResult,
  type VaultSaveResult,
} from '../memory-store.js'
import { MemoryPathError } from '../path.js'
import { parseSummaryField, type SummaryVerdict } from '../summary.js'

export interface VaultRpcError {
  readonly code: MemoryVaultErrorCode | 'gateway/internal'
  readonly message: string
  readonly details: Record<string, unknown>
}

export type VaultRpcResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: VaultRpcError }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errResult(
  code: VaultRpcError['code'],
  message: string,
  details: Record<string, unknown> = {},
): VaultRpcResult<never> {
  return { ok: false, error: { code, message, details } }
}

function toRpcError(error: unknown): VaultRpcResult<never> {
  if (error instanceof MemoryVaultError) {
    return errResult(error.code, error.message, error.details)
  }
  if (error instanceof MemoryPathError) {
    const code: MemoryVaultErrorCode = error.message.startsWith('access denied')
      ? 'memory/forbidden'
      : 'memory/invalid-path'
    return errResult(code, error.message)
  }
  if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
    return errResult('memory/not-found', error.message)
  }
  return errResult('gateway/internal', error instanceof Error ? error.message : String(error))
}

function parseSummaryPayload(raw: unknown): { ok: true; verdict: SummaryVerdict } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'summary must be { kind: "keep" } or { kind: "set", text: string }' }
  }
  if (raw.kind === 'keep') {
    return { ok: true, verdict: { kind: 'keep' } }
  }
  if (raw.kind === 'set') {
    if (typeof raw.text !== 'string') {
      return { ok: false, message: 'summary.text must be a string' }
    }
    const verdict = parseSummaryField(raw.text)
    if (verdict === undefined) {
      return { ok: false, message: 'summary.text must be non-empty' }
    }
    return { ok: true, verdict }
  }
  return { ok: false, message: 'summary.kind must be "keep" or "set"' }
}

/** Handle `memory-files/list`. Accepts `{}` (with optional `topic` and `limit`). */
export async function handleMemoryFilesList(
  store: MemoryStore,
  payload: unknown,
): Promise<VaultRpcResult<VaultListResult>> {
  let topic: string | undefined
  let limit: number | undefined
  if (payload !== undefined && payload !== null) {
    if (!isPlainObject(payload)) {
      return errResult('memory/invalid-payload', 'payload must be an object')
    }
    if (payload.topic !== undefined) {
      if (typeof payload.topic !== 'string') {
        return errResult('memory/invalid-payload', 'topic must be a string')
      }
      topic = payload.topic
    }
    if (payload.limit !== undefined) {
      if (typeof payload.limit !== 'number' || !Number.isInteger(payload.limit) || payload.limit < 1) {
        return errResult('memory/invalid-payload', 'limit must be a positive integer')
      }
      limit = payload.limit
    }
  }
  try {
    const value = await store.listVaultFiles({
      ...(topic !== undefined ? { topic } : {}),
      ...(limit !== undefined ? { limit } : {}),
    })
    return { ok: true, value }
  } catch (error) {
    return toRpcError(error)
  }
}

/** Handle `memory-files/read`. Accepts `{ path: string }`. */
export async function handleMemoryFilesRead(
  store: MemoryStore,
  payload: unknown,
): Promise<VaultRpcResult<VaultReadResult>> {
  if (!isPlainObject(payload) || typeof payload.path !== 'string' || payload.path.trim() === '') {
    return errResult('memory/invalid-payload', 'path must be a non-empty string')
  }
  try {
    const value = await store.readVaultFile(payload.path)
    return { ok: true, value }
  } catch (error) {
    return toRpcError(error)
  }
}

/** Handle `memory-files/save`. Accepts `{ path, content, expectedRevision, force?, summary? }`. */
export async function handleMemoryFilesSave(
  store: MemoryStore,
  payload: unknown,
): Promise<VaultRpcResult<VaultSaveResult>> {
  if (!isPlainObject(payload)) {
    return errResult('memory/invalid-payload', 'payload must be an object')
  }
  if (typeof payload.path !== 'string' || payload.path.trim() === '') {
    return errResult('memory/invalid-payload', 'path must be a non-empty string')
  }
  if (typeof payload.content !== 'string') {
    return errResult('memory/invalid-payload', 'content must be a string')
  }
  if (typeof payload.expectedRevision !== 'string' || payload.expectedRevision.trim() === '') {
    return errResult('memory/invalid-payload', 'expectedRevision must be a non-empty string')
  }
  if (payload.force !== undefined && typeof payload.force !== 'boolean') {
    return errResult('memory/invalid-payload', 'force must be a boolean')
  }

  const cleanedPath = payload.path.trim()
  if (cleanedPath === '_index.md') {
    return errResult('memory/read-only', '_index.md is read-only and cannot be saved')
  }

  let verdict: SummaryVerdict | undefined
  if (cleanedPath === 'AGENTS.md') {
    if (payload.summary !== undefined) {
      const parsed = parseSummaryPayload(payload.summary)
      if (!parsed.ok) return errResult('memory/invalid-payload', parsed.message)
    }
  } else {
    if (payload.summary === undefined) {
      return errResult('memory/invalid-payload', 'summary is required when saving a memory file')
    }
    const parsed = parseSummaryPayload(payload.summary)
    if (!parsed.ok) return errResult('memory/invalid-payload', parsed.message)
    verdict = parsed.verdict
  }

  try {
    const value = await store.saveVaultFile(cleanedPath, {
      content: payload.content,
      expectedRevision: payload.expectedRevision,
      ...(payload.force !== undefined ? { force: payload.force } : {}),
      ...(verdict !== undefined ? { summary: verdict } : {}),
    })
    return { ok: true, value }
  } catch (error) {
    return toRpcError(error)
  }
}

export interface MemoryVaultRpcDescriptor {
  readonly endpoint: 'memory-files/list' | 'memory-files/read' | 'memory-files/save'
  readonly handler: (payload: unknown) => Promise<VaultRpcResult<unknown>>
}

/** Build the three `/api/memory-files/*` RPC handler descriptors bound to `storeOf`. */
export function memoryVaultRpcHandlers(storeOf: () => MemoryStore): readonly MemoryVaultRpcDescriptor[] {
  return [
    { endpoint: 'memory-files/list', handler: (payload) => handleMemoryFilesList(storeOf(), payload) },
    { endpoint: 'memory-files/read', handler: (payload) => handleMemoryFilesRead(storeOf(), payload) },
    { endpoint: 'memory-files/save', handler: (payload) => handleMemoryFilesSave(storeOf(), payload) },
  ]
}
