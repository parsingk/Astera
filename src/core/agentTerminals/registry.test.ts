// The agent terminal registry file (S5b Task 4): read back as written, a damaged file kept aside rather than lost, and two
// changes at once both landing.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../testFixtures'
import { agentSessionTitle, readAgentTerminalRegistry, updateAgentTerminalRegistry, type AgentTerminalRecord } from './registry'

const roots: string[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await removeFixture(r)
})
const profile = (): string => {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-agt-reg-'))
  roots.push(p)
  return p
}
const record = (id: string): AgentTerminalRecord => ({
  id,
  agentId: 'ext_0000a9a9',
  name: 'Google Antigravity',
  preset: 'antigravity',
  command: 'agy',
  cwd: 'D:/work',
  title: null,
  createdAt: '2026-12-10T09:00:00.000Z',
  ask: true,
  status: 'osc7501'
})
const file = (p: string): string => path.join(p, 'agent-terminals', 'registry.json')

describe('agent terminal registry', () => {
  it('reads nothing from a missing file and back what two concurrent changes wrote', async () => {
    const p = profile()
    expect(await readAgentTerminalRegistry(p)).toEqual([])
    await Promise.all([
      updateAgentTerminalRegistry(p, (rs) => [...rs, record('agt_000000000001')]),
      updateAgentTerminalRegistry(p, (rs) => [...rs, record('agt_000000000002')])
    ])
    expect((await readAgentTerminalRegistry(p)).map((r) => r.id).sort()).toEqual(['agt_000000000001', 'agt_000000000002'])
    expect(JSON.parse(fs.readFileSync(file(p), 'utf8'))).toMatchObject({ schemaVersion: 1 })
    expect(fs.readdirSync(path.dirname(file(p))).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('keeps a damaged file as a copy and reads it as empty; an entry without an id is dropped and the file kept too', async () => {
    const p = profile()
    fs.mkdirSync(path.dirname(file(p)), { recursive: true })
    fs.writeFileSync(file(p), '{ not json')
    expect(await readAgentTerminalRegistry(p)).toEqual([])
    const kept = (): string[] => fs.readdirSync(path.dirname(file(p))).filter((n) => n !== 'registry.json')
    expect(kept()).toHaveLength(1)
    fs.writeFileSync(file(p), JSON.stringify({ schemaVersion: 1, sessions: [record('agt_000000000003'), { title: 'no id' }] }))
    expect((await readAgentTerminalRegistry(p)).map((r) => r.id)).toEqual(['agt_000000000003'])
    expect(kept()).toHaveLength(2)
  })
})

// Release step 7, Task 1: the name a person gives an agent session (`agt_` or `acp_`), as its record keeps it
describe('agentSessionTitle', () => {
  it('trims, drops control characters and makes each run of spaces one', () => {
    expect(agentSessionTitle('  쿠폰  고치기 ')).toBe('쿠폰 고치기')
    expect(agentSessionTitle('a\u0007b')).toBe('ab')
    expect(agentSessionTitle('a\tb\r\nc\u3000d')).toBe('a b c d')
    expect(agentSessionTitle('a \u0007 b\u009b')).toBe('a b')
  })

  it('is null for a blank name, and for anything but text', () => {
    expect(agentSessionTitle('   ')).toBeNull()
    expect(agentSessionTitle('')).toBeNull()
    expect(agentSessionTitle('\u0001\u0002')).toBeNull()
    for (const raw of [null, undefined, 7, {}, ['a']]) expect(agentSessionTitle(raw), JSON.stringify(raw)).toBeNull()
  })

  it('keeps 100 characters, never half of one', () => {
    expect(agentSessionTitle('x'.repeat(150))).toBe('x'.repeat(100))
    const emoji = agentSessionTitle('😀'.repeat(150))
    expect(Array.from(emoji ?? '')).toHaveLength(100)
    expect(emoji).toBe('😀'.repeat(100))
    // A cut that lands after a space leaves none at the end
    expect(agentSessionTitle(`${'y'.repeat(99)} z`)).toBe('y'.repeat(99))
  })
})
