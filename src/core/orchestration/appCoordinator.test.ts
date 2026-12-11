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

  it('prefers the account when a file has both', () => {
    expect(appCoordinatorOf({ coordinatorAccountId: 'acc_1', coordinatorAgentId: 'ext_1' })).toEqual({ kind: 'account', id: 'acc_1' })
  })
})
