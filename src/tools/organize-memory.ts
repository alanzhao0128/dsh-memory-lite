/**
 * The `organize_memory` tool: scan → propose → apply → rollback. Writing needs
 * the user's answer to a card this plugin renders from the stored drafts, so
 * the model can neither skip nor paraphrase the confirmation.
 * @module dsh-memory-lite/src/tools/organize-memory
 */

import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, ToolExecution } from '@deepseek-ai/dsh-tools'
import { OrganizeError, type OrganizeEngine } from '../organize/engine.js'
import { organizeRules } from '../organize/rules.js'
import { CHANGE_TYPES, ORGANIZE_KINDS, type ApplyOutcome, type OrganizeChange, type OrganizeItem, type OrganizeKind, type ScanResult } from '../organize/types.js'
import { parseSummaryField } from '../summary.js'
import { assertNotSubagent, trustForExec, type MemoryDeps } from '../tool-utils.js'

const APPROVE_APPLY = '写入'
const SKIP = '跳过'
const APPROVE_ROLLBACK = '回滚'
const CANCEL = '取消'
const LOST_IN_RESULT = 40
const LOST_IN_CARD = 12

const TYPE_LABELS: Record<OrganizeChange['type'], string> = {
  duplicate: '重复', verbose: '精简', conflict: '冲突', outdated: '过时', incorrect: '与实际不符',
}
const KIND_LABELS: Record<OrganizeKind, string> = { rewrite: '重写', merge: '合并', delete: '删除' }

/** The slice of the host's `userQuestions` service used here. */
interface UserQuestionsLike {
  ask(request: {
    readonly questions: readonly { id: string; header?: string; question: string; detail?: string; options?: { label: string; description?: string }[] }[]
    readonly agent?: unknown
    readonly signal?: AbortSignal
  }): Promise<{ readonly answers: readonly { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }[] }>
}

const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`
const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : flat.slice(0, max - 1) + '…'
}
/** Inline code that survives backticks in the text. */
const code = (text: string): string => '`' + text.replaceAll('`', "'") + '`'

function itemPaths(item: OrganizeItem): string {
  if (item.kind !== 'merge') return item.sources.map(code).join('、')
  return `${item.sources.map(code).join('、')} → ${code(item.target!)}`
}

/** Markdown body of one item's confirmation card. */
export function renderCard(item: OrganizeItem, draftsDir: string): string {
  const lines: string[] = []
  for (const change of item.changes) {
    const evidence = change.evidence === undefined || change.evidence.trim() === '' ? '' : `（依据：${clip(change.evidence, 160)}）`
    lines.push(`- ${TYPE_LABELS[change.type]}：${clip(change.note, 200)}${evidence}`)
  }
  if (item.title !== undefined) lines.push(`- 标题改为：${clip(item.title, 160)}`)
  if (item.summary !== undefined) lines.push(`- 目录摘要改为：${clip(item.summary, 160)}`)
  if (item.lost.length > 0) {
    const more = item.lost.length > LOST_IN_CARD ? ` 等 ${item.lost.length} 处` : ''
    lines.push(`- 不再保留的信息：${item.lost.slice(0, LOST_IN_CARD).map(text => code(clip(text, 80))).join('、')}${more}`)
  }
  if (item.target !== undefined) lines.push(`- 写入后的全文：${code(join(draftsDir, `${item.id}.md`))}`)
  return lines.join('\n')
}

function renderScan(result: ScanResult, rules: string, restricted: boolean): string {
  const lines = [
    `Batch: ${result.batch}`,
    `Vault: ${result.totalFiles} files, ${kib(result.totalBytes)}. Scope: ${result.scope}.`,
  ]
  if (restricted) lines.push('Private memories are hidden in this session and are not covered.')
  lines.push('', `# Candidates (${result.files.length})`)
  if (result.files.length === 0) lines.push('None.')
  for (const file of result.files) {
    lines.push(`- ${file.path} (${kib(file.sizeBytes)})${file.signals.length === 0 ? '' : ': ' + file.signals.join(', ')}`)
  }
  if (result.omitted > 0) lines.push(`${result.omitted} more file(s) not listed; use scope "all", a topic, or a path to reach them.`)
  if (result.unchanged > 0) lines.push(`${result.unchanged} file(s) skipped: unchanged since they were last organized.`)
  if (result.dangling.length > 0) lines.push('', '# Catalog entries without a file (kind "delete" removes the entry)', ...result.dangling.map(path => `- ${path}`))
  if (result.sharedLines.length > 0) {
    lines.push('', '# Same line in several files', ...result.sharedLines.map(shared => `- ${shared.paths.join(' | ')}: ${shared.line}`))
  }
  lines.push('', rules)
  return lines.join('\n')
}

function renderProposal(item: OrganizeItem, replaced: readonly number[]): string {
  const lines = [
    `Item ${item.id} drafted: ${item.kind} ${item.kind === 'merge' ? `${item.sources.join(', ')} -> ${item.target}` : item.sources.join(', ')}, ${kib(item.bytesBefore)} -> ${kib(item.bytesAfter)}. Nothing written yet.`,
  ]
  if (replaced.length > 0) lines.push(`Replaces item(s) ${replaced.join(', ')}, which touched the same files.`)
  if (item.lost.length > 0) {
    lines.push(`Literals of the old text missing from the new one (${item.lost.length}):`, ...item.lost.slice(0, LOST_IN_RESULT).map(text => `- ${clip(text, 200)}`))
    if (item.lost.length > LOST_IN_RESULT) lines.push(`- … ${item.lost.length - LOST_IN_RESULT} more`)
    lines.push('If any of them still matters, propose this file again with it restored.')
  }
  return lines.join('\n')
}

function renderOutcome(outcome: ApplyOutcome, verb: string): string {
  const lines = [`Batch ${outcome.batch}:`]
  for (const item of outcome.items) {
    const reason = item.reason === undefined ? '' : ` (${item.reason})`
    lines.push(`- item ${item.id} ${item.kind} ${touchedLabel(item)}: ${item.state}${reason}`)
  }
  if (verb === 'apply' && outcome.items.some(item => item.state === 'applied')) {
    lines.push(`To undo, call action "rollback" with batch "${outcome.batch}".`)
  }
  return lines.join('\n')
}

const touchedLabel = (item: OrganizeItem): string => item.target ?? item.sources.join(', ')

interface CardAnswer {
  readonly approved: boolean
  /** Free text the user typed instead of (or next to) picking an option. */
  readonly feedback: string
}

interface Card {
  readonly question: string
  readonly detail: string
  readonly options: { label: string; description?: string }[]
}

/**
 * Ask everything in one request; the host shows one card at a time. Only the
 * first option, with no comment, approves: a comment, a skipped card, or a
 * missing answer never does.
 */
async function confirm(questions: UserQuestionsLike, exec: ToolExecution, cards: readonly Card[]): Promise<CardAnswer[]> {
  const idOf = (index: number): string => `organize-memory-${index + 1}`
  const result = await questions.ask({
    questions: cards.map((card, index) => ({ id: idOf(index), header: '整理记忆', ...card })),
    ...(exec.agent === undefined ? {} : { agent: exec.agent }),
    signal: exec.signal,
  })
  return cards.map((card, index) => {
    const answer = result.answers.find(candidate => candidate.id === idOf(index))
    const feedback = (answer?.custom ?? '').trim()
    return { approved: feedback === '' && answer?.selected.length === 1 && answer.selected[0] === card.options[0]!.label, feedback }
  })
}

/** What the user decided on the cards that did not approve. */
function renderHeld(items: readonly OrganizeItem[], answers: readonly CardAnswer[]): string[] {
  const label = (item: OrganizeItem): string => `- item ${item.id} ${item.kind} ${touchedLabel(item)}`
  const held = items.map((item, index) => ({ item, answer: answers[index]! })).filter(({ answer }) => !answer.approved)
  const commented = held.filter(({ answer }) => answer.feedback !== '')
  const skipped = held.filter(({ answer }) => answer.feedback === '')
  return [
    ...(commented.length === 0 ? [] : [
      'Not written, the user commented (revise with a new proposal in this batch, then apply the new id):',
      ...commented.map(({ item, answer }) => `${label(item)}: ${answer.feedback}`),
    ]),
    ...(skipped.length === 0 ? [] : ['Skipped by the user (not written):', ...skipped.map(({ item }) => label(item))]),
  ]
}

/** Register organize_memory wherever the host can ask the user for confirmation. */
export function applyOrganizeMemoryTool(ctx: Context, deps: MemoryDeps, engineOf: () => OrganizeEngine): void {
  void ctx.inject(['userQuestions'], (qctx) => {
    const questions = (qctx as unknown as { userQuestions: UserQuestionsLike }).userQuestions
    qctx.tools.register(defineTool({
      name: 'organize_memory',
      host: 'independent',
      description: 'Tidy long-term memories when the user asks for it: shorten, merge, and resolve conflicting, outdated, or wrong entries. Start with action "scan", which returns the candidates and the rules to follow.',
      parameters: {
        action: { type: 'string', required: true, enum: ['scan', 'propose', 'apply', 'rollback'], description: 'scan lists candidates; propose drafts one item; apply shows the user one card per chosen draft and writes the approved ones; rollback undoes an applied batch.' },
        scope: { type: 'string', description: 'scan: "suggested" (default), "all", a topic, or one memory path.' },
        batch: { type: 'string', description: 'Batch id from scan. Required for propose and apply; rollback defaults to the latest applied batch.' },
        kind: { type: 'string', enum: [...ORGANIZE_KINDS], description: 'propose: rewrite one file, merge files into target (one path = move or rename), or delete files.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'propose: the memory files involved.' },
        target: { type: 'string', description: 'propose merge: path of the resulting file, existing or new.' },
        title: { type: 'string', description: 'propose: new file title; omit to keep it.' },
        content: { type: 'string', description: 'propose rewrite/merge: the complete new Current section in Markdown.' },
        summary: { type: 'string', description: 'propose rewrite/merge: one-line catalog summary of the result (≤80 chars), or "keep" if the present one is still accurate.' },
        changes: {
          type: 'array',
          description: 'propose: what was changed and why.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              type: { type: 'string', required: true, enum: [...CHANGE_TYPES] },
              note: { type: 'string', required: true, description: 'The change, in the user\'s language.' },
              evidence: { type: 'string', description: 'Required for conflict, outdated, and incorrect.' },
            },
          },
        },
        items: { type: 'array', items: { type: 'integer' }, description: 'apply: ids of the items the user chose.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args, exec) {
        assertNotSubagent(exec)
        const engine = engineOf()
        const trust = trustForExec(exec, deps)
        // Every action quotes old contents, not just scan.
        await engine.markSession(exec.agent?.session.id ?? '')
        const needBatch = (): string => {
          if (args.batch === undefined || args.batch.trim() === '') throw new OrganizeError(`${args.action} needs the batch id from scan`)
          return args.batch.trim()
        }
        switch (args.action) {
          case 'scan': {
            const result = await engine.scan(args.scope, exec.agent?.session.id ?? '', trust)
            return { text: renderScan(result, organizeRules(deps.config().organize), trust.restricted) }
          }
          case 'propose': {
            if (args.kind === undefined) throw new OrganizeError('propose needs a kind')
            const verdict = parseSummaryField(args.summary)
            if (args.kind !== 'delete' && verdict === undefined) throw new OrganizeError('summary is required: pass a one-line summary or "keep"')
            const { item, replaced } = await engine.propose({
              batch: needBatch(),
              kind: args.kind,
              paths: args.paths ?? [],
              changes: (args.changes ?? []) as readonly OrganizeChange[],
              ...(args.target === undefined ? {} : { target: args.target }),
              ...(args.title === undefined ? {} : { title: args.title }),
              ...(args.content === undefined ? {} : { content: args.content }),
              ...(verdict?.kind === 'set' ? { summary: verdict.text } : {}),
            }, trust)
            return { text: renderProposal(item, replaced) }
          }
          case 'apply': {
            const batch = needBatch()
            const chosen = await engine.select(batch, args.items ?? [], trust)
            const answers = await confirm(questions, exec, chosen.map(item => ({
              question: `${KIND_LABELS[item.kind]} ${itemPaths(item)}（第 ${item.id} 项，${kib(item.bytesBefore)} → ${kib(item.bytesAfter)}）`,
              detail: renderCard(item, engine.draftsDir(batch)),
              options: [
                { label: APPROVE_APPLY, description: '写入前自动备份，可回滚' },
                { label: SKIP, description: '不写入；想修改就直接填写意见' },
              ],
            })))
            const approved = chosen.filter((_item, index) => answers[index]!.approved)
            const held = renderHeld(chosen, answers)
            if (approved.length === 0) return { text: ['Nothing was written.', ...held].join('\n') }
            // The model or privacy settings may have changed while the cards were open.
            const outcome = await engine.apply(batch, approved.map(item => item.id), trustForExec(exec, deps))
            return { text: [renderOutcome(outcome, 'apply'), ...held].join('\n') }
          }
          default: {
            const target = await engine.rollbackTarget(args.batch, trust)
            const [answer] = await confirm(questions, exec, [{
              question: `回滚 ${target.appliedAt.slice(0, 16).replace('T', ' ')} UTC 的记忆整理（${target.items.length} 项）？`,
              detail: target.items.map(item => `- ${item.id}. ${KIND_LABELS[item.kind]} ${itemPaths(item)}`).join('\n'),
              options: [{ label: APPROVE_ROLLBACK }, { label: CANCEL }],
            }])
            if (!answer!.approved) {
              return { text: 'The user did not confirm; nothing was changed.' + (answer!.feedback === '' ? '' : ` They said: ${answer!.feedback}`) }
            }
            return { text: renderOutcome(await engine.rollback(target.batch, trustForExec(exec, deps)), 'rollback') }
          }
        }
      },
      presentCall(args): GenericCallView {
        const paths = args.action === 'propose' ? args.paths ?? [] : []
        return {
          card: 'generic',
          title: `Organize memory: ${args.action}${paths.length === 0 ? '' : ' ' + paths.join(', ')}`,
          kind: args.action === 'scan' ? 'read' : 'edit',
          ...(paths.length === 0 ? {} : { locations: paths.map(path => ({ path })) }),
        }
      },
    }))
  })
}
