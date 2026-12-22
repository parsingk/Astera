// Source pins for the server terminal tabs App keeps (server terminal design 1.3, Part 1 Task 7): the hook opens, lists and
// closes through the terminals commands, remembers the servers with a live tab, gets them back at launch only from servers
// still paired, holds a close made while a link is down for its next up, and never retries on a timer.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')
const hook = readFileSync(path.join(here, 'hooks', 'useServerShells.ts'), 'utf8')

describe('server terminal tabs in App', () => {
  it('opens, lists and closes through the terminals commands', () => {
    expect(hook).toContain("'terminals-open'")
    expect(hook).toContain("'terminals-list'")
    expect(hook).toContain("'terminals-close'")
    expect(hook).toMatch(/'terminals-open', \{ root: s\.projectId, cols: 80, rows: 24 \}/)
  })
  it('says the limit with its number', () => {
    expect(hook).toMatch(/t\('serverTerminal\.busy', \{ max: SERVER_SHELLS_PER_PAIRING \}\)/)
    expect(hook).toContain("t('serverTerminal.openFailed'")
  })
  it('remembers the servers and restores only those still paired, never on a timer', () => {
    expect(hook).toContain('REMEMBERED_SERVERS_KEY')
    expect(hook).toContain('serversToRestore(')
    expect(hook).toContain('restoreServerShellTabs(')
    expect(hook).toContain("t('serverTerminal.restored'")
    expect(hook).not.toContain('setInterval')
    expect(hook).not.toContain('setTimeout')
  })
  it('holds a close made while the link is down and sends it on the next up', () => {
    expect(hook).toContain('new HeldCloses()')
    expect(hook).toContain('subscribeServerLinks(')
    expect(hook).toMatch(/held\.take\(/)
  })
  it('App draws each tab in its own element, as a shell, and hands the panel its tabs and menu', () => {
    expect(app).toContain('useServerShells(')
    expect(app).toMatch(/<RemoteTerminalView[\s\S]{0,400}shell=\{/)
    expect(app).toContain('serverShellTabs={serverShells.tabs}')
    expect(app).toContain('newTerminalMenu={')
    expect(app).toContain('serverTerminalOff(')
  })
})
