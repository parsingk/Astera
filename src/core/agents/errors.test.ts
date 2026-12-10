import { describe, expect, it } from 'vitest'
import { agentErrorOf } from './errors'

describe('agentErrorOf', () => {
  it.each([
    ['not-found', 'NOT_INSTALLED'],
    ['too-old', 'UNSUPPORTED_VERSION'],
    ['unsupported-version', 'UNSUPPORTED_VERSION'],
    ['sign-in', 'AUTH_REQUIRED'],
    ['timeout', 'TIMEOUT'],
    ['exited', 'PROVIDER_CRASH'],
    ['violation', 'PERMISSION_DENIED'],
    ['protocol', 'PROTOCOL_ERROR'],
    ['unsupported-capability', 'UNSUPPORTED_CAPABILITY'],
    ['agent-error', 'UNKNOWN'],
  ] as const)('%s is %s', (kind, code) => {
    expect(agentErrorOf({ kind }).code).toBe(code)
  })

  it('an exit whose stderr says "rate limit exceeded" is PROVIDER_CRASH, not RATE_LIMITED', () => {
    const f = { kind: 'exited' as const, stderrTail: 'rate limit exceeded' }
    expect(agentErrorOf(f).code).toBe('PROVIDER_CRASH')
  })

  it('an error that needs the person is never retryable', () => {
    for (const kind of ['not-found', 'too-old', 'unsupported-version', 'sign-in', 'violation'] as const)
      expect(agentErrorOf({ kind })).toMatchObject({ userAction: true, retryable: false })
  })

  it('timeout and crash are retryable without the person', () => {
    for (const kind of ['timeout', 'exited'] as const) expect(agentErrorOf({ kind })).toMatchObject({ retryable: true, userAction: false })
    expect(agentErrorOf({ kind: 'protocol' })).toMatchObject({ retryable: false, userAction: false })
  })

  it('an unknown kind is UNKNOWN and never throws', () => {
    expect(agentErrorOf({ kind: 'surprise' as never })).toEqual({ code: 'UNKNOWN', retryable: false, userAction: false })
  })
})
