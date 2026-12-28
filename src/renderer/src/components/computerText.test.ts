import { describe, expect, it } from 'vitest'
import type { JobComputer, JobTask } from '../../../core/types'
import { nodeMetaOf } from '../../../core/orchestration/nodeMeta'
import { nodeMetaText } from './checkText'
import { agentOn, computerName, lostNotice, movedText, stepText, whyNot, withComputer } from './computerText'

const t = ((key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)) as never
const NOW = Date.parse('2026-12-28T05:10:00.000Z')
const AT = '2026-12-28T05:06:00.000Z'
const box = (over: Partial<JobComputer> = {}): JobComputer => ({ name: 'build-box', runtimeId: 'rt', ...over })

describe('the computer before the rest of a line', () => {
  it('is its name, this computer’s word for itself, and nothing of a Job on one computer', () => {
    expect(withComputer(box(), 'codex', t)).toBe('build-box · codex')
    expect(withComputer({}, 'codex', t)).toBe('jobs.runtime.local · codex')
    expect(withComputer({}, undefined, t)).toBe('jobs.runtime.local')
    expect(withComputer(undefined, 'codex', t)).toBe('codex')
    expect(withComputer(undefined, undefined, t)).toBeUndefined()
    expect(computerName(undefined, t)).toBeUndefined()
  })
})

describe('why a computer can be given no Task', () => {
  it.each<[Partial<Parameters<typeof whyNot>[0]>, string | null]>([
    [{ state: 'ready' }, null],
    [{ state: 'no-repo' }, 'jobs.remote.why.project'],
    [{ state: 'read-only' }, 'jobs.computers.readOnly'],
    [{ state: 'old', version: '1.5.12' }, 'jobs.computers.old{"version":"1.5.12"}'],
    [{ state: 'offline' }, 'jobs.computers.offline'],
    [{ state: 'offline', code: 'RUNTIME_DISCONNECTED' }, 'jobs.remote.disconnected'],
    [{ state: 'offline', code: 'RUNTIME_AUTH_FAILED' }, 'jobs.remote.notice.unpaired{"name":"build-box"}']
  ])('%j', (over, words) => {
    expect(whyNot({ runtimeId: 'rt', name: 'build-box', state: 'ready', accounts: [], checks: [], ...over }, t)).toBe(words)
  })
})

describe('what is done with it there', () => {
  it.each<[NonNullable<JobComputer['step']>, string]>([
    [{ at: 'sending' }, 'jobs.remote.step.sending'],
    [{ at: 'fetching' }, 'jobs.remote.step.fetching'],
    [{ at: 'reviewing' }, 'jobs.remote.step.reviewing'],
    [{ at: 'checking', done: 2, of: 3 }, 'jobs.remote.step.checking{"done":2,"of":3}'],
    [{ at: 'checking', done: 0, of: 0 }, 'jobs.convergence.node.checking'],
    [{ at: 'repairing', n: 1, of: 3 }, 'jobs.convergence.node.repairingNoCheck{"repairs":1,"max":3}'],
    [{ at: 'held', hold: { why: 'disk', free: 1, keep: 2 } }, 'jobs.remote.step.held{"reason":"jobs.held.why.disk"}'],
    [{ at: 'held' }, 'jobs.remote.step.waiting'],
    [{ at: 'limit', until: '2026-12-28T06:10:00.000Z' }, 'jobs.task.waitingReset{"left":"1:00:00"}'],
    [{ at: 'limit', until: AT }, 'jobs.task.waitingNoTime'],
    [{ at: 'limit' }, 'jobs.task.waitingNoTime']
  ])('%j', (step, words) => {
    expect(stepText(step, t, NOW)).toBe(words)
  })

  it('is the second line of its node, and a lost connection is', () => {
    const meta = (computer: JobComputer): string | undefined =>
      nodeMetaText(nodeMetaOf({ id: 't', title: 't', status: 'dispatched', deps: [], openGates: 0, provider: 'codex', computer } as unknown as JobTask), t)
    expect(meta(box({ step: { at: 'sending' } }))).toBe('jobs.remote.step.sending')
    expect(meta(box({ lost: { at: AT } }))).toBe('jobs.remote.lost')
    expect(meta(box({ lost: { at: AT, why: 'disconnected' } }))).toBe('jobs.remote.disconnected')
    expect(meta(box())).toBe('codex')
  })
})

describe('the notice of a lost Task', () => {
  it('says what happens by itself, and what a person has to do', () => {
    expect(lostNotice(box({ lost: { at: AT } }), NOW, t)).toEqual({
      text: 'jobs.remote.notice.lost{"name":"build-box"}',
      seen: 'jobs.remote.notice.lastSeen{"elapsed":"settings.remote.now.span.min{\\"n\\":4}"}'
    })
    expect(lostNotice(box({ lost: { at: AT, unsent: true } }), NOW, t)?.text).toBe('jobs.remote.notice.unsent{"name":"build-box"}')
    expect(lostNotice(box({ lost: { at: AT, unsent: true, why: 'unpaired' } }), NOW, t)?.text).toBe('jobs.remote.notice.unpaired{"name":"build-box"}')
    // A person who disconnected it connects it again, and its result comes as after any break
    expect(lostNotice(box({ lost: { at: AT, why: 'disconnected' } }), NOW, t)?.text).toBe('jobs.remote.notice.lost{"name":"build-box"}')
    expect(lostNotice(box(), NOW, t)).toBeNull()
  })

  it('leaves out when it was last heard of while that is under a minute', () => {
    expect(lostNotice(box({ lost: { at: '2026-12-28T05:09:30.000Z' } }), NOW, t)).not.toHaveProperty('seen')
  })
})

it('names the agent there by provider and what that computer calls its accounts', () => {
  expect(agentOn(box({ provider: 'claude', accounts: ['Home', 'Work'] }))).toBe('Claude · Home → Work')
  expect(agentOn(box({ accounts: ['Home'] }))).toBe('Home')
  expect(agentOn(box())).toBeUndefined()
})

it('a move names both computers, the one left out as this one', () => {
  expect(movedText({ from: 'mac', to: 'box' }, t)).toBe('jobs.event.remoteMoved{"from":"mac","to":"box"}')
  expect(movedText({ from: 'mac' }, t)).toBe('jobs.event.remoteMoved{"from":"mac","to":"jobs.runtime.local"}')
})
