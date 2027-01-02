import { describe, expect, it } from 'vitest'
import { ASKED_MAX, codexAskOf } from './codexAsk'

const asks = (at: number, input: unknown, tool = 'Bash'): string => JSON.stringify({ astera_at: at, hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: input })

describe('codexAskOf', () => {
  it('is the command of the one request since the terminal went on', () => {
    const before = asks(90, { command: 'rm old' })
    expect(codexAskOf([before, asks(110.5, { command: 'npm run migrate', description: 'Moves the tables' })], { since: 100, ended: [] })).toEqual({ tool: 'Bash', command: 'npm run migrate', about: 'Moves the tables' })
    expect(codexAskOf([asks(110, { command: '*** Begin Patch' }, 'apply_patch')], { since: 100, ended: [] })).toEqual({ tool: 'apply_patch', command: '*** Begin Patch' })
  })
  it('is nothing where the one on the screen is not known: none since, or two at once', () => {
    expect(codexAskOf([asks(90, { command: 'rm old' })], { since: 100, ended: [] })).toBeNull()
    expect(codexAskOf([asks(110, { command: 'a' }), asks(111, { command: 'b' })], { since: 100, ended: [] })).toBeNull()
    expect(codexAskOf([], { since: 100, ended: [] })).toBeNull()
  })
  it('is that of a later one once each before it was answered, and nothing while one may be left of them', () => {
    const [a, b, c] = [asks(110, { command: 'a' }), asks(120, { command: 'b' }), asks(140, { command: 'c' })]
    expect(codexAskOf([a, b], { since: 100, ended: [115] })?.command).toBe('b')
    // The two came together: after one answer the other is on the screen, and then a third is made
    expect(codexAskOf([a, b], { since: 100, ended: [130] })).toBeNull()
    expect(codexAskOf([a, b, c], { since: 100, ended: [130] })).toBeNull()
    expect(codexAskOf([a, b, c], { since: 100, ended: [130, 135] })?.command).toBe('c')
    // One no hook told of is answered, and then two come together
    expect(codexAskOf([b, c], { since: 100, ended: [115] })).toBeNull()
    // One no hook told of is on the screen
    expect(codexAskOf([a], { since: 100, ended: [115] })).toBeNull()
  })
  it('passes by what is no such line, and one with no command in it', () => {
    const other = JSON.stringify({ astera_at: 111, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } })
    expect(codexAskOf(['{half', 'null', other, asks(112, { command: 'npm test', description: ' ' })], { since: 100, ended: [] })).toEqual({ tool: 'Bash', command: 'npm test' })
    expect(codexAskOf([asks(112, { path: 'x' })], { since: 100, ended: [] })).toBeNull()
    expect(codexAskOf([JSON.stringify({ hook_event_name: 'PermissionRequest', tool_input: { command: 'no time' } })], { since: 100, ended: [] })).toBeNull()
  })
  it('is cut where it is no command a person would read', () => {
    const { command } = codexAskOf([asks(112, { command: 'x'.repeat(ASKED_MAX + 5) })], { since: 100, ended: [] })!
    expect([command.length, command.endsWith('…')]).toEqual([ASKED_MAX + 1, true])
  })
})
