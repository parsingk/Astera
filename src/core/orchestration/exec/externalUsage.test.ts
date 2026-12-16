import { describe, expect, it } from 'vitest'
import { mergeUsage, recordExternalUsage } from './externalUsage'
import { emptyState } from '../state'
import type { Dispatch } from '../types'

const open = (over: Partial<Dispatch> = {}): Dispatch =>
  ({ id: 'dsp_1', taskId: 'tsk_1', provider: 'claude', accountId: '', sessionId: 'acp:1', cwd: '.', startedAt: 't', retained: false, workerState: 'running', ...over }) as Dispatch

describe('mergeUsage', () => {
  it('sums the tokens of turns and takes the later context and cost', () => {
    expect(
      mergeUsage(
        { tokens: { input: 10, output: 2 }, context: { used: 5, size: 100 }, cost: { amount: 0.1, currency: 'USD' } },
        { tokens: { input: 5, total: 9 }, context: { used: 8, size: 100 }, cost: { amount: 0.3, currency: 'USD' } }
      )
    ).toEqual({ tokens: { input: 15, output: 2, total: 9 }, context: { used: 8, size: 100 }, cost: { amount: 0.3, currency: 'USD' } })
  })
  it('is undefined when neither turn reported anything', () => {
    expect(mergeUsage(undefined, undefined)).toBeUndefined()
  })
})

describe('recordExternalUsage', () => {
  it('writes the agent id and what it reported onto the open Dispatch only', async () => {
    let s = { ...emptyState(), dispatches: [open()] }
    const c = { getState: () => s, setState: async (n: typeof s) => void (s = n) }
    await recordExternalUsage(c, 'dsp_1', 'ext_ab12cd34', { tokens: { input: 3 } })
    expect(s.dispatches[0].externalUsage).toEqual({ agentId: 'ext_ab12cd34', tokens: { input: 3 } })
  })
  it('records nothing for no usage, and nothing for a Dispatch that is closed', async () => {
    let s = { ...emptyState(), dispatches: [open(), open({ id: 'dsp_2', endedAt: 't' })] }
    let writes = 0
    const c = { getState: () => s, setState: async (n: typeof s) => void ((s = n), writes++) }
    await recordExternalUsage(c, 'dsp_1', 'ext_x', undefined)
    await recordExternalUsage(c, 'dsp_2', 'ext_x', { tokens: { input: 1 } })
    expect(writes).toBe(0)
    expect(s.dispatches.every((d) => d.externalUsage === undefined)).toBe(true)
  })
})
