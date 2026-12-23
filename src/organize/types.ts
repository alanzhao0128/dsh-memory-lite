/**
 * Data contracts of an organize batch, as persisted in
 * `<root>/.organize/<batch>/manifest.json`.
 * @module dsh-memory-lite/src/organize/types
 */

export type OrganizeKind = 'rewrite' | 'merge' | 'delete'

export const ORGANIZE_KINDS: readonly OrganizeKind[] = ['rewrite', 'merge', 'delete']

/** Why something was changed. The last three claim a fact is wrong and therefore need evidence. */
export type ChangeType = 'duplicate' | 'verbose' | 'conflict' | 'outdated' | 'incorrect'

export const CHANGE_TYPES: readonly ChangeType[] = ['duplicate', 'verbose', 'conflict', 'outdated', 'incorrect']

export const EVIDENCE_REQUIRED: ReadonlySet<ChangeType> = new Set(['conflict', 'outdated', 'incorrect'])

export interface OrganizeChange {
  readonly type: ChangeType
  readonly note: string
  readonly evidence?: string
}

/** `applying` only survives on disk when the process died mid-item; rollback handles it. */
export type ItemState = 'draft' | 'applying' | 'applied' | 'skipped' | 'rolled-back'

export interface OrganizeItem {
  readonly id: number
  readonly kind: OrganizeKind
  /** Files this item reads or retires. For a rewrite this is just the target. */
  readonly sources: readonly string[]
  /** File written by a rewrite/merge; absent for a delete. */
  readonly target?: string
  readonly changes: readonly OrganizeChange[]
  /** New catalog summary; absent = keep the current one. */
  readonly summary?: string
  /** New file title, when the proposal sets one. */
  readonly title?: string
  /** The target's catalog summary when drafted (null = no entry). */
  readonly summaryBase?: string | null
  /** Literals (URLs, paths, versions, …) in the old text that are absent from the new text. */
  readonly lost: readonly string[]
  readonly bytesBefore: number
  readonly bytesAfter: number
  /** Revision of every touched path when drafted; null = the file did not exist. */
  readonly base: Readonly<Record<string, string | null>>
  /** Revision of the drafted target text. */
  readonly afterRevision?: string
  /** The target's catalog summary as written by apply. */
  summaryAfter?: string
  /** Catalog summaries before apply (null = no entry); filled at apply time. */
  indexBefore?: Record<string, string | null>
  state: ItemState
  /** Why the item was skipped, or could not be rolled back. */
  reason?: string
}

export interface OrganizeBatch {
  readonly version: 1
  readonly id: string
  readonly sessionId: string
  readonly createdAt: string
  appliedAt?: string
  status: 'draft' | 'applied' | 'rolled-back'
  /** Revision of each visible file as last shown to the model. */
  seen: Record<string, string>
  nextId: number
  items: OrganizeItem[]
}

/** One file row in a scan result. */
export interface ScanFile {
  readonly path: string
  readonly sizeBytes: number
  readonly summary: string
  readonly signals: readonly string[]
}

export interface ScanResult {
  readonly batch: string
  readonly scope: string
  readonly files: readonly ScanFile[]
  readonly totalFiles: number
  readonly totalBytes: number
  /** Files left out because they are unchanged since the last organize. */
  readonly unchanged: number
  /** Files that matched the scope but exceed the listing cap. */
  readonly omitted: number
  /** Catalog entries whose file no longer exists. */
  readonly dangling: readonly string[]
  /** Identical lines found in more than one file. */
  readonly sharedLines: readonly { readonly line: string; readonly paths: readonly string[] }[]
}

export interface ProposeInput {
  readonly batch: string
  readonly kind: OrganizeKind
  readonly paths: readonly string[]
  readonly target?: string
  readonly title?: string
  readonly content?: string
  readonly summary?: string
  readonly changes: readonly OrganizeChange[]
}

export interface ApplyOutcome {
  readonly batch: string
  readonly items: readonly OrganizeItem[]
}
