import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App needs a DOM; the entry gate's wiring (agents screen design 4.4) is pinned by its text, as the other App.*.test.ts files
// pin theirs. What the gate decides is lib/appEntry.test.ts's, the install screen is CliMissingScreen.test.ts's.
const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')

const effectFrom = (marker: string): string => {
  const at = app.indexOf(marker)
  expect(at, marker).toBeGreaterThan(-1)
  return app.slice(at, app.indexOf('\n  }, [', at))
}

describe('the entry gate in App', () => {
  it('draws what entryOf answers: the title bar with the searching line, or with the install screen', () => {
    const at = app.indexOf('const entry = entryOf({ cliInstalled, ...agentEntry })')
    expect(at).toBeGreaterThan(-1)
    const gate = app.slice(at, app.indexOf('\n  }\n', at))
    expect(gate).toContain("if (entry !== 'workbench') {")
    // One title bar for both, with no running count: neither view renders a ConfirmHost
    expect(gate.match(/<Titlebar /g)).toHaveLength(1)
    expect(gate).toContain('runningCount={0}')
    expect(gate).toMatch(/entry === 'searching' \? \(\s*<div className="cli-missing">\s*<p>\{t\('agentSearch\.searching'\)\}<\/p>\s*<\/div>\s*\) : \(\s*<CliMissingScreen/)
    expect(gate).toContain('onSearchAgain={searchAgainOnInstallScreen}')
    // The old gate is gone: Claude and Codex missing alone no longer covers the app
    expect(app).not.toContain('if (cliInstalled && !cliInstalled.claude && !cliInstalled.codex) {')
  })

  it('asks at once, beside the Claude and Codex answer, without waiting for the startup search (ruling R17)', () => {
    const body = effectFrom('void pickableAtOnce(window.api)')
    expect(body).toContain('pickableNow: now')
    expect(body).not.toContain('loadAgentPickData')
    expect(body).not.toContain('agentAccounts.state')
    expect(app).not.toContain('hasPickableAgent(regs, {})')
  })

  it('waits for the startup search only when Claude and Codex are both missing and nothing could be picked at once', () => {
    const body = effectFrom('if (!cliInstalled || cliInstalled.claude || cliInstalled.codex || agentEntry.pickableNow !== false || agentEntry.searchDone) return')
    expect(body).toContain('loadAgentPickData(window.api)')
    expect(body).toContain('searchDone: true, pickableAfter: hasAgentToUse(d.regs, d.detection)')
    expect(app).toContain('}, [cliInstalled, agentEntry.pickableNow, agentEntry.searchDone])')
  })

  it('[다시 찾기] reads the agents and asks the machine for Claude and Codex again; either one found takes the screen away', () => {
    const at = app.indexOf('const searchAgainOnInstallScreen = async (): Promise<boolean> => {')
    expect(at).toBeGreaterThan(-1)
    const body = app.slice(at, app.indexOf('\n  }\n', at))
    expect(body).toContain('loadAgentPickData(window.api)')
    expect(body).toContain('hasAgentToUse(d.regs, d.detection)')
    expect(body).toContain('setAgentEntry((e) => ({ ...e, searchDone: true, pickableAfter: true }))')
    expect(body).toContain('window.api.system.checkCliInstalled()')
    expect(body).toContain('setCliInstalled(installed)')
    // Ruling R16: [다시 찾기] runs no agent program, and checkCli runs `claude --version` / `codex --version`
    expect(body).not.toMatch(/checkCli\(/)
  })

  // Remote verification design F5
  it('asks once whether a remote is paired, and a list that cannot be read counts as none', () => {
    const body = effectFrom('void window.api.remote.list().then(\n      (list) => {\n        if (alive) setAgentEntry(')
    expect(body).toContain('paired: list.length > 0')
    expect(body).toContain('paired: false')
    expect(app).toMatch(/pickableAfter: false, paired: null, toRemote: false \}\)/)
  })

  it('Connect on the install screen lets the person in with Settings › Remote open', () => {
    const at = app.indexOf('<CliMissingScreen')
    const screen = app.slice(at, app.indexOf('/>', at))
    expect(screen).toMatch(/onRemote=\{\(\) => \{\s*setAgentEntry\(\(e\) => \(\{ \.\.\.e, toRemote: true \}\)\)\s*setSettingsTab\('remote'\)\s*setShowSettings\(true\)\s*setToConnect\(true\)\s*\}\}/)
    expect(app).toContain('{...(toConnect ? { toConnect: true } : {})}')
    expect(app).toMatch(/if \(!showSettings \|\| settingsTab !== 'remote'\) \{\s*setRuntimeFocus\(null\)\s*setToConnect\(false\)\s*\}/)
  })

  it('the same answer opens New Session: canStartSession hears whether an agent can be picked', () => {
    expect(app).toContain('const agentsPickable = agentEntry.pickableNow === true || agentEntry.pickableAfter')
    expect(app).toContain('canStartSession({ cliInstalled: anyCliInstalled, pairedRuntimes: pairedRuntimes.length, agents: agentsPickable })')
  })

  it('leaves the first-run dialog as it was: only with an account', () => {
    expect(app).toContain('{firstRunAsked === false && accounts.length > 0 && (')
  })
})
