import { describe, expect, it } from 'vitest'
import { ASKED_MAX, codexAskOf } from './codexAsk'

const asks = (at: number, input: unknown, tool = 'Bash'): string => JSON.stringify({ astera_at: at, hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: input })

describe('codexAskOf', () => {
  it('is the command of the one request since the terminal went on', () => {
    const before = asks(90, { command: 'rm old' })
    expect(codexAskOf([before, asks(110.5, { command: 'npm run migrate', description: 'Moves the tables' })], 100)).toEqual({ tool: 'Bash', command: 'npm run migrate', about: 'Moves the tables' })
    expect(codexAskOf([asks(110, { command: '*** Begin Patch' }, 'apply_patch')], 100)).toEqual({ tool: 'apply_patch', command: '*** Begin Patch' })
  })
  it('is nothing where the one on the screen is not known: none since, or two at once', () => {
    expect(codexAskOf([asks(90, { command: 'rm old' })], 100)).toBeNull()
    expect(codexAskOf([asks(110, { command: 'a' }), asks(111, { command: 'b' })], 100)).toBeNull()
    expect(codexAskOf([], 100)).toBeNull()
  })
  it('passes by what is no such line, and one with no command in it', () => {
    const other = JSON.stringify({ astera_at: 111, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } })
    expect(codexAskOf(['{half', 'null', other, asks(112, { command: 'npm test', description: ' ' })], 100)).toEqual({ tool: 'Bash', command: 'npm test' })
    expect(codexAskOf([asks(112, { path: 'x' })], 100)).toBeNull()
    expect(codexAskOf([JSON.stringify({ hook_event_name: 'PermissionRequest', tool_input: { command: 'no time' } })], 100)).toBeNull()
  })
  it('is cut where it is no command a person would read', () => {
    const { command } = codexAskOf([asks(112, { command: 'x'.repeat(ASKED_MAX + 5) })], 100)!
    expect([command.length, command.endsWith('…')]).toEqual([ASKED_MAX + 1, true])
  })
})
