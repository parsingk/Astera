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

  // Fix round 1: a start waits as long as an agent's initialize and session/new may take; S5 Task 11: a resume (native or
  // --checkpoint) as long as an initialize and a session/load; the rest keep the default
  it('gives the long deadlines to sessions-create and sessions-resume alone', () => {
    const start = ipc.indexOf('const hostAcpStart = createHostRoute({')
    expect(start).toBeGreaterThan(0)
    expect(ipc.slice(start, start + 300)).toMatch(/timeoutMs: ACP_START_ROUTE_MS/)
    const resume = ipc.indexOf('const hostAcpResume = createHostRoute({')
    expect(resume).toBeGreaterThan(0)
    expect(ipc.slice(resume, resume + 300)).toMatch(/timeoutMs: ACP_RESUME_ROUTE_MS/)
    const rest = ipc.indexOf('const hostAcpSessions = createHostRoute({')
    expect(rest).toBeGreaterThan(0)
    expect(ipc.slice(rest, ipc.indexOf('})', rest))).not.toMatch(/timeoutMs/)
    // Round 3, R10: a start on a past conversation as long as a resume, since it may open it by session/load
    expect(ipc).toMatch(
      /return \(cmd === 'sessions-resume' \|\| opensPastConversation\(cmd, args \?\? \{\}\) \? hostAcpResume : cmd === 'sessions-create' \? hostAcpStart : hostAcpSessions\)\(cmd, args \?\? \{\}\)/
    )
  })
})
