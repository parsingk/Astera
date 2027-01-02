// The support table is read off the evidence, never typed: a cell is the capability's status, and only a real-account
// record makes it Supported (v1.2 §8, ADR-UA-09). The usage guide carries the table between two markers and must match it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_CATALOG } from './catalog'
import { statusFrom } from './evidence'
import { agentSupportTable, SUPPORT_TABLE_END, SUPPORT_TABLE_START } from './supportTable'
import type { CatalogEntry } from './types'

const HEADER =
  '| Agent | Integration | Interactive | Coordinator | Chat coordinator | Worker | Reviewer | Streaming | Tool approval | Resume | Models | Model profiles | Usage | Account selection | Account rolling | Limit resume | MCP | Attachments | Cancel | Remote | Isolation | Tested |'

/** The cells of a row, without the edge pipes. */
const cells = (row: string): string[] => row.slice(1, -1).split('|').map(c => c.trim())

/** A copy of an entry with no real-account record anywhere (Gemini CLI), some capabilities replaced. */
function fixture(patch: Partial<CatalogEntry['capabilities']>): CatalogEntry {
  const base = BUILTIN_CATALOG.find(e => e.id === 'gemini-cli')!
  return { ...base, name: 'Fixture', capabilities: { ...base.capabilities, ...patch } }
}

describe('agentSupportTable', () => {
  it('renders the header above one row per catalog entry', () => {
    const lines = agentSupportTable().split('\n')
    expect(lines[0]).toBe(HEADER)
    const rows = lines.filter((l, i) => i > 1 && l.startsWith('|'))
    expect(rows).toHaveLength(BUILTIN_CATALOG.length)
    // in catalog order: each row starts with that entry's name
    BUILTIN_CATALOG.forEach((e, i) => expect(rows[i].startsWith(`| ${e.name}`)).toBe(true))
  })

  it('a capability with contract evidence only is Unverified, never Supported', () => {
    const e = fixture({
      streaming: statusFrom(true, [{ kind: 'contract', ref: 'x.test.ts', date: '2026-12-09' }])
    })
    const row = agentSupportTable([e]).split('\n')[2]
    expect(cells(row)[7]).toBe('Unverified')
    expect(cells(row)[21]).toBe('—')
  })

  it('a real-account record gives Supported and the Tested date', () => {
    const e = fixture({
      streaming: statusFrom(true, [
        { kind: 'real-account', ref: 'a', date: '2026-12-10' },
        { kind: 'real-account', ref: 'b', date: '2026-12-12' },
        { kind: 'contract', ref: 'c', date: '2026-12-13' }
      ])
    })
    const row = agentSupportTable([e]).split('\n')[2]
    expect(cells(row)[7]).toBe('Supported')
    expect(cells(row)[21]).toBe('2026-12-12')
  })

  // Ruling 31: the Model Profile Gate passed in real runs (2026-12-13, Runs 1-4)
  it('the Model profiles column: Supported for OpenCode (real-account runs), Unsupported for every other agent; OpenCode\'s usage is Supported', () => {
    for (const e of BUILTIN_CATALOG) {
      const row = agentSupportTable().split('\n').find(l => l.startsWith(`| ${e.name}`))!
      expect(cells(row)[11], e.id).toBe(e.id === 'opencode' ? 'Supported' : 'Unsupported')
    }
    const opencode = agentSupportTable().split('\n').find(l => l.startsWith('| OpenCode'))!
    expect(cells(opencode)[12]).toBe('Supported')
  })

  it('a chat coordinator column follows Coordinator: Unverified for Gemini, Unsupported for Claude', () => {
    const lines = agentSupportTable().split('\n')
    expect(cells(lines.find(l => l.startsWith('| Gemini CLI'))!)[4]).toBe('Unverified')
    expect(cells(lines.find(l => l.startsWith('| Claude Code'))!)[4]).toBe('Unsupported')
  })

  // The chat coordinator real run (T13, 2026-12-15): a real OpenCode chat got the Astera tools and called them.
  it('the MCP column: Supported for OpenCode from its chat\'s real Astera tool calls, tested 2026-12-15, and for Antigravity from its own, tested 2027-01-02', () => {
    const lines = agentSupportTable().split('\n')
    const opencode = cells(lines.find(l => l.startsWith('| OpenCode'))!)
    expect(opencode[16]).toBe('Supported')
    expect(opencode[21]).toBe('2026-12-15')
    const agy = cells(lines.find(l => l.startsWith('| Google Antigravity'))!)
    expect(agy[16]).toBe('Supported')
    expect(agy[21]).toBe('2027-01-02')
  })

  it('the limit-resume preview says so', () => {
    const row = agentSupportTable().split('\n').find(l => l.startsWith('| Google Antigravity'))!
    expect(cells(row)[15].endsWith('(preview)')).toBe(true)
  })

  it('names a preview or legacy agent as such and counts the agents with a real-account record', () => {
    const table = agentSupportTable()
    expect(table).toContain('| Gemini CLI (legacy) |')
    expect(table).toContain('| DeepSeek Harness (preview) |')
    expect(table).toContain(`${BUILTIN_CATALOG.length} agents listed, `)
  })

  it('names the platform and the versions the real-account records were measured on', () => {
    const e = fixture({
      streaming: { status: 'supported', evidence: [
        { kind: 'real-account', ref: 'a', date: '2026-12-10', version: '9.1.0', platform: 'darwin' },
        { kind: 'real-account', ref: 'b', date: '2026-12-11', version: '9.0.2', platform: 'linux' }
      ] }
    })
    expect(agentSupportTable([e])).toContain('Real-account runs so far: Fixture 9.0.2 and 9.1.0 on Linux and macOS.')
    const line = agentSupportTable().split('\n').find(l => l.startsWith('Real-account runs so far'))!
    expect(line).toMatch(/Google Antigravity 1\.5\.27\u20131\.6\.7 on Windows/)
    expect(line).toMatch(/OpenCode 1\.19\.6 and 2\.5\.1 on Windows/)
    // no record, no line
    expect(agentSupportTable([fixture({})])).not.toContain('Real-account runs so far')
  })

  it('docs/usage-guide.md carries the table the evidence gives', () => {
    const guide = readFileSync(join(__dirname, '../../../docs/usage-guide.md'), 'utf8').replace(/\r\n/g, '\n')
    const start = guide.indexOf(SUPPORT_TABLE_START)
    const end = guide.indexOf(SUPPORT_TABLE_END)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    expect(guide.slice(start + SUPPORT_TABLE_START.length, end).trim()).toBe(agentSupportTable())
  })
})
