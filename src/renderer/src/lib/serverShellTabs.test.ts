import { describe, expect, it } from 'vitest'
import {
  HeldCloses,
  addServerShellTab,
  closeServerShellTab,
  endServerShellTab,
  isServerShellTabKey,
  openedShellOf,
  readRememberedServers,
  rememberedServers,
  restoreServerShellTabs,
  serverShellLabel,
  serverShellSession,
  serverShellTabKey,
  serverTerminalOff,
  terminalButtonDoes,
  shellGoneByRestart,
  serversToRestore,
  shellRowsOf,
  shellTabsNamedNow,
  type ServerShellTab
} from './serverShellTabs'
import type { ServerShellRow } from '../../../core/remote/serverShells'

const row = (id: string, over: Partial<ServerShellRow> = {}): ServerShellRow => ({ id, ptyId: `pty-${id}`, projectId: 'p1', title: 'repo', alive: true, exitCode: null, ...over })
const tab = (shellId: string, over: Partial<ServerShellTab> = {}): ServerShellTab => ({
  key: serverShellTabKey(over.runtimeId ?? 'r1', shellId),
  runtimeId: 'r1',
  serverName: 'build-box',
  shellId,
  ptyId: `pty-${shellId}`,
  projectId: 'p1',
  title: 'repo',
  ended: null,
  ...over
})

describe('server shell tabs', () => {
  it('keys a tab by its server and shell, apart from every other tab', () => {
    expect(serverShellTabKey('r1', 'sh_1')).toBe('servershell:r1:sh_1')
    expect(isServerShellTabKey('servershell:r1:sh_1')).toBe(true)
    expect(isServerShellTabKey('kubeshell:x')).toBe(false)
    expect(isServerShellTabKey('run')).toBe(false)
  })

  it('restore adds the server shells it does not show, each as it stands', () => {
    const r = restoreServerShellTabs([], 'r1', 'build-box', [row('sh_1'), row('sh_2', { alive: false, exitCode: 0 })])
    expect(r.added).toBe(2)
    expect(r.tabs.map((t) => [t.key, t.ptyId, t.serverName, t.ended])).toEqual([
      ['servershell:r1:sh_1', 'pty-sh_1', 'build-box', null],
      ['servershell:r1:sh_2', 'pty-sh_2', 'build-box', { kind: 'exit', code: 0 }]
    ])
  })

  it('restore ends a live tab the server no longer has as gone, and keeps the rest', () => {
    const other = tab('sh_5', { runtimeId: 'r2' })
    const shown = [tab('sh_9'), tab('sh_1'), other]
    const r = restoreServerShellTabs(shown, 'r1', 'build-box', [row('sh_1')])
    expect(r.added).toBe(0)
    expect(r.tabs.map((t) => [t.shellId, t.ended])).toEqual([
      ['sh_9', { kind: 'gone' }],
      ['sh_1', null],
      ['sh_5', null]
    ])
    // An ended tab stays as it ended
    const ended = [tab('sh_7', { ended: { kind: 'exit', code: 2 } })]
    expect(restoreServerShellTabs(ended, 'r1', 'build-box', []).tabs[0].ended).toEqual({ kind: 'exit', code: 2 })
  })

  it('restore marks a live tab ended when its row says so, with its code', () => {
    // The person typed exit while the link was down: the tab says the shell ended, not that the server restarted
    const r = restoreServerShellTabs([tab('sh_1')], 'r1', 'build-box', [row('sh_1', { alive: false, exitCode: 0 })])
    expect(r.tabs[0].ended).toEqual({ kind: 'exit', code: 0 })
    expect(r.added).toBe(0)
  })

  it('adds, ends and closes by key', () => {
    let tabs = addServerShellTab([tab('sh_1')], tab('sh_2'))
    expect(tabs.map((t) => t.shellId)).toEqual(['sh_1', 'sh_2'])
    tabs = endServerShellTab(tabs, 'servershell:r1:sh_1', { kind: 'exit', code: 130 })
    expect(tabs[0].ended).toEqual({ kind: 'exit', code: 130 })
    tabs = closeServerShellTab(tabs, 'servershell:r1:sh_1')
    expect(tabs.map((t) => t.shellId)).toEqual(['sh_2'])
  })

  it('labels the second shell of a project with its number', () => {
    const a = tab('sh_1')
    const b = tab('sh_2')
    const c = tab('sh_3', { runtimeId: 'r2' })
    const d = tab('sh_4', { projectId: 'p2', title: 'api' })
    const tabs = [a, b, c, d]
    expect(tabs.map((t) => serverShellLabel(tabs, t))).toEqual(['repo', 'repo 2', 'repo', 'api'])
  })

  it('remembers the servers with a live tab, once each', () => {
    expect(rememberedServers([tab('sh_1'), tab('sh_2'), tab('sh_3', { runtimeId: 'r2', ended: { kind: 'gone' } })])).toEqual(['r1'])
    expect(rememberedServers([])).toEqual([])
  })

  it('reads only a list of ids from storage', () => {
    expect(readRememberedServers(null)).toEqual([])
    expect(readRememberedServers('{')).toEqual([])
    expect(readRememberedServers('{"a":1}')).toEqual([])
    expect(readRememberedServers('[1,"r1","",null,"r2","r1"]')).toEqual(['r1', 'r2'])
  })

  it('restores only servers still paired', () => {
    expect(serversToRestore(['r1', 'r2'], [{ runtimeId: 'r2' }, { runtimeId: 'r3' }])).toEqual(['r2'])
    expect(serversToRestore([], [{ runtimeId: 'r2' }])).toEqual([])
  })

  it('says why a server terminal cannot open', () => {
    const caps = ['remote.files', 'remote.terminal']
    expect(serverTerminalOff({ permission: 'read-only', capabilities: caps }, false)).toBe('readOnly')
    expect(serverTerminalOff({ permission: 'full-control', capabilities: caps }, true)).toBe('down')
    expect(serverTerminalOff({ permission: 'full-control', capabilities: ['remote.files'] }, false)).toBe('update')
    expect(serverTerminalOff({ permission: 'full-control' }, false)).toBe('update')
    expect(serverTerminalOff({ permission: 'full-control', capabilities: caps }, false)).toBeNull()
    expect(serverTerminalOff(undefined, false)).toBe('update')
  })

  // The person's decision (12-27): with the server out of reach a shell of this computer opened in its place, and what was
  // meant for the server could be typed there
  it('the terminal button opens no shell of this computer while the server is out of reach', () => {
    expect(terminalButtonDoes(false, 'down')).toBe('say')
    expect(terminalButtonDoes(false, null)).toBe('server')
    // A terminal it has is shown, with what it says of the link
    expect(terminalButtonDoes(true, 'down')).toBe('show')
    expect(terminalButtonDoes(true, null)).toBe('show')
    // No terminal for this pairing whatever the link does: this computer's, as it always has
    expect(terminalButtonDoes(false, 'readOnly')).toBe('local')
    expect(terminalButtonDoes(false, 'update')).toBe('local')
  })

  it('reads an opened shell and a list from the Runtime, or nothing', () => {
    expect(openedShellOf({ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo' })).toEqual({ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1', title: 'repo' })
    expect(openedShellOf({ id: 'sh_1', ptyId: 'shell-1', projectId: 'p1' })).toBeNull()
    expect(openedShellOf(null)).toBeNull()
    const good = row('sh_1', { alive: false, exitCode: 0 })
    expect(shellRowsOf({ shells: [good, row('sh_2')] })).toEqual([good, row('sh_2')])
    expect(shellRowsOf({ shells: [{ ...good, exitCode: 'x' }] })).toBeNull()
    expect(shellRowsOf({ shells: 'no' })).toBeNull()
    expect(shellRowsOf(undefined)).toBeNull()
  })

  it("is drawn as a terminal on the server's stream, keyed apart from its sessions", () => {
    expect(serverShellSession(tab('sh_1'))).toEqual({ runtimeId: 'r1', sessionId: 'sh_1', key: 'r1:sh_1', kind: 'terminal', title: 'repo', accountId: null, cwd: null, alive: true, ptyId: 'pty-sh_1' })
    expect(serverShellSession(tab('sh_1', { ended: { kind: 'gone' } })).alive).toBe(false)
  })

  it('holds closes per server until taken', () => {
    const held = new HeldCloses()
    held.hold('r1', 'sh_1')
    held.hold('r1', 'sh_2')
    held.hold('r2', 'sh_3')
    held.hold('r1', 'sh_1')
    expect(held.take('r1')).toEqual(['sh_1', 'sh_2'])
    expect(held.take('r1')).toEqual([])
    expect(held.take('r2')).toEqual(['sh_3'])
    expect(held.servers()).toEqual([])
    held.hold('r2', 'sh_4')
    held.hold('r1', 'sh_5')
    expect(held.servers()).toEqual(['r2', 'r1'])
  })
})

// Real check: a pairing removed on the server ended its shells, and the tab said the server's Astera had restarted. Only a
// server that no longer has the shell's pty says that; a refused pairing or another server answering is said as it is
describe('a server paired again under another name', () => {
  it('its live terminals are called by the name it has now; an ended one keeps the name it ended under', () => {
    const live = tab('s1')
    const ended = tab('s2', { ended: { kind: 'exit', code: 0 } as ServerShellTab['ended'] })
    const other = tab('s3', { runtimeId: 'r2', serverName: 'other-box' })
    const tabs = [live, ended, other]
    const next = shellTabsNamedNow(tabs, [{ runtimeId: 'r1', name: 'box two' }])
    expect(next.map((t) => t.serverName)).toEqual(['box two', 'build-box', 'other-box'])
    expect(next[1]).toBe(ended)
    expect(next[2]).toBe(other)
    // Nothing to rename: the same list back
    expect(shellTabsNamedNow(tabs, [{ runtimeId: 'r1', name: 'build-box' }])).toBe(tabs)
    expect(shellTabsNamedNow(tabs, [])).toBe(tabs)
  })
})

describe('shellGoneByRestart', () => {
  it('is a restart only when the server no longer has the pty', () => {
    expect(shellGoneByRestart('RUNTIME_NOT_FOUND')).toBe(true)
    expect(shellGoneByRestart('RUNTIME_AUTH_FAILED')).toBe(false)
    expect(shellGoneByRestart('RUNTIME_IDENTITY_CHANGED')).toBe(false)
    expect(shellGoneByRestart('RUNTIME_CAPABILITY_MISSING')).toBe(false)
  })
})
