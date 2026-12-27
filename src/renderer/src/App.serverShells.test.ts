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
  // Final review I3: App reads the paired list only while a server root or the explorer is on screen, so the hook reads it
  // itself when it has servers to restore
  it('reads the paired list itself at launch when it has servers to restore', () => {
    expect(hook).toMatch(/if \(pendingRef\.current\.length === 0\) return\s*void window\.api\.remote\.list\(\)\.then\(launch/)
    expect(hook).toMatch(/if \(o\.pairedRead\) launch\(o\.paired\)/)
  })
  // Final review I4: an ended shell the server still lists came back at every launch after its tab was closed
  it('ends on the server an ended tab that is closed or replaced', () => {
    const close = hook.slice(hook.indexOf('const close = (key: string): void => {'))
    expect(close.slice(0, 900)).not.toContain('if (tab.ended !== null) return')
    expect(hook).toMatch(/if \(at >= 0 && replace !== undefined\) \{\s*hosts\.current\.delete\(replace\)\s*const old = prev\[at\][\s\S]{0,250}if \(!serverLinkOf\(old\.runtimeId\)\.down\) sendClose\(old\.runtimeId, old\.shellId\)/)
    expect(app).toMatch(/shell=\{\{\s*serverName: tab\.serverName,\s*ended: tab\.ended,/)
  })
  it('holds a close made while the link is down and sends it on the next up', () => {
    expect(hook).toContain('new HeldCloses()')
    expect(hook).toContain('subscribeServerLinks(')
    expect(hook).toMatch(/held\.take\(/)
  })
  // Real check, scene 1: a server project opened from the explorer's list is pinned there, not the workspace root (that
  // follows the active session): the project the person looks at is the explorer's, and the workspace root only without it
  it('the server project in view is the explorer\'s, else the workspace root', () => {
    expect(app).toContain('const shellServerRoot = explorerServerRoot ?? workspaceServerRoot')
    expect(app).toContain('useServerLink(shellServerRoot?.runtimeId ?? null)')
    expect(app).toMatch(/newTerminalMenu=\{\s*shellServerRoot === null/)
    expect(app).toMatch(/if \(shellServerRoot !== null\) \{\s*const root = shellServerRoot/)
  })
  // The person's decision (12-27). Before anything of this computer's is opened, and by the link itself: a server this
  // computer disconnected from is out of reach too
  it('the terminal button says why while the server is out of reach, and opens nothing', () => {
    const button = app.slice(app.indexOf('const openTerminal = async (): Promise<void> => {'))
    const said = button.indexOf("if (does === 'say') {")
    expect(said).toBeGreaterThan(0)
    expect(button.slice(said, said + 140)).toMatch(/toast\.info\(t\('serverTerminal\.off\.down'\)\)\s*return/)
    expect(said).toBeLessThan(button.indexOf('await newTerminal()'))
    expect(button.slice(0, said)).toContain('terminalButtonDoes(live !== undefined, shellServerOff)')
    expect(app).toMatch(/const shellServerOff =[\s\S]{0,200}serverTerminalOff\([\s\S]{0,120}shellServerLink\.down\)/)
  })
  // Real check: a tab closed while its server was down kept its shell running there, as nothing else asked that server
  // again. While a close is held for it, a down server is asked every 10 s, as the workspace server is, until it answers
  it('asks a down server with closes held for it until it answers', () => {
    expect(hook).toContain('waiting: heldServers')
    expect(app).toMatch(/serverShells\.waiting[\s\S]{0,400}pollWhileVisible\(\(\) => \{\s*if \(pingDue\(serverLinkOf\(id\)\)\) void pingServer\(id\)/)
  })
  it('App draws each tab in its own element, as a shell, and hands the panel its tabs and menu', () => {
    expect(app).toContain('useServerShells(')
    expect(app).toMatch(/<RemoteTerminalView[\s\S]{0,400}shell=\{/)
    expect(app).toContain('serverShellTabs={serverShells.tabs}')
    expect(app).toContain('newTerminalMenu={')
    expect(app).toContain('serverTerminalOff(')
  })
  it('hands out its tabs by the name each server has now (a server paired again under another name)', () => {
    // Final review 15: the same list back for as long as neither the tabs nor the paired list changed
    expect(hook).toContain('const named = useMemo(() => shellTabsNamedNow(tabs, o.paired), [tabs, o.paired])')
    expect(hook).toContain('return { tabs: named, open, close, end, hostOf, waiting: heldServers }')
  })
})
