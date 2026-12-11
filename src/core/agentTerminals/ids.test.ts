import { describe, it, expect } from 'vitest'
import { isTerminalPresetRegistration, newOpencodeSessionId, registrationsForPreset } from './ids'

describe('terminal preset registrations', () => {
  it('isTerminalPresetRegistration reads the preset as presetOf does', () => {
    expect(isTerminalPresetRegistration({ command: 'agy', args: ['acp'] })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe', args: ['acp'], preset: 'antigravity' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'opencode', args: ['acp'], preset: 'opencode' })).toBe(true)
    expect(isTerminalPresetRegistration({ command: 'copilot', args: ['--acp'], preset: 'copilot' })).toBe(false)
    expect(isTerminalPresetRegistration({ command: 'node', args: ['x.js'], preset: 'opencode' })).toBe(false)
  })

  it('registrationsForPreset keeps their order and the hidden ones', () => {
    const a = { id: 'ext_0000000a', name: 'A', command: 'agy', args: ['acp'], preset: 'antigravity' as const }
    const b = { ...a, id: 'ext_0000000b', hidden: true }
    const c = { id: 'ext_0000000c', name: 'C', command: 'opencode', args: ['acp'] }
    expect(registrationsForPreset([a, c, b], 'antigravity').map((r) => r.id)).toEqual(['ext_0000000a', 'ext_0000000b'])
  })

  it('mints OpenCode session ids in its own format, each new', () => {
    const ids = Array.from({ length: 1000 }, () => newOpencodeSessionId())
    for (const id of ids) expect(id).toMatch(/^ses_[0-9A-Za-z]{26}$/)
    expect(new Set(ids).size).toBe(1000)
  })
})
