// What the changed files block shows for a `runs-changed-files` reply (remote runtime design Phase 10): the list, a
// Runtime that does not offer it (one from before this phase, said by the app's client before anything is sent), or
// the refusal in its own words.
import type { ChangedFilesReply } from '../../../core/git/changedFile'
import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { JobTask } from '../../../core/types'

export type ChangesView = { kind: 'ok'; reply: ChangedFilesReply } | { kind: 'unsupported' } | { kind: 'failed'; message: string }

export function changesView(r: { status: number; body: unknown }): ChangesView {
  const b = r.body as { code?: unknown; error?: unknown } | null
  if (r.status === 200) return { kind: 'ok', reply: r.body as ChangedFilesReply }
  if (b?.code === 'RUNTIME_CAPABILITY_MISSING') return { kind: 'unsupported' }
  return { kind: 'failed', message: String(b?.error ?? r.status) }
}

export const UNDER_WAY: ReadonlySet<JobTask['status']> = new Set(['dispatched', 'validating', 'reviewing', 'blocked'])

/** The other computer the chosen Task is under way on, or, with none chosen, the Run's work as far as it began: what it
 *  changes comes here when it ends. Undefined for work that is over, or that is on this computer. */
export function workingOn(tasks: readonly JobTask[], chosen: string | null): string | undefined {
  const begun = tasks.filter((k) => (chosen === null ? k.status !== 'pending' && k.status !== 'ready' : k.id === chosen))
  return begun.every((k) => UNDER_WAY.has(k.status) && k.computer?.name !== undefined) ? begun[0]?.computer?.name : undefined
}

/** Why the block has no git list. `away`: workingOn's. */
export function noListText(why: ChangedFilesReply['unavailable'], away: string | undefined, t: (key: MessageKey, params?: MessageParams) => string): string {
  if (why !== 'not-recorded') return t('jobs.changes.gitFailed')
  return away !== undefined ? t('jobs.changes.away', { computer: away }) : t('jobs.changes.notRecorded')
}
