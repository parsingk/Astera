import { describe, it, expect } from 'vitest'
import * as F from './claudeFixtures'
import { claudeCommandRows, CLAUDE_HIDDEN_COMMANDS, SLASH_DESCRIPTION_MAX } from './claudeCommands'

const recorded = (JSON.parse(F.INITIALIZE_RESPONSE) as { response: { response: { commands: unknown } } }).response.response.commands
const DEFAULT_TERMINAL = ['doctor', 'color', 'reload-plugins']

describe('claudeCommandRows', () => {
  it('the recorded initialize answer gives rows with descriptions and none of the hidden names', () => {
    const rows = claudeCommandRows(recorded, DEFAULT_TERMINAL)
    expect(rows.length).toBeGreaterThan(50)
    const names = rows.map((r) => r.name)
    for (const hidden of ['doctor', 'color', 'reload-plugins', 'heapdump', 'model', ...CLAUDE_HIDDEN_COMMANDS]) expect(names).not.toContain(hidden)
    expect(names.some((n) => n.startsWith('__'))).toBe(false)
    expect(names).toContain('compact')
    expect(rows.find((r) => r.name === 'compact')?.description).not.toBe('')
    // Nothing but the two fields a row draws.
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['description', 'name'])
  })

  it('descriptions are one line of at most 200 characters', () => {
    const rows = claudeCommandRows([{ name: 'long', description: `first\nsecond ${'x'.repeat(1500)}` }, { name: 'plain', description: 'a\n\nb' }], [])
    for (const r of rows) {
      expect(r.description).not.toMatch(/[\r\n]/)
      expect(r.description.length).toBeLessThanOrEqual(SLASH_DESCRIPTION_MAX)
    }
    expect(rows[1].description).toBe('a b')
    const longest = (recorded as { description: string }[]).reduce((m, c) => Math.max(m, c.description.length), 0)
    expect(longest).toBeGreaterThan(SLASH_DESCRIPTION_MAX)
    for (const r of claudeCommandRows(recorded, DEFAULT_TERMINAL)) expect(r.description.length).toBeLessThanOrEqual(SLASH_DESCRIPTION_MAX)
  })

  it('a terminal list from system/init replaces the default three', () => {
    const cmds = [{ name: 'doctor', description: 'd' }, { name: 'theme', description: 't' }, { name: 'plain', description: 'p' }]
    expect(claudeCommandRows(cmds, ['theme']).map((r) => r.name)).toEqual(['doctor', 'plain'])
    expect(claudeCommandRows(cmds, DEFAULT_TERMINAL).map((r) => r.name)).toEqual(['theme', 'plain'])
  })

  it('keeps only rows with a string name, caps the count, and is total on junk', () => {
    expect(claudeCommandRows('nope', [])).toEqual([])
    expect(claudeCommandRows([null, 3, { description: 'x' }, { name: 7 }, { name: 'ok' }], []))
      .toEqual([{ name: 'ok', description: '' }])
    const many = Array.from({ length: 400 }, (_, i) => ({ name: `c${i}`, description: 'd' }))
    expect(claudeCommandRows(many, []).length).toBe(300)
  })
})
