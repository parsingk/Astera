import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Model profiles design 3.7, fix round 1: the window's Tasks for an external agent and its Tasks and Jobs that name a model
// profile need the Host's agents and model profiles, which main's copy of the command layer has none of. ipc.ts needs
// Electron to load, so its wiring is pinned by its text.
const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')

describe('the model profiles in main', () => {
  it('sends them to the Host after the ownership check and the agent coordinator route, and before main’s own copy', () => {
    expect(ipc).toMatch(/const hostModelProfiles = createHostRoute\(\{\s*call: \(m\) => orchCall\(m\),/)
    const routed = ipc.indexOf('if (needsHostModelProfiles(cmd, args ?? {})) return hostModelProfiles(cmd, args ?? {})')
    expect(routed).toBeGreaterThan(ipc.indexOf('const mismatch = orchOwnerMismatch(orch.deps.getState(), project, cmd, args ?? {})'))
    // A Job with an agent coordinator keeps that route's longer deadline
    expect(routed).toBeGreaterThan(ipc.indexOf('if (needsHostAgentCoordinator(orch.deps.getState(), cmd, args ?? {})) return hostAgentCoordinator(cmd, args ?? {})'))
    expect(routed).toBeLessThan(ipc.indexOf('return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})'))
  })
})
