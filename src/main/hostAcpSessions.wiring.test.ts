import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// S5 Task 9: the ACP agent sessions live in the Host, which main's copy of the command layer knows nothing of. ipc.ts needs
// Electron to load, so its wiring is pinned by its text, as the agents' is (hostAgents.wiring.test.ts).
const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')

describe('the ACP agent sessions in main', () => {
  it('sends them to the Host after the ownership check and before main’s own copy', () => {
    const routed = ipc.indexOf('if (needsHostAcpSessions(cmd, args ?? {}))')
    expect(routed).toBeGreaterThan(ipc.indexOf('const mismatch = orchOwnerMismatch(orch.deps.getState(), project, cmd, args ?? {})'))
    expect(routed).toBeLessThan(ipc.indexOf('return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})'))
  })

  // Fix round 1: only a start waits as long as an agent's initialize and session/new may take; the rest keep the default
  it('gives the long deadline to sessions-create alone', () => {
    const start = ipc.indexOf('const hostAcpStart = createHostRoute({')
    expect(start).toBeGreaterThan(0)
    expect(ipc.slice(start, start + 300)).toMatch(/timeoutMs: ACP_START_ROUTE_MS/)
    const rest = ipc.indexOf('const hostAcpSessions = createHostRoute({')
    expect(rest).toBeGreaterThan(0)
    expect(ipc.slice(rest, ipc.indexOf('})', rest))).not.toMatch(/timeoutMs/)
    expect(ipc).toMatch(/return \(cmd === 'sessions-create' \? hostAcpStart : hostAcpSessions\)\(cmd, args \?\? \{\}\)/)
  })
})
