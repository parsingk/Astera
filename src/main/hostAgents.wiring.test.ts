import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Universal agents Task 18: the New Task form's reviewer list and a Task made with its own reviewer need the Host's agents,
// which main's copy of the command layer has none of. ipc.ts needs Electron to load, so its wiring is pinned by its text.
const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')

describe('the agents in main', () => {
  it('sends who may review, and a Task with its own reviewer, to the Host after the ownership check and before main’s own copy', () => {
    expect(ipc).toMatch(/const hostAgents = createHostRoute\(\{\s*call: \(m\) => orchCall\(m\),/)
    const routed = ipc.indexOf('if (needsHostAgents(cmd, args ?? {})) return hostAgents(cmd, args ?? {})')
    expect(routed).toBeGreaterThan(ipc.indexOf('const mismatch = orchOwnerMismatch(orch.deps.getState(), project, cmd, args ?? {})'))
    expect(routed).toBeLessThan(ipc.indexOf('return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})'))
  })
})
