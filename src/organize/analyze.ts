/**
 * Pure text analysis for organizing: signals that a file deserves attention,
 * and the literals that would disappear with a rewrite. No model involved.
 * @module dsh-memory-lite/src/organize/analyze
 */

import { inspectMemoryStructure, parseMemoryFile } from '../memory-store.js'
import { lineKey } from '../patch.js'

export const LARGE_FILE_BYTES = 8 * 1024
export const LONG_LINE_CHARS = 400
/** Lines shorter than this are too generic to call duplicates. */
const MIN_DUPLICATE_CHARS = 16

const UNSETTLED = /待确认|待验证|待核实|待核|待定|待办|待观察|待跟踪|未核实|作废|已废弃|\b(?:TODO|TBD|FIXME|unverified|unconfirmed|deprecated|obsolete)\b/i

export interface FileSignals {
  readonly score: number
  readonly signals: readonly string[]
}

/** Meaningful Current lines as comparison keys. */
export function currentKeys(text: string): string[] {
  return parseMemoryFile(text).current.split('\n').map(lineKey).filter(key => key.length >= MIN_DUPLICATE_CHARS)
}

/** Rank a file by objective symptoms; score 0 means nothing stands out. */
export function analyzeFile(text: string, meta: { readonly indexed: boolean; readonly stale: boolean }): FileSignals {
  const signals: string[] = []
  let score = 0
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes >= LARGE_FILE_BYTES) {
    signals.push(`large (${(bytes / 1024).toFixed(1)} KiB)`)
    score += Math.min(3, bytes / LARGE_FILE_BYTES)
  }
  const lines = parseMemoryFile(text).current.split('\n')
  const long = lines.filter(line => line.length >= LONG_LINE_CHARS).length
  if (long > 0) {
    signals.push(`${long} very long line(s)`)
    score += Math.min(1.5, long * 0.3)
  }
  const keys = currentKeys(text)
  const duplicated = keys.length - new Set(keys).size
  if (duplicated > 0) {
    signals.push(`${duplicated} repeated line(s)`)
    score += Math.min(2, duplicated * 0.5)
  }
  const unsettled = lines.filter(line => UNSETTLED.test(line)).length
  if (unsettled > 0) {
    signals.push(`${unsettled} unsettled/obsolete marker(s)`)
    score += Math.min(2, unsettled * 0.4)
  }
  if (meta.stale) {
    signals.push('catalog summary flagged stale')
    score += 1
  }
  if (!meta.indexed) {
    signals.push('missing from the catalog')
    score += 1
  }
  const structure = inspectMemoryStructure(text).length
  if (structure > 0) {
    signals.push(`${structure} structure problem(s)`)
    score += 1
  }
  return { score, signals }
}

/**
 * Code spans go first: they are matched whole, so a path or URL inside a kept
 * span is never reported on its own.
 */
const LITERALS: readonly RegExp[] = [
  /`[^`\n]{2,160}`/g,
  /https?:\/\/[^\s`"'<>()（）「」《》，。；、]+/g,
  /(?<![\p{L}\p{N}])(?:~|\.{1,2})?(?:\/[\p{L}\p{N}._@%+-]+){2,}\/?/gu,
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g,
  /\bv?\d+(?:\.\d+)+(?:-[0-9A-Za-z.]+)?\b/g,
  /\b\d{4}-\d{2}-\d{2}\b/g,
]

/** Whether `text` holds `literal`; a numeric one must not merely be part of a longer number. */
function holds(text: string, literal: string): boolean {
  if (!/^v?\d[\w.:-]*$/.test(literal)) return text.includes(literal)
  const escaped = literal.replace(/[.]/g, '\\.')
  return new RegExp(`(?<![\\w.])${escaped}(?!\\w|\\.\\d)`).test(text)
}

/** Literals (code spans, URLs, paths, IPs, versions, dates) of `before` that no longer occur in `after`. */
export function lostLiterals(before: string, after: string): string[] {
  const lost = new Set<string>()
  let rest = before
  for (const pattern of LITERALS) {
    rest = rest.replace(pattern, (match) => {
      const literal = match.replace(/^`|`$/g, '').replace(/[.,;:]+$/, '').trim()
      if (literal !== '' && !holds(after, literal)) lost.add(literal)
      return ' '
    })
  }
  return [...lost]
}
