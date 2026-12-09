// The New Task form's reviewer picker (universal agents Task 18): who may review a Task of the Run, as the Host's
// `agents-eligible --role reviewer` answers it, made into the picker's rows. Automatic comes first: no reviewer of the
// Task's own, so Astera's settings decide who reviews it, as they always did. An eligible agent is shown by its name
// with the status the answer gives (`supported`, `unverified`, …) and the answer's reason beside it; an ineligible one is
// listed, disabled, with its reason. A status the answer does not give is never shown, and no reason is made up.
// The answer is read as data: anything it holds beyond the fields read here is ignored. Node-free.
import type { MessageKey, MessageParams } from '../../../core/i18n'
import { PROVIDER_META, isProvider, type Provider } from '../../../core/providers/meta'
import type { Account } from '../../../core/types'
import type { SelectItem } from '../../../core/ui/select'
import type { CommandReply } from './orchDoor'

type T = (key: MessageKey, params?: MessageParams) => string

/** The Automatic row's value: no reviewer is sent with the Task. */
export const AUTOMATIC_REVIEWER = ''

/** The statuses a catalog role has (core/agents/types.ts Availability), each with its words. */
const STATUS_KEY = {
  supported: 'jobs.task.reviewerStatus.supported',
  unverified: 'jobs.task.reviewerStatus.unverified',
  limited: 'jobs.task.reviewerStatus.limited',
  unsupported: 'jobs.task.reviewerStatus.unsupported'
} as const satisfies Record<string, MessageKey>

/** One reviewer entry of the answer, as far as the picker reads it. `status` and `reason` only as the answer gave them. */
export interface ReviewerEntry {
  ref: string
  eligible: boolean
  /** An external agent's registration name, or the account's provider: what the row is named by. */
  name?: string
  provider?: Provider
  status?: keyof typeof STATUS_KEY
  /** Why the status is short of supported (`contract tests only`, `not run`), shown beside it. */
  statusReason?: string
  /** Why it may not review here, on an entry that is not eligible. */
  reason?: string
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined)
const isStatus = (v: unknown): v is keyof typeof STATUS_KEY => typeof v === 'string' && Object.prototype.hasOwnProperty.call(STATUS_KEY, v)

/** The reviewer entries of an `agents-eligible` answer, in its order (eligible first); null when there is no list to
 *  read: a refusal, a Host that is not running, or an answer that is not one. */
export function reviewerEntriesOf(reply: CommandReply): ReviewerEntry[] | null {
  if (reply.status < 200 || reply.status >= 300 || !Array.isArray(reply.body)) return null
  const out: ReviewerEntry[] = []
  for (const e of reply.body as unknown[]) {
    if (!isObject(e) || e.role !== 'reviewer' || typeof e.eligible !== 'boolean') continue
    const ref = text(e.ref)
    if (ref === undefined || out.some((x) => x.ref === ref)) continue
    const instance = isObject(e.instance) ? e.instance : {}
    const name = instance.kind === 'external' ? text(instance.name) : undefined
    const provider = instance.kind === 'account' && isProvider(instance.provider) ? instance.provider : undefined
    const status = isStatus(e.status) ? e.status : undefined
    // A status reason only beside a status the answer gave, and a why-not only on an entry that is not eligible
    const statusReason = status !== undefined ? text(e.statusReason) : undefined
    const reason = e.eligible ? undefined : text(e.reason)
    out.push({
      ref,
      eligible: e.eligible,
      ...(name !== undefined ? { name } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(statusReason !== undefined ? { statusReason } : {}),
      ...(reason !== undefined ? { reason } : {})
    })
  }
  return out
}

/** A row's name: an external agent's registration name, an account's label (its id when this form does not know it) with
 *  its provider's name. */
function nameOf(e: ReviewerEntry, accounts: readonly Account[], t: T): string {
  if (e.name !== undefined) return e.name
  if (e.provider === undefined) return e.ref
  return t('jobs.task.reviewerAccount', { account: accounts.find((a) => a.id === e.ref)?.label ?? e.ref, provider: PROVIDER_META[e.provider].displayName })
}

/** The picker's rows: Automatic, then each entry by its name, an eligible one with its status (and, short of supported,
 *  the answer's reason for that status), an ineligible one disabled with its reason. */
export function reviewerItemsOf(entries: readonly ReviewerEntry[], accounts: readonly Account[], t: T): SelectItem[] {
  const items: SelectItem[] = [{ value: AUTOMATIC_REVIEWER, label: t('jobs.task.reviewerAuto') }]
  for (const e of entries) {
    const label = nameOf(e, accounts, t)
    if (!e.eligible) {
      items.push({
        value: e.ref,
        label,
        meta: e.reason !== undefined ? t('jobs.task.reviewerUnavailable', { reason: e.reason }) : t('jobs.task.reviewerUnavailableBare'),
        disabled: true
      })
      continue
    }
    const status = e.status !== undefined ? t(STATUS_KEY[e.status]) : undefined
    const meta = status !== undefined && e.statusReason !== undefined ? t('jobs.task.reviewerStatusWhy', { status, reason: e.statusReason }) : status
    items.push({ value: e.ref, label, ...(meta !== undefined ? { meta } : {}) })
  }
  return items
}

/** What task-create is sent for the picked row: nothing for Automatic, else `reviewer`. */
export const reviewerArgOf = (value: string): { reviewer?: string } => (value === AUTOMATIC_REVIEWER ? {} : { reviewer: value })
