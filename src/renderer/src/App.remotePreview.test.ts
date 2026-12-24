// A remote preview tab in App (remote preview design §7.3, §7.5, §7.8). App cannot render under vitest's node
// environment, so how it wires the tab is pinned by its text.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')
const read = (rel: string): string => readFileSync(path.join(here, rel), 'utf8')
const between = (from: string, to: string, src = app): string => {
  const i = src.indexOf(from)
  expect(i, from).toBeGreaterThan(-1)
  const j = src.indexOf(to, i + from.length)
  expect(j, to).toBeGreaterThan(i)
  return src.slice(i, j)
}
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? sources(full) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })

describe('App: opening a remote address', () => {
  const open = between('const openRemoteAddress = ', '\n  const openRemoteAddressRef')

  it('asks main in one place, which only the open and a tab’s own connect call', () => {
    const callers = sources(here).filter((f) => readFileSync(f, 'utf8').includes('remote.preview.open('))
    expect(callers.map((f) => path.relative(here, f))).toEqual(['App.tsx'])
    expect(app.split('window.api.remote.preview.open(').length - 1).toBe(1)
    expect(between('const askRemoteForward = ', '\n  /**')).toContain('window.api.remote.preview.open({ runtimeId, target: to.target, port: to.port, tabId })')
    expect(app.split('askRemoteForward(').length - 1).toBe(2)
    expect(open).toContain('askRemoteForward(')
    expect(between('const connectRemoteTab = ', '\n  const connectRemoteTabRef')).toContain('askRemoteForward(')
  })
  it('does nothing for an address that is not a remote one', () => {
    expect(open).toMatch(/const to = remoteAddressOf\(a\.url\)\s*if \(!to\) return/)
  })
  it('says at once what the Runtime is missing, and asks main about a Runtime the list has not brought', () => {
    expect(open).toMatch(/const notice = gateNotice\(pairedRuntimesRef\.current\.find\(\(r\) => r\.runtimeId === a\.runtimeId\)\)\s*if \(notice\) \{\s*toast\.info\(t\(notice\)\)\s*return\s*\}/)
    expect(open.indexOf('gateNotice(')).toBeLessThan(open.indexOf('askRemoteForward('))
    expect(open).toMatch(/if \(!answer\.ok\) \{\s*toast\.info\(t\(refusalKey\(answer\.code\)\)\)\s*return\s*\}/)
  })
  it('reuses a remote tab of the same Runtime and project on the same address, and gives the spare use of the forward back', () => {
    expect(open).toContain('const localUrl = localUrlOf(a.url, answer.local, { ipv6: answer.ipv6 })')
    expect(open).toMatch(/browserTabsRef\.current\.find\(\(b\) => sameRemoteTab\(b, \{ runtimeId: a\.runtimeId, projectId: a\.root\?\.projectId \?\? null, localUrl \}\)\)/)
    const reuse = between('if (existing) {', '\n    }', open)
    expect(reuse).toContain('void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId: id })')
    expect(reuse).toContain('awaitRunId: a.awaitRunId')
    expect(reuse).toContain('setBrowserNonce(')
    expect(reuse).toContain('selectWorkbenchTab(existing.id)')
  })
  it('else makes a tab in the Runtime’s own partition, on the address this computer shows it at', () => {
    expect(open).toContain("{ id, url: localUrl, title: '', projectRoot: '', awaitRunId: a.awaitRunId, partition: remotePreviewPartition(a.runtimeId), remote }")
    expect(open).toContain('forwardId: answer.forwardId, local: answer.local, ipv6: answer.ipv6')
    expect(open).toContain('placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })')
  })
  it('a local address never lands in a remote tab', () => {
    const local = between('const openBrowserTab = ', '\n  // The run:status subscription')
    expect(local).toMatch(/\(b\) => !b\.remote && b\.projectRoot === root && normalizeUrl\(b\.url\) === target/)
  })
})

describe('App: a remote tab’s forward', () => {
  it('is given back when the tab closes', () => {
    const close = between("if (ref.kind === 'browser') {", '\n    }')
    expect(close).toMatch(/const closing = browserTabsRef\.current\.find\(\(x\) => x\.id === tabId\)\?\.remote\s*if \(closing\?\.forwardId\) void window\.api\.remote\.preview\.release\(\{ forwardId: closing\.forwardId, tabId \}\)/)
    expect(close).toContain('setRemoteRefusals(')
  })
  it('a held or refused tab asks for it as itself, and loads nothing before it has one', () => {
    const connect = between('const connectRemoteTab = ', '\n  const connectRemoteTabRef')
    expect(connect).toMatch(/askRemoteForward\(r\.runtimeId, \{ target: r\.target, port: r\.port \}, tabId\)/)
    expect(connect).toContain("setRemoteRefusals((m) => ({ ...m, [tabId]: refusedAs(answer.code) }))")
    expect(connect).toContain('connectedRemoteTab(b, answer)')
    // Asked once for a tab: a second selection while the first is in flight opens nothing more
    expect(connect).toMatch(/if \(remoteConnecting\.current\.has\(tabId\)\) return/)
    const draw = between('const renderBrowser = ', '\n    const serverPending')
    expect(draw).toMatch(/if \(b\.remote && b\.remote\.forwardId === null\)\s*return <RemotePreviewPending /)
  })
  it('is asked for when a restored tab is no longer held', () => {
    expect(app).toMatch(/const remoteTabsToConnect = browserTabs\.filter\(\(b\) => b\.remote && b\.remote\.forwardId === null && !heldTabs\.has\(b\.id\) && remoteRefusals\[b\.id\] === undefined\)/)
    expect(app).toMatch(/for \(const id of remoteTabsToConnectKey\.split\('\\n'\)\) if \(id\) void connectRemoteTabRef\.current\(id\)/)
  })
  it('moves its tabs with it when this computer gives it another port', () => {
    const moved = between('// A forward that came up on another local port', '\n  }, [remotePreviews])')
    expect(moved).toContain('movedRemoteTab(b, f.local)')
    expect(moved).toContain('setBrowserNonce(')
  })
})

describe('App: where a remote tab stands', () => {
  it('brings its remote project into view when it is the tab in front', () => {
    const root = between('const activeWorkspaceRoot: WorkspaceRoot | null = ', '\n  })()')
    expect(root).toMatch(/if \(activeTab\?\.kind === 'browser'\) \{\s*const remote = browserTabs\.find\(\(b\) => b\.id === activeTab\.id\)\?\.remote\s*if \(remote\?\.root\) return knownRemoteRoot\(remote\.runtimeId, remote\.root\.projectId\)/)
    // Known by the tab itself, as a remote file tab's project is, before its Runtime's project list is read
    expect(between('const knownRemoteRoot = ', '\n  /** The active tab')).toMatch(/browserTabs\.find\(\(b\) => b\.remote\?\.runtimeId === runtimeId && b\.remote\.root\?\.projectId === projectId\)/)
  })
  it('is saved and restored by the rules of lib/remotePreview', () => {
    expect(app).toContain('.map((b) => [b.id, savedBrowserOf(b)])')
    expect(app).toContain('[restoredBrowserTab(id, saved.tabs.browsers[id])]')
  })
  it('the tab strip gets the chip’s label and tooltip', () => {
    const grid = read('components/PaneGrid.tsx')
    expect(grid).toMatch(/\.\.\.\(b\.remote \? \{ server: remoteChip\(b\.remote\)\.label, serverTitle: remoteChipTitle\(b\.remote, t\) \} : \{\}\)/)
  })
  it('the pane draws the chip before the address field, in the tab’s partition', () => {
    const pane = read('components/BrowserPane.tsx')
    expect(pane).toMatch(/\{tab\.remote && <RemotePreviewChip remote=\{tab\.remote\} \/>\}\s*<input\s*className="bp-address"/)
    expect(pane).toContain('partition={tab.partition ?? PREVIEW_PARTITION}')
  })
})

describe('App: what a remote tab is told (§7.4, §7.6)', () => {
  const draw = between('const renderBrowser = ', '\n  const sidebarViews')

  it('waits for a remote run as it does for a run of this computer', () => {
    expect(draw).toMatch(/const serverPending =\s*b\.awaitRunId !== undefined &&\s*\(runs\.some\(\(r\) => r\.runId === b\.awaitRunId && r\.status !== 'exited'\) \|\| serverRuns\.rows\.some\(\(r\) => r\.runId === b\.awaitRunId && r\.status !== 'exited'\)\)/)
  })
  it('gets its forward’s state, and its Retry asks main to start it again', () => {
    expect(draw).toContain('forward={b.remote?.forwardId ? remotePreviews[b.remote.forwardId]?.state : undefined}')
    expect(draw).toMatch(/onRetryForward=\{\(\) => \{\s*if \(b\.remote\?\.forwardId\) void window\.api\.remote\.preview\.retry\(\{ forwardId: b\.remote\.forwardId \}\)\s*\}\}/)
  })
  it('a tab with no forward draws the pending notice, with what main refused, and its Retry asks again as the tab', () => {
    expect(draw).toMatch(/if \(b\.remote && b\.remote\.forwardId === null\)\s*return <RemotePreviewPending remote=\{b\.remote\} url=\{b\.url\} failure=\{remoteRefusals\[b\.id\]\} onRetry=\{\(\) => void connectRemoteTab\(b\.id\)\} \/>/)
  })
  it('knows which guest is which tab, and forgets a closed tab’s', () => {
    expect(between('const onBrowserState = ', '\n  }')).toContain('if (patch.guestId !== undefined) browserGuests.current.set(patch.guestId, tabId)')
    expect(between("if (ref.kind === 'browser') {", '\n    }')).toMatch(/for \(const \[guest, tab\] of browserGuests\.current\) if \(tab === tabId\) browserGuests\.current\.delete\(guest\)/)
  })
  // Main's restarts wait for the link, and a link's state moves only when something asks (previewForwards.ts)
  it('asks about the link once when a forward drops, and keeps asking while a remote tab’s Runtime is down', () => {
    const drop = between('// A forward that just dropped', '\n  }, [remotePreviews])')
    expect(drop).toContain('newlyDropped(browserTabsRef.current, remotePreviews, droppedForwards.current)')
    expect(drop).toContain('for (const id of now.runtimes) void pingServer(id)')
    expect(app).toMatch(/const remoteTabRuntimes = browserTabs\.flatMap\(\(b\) => \(b\.remote\?\.forwardId \? \[b\.remote\.runtimeId\] : \[\]\)\)/)
    expect(app).toMatch(/const downInViewKey = downServers\(\[workspaceServerRoot\?\.runtimeId \?\? null, shellServerRoot\?\.runtimeId \?\? null, \.\.\.remoteTabRuntimes\]\)\.join\(' '\)/)
  })
})
