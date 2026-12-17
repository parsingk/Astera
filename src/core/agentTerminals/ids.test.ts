import { describe, it, expect } from 'vitest'
import { isTerminalPresetRegistration, newOpencodeSessionId, registrationsForPreset } from './ids'

describe('terminal preset registrations', () => {
  it('isTerminalPresetRegistration reads the preset as presetOf does', () => {
    expect(isTerminalPresetRegistration({ command: 'agy', args: ['acp'] })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe', args: ['acp'], preset: 'antigravity' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'opencode', args: ['acp'], preset: 'opencode' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'copilot', args: ['--acp'], preset: 'copilot' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], preset: 'grok' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'kimi', args: ['acp'], preset: 'kimi' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'qwen', args: ['--acp'], preset: 'qwen' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'pi', args: ['acp'], preset: 'pi' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'gemini', args: ['--acp'], preset: 'gemini' })).toBe(false)
    expect(isTerminalPresetRegistration({ command: 'node', args: ['x.js'], preset: 'opencode' })).toBe(false)
  })

  it('registrationsForPreset keeps their order and the hidden ones', () => {
    const a = { id: 'ext_0000000a', name: 'A', command: 'agy', args: ['acp'], preset: 'antigravity' as const }
    const b = { ...a, id: 'ext_0000000b', hidden: true }
    const c = { id: 'ext_0000000c', name: 'C', command: 'opencode', args: ['acp'] }
    expect(registrationsForPreset([a, c, b], 'antigravity').map((r) => r.id)).toEqual(['ext_0000000a', 'ext_0000000b'])
  })

  it("mints OpenCode session ids in OpenCode's own layout: 12 hex that sort newer first, then 14 base62", () => {
    const now = Date.parse('2026-12-11T06:28:21.228Z')
    const id = newOpencodeSessionId(now)
    expect(id).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
    // Real id ses_d9c362b93ffe…, made at that moment (counter 1; counter 0 would give …3fff)
    expect(['d9c362b93fff', 'd9c362b93ffe']).toContain(id.slice(4, 16))
  })

  it('sorts a later id before an earlier one, also within one millisecond', () => {
    const a = newOpencodeSessionId(Date.parse('2026-12-11T06:28:21.228Z'))
    const b = newOpencodeSessionId(Date.parse('2026-12-11T06:28:21.229Z'))
    expect(b.slice(4, 16) < a.slice(4, 16)).toBe(true)
    const t = Date.parse('2026-12-12T00:00:00.000Z')
    const first = newOpencodeSessionId(t)
    const second = newOpencodeSessionId(t)
    expect(second.slice(4, 16) < first.slice(4, 16)).toBe(true)
  })

  it('mints 1000 distinct ids in the same millisecond, and with the clock', () => {
    const t = Date.parse('2027-01-01T00:00:00.000Z')
    expect(new Set(Array.from({ length: 1000 }, () => newOpencodeSessionId(t))).size).toBe(1000)
    expect(new Set(Array.from({ length: 1000 }, () => newOpencodeSessionId())).size).toBe(1000)
  })
})
