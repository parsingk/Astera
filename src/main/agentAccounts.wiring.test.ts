// Text guards over the agent accounts wiring (src/main/ipc.ts, src/preload/index.ts, src/main/core.ts).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const ipc = readFileSync(path.resolve(here, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(here, '../preload/index.ts'), 'utf8')
const core = readFileSync(path.resolve(here, 'core.ts'), 'utf8')

describe('agent accounts wiring', () => {
  it('ipc answers state and refresh from core', () => {
    expect(ipc).toContain("ipcMain.handle('agentAccounts.state', () => core.agentAccounts.state())")
    expect(ipc).toContain("ipcMain.handle('agentAccounts.refresh', () => core.agentAccounts.refresh())")
  })
  it('preload exposes both', () => {
    expect(preload).toMatch(/agentAccounts: \{\s*state: invoke\('agentAccounts\.state'\),\s*refresh: invoke\('agentAccounts\.refresh'\)/)
  })
  it('core searches with locateProgram and fires the first search at start', () => {
    expect(core).toContain('locate: locateProgram')
    expect(core).toContain('void agentAccounts.refresh()')
  })
})
