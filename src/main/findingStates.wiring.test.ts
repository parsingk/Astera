import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Phase 3 Part 1b: how main keeps finding states true. ipc.ts needs Electron to load, so its wiring is pinned by its text.
const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')

describe('finding states in main', () => {
  it('stamps the mirror as the Host stamps an app put, and sends a person’s dismissals to the Host as commands', () => {
    // A delegated Task's result message too (universal agents Task 15): the Host does not push an app's put back, so a
    // mirror without the message it stamped would erase it with the app's next put
    expect(ipc).toMatch(
      /createMirrorStore\(\{\s*call: orchCall,\s*stamp: \(prev, next\) => \{\s*const now = new Date\(\)\.toISOString\(\)\s*return stampResultMessages\(prev, stampFindings\(prev, next, 'person', now, \{ fromApp: true \}\), now\)\s*\}/
    )
    const routed = ipc.indexOf('if (hostWritesFinding(cmd)) return hostFindings(cmd, args ?? {})')
    expect(routed).toBeGreaterThan(-1)
    expect(routed).toBeLessThan(ipc.indexOf('return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})'))
  })
})
