import { describe, it, expect } from 'vitest'
import { appCoordinatorOf } from './appCoordinator'

describe('appCoordinatorOf', () => {
  it('is the account for a Job with a coordinator account', () => {
    expect(appCoordinatorOf({ coordinatorAccountId: 'acc_1' })).toEqual({ kind: 'account', id: 'acc_1' })
  })

  it('is the agent for a Job with a coordinator agent', () => {
    expect(appCoordinatorOf({ coordinatorAgentId: 'ext_1' })).toEqual({ kind: 'agent', id: 'ext_1' })
  })

  it('is undefined for a Job with neither, and for no Job', () => {
    expect(appCoordinatorOf({})).toBeUndefined()
    expect(appCoordinatorOf(undefined)).toBeUndefined()
  })

  // Release step 2: a hand-edited "" names no coordinator, as the start sites' truthy checks read it before
  it('reads an empty id as absent', () => {
    expect(appCoordinatorOf({ coordinatorAccountId: '' })).toBeUndefined()
    expect(appCoordinatorOf({ coordinatorAgentId: '' })).toBeUndefined()
    expect(appCoordinatorOf({ coordinatorAccountId: '', coordinatorAgentId: '' })).toBeUndefined()
    expect(appCoordinatorOf({ coordinatorAccountId: '', coordinatorAgentId: 'ext_1' })).toEqual({ kind: 'agent', id: 'ext_1' })
    expect(appCoordinatorOf({ coordinatorAccountId: 'acc_1', coordinatorAgentId: '' })).toEqual({ kind: 'account', id: 'acc_1' })
  })

  it('prefers the account when a file has both', () => {
    expect(appCoordinatorOf({ coordinatorAccountId: 'acc_1', coordinatorAgentId: 'ext_1' })).toEqual({ kind: 'account', id: 'acc_1' })
  })
})
