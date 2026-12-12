import { describe, expect, it } from 'vitest'
import { agentTerminalBusy } from './busy'

describe('agentTerminalBusy', () => {
  it('reads an agent terminal session as free only when it waits with no prompt', () => {
    expect(agentTerminalBusy(null)).toBeNull()
    expect(agentTerminalBusy({ alive: true, state: 'waiting', prompt: null })).toBe(false)
    expect(agentTerminalBusy({ alive: true, state: 'working', prompt: null })).toBe(true)
    expect(agentTerminalBusy({ alive: true, state: 'waiting', prompt: 'permission' })).toBe(true)
    expect(agentTerminalBusy({ alive: true, state: 'waiting', prompt: 'question' })).toBe(true)
    expect(agentTerminalBusy({ alive: true, state: 'unknown', prompt: null })).toBe(true)
    expect(agentTerminalBusy({ alive: false, state: 'unknown', prompt: null })).toBe(true)
  })
})
