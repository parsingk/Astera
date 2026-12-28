// Text guards over the registered agents' wiring (src/main/core.ts, src/main/ipc.ts, src/preload/index.ts). The logic is in
// agentRegistrations.ts and tested there; these pin what only the wiring can get wrong.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const ipc = readFileSync(path.resolve(here, 'ipc.ts'), 'utf8')
const preload = readFileSync(path.resolve(here, '../preload/index.ts'), 'utf8')
const core = readFileSync(path.resolve(here, 'core.ts'), 'utf8')

describe('registered agents wiring', () => {
  it('core builds them in the profile, with the Host-bound use recorder, before the agent search', () => {
    const built = core.indexOf('const agentRegistrations = createAgentRegistrations({')
    expect(built).toBeGreaterThan(0)
    expect(built).toBeLessThan(core.indexOf('const agentAccounts = createAgentDetection({'))
    const block = core.slice(built, core.indexOf('\n  })', built))
    expect(block).toContain('profileDir: userDataDir')
    expect(block).toContain('appSettings,')
    expect(block).toContain('recordUse: hostAgentUseRecorder({ call: () => hostUseCall, log: (m) => sessionsLog(m) })')
    expect(core).toMatch(/\n    agentRegistrations,\n/)
    expect(core).toContain('credentialUseCall: { use: (call) => { hostUseCall = call } }')
  })
  // Final fix F13: a secret save clears the registrations' Test records and its answer waits for the Host to have done so
  it('core clears the Test record of every registration whose secret was saved, and hands the save that wait', () => {
    const built = core.indexOf('const agentRegistrations = createAgentRegistrations({')
    const block = core.slice(built, core.indexOf('\n  })', built))
    expect(block).toContain('onSecretsSaved: async (ids) => {\n      await Promise.all(ids.map((id) => agentCheckRecorder.clear(id)))\n    },')
    expect(core.indexOf('const agentCheckRecorder = hostAgentCheckRecorder({ call: () => hostUseCall')).toBeLessThan(built)
  })
  // Ruling R3 and the custom agents design: what the search registers is signed before the file holds it
  it('the agent search signs what it registers before it saves', () => {
    expect(core).toContain('change: (fn) => agentRegistrations.detected(fn)')
    expect(core).not.toContain('set: (n) => appSettings.setReviewerSettings(n)')
  })
  it('ipc answers the settings API from core, checking what the renderer sends', () => {
    expect(ipc).toContain("ipcMain.handle('settings.setReviewerSettings', (_e, next: unknown) => core.agentRegistrations.setSettings(next as ReviewerSettings))")
    expect(ipc).toContain("ipcMain.handle('settings.agentStates', () => core.agentRegistrations.states())")
    expect(ipc).toContain(
      "ipcMain.handle('settings.saveAgentRegistrations', (_e, next: unknown, o: unknown) => core.agentRegistrations.save(next as ReviewerSettings, saveOptionsOf(o)))"
    )
    // Ruling R11: with what the person saw, checked as a string within its limit
    expect(ipc).toContain(
      "ipcMain.handle('settings.confirmAgent', (_e, id: unknown, shown: unknown) => core.agentRegistrations.confirm(agentIdOf(id), confirmShownOf(shown)))"
    )
    // Provider plugin SDK: a declared agent is registered by its key, which main checks against its own list
    expect(ipc).toContain(
      "ipcMain.handle('settings.registerDeclaredAgent', (_e, key: unknown) => core.agentRegistrations.registerDeclared(typeof key === 'string' ? key : ''))"
    )
  })
  it('the app\'s external reviews and works start through the one gate core built, and ipc builds none of its own', () => {
    expect(ipc).not.toContain('createLaunchGate(')
    expect(ipc).not.toContain('agentSecretStore(')
    expect(ipc.match(/launch: core\.agentRegistrations\.gate,/g)).toHaveLength(2)
  })
  it('ipc attaches its Host call for the credential uses once orch-call exists', () => {
    const attach = ipc.indexOf('core.credentialUseCall.use((m) => orchCall(m))')
    expect(attach).toBeGreaterThan(ipc.indexOf('const orchCall = '))
  })
  // Ruling R13: the Test's answer waits for the Host's record, so the agents tab's read after it shows the result
  it('the Test hands every answer to the Host-bound record, which the answer waits for', () => {
    expect(ipc).toContain('onAnswer: core.agentCheckRecorder.record,')
  })
  it('preload exposes the new settings calls', () => {
    expect(preload).toMatch(
      /testExternalReviewer: invoke\('settings\.testExternalReviewer'\),\s*agentStates: invoke\('settings\.agentStates'\),\s*saveAgentRegistrations: invoke\('settings\.saveAgentRegistrations'\),\s*confirmAgent: invoke\('settings\.confirmAgent'\),\s*registerDeclaredAgent: invoke\('settings\.registerDeclaredAgent'\)/
    )
  })
})
