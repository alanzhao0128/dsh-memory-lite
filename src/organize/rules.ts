/**
 * The generic organizing rules returned with every scan. Nothing here may
 * mention a concrete user, host, or product: those belong in
 * `organize.instructions`, which is appended verbatim.
 * @module dsh-memory-lite/src/organize/rules
 */

import type { OrganizeConfig, OrganizeVerification } from '../config.js'

const VERIFICATION: Record<OrganizeVerification, string> = {
  off: 'Verification is OFF: judge from the memory text only. Do not run commands to check facts; list doubtful ones as unverified.',
  local: 'Verification is LOCAL: check doubtful facts with read-only inspection of this machine (files, versions, configuration). Do not contact remote systems.',
  remote: 'Verification may go REMOTE: besides this machine, you may inspect remote systems read-only, within the user rules below. Never change remote state, restart anything, or send probes the user rules forbid.',
}

export function organizeRules(config: OrganizeConfig): string {
  return [
    '# How to organize',
    'Goal: every file states what is true and useful now, once, in as few words as that takes.',
    '',
    '1. Read each candidate with read_memory. Also read files that may overlap or contradict it.',
    '2. Decide per fact:',
    '   - duplicate / verbose: merge; keep the current conclusion and lessons that are still reusable; drop the story of how it was reached.',
    '   - conflict: keep the newer statement only when it clearly settles the matter; otherwise ask the user.',
    '   - outdated / incorrect: remove or correct only with evidence (a newer statement, a file, a command result). An old date alone is not evidence.',
    '   - cannot be verified: keep it, and list it as unverified in your report.',
    '   - preferences and decisions the user stated: never change them unless the user later said otherwise.',
    '3. Submit one item at a time with action "propose". Nothing is written yet. Check every literal it reports as lost: restore it unless dropping it is intended.',
    '4. Report to the user in their language: a numbered list using the item ids (file, size before → after, what changed, evidence, important literals lost), then unverified facts, then conflicts with the global charter (AGENTS.md is report-only).',
    '5. After the user chooses, call action "apply" with those item ids. The user then decides on one card per item. When the result carries a comment on an item, revise that file with a new proposal in the same batch and apply the new id; leave skipped items alone.',
    '',
    VERIFICATION[config.verification],
    'Never copy credentials into memories, proposals, or your report.',
    'Background extraction is now off for this conversation, so removed facts are not re-learned from it. If it was also used for other work, tell the user.',
    ...(config.instructions === '' ? [] : ['', '# User rules', config.instructions]),
  ].join('\n')
}
