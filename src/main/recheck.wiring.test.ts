import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// ipc.ts needs Electron to load, so its wiring is pinned by its text.
const ipc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc.ts'), 'utf8')

describe('checking finished work again from the app (mobile results, design 4)', () => {
  it('is the Host’s to do: it goes there as the command it is, before this process’s own copy', () => {
    const routed = ipc.indexOf("if (cmd === 'tasks-recheck') return hostChecks(cmd, args ?? {})")
    expect(routed).toBeGreaterThan(ipc.indexOf('const mismatch = orchOwnerMismatch('))
    expect(routed).toBeLessThan(ipc.indexOf('return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})'))
  })
  it('the block reads the folder as it is now', () => {
    expect(ipc).toMatch(/completionViewOf\(state, completionRunId, taskId, \{ now: new Date\(\)\.toISOString\(\), folderExists: isFolder, folderState \}\)/)
  })
})
