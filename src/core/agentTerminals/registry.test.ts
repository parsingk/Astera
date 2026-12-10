// The agent terminal registry file (S5b Task 4): read back as written, a damaged file kept aside rather than lost, and two
// changes at once both landing.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../testFixtures'
import { readAgentTerminalRegistry, updateAgentTerminalRegistry, type AgentTerminalRecord } from './registry'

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
