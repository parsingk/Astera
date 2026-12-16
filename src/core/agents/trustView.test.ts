import { describe, it, expect } from 'vitest'
import { canonicalOf, launchRefusalNextSteps } from './trustView'

describe('canonicalOf', () => {
  it('ignores name, preset, source, hidden and secret values, and env order', () => {
    const a = { id: 'ext_0000000a', command: 'C:\\a.exe', args: ['acp'], env: [{ name: 'B', secret: true as const }, { name: 'A', secret: false as const, value: 'x' }] }
    expect(canonicalOf({ ...a, name: 'other', preset: 'opencode', hidden: true } as never)).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [...a.env].reverse() })).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, args: ['acp', '-x'] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [{ name: 'A', secret: false, value: 'y' }, a.env[0]] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: undefined })).toBe(canonicalOf({ ...a, env: [] }))
  })
})

// Ruling R12: one sentence per refusal saying where the person confirms, for the gate, the CLI, MCP and a Task's failure
describe('launchRefusalNextSteps', () => {
  it('says where in the Astera app each refusal is fixed', () => {
    expect(launchRefusalNextSteps('AGENT_UNTRUSTED', 'My Agent')).toEqual([
      'Ask the person to confirm My Agent in the Astera app (Settings › Agents › Reviewers), then try again.'
    ])
    expect(launchRefusalNextSteps('AGENT_SECRET_MISSING', 'My Agent')).toEqual([
      'Ask the person to enter the missing secret values for My Agent in the Astera app (Settings › Agents › Reviewers › Details), then try again.'
    ])
    expect(launchRefusalNextSteps('AGENT_TRUST_UNAVAILABLE', 'My Agent')).toEqual([
      'Run astera doctor, or ask the person to open Settings › Agents › Reviewers in the Astera app.'
    ])
  })
})
