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
  it('ipc answers state, peek and refresh from core', () => {
    expect(ipc).toContain("ipcMain.handle('agentAccounts.state', () => core.agentAccounts.state())")
    expect(ipc).toContain("ipcMain.handle('agentAccounts.peek', () => core.agentAccounts.peek())")
    expect(ipc).toContain("ipcMain.handle('agentAccounts.refresh', () => core.agentAccounts.refresh())")
  })
  it('preload exposes state, peek, refresh and usage', () => {
    expect(preload).toMatch(/agentAccounts: \{\s*state: invoke\('agentAccounts\.state'\),\s*peek: invoke\('agentAccounts\.peek'\),\s*refresh: invoke\('agentAccounts\.refresh'\),\s*usage: invoke\('agentAccounts\.usage'\)/)
  })
  it('preload and ipc carry what adds, finds, asks, removes and fills an agent’s account', () => {
    for (const name of ['add', 'candidates', 'signIn', 'remove', 'syncSettings']) {
      expect(preload).toContain(`${name}: invoke('agentAccounts.${name}')`)
      expect(ipc).toMatch(new RegExp(`ipcMain\\.handle\\('agentAccounts\\.${name}', .*core\\.agentAccountStore\\.${name}\\(`))
    }
  })
  // A DeepSeek or Hermes account signs in with its command (dsh web, hermes model) in a tab of the project's terminals, on
  // what the store says, in the shell it got
  it('opens an account\u2019s sign-in terminal on a project folder the app allows, with what the store gave', () => {
    expect(preload).toContain("signInTerminal: invoke('agentAccounts.signInTerminal')")
    const at = ipc.indexOf("ipcMain.handle('agentAccounts.signInTerminal'")
    expect(at).toBeGreaterThan(-1)
    const handler = ipc.slice(at, ipc.indexOf('\n  })\n', at))
    expect(handler).toContain('await assertTerminalPath(projectPath)')
    expect(handler).toContain('core.agentAccountStore.signInTerminal(agentIdOf(id))')
    expect(handler).toContain("core.terminal.open(projectPath, cols, rows, { env: s.env, label: s.label, badge: s.badge, input: (shell) => programLine(shell, s.program, s.args) + '\\r' })")
  })
  it('an account is added by what the attached Host says it can start', () => {
    expect(core.split('hostCannot: (preset, ownFolder, before) => hostCannotRun(preset, ownFolder, before)')).toHaveLength(3)
    expect(ipc).toMatch(/core\.agentAccountUsers\.use\([\s\S]{0,900}\}, \(preset, ownFolder, before\) => hostCannotRunAccount\(preset, ownFolder, hostClient\?\.status\(\) \?\? \{ connected: false, features: \[\] \}, before\)\)/)
  })
  // Final review M10: the S5c handlers had gone in between the S5b comment and the handler it describes
  it('each comment sits above its own handlers', () => {
    expect(ipc).toMatch(/\/\/ S5c: where agy and opencode are\.[^\n]*\n\s*ipcMain\.handle\('agentAccounts\.state'/)
    expect(ipc).toMatch(/\/\/ mounts after their `agentTerminal:created` went out\.[^\n]*\n\s*ipcMain\.handle\('agentTerminal\.list'/)
  })
  it('ipc reads the usage file from the profile', () => {
    expect(ipc).toContain("ipcMain.handle('agentAccounts.usage', () => readAgentUsage(app.getPath('userData')))")
  })
  it('core searches with locateProgram and fires the first search at start', () => {
    expect(core).toContain('locate: locateProgram')
    expect(core).toContain('void agentAccounts.refresh()')
  })
  it('ipc and preload carry the folder default agent beside the account default', () => {
    expect(ipc).toContain("ipcMain.handle('projects.getDefaultAgent', (_e, p) => core.projects.getDefaultAgent(p))")
    expect(ipc).toContain("ipcMain.handle('projects.setDefaultAgent', (_e, p, v) => core.projects.setDefaultAgent(p, v))")
    expect(preload).toMatch(/getDefaultAgent: invoke\('projects\.getDefaultAgent'\),\s*setDefaultAgent: invoke\('projects\.setDefaultAgent'\)/)
  })
})
