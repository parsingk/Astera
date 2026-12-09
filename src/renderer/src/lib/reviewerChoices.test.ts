// The New Task form's reviewer picker (universal agents Task 18): who may review a Task of the Run, as the Host's
// `agents-eligible --role reviewer` answers it. Automatic comes first; an eligible agent shows its name and the status
// the answer gives, an ineligible one is listed disabled with its reason, and a status the answer does not give is
// never shown.
import { describe, it, expect } from 'vitest'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { Account } from '../../../core/types'
import { AUTOMATIC_REVIEWER, reviewerEntriesOf, reviewerItemsOf, reviewerArgOf } from './reviewerChoices'

const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)
const account = (id: string, label: string, provider: 'claude' | 'codex'): Account => ({ id, label, configDir: '', color: '#000', createdAt: '', provider })
const ACCOUNTS = [account('c1', 'me@work', 'claude'), account('x1', 'me@home', 'codex')]
const ext = { kind: 'external', id: 'ext_0a1b2c3d', name: 'OpenCode here', command: 'opencode', args: ['acp'] }
/** An answer as the Host gives it: eligible first, then the others with their reason. */
const ANSWER = [
  { agentId: 'claude', instance: { kind: 'account', provider: 'claude', accountIds: ['c1'] }, role: 'reviewer', eligible: true, status: 'supported', ref: 'c1' },
  { agentId: 'opencode', instance: ext, role: 'reviewer', eligible: true, status: 'unverified', statusReason: 'contract tests only', ref: 'ext_0a1b2c3d' },
  { agentId: 'custom.ext_11111111', instance: { ...ext, id: 'ext_11111111', name: 'Mine' }, role: 'reviewer', eligible: true, status: 'unverified', ref: 'ext_11111111' },
  {
    agentId: 'google-antigravity',
    instance: { ...ext, id: 'ext_22222222', name: 'Antigravity' },
    role: 'reviewer',
    eligible: false,
    status: 'unverified',
    statusReason: 'contract tests only',
    reason: 'this Job runs in a sandbox, and an external agent cannot be sandboxed',
    ref: 'ext_22222222'
  }
]

describe('reviewerItemsOf', () => {
  it('lists Automatic first, then each eligible reviewer by its name with the status the answer gives', () => {
    const entries = reviewerEntriesOf({ status: 200, body: ANSWER })!
    const items = reviewerItemsOf(entries, ACCOUNTS, en)
    expect(items[0]).toEqual({ value: AUTOMATIC_REVIEWER, label: en('jobs.task.reviewerAuto') })
    expect(items[1]).toEqual({ value: 'c1', label: en('jobs.task.reviewerAccount', { account: 'me@work', provider: 'Claude' }), meta: en('jobs.task.reviewerStatus.supported') })
    // unverified with the reason the answer gives for that status (statusReason)
    expect(items[2]).toEqual({
      value: 'ext_0a1b2c3d',
      label: 'OpenCode here',
      meta: en('jobs.task.reviewerStatusWhy', { status: en('jobs.task.reviewerStatus.unverified'), reason: 'contract tests only' })
    })
    // unverified, and no reason: none is made up
    expect(items[3]).toEqual({ value: 'ext_11111111', label: 'Mine', meta: en('jobs.task.reviewerStatus.unverified') })
  })

  it('lists an ineligible agent disabled, with its reason', () => {
    const items = reviewerItemsOf(reviewerEntriesOf({ status: 200, body: ANSWER })!, ACCOUNTS, en)
    expect(items[4]).toEqual({
      value: 'ext_22222222',
      label: 'Antigravity',
      meta: en('jobs.task.reviewerUnavailable', { reason: 'this Job runs in a sandbox, and an external agent cannot be sandboxed' }),
      disabled: true
    })
    expect(items.filter((i) => i.disabled === true)).toHaveLength(1)
  })

  it('never shows a status the answer did not give', () => {
    const odd = [
      { ...ANSWER[0], status: 'certified' },
      { ...ANSWER[1], status: undefined, statusReason: undefined },
      // a why-not on an eligible entry is no status reason
      { ...ANSWER[2], reason: 'contract tests only' }
    ]
    const items = reviewerItemsOf(reviewerEntriesOf({ status: 200, body: odd })!, ACCOUNTS, en)
    expect(items[1]).toEqual({ value: 'c1', label: en('jobs.task.reviewerAccount', { account: 'me@work', provider: 'Claude' }) })
    expect(items[2]).toEqual({ value: 'ext_0a1b2c3d', label: 'OpenCode here' })
    expect(items[3]).toEqual({ value: 'ext_11111111', label: 'Mine', meta: en('jobs.task.reviewerStatus.unverified') })
    expect(JSON.stringify(items)).not.toContain('certified')
  })

  it('names an account it does not know by its id, and keeps only the reviewer role', () => {
    const entries = reviewerEntriesOf({
      status: 200,
      body: [
        { ...ANSWER[0], ref: 'c9', instance: { kind: 'account', provider: 'codex', accountIds: ['c9'] } },
        { ...ANSWER[0], role: 'worker' }
      ]
    })!
    expect(reviewerItemsOf(entries, [], en).slice(1)).toEqual([
      { value: 'c9', label: en('jobs.task.reviewerAccount', { account: 'c9', provider: 'Codex' }), meta: en('jobs.task.reviewerStatus.supported') }
    ])
  })
})

describe('reviewerEntriesOf', () => {
  it('reads a refusal, a Host that is not running, or an answer that is not a list as a list it could not load', () => {
    expect(reviewerEntriesOf({ status: 409, body: { error: 'the agents are answered by the Astera Host' } })).toBeNull()
    expect(reviewerEntriesOf({ status: 409, body: { code: 'HOST_NOT_RUNNING', error: 'x' } })).toBeNull()
    expect(reviewerEntriesOf({ status: 200, body: { eligible: [] } })).toBeNull()
    expect(reviewerEntriesOf({ status: 200, body: [] })).toEqual([])
  })
})

describe('reviewerArgOf', () => {
  it('sends no reviewer for Automatic, and the chosen one otherwise', () => {
    expect(reviewerArgOf(AUTOMATIC_REVIEWER)).toEqual({})
    expect(reviewerArgOf('ext_0a1b2c3d')).toEqual({ reviewer: 'ext_0a1b2c3d' })
  })
})
