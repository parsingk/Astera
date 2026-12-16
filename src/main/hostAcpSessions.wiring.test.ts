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

  // A person's agent session start in a folder the New Session dialog picked, which no session, worktree or history entry
  // knows yet, is let through main's folder check as a Claude start is (`sessions.spawn`); every other call still meets it
  it('lets a start in the picked folder through the folder check, and nothing else', () => {
    const body = ipc.indexOf('const orchLocalCommand = async (projectPath: string, cmd: string, args: Record<string, unknown>)')
    expect(body).toBeGreaterThan(0)
    const first = ipc.slice(body, ipc.indexOf('if (!orch) return', body))
    expect(first).toMatch(/if \(!startsAgentSessionIn\(cmd, args \?\? \{\}, projectPath\)\) await assertAllowedPath\(projectPath\)/)
    expect(first.match(/assertAllowedPath\(/g)).toHaveLength(1)
  })

  // Then the Host holds the session, and its folder is allowed as a session's is: asked last, on a short deadline, since
  // it is a call to the Host made only when nothing in main matched
  it('allows the folder of an agent session the Host holds, asked after everything main knows', () => {
    const guard = ipc.indexOf('const assertAllowedPath = async (p: string): Promise<string> => {')
    expect(guard).toBeGreaterThan(0)
    const end = ipc.indexOf("throw new Error(t(core.lang, 'files.error.pathNotAllowed'))", guard)
    const body = ipc.slice(guard, end)
    const asked = body.indexOf("await acpSessionRoot(p, () => hostAcpFolders('sessions-list', { acp: true }))")
    expect(asked).toBeGreaterThan(body.indexOf('await core.history.knownProjectPaths()'))
    const route = ipc.indexOf('const hostAcpFolders = createHostRoute({')
    expect(route).toBeGreaterThan(0)
    expect(ipc.slice(route, route + 300)).toMatch(/timeoutMs: ACP_FOLDERS_ROUTE_MS/)
  })
})
