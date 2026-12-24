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

describe('App: a remote preview tab in front', () => {
  it('names no folder of this computer, so the bottom panel keeps the folder it had (real check, scene 1)', () => {
    // Its projectRoot is the empty string, which `??` keeps: currentProject became '' and the panel under the page,
    // with the run console the address was clicked in, went away
    const root = between('const activeTabRoot =', '?? null')
    expect(root).toContain("browserTabs.find((t) => t.id === activeTabId)?.projectRoot || undefined")
  })
})

describe('App: opening a remote address', () => {
  const open = between('const openRemoteAddress = ', '\n  const openRemoteAddressRef')

  it('asks main in one place, which only the open and a tab’s own connect call', () => {
    // (a page never does: see "another port" below)
    const callers = sources(here).filter((f) => readFileSync(f, 'utf8').includes('remote.preview.open('))
    expect(callers.map((f) => path.relative(here, f))).toEqual(['App.tsx'])
    expect(app.split('window.api.remote.preview.open(').length - 1).toBe(1)
    expect(between('const askRemoteForward = ', '\n  /**')).toContain('window.api.remote.preview.open({ runtimeId, target: to.target, port: to.port, tabId })')
    expect(app.split('askRemoteForward(').length - 1).toBe(2)
    expect(open).toContain('askRemoteForward(')
    expect(between('const connectRemoteTab = ', '\n  const connectRemoteTabRef')).toContain('askRemoteForward(')
  })
  it('does nothing for an address that is not a remote one', () => {
    expect(open).toMatch(/const to = a\.to \?\? remoteAddressOf\(a\.url\)\s*if \(!to\) return/)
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
    // Every forward it uses: the one its page is on and the ones it came from (lib/remotePreview forwardIdsOf)
    expect(close).toMatch(/const closing = browserTabsRef\.current\.find\(\(x\) => x\.id === tabId\)\s*if \(closing\) for \(const forwardId of forwardIdsOf\(closing\)\) void window\.api\.remote\.preview\.release\(\{ forwardId, tabId \}\)/)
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
  it('a forward a tab came from is known by the port it has now, without loading anything again', () => {
    const held = between('// A forward a tab came from that listens on another port now', '\n  }, [remotePreviews])')
    expect(held).toMatch(/if \(browserTabsRef\.current\.some\(\(b\) => heldRefreshed\(b, remotePreviews\) !== b\)\) setBrowserTabs\(\(prev\) => prev\.map\(\(b\) => heldRefreshed\(b, remotePreviews\)\)\)/)
    expect(held).not.toContain('setBrowserNonce')
  })
})

describe('App: a remote tab whose page is on another loopback port than its forward’s (§7.5, real check scene 13)', () => {
  const settle = (): string => between('const settleStrayTab = ', '\n  const settleStrayTabRef')
  it('is found by the one rule, and settled once per tab and port', () => {
    expect(app).toMatch(/const strayTabs = browserTabs\.flatMap\(\(b\) => \{\s*const port = strayOf\(b\)\s*return port === null \? \[\] : \[`\$\{b\.id\}\\n\$\{port\}`\]\s*\}\)/)
    expect(app).toMatch(/for \(const key of strayTabsKey\.split\('\\n\\n'\)\) \{\s*const \[tabId, port\] = key\.split\('\\n'\)\s*if \(tabId\) void settleStrayTabRef\.current\(tabId, Number\(port\)\)\s*\}/)
    expect(settle()).toMatch(/if \(!r \|\| remoteJoining\.current\.has\(key\)\) return/)
  })
  it('main says whether that port is one of the Runtime’s forwards: the tab joins it and never opens one', () => {
    const s = settle()
    expect(s).toMatch(/window\.api\.remote\.preview\s*\.join\(\{ runtimeId: r\.runtimeId, local: port, tabId \}\)\s*\.catch\(\(\) => \(\{ ok: false as const \}\)\)/)
    expect(s).toMatch(/if \(answer\.ok\) setBrowserTabs\(\(prev\) => prev\.map\(\(b\) => \(b\.id === tabId \? joinedRemoteTab\(b, answer\) : b\)\)\)/)
    expect(s).not.toContain('askRemoteForward')
    expect(s).not.toContain('preview.open')
  })
  it('a port that is not the Runtime’s is this computer’s own, which a remote tab never shows: the tab goes back to its own address', () => {
    expect(settle()).toMatch(/else moveBrowserTab\(tabId, ownStartOf\(tab\.remote\)\)/)
  })
  it('a tab that closed or moved on meanwhile gives back a use it does not keep', () => {
    expect(settle()).toMatch(
      /if \(!tab\?\.remote \|\| strayOf\(tab\) !== port\) \{\s*if \(answer\.ok && !\(tab && forwardIdsOf\(tab\)\.includes\(answer\.forwardId\)\)\) void window\.api\.remote\.preview\.release\(\{ forwardId: answer\.forwardId, tabId \}\)\s*return\s*\}/
    )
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

describe('App: every place a remote’s own address is shown (§7.2)', () => {
  const rule = between('const openRemoteUrl = ', '\n  }\n')

  it('one rule: the remote’s own address opens its preview whatever the modifier, anything else goes the ordinary way', () => {
    expect(rule).toMatch(/if \(isLoopbackUrl\(url\)\) \{\s*void openRemoteAddress\(\{ \.\.\.ctx, url \}\)\s*return\s*\}\s*openUrl\(url, ev\)/)
    // Never this computer's port of that number: a loopback address is not handed to the local link rule
    expect(rule.indexOf('openUrl(url, ev)')).toBeGreaterThan(rule.indexOf('return'))
  })
  it('the remote run console no longer says the address opens nothing', () => {
    const run = between('const openServerRunUrl = ', '\n  const serverRunSourceOf')
    expect(run).toContain('openRemoteUrl(remoteCtxOfRoot(serverRunRoot), url, ev)')
    expect(app).not.toContain('serverRun.loopback')
    for (const lang of ['ko', 'en', 'ja', 'es']) expect(read(`../../core/i18n/messages/${lang}.ts`), lang).not.toContain('serverRun.loopback')
  })
  it('a remote shell’s tab hands its links over with its Runtime and project', () => {
    const shells = between('{serverShells.tabs.map((tab) =>', 'serverShells.hostOf(tab.key)')
    expect(shells).toMatch(/onOpenUrl=\{\(url, ev\) => openRemoteUrl\(\{ runtimeId: tab\.runtimeId, runtimeName: tab\.serverName, root: knownRemoteRoot\(tab\.runtimeId, tab\.projectId\) \}, url, ev\)\}/)
  })
  it('a remote session’s tab, terminal or chat, hands them over with its Runtime and the project of its folder', () => {
    const grid = read('components/PaneGrid.tsx')
    expect(grid).toContain('<RemoteTerminalView session={r} readOnly={readOnly} active={visible && pane != null && pane.id === activePaneId} onOpenUrl={(url, ev) => onOpenRemoteUrl?.(r, url, ev)} />')
    expect(grid).toContain('visible && <RemoteConversationPane session={r} readOnly={readOnly} onOpenRemoteUrl={(url) => onOpenRemoteUrl?.(r, url)} />')
    // A remote ACP session too: the same pane inside
    const acp = between('<AcpConversationPane', '/>', grid)
    expect(acp).toContain('remote')
    expect(acp).toContain('onOpenRemoteUrl={(url) => onOpenRemoteUrl?.(r, url)}')
    // And never a local ACP session's pane
    const local = grid.slice(grid.indexOf('onOpen={(row) => onOpenAcp?.(row, null, a.route)}') - 600, grid.indexOf('onOpen={(row) => onOpenAcp?.(row, null, a.route)}') + 200)
    expect(local).not.toContain('onOpenRemoteUrl')
    const session = between('const openRemoteSessionUrl = ', '\n  }\n')
    expect(session).toContain('serverProjectOfCwd(')
    expect(session).toContain('openRemoteUrl(')
    expect(app).toContain('onOpenRemoteUrl={openRemoteSessionUrl}')
  })
  it('a remote file’s Markdown preview asks first, and only a remote file’s', () => {
    const server = between('docPath={f.serverPath}', 'editor={')
    expect(server).toMatch(/onExternal=\{\(url\) => \{\s*if \(!isLoopbackUrl\(url\)\) return false\s*openRemoteUrl\(remoteCtxOfRoot\(rootOfServerTab\(f\)\), url\)\s*return true\s*\}\}/)
    expect(app.split('onExternal=').length - 1).toBe(1)
  })
})

describe('App: a remote tab’s own asks (§7.5)', () => {
  it('its address field hands a loopback address on another port to the remote rule', () => {
    const draw = between('const renderBrowser = ', '\n  const sidebarViews')
    expect(draw).toMatch(/onOpenRemote=\{\(url\) => \{\s*if \(b\.remote\) void openRemoteAddress\(\{ \.\.\.remoteCtxOfTab\(b\.remote\), url \}\)\s*\}\}/)
    const pane = read('components/BrowserPane.tsx')
    const typed = pane.slice(pane.indexOf('const navigateTo = '), pane.indexOf('const toggleDevtools'))
    expect(typed).toMatch(/if \(tab\.remote && isLoopbackUrl\(target\) && !isOwnOrigin\(tab, target\)\) \{\s*onOpenRemote\?\.\(target\)\s*setAddress\(tab\.url\)\s*return\s*\}\s*load\(target\)/)
  })
  it('a page’s new window is traced to its tab by the guest main named', () => {
    expect(app).toContain("window.api.on('preview:popup', ({ url, guestId }) => openGuestUrlRef.current(url, guestId))")
    const popup = between('const openGuestUrl = ', '\n  const openGuestUrlRef')
    expect(popup).toContain('const tab = tabOfGuest(guestId)')
    // A local tab: the ordinary rule, as before
    expect(popup).toMatch(/const remote = tab\?\.remote\s*if \(!tab \|\| !remote\) \{\s*openUrl\(url\)\s*return\s*\}/)
    // Not a loopback address: the ordinary rule
    expect(popup).toMatch(/if \(!isLoopbackUrl\(url\)\) \{\s*openUrl\(url\)\s*return\s*\}/)
    // Its own port: another tab on the same forward, by the reuse rule
    expect(popup).toMatch(/if \(isOwnOrigin\(tab, url\)\) \{\s*void openRemoteAddress\(\{ \.\.\.remoteCtxOfTab\(remote\), url, to: \{ target: remote\.target, port: remote\.port \} \}\)\s*return\s*\}/)
    expect(popup).toContain("askOtherPort(tab, url, 'window')")
  })
  it('a move main refused is traced the same way, and offers the port', () => {
    expect(app).toMatch(/window\.api\.on\('preview:otherPort', \(\{ url, guestId \}\) => \{\s*const tab = tabOfGuestRef\.current\(guestId\)\s*if \(tab\) askOtherPortRef\.current\(tab, url, 'move'\)\s*\}\)/)
  })
  it('another port: the one rule decides, and only the person’s own Open asks for a port nobody opened', () => {
    const other = between('const askOtherPort = ', '\n  const askOtherPortRef')
    expect(other).toMatch(/const step = otherPortStep\(browserTabsRef\.current, tab, url, how\)/)
    // The page's own port under its remote number: a move stays in the tab, a new window is another tab on the same forward
    expect(other).toMatch(/if \(step\.kind === 'own'\) \{\s*if \(how === 'window'\) void openRemoteAddress\(\{ \.\.\.ctx, url, to: \{ target: remote\.target, port: remote\.port \} \}\)\s*else moveBrowserTab\(tab\.id, step\.url\)\s*return\s*\}/)
    expect(other).toMatch(/if \(step\.kind === 'open'\) \{\s*void openRemoteAddress\(\{ \.\.\.ctx, url, to: step\.to \}\)\s*return\s*\}/)
    // A move to a port open here on another number stays in the tab, at the number it has here
    expect(other).toMatch(/if \(step\.kind === 'there'\) \{\s*moveBrowserTab\(tab\.id, step\.url\)\s*return\s*\}/)
    // Told, with the port's Open: pressing it is the person's own action, and closes the toast (one with an action stays)
    expect(other).toMatch(/const id = toast\.info\(t\('preview\.remote\.notOpen', \{ port: step\.port \}\), \{/)
    expect(other).toMatch(/label: t\('preview\.remote\.open'\),\s*onClick: \(\) => \{\s*dismiss\(id\)\s*void openRemoteAddressRef\.current\(\{ \.\.\.ctx, url \}\)\s*\}/)
    // One offer stands per tab and port, however often the page asks
    expect(other).toMatch(/const was = portOffers\.current\.get\(key\)\s*if \(was !== undefined\) dismiss\(was\)/)
    expect(other).toContain('portOffers.current.set(key, id)')
    // The two calls a page reaches name a forward a person already opened; the third is behind the person's Open
    expect(other.split('openRemoteAddress(').length - 1).toBe(2)
    expect(other.split('openRemoteAddressRef.current(').length - 1).toBe(1)
    const move = between('const moveBrowserTab = ', '\n  }\n')
    expect(move).toMatch(/setBrowserTabs\(\(prev\) => prev\.map\(\(b\) => \(b\.id === tabId \? \{ \.\.\.b, url \} : b\)\)\)/)
    expect(move).toMatch(/setBrowserNonce\(\(prev\) => \(\{ \.\.\.prev, \[tabId\]: \(prev\[tabId\] \?\? 0\) \+ 1 \}\)\)/)
  })
  it('the forward a caller names is the one asked for', () => {
    const open = between('const openRemoteAddress = ', '\n  const openRemoteAddressRef')
    expect(open).toMatch(/const to = a\.to \?\? remoteAddressOf\(a\.url\)\s*if \(!to\) return/)
  })
})

describe('App: a remote run’s preview URL (§7.7)', () => {
  it('opens once per run this window started, with that run as the one the tab waits for', () => {
    const auto = between('// A remote run this window started is running', '\n  }, [serverRuns.rows, serverRuns.ownLaunches, serverRunConfigs])')
    expect(auto).toMatch(/runsToPreview\(\{ rows: serverRuns\.rows, ownLaunches: serverRuns\.ownLaunches, configs: serverRunConfigs, offered: previewOffered\.current \}\)/)
    expect(auto).toMatch(/previewOffered\.current\.add\(p\.runId\)\s*void openRemoteAddressRef\.current\(\{ \.\.\.remoteCtxOfRoot\(root\), url: p\.url, awaitRunId: p\.runId \}\)/)
  })
  it('the hook remembers every launch this window got back, a rerun’s too, for as long as it lives', () => {
    const hook = read('hooks/useServerRuns.ts')
    // A state, not a ref: the effect that reads it runs again when a launch's answer comes after its row
    expect(hook).toMatch(/const \[own, setOwn\] = useState<ReadonlySet<string>>\(\(\) => new Set\(\)\)/)
    expect(hook.split('setOwn((prev) => new Set(prev).add(launchId))').length - 1).toBe(2)
    expect(hook).toContain('ownLaunches: own')
    // Not forgotten with the project in view: a launch id is never used again
    expect(hook.split('setOwn(').length - 1).toBe(2)
  })
})
