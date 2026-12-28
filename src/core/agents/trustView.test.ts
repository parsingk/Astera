import { describe, it, expect } from 'vitest'
import { canonicalOf, launchRefusalNextSteps } from './trustView'

describe('canonicalOf', () => {
  // Provider plugin SDK: the plugin's install and update consent covers the program line, so an update that changes it
  // asks no account again; what the registration itself adds (its key, variables, terminal) is still confirmed
  it('of a declared agent signs its key and variables, never a program line', () => {
    const r = { id: 'ext_0000000a', command: '', args: [] as string[], plugin: '@acme/mock-agents:mock', env: [{ name: 'MOCK_HOME', secret: false as const, value: 'C:\\a' }] }
    expect(canonicalOf({ ...r, command: 'mock-agent', args: ['acp'] })).toBe(canonicalOf(r))
    expect(canonicalOf({ ...r, plugin: '@acme/mock-agents:other' })).not.toBe(canonicalOf(r))
    expect(canonicalOf({ ...r, env: [{ name: 'MOCK_HOME', secret: false, value: 'C:\\b' }] })).not.toBe(canonicalOf(r))
    expect(canonicalOf({ ...r, terminal: 'C:\\t.exe' })).not.toBe(canonicalOf(r))
    // and one without a key signs as it always did
    const { plugin: _p, ...plain } = r
    expect(canonicalOf(plain)).toBe(JSON.stringify({ v: 1, id: r.id, command: '', args: [], env: [['MOCK_HOME', 0, 'C:\\a']] }))
  })

  it('ignores name, preset, source, hidden and secret values, and env order', () => {
    const a = { id: 'ext_0000000a', command: 'C:\\a.exe', args: ['acp'], env: [{ name: 'B', secret: true as const }, { name: 'A', secret: false as const, value: 'x' }] }
    expect(canonicalOf({ ...a, name: 'other', preset: 'opencode', hidden: true } as never)).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [...a.env].reverse() })).toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, args: ['acp', '-x'] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: [{ name: 'A', secret: false, value: 'y' }, a.env[0]] })).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...a, env: undefined })).toBe(canonicalOf({ ...a, env: [] }))
  })
  // A DeepSeek terminal runs dsh-tui, another program than the command: the person confirms it too, and only a registration
  // that has one covers it, so what every other was confirmed as stays the same
  it('covers the terminal program where there is one, and reads as before where there is none', () => {
    const a = { id: 'ext_0000000a', command: 'C:\\npm\\dsh.cmd', args: ['--profile', 'acp'], env: [] }
    expect(canonicalOf(a)).toBe(JSON.stringify({ v: 1, id: a.id, command: a.command, args: a.args, env: [] }))
    const withTui = { ...a, terminal: 'C:\\npm\\dsh-tui.cmd' }
    expect(canonicalOf(withTui)).not.toBe(canonicalOf(a))
    expect(canonicalOf({ ...withTui, terminal: 'D:\\x\\dsh-tui.cmd' })).not.toBe(canonicalOf(withTui))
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
