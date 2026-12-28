// The words for a Task's computer (several-remotes design §17), for the Jobs list, a Run's graph and its detail. Pure.
import type { JobComputer, JobEvent, JobRow } from '../../../core/types'
import type { Computer } from '../../../core/orchestration/computers'
import { formatRemaining } from '../../../core/orchestration/elapsed'
import { PROVIDER_META } from '../../../core/providers/meta'
import { holdReason, spanText } from '../lib/remoteNow'
import type { Translate } from './checkText'

/** The computer's name; undefined for a Task of a Job that runs on this one alone. */
export const computerName = (c: JobComputer | undefined, t: Translate): string | undefined => c && (c.name ?? t('jobs.runtime.local'))

/** A Task's line with its computer before the rest of it. */
export const withComputer = (c: JobComputer | undefined, rest: string | undefined, t: Translate): string | undefined => {
  const parts = [computerName(c, t), rest].filter((x): x is string => x !== undefined)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

export const lostText = (lost: { why?: 'unpaired' | 'disconnected' }, t: Translate): string =>
  t(lost.why === 'disconnected' ? 'jobs.remote.disconnected' : 'jobs.remote.lost')

/** `nowMs`: for how long is left of a usage limit; left out where nothing counts down. */
export function stepText(step: NonNullable<JobComputer['step']>, t: Translate, nowMs?: number): string {
  switch (step.at) {
    case 'sending':
      return t('jobs.remote.step.sending')
    case 'fetching':
      return t('jobs.remote.step.fetching')
    case 'reviewing':
      return t('jobs.remote.step.reviewing')
    case 'held':
      return step.hold ? t('jobs.remote.step.held', { reason: holdReason(step.hold, t as never) }) : t('jobs.remote.step.waiting')
    case 'checking':
      return step.of > 0 ? t('jobs.remote.step.checking', { done: step.done, of: step.of }) : t('jobs.convergence.node.checking')
    case 'repairing':
      return t('jobs.convergence.node.repairingNoCheck', { repairs: step.n, max: step.of })
    case 'limit': {
      const left = step.until !== undefined && nowMs !== undefined ? formatRemaining(step.until, nowMs) : undefined
      return left !== undefined ? t('jobs.task.waitingReset', { left }) : t('jobs.task.waitingNoTime')
    }
  }
}

/** How long ago its computer was last heard of, in one unit. */
export const lostFor = (at: string, nowMs: number, t: Translate): string => spanText(nowMs - Date.parse(at), t as never, 1)

/** What the detail says of a Task whose computer does not answer, or null while it does. `seen` is left out for the first
 *  minute, when it says nothing. */
export function lostNotice(c: JobComputer | undefined, nowMs: number, t: Translate): { text: string; seen?: string } | null {
  if (!c?.lost) return null
  const { at, unsent, why } = c.lost
  const name = computerName(c, t) ?? ''
  return {
    text: t(why === 'unpaired' ? 'jobs.remote.notice.unpaired' : unsent ? 'jobs.remote.notice.unsent' : 'jobs.remote.notice.lost', { name }),
    ...(nowMs - Date.parse(at) >= 60_000 ? { seen: t('jobs.remote.notice.lastSeen', { elapsed: lostFor(at, nowMs, t) }) } : {})
  }
}

/** Why a computer can be given no Task now; null when it can. */
export function whyNot(c: Computer, t: Translate): string | null {
  switch (c.state) {
    case 'ready':
      return null
    case 'no-repo':
      return t('jobs.remote.why.project')
    case 'read-only':
      return t('jobs.computers.readOnly')
    case 'old':
      return t('jobs.computers.old', { version: c.version ?? '?' })
    case 'offline':
      if (c.code === 'RUNTIME_DISCONNECTED') return t('jobs.remote.disconnected')
      return c.code === 'RUNTIME_AUTH_FAILED' ? t('jobs.remote.notice.unpaired', { name: c.name }) : t('jobs.computers.offline')
  }
}

/** The agent of a Task on another computer: its provider and what that computer calls the accounts, in the order they are
 *  changed to at a usage limit. */
export const agentOn = (c: JobComputer): string | undefined =>
  c.accounts && c.accounts.length > 0 ? [...(c.provider ? [PROVIDER_META[c.provider].displayName] : []), c.accounts.join(' → ')].join(' · ') : undefined

export const movedText = (m: { from?: string; to?: string }, t: Translate): string =>
  t('jobs.event.remoteMoved', { from: m.from ?? t('jobs.runtime.local'), to: m.to ?? t('jobs.runtime.local') })

/** A Run's computers beside its name, and how long it is under way: from its first worker, not from when it was written. */
export function computersText(run: Pick<JobRow, 'computers' | 'outcome'>, events: readonly JobEvent[] | null, nowMs: number, t: Translate): string {
  const first = run.outcome === 'running' ? events?.find((e) => e.kind === 'dispatch-started') : undefined
  return [t('jobs.computers', { n: run.computers ?? 1 }), ...(first ? [spanText(nowMs - Date.parse(first.at), t as never, 2)] : [])].join(' · ')
}
