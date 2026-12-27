// Remote status design §7.8: a Runtime this computer disconnected from is asked nothing by the window. The loops the
// design names as not stopping while a link is down (the 10 s pings, a terminal's re-attach, the chat's and the tab
// watch's polls, the Jobs polls, the picker's read, the shells' restore) each skip it, and every place that takes "not an
// offline code" for "the Runtime answered" hears the disconnect's code first. App and the views cannot be rendered here,
// so their sources are pinned.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8')
const app = read('./App.tsx')
const between = (src: string, from: string, to: string): string => {
  const at = src.indexOf(from)
  expect(at, from).toBeGreaterThan(-1)
  const end = src.indexOf(to, at)
  expect(end, to).toBeGreaterThan(at)
  return src.slice(at, end)
}

describe('the ten-second pings', () => {
  it('both ask only of a link that is down and not disconnected', () => {
    expect(app.split('if (pingDue(serverLinkOf(id))) void pingServer(id)').length - 1).toBe(2)
    expect(app).not.toContain('if (serverLinkOf(id).down) void pingServer(id)')
  })
  it('the servers in view are listed by downServers, which leaves a disconnected one out', () => {
    expect(app).toMatch(/const downInViewKey = downServers\(\[/)
  })
})

describe('the paired list', () => {
  it('reaches the link store wherever App reads it, so a disconnect made elsewhere is known to every view', () => {
    expect(app).not.toMatch(/remote\.list\(\)\.then\(setPairedRuntimes/)
    expect(app.split('noteServerList(').length - 1).toBeGreaterThanOrEqual(5)
    expect(read('./hooks/useServerShells.ts')).toMatch(/const launch = \(paired: RemoteRuntimeInfo\[\]\): void => \{[\s\S]{0,500}noteServerList\(paired\)/)
  })
  it("the picker reads the projects of the Runtimes without a note, and a disconnected one's note is its own", () => {
    expect(between(app, 'const readPickerServers = async', '/** 프로젝트 열기 after connecting')).toContain('serverSections(list, {}).filter((s) => s.note === null)')
    const picker = read('./components/ExplorerFolderPicker.tsx')
    expect(picker).toContain("s.note === 'disconnected' ? 'settings.remote.now.disconnected.state'")
    // Grey, as a state the person chose: red is for a link that was lost
    expect(picker).toContain("s.note === 'disconnected' ? 'server-dot' : `server-dot is-${s.state}`")
  })
})

describe('the loops that watch a link', () => {
  it('each start only on a usable link', () => {
    expect(app).toContain('linkUp: () => linkUsable(serverLinkOf(root.runtimeId)),')
    expect(app).toContain('linkUp: () => linkUsable(serverLinkOf(runtimeId)),')
    for (const f of ['./App.tsx', './hooks/useServerRuns.ts', './hooks/useServerTests.ts']) {
      const src = read(f)
      expect(src, f).not.toMatch(/linkUp: \(\) => !serverLinkOf\(/)
      expect(src, f).toMatch(/linkUp: \(\) => linkUsable\(serverLinkOf\(/)
    }
  })
  it('the language servers are not asked to open on one', () => {
    expect(app).toContain("if (linkUsable(serverLinkOf(id))) void remoteCall(id, 'lsp-open', { files: [] })")
  })
})

describe('the remote Jobs view', () => {
  it('polls neither the projects nor the list of a disconnected Runtime, and says so', () => {
    expect(app).toContain('const jobsDisconnected = useServerLink(isRemoteRuntime(jobsRuntime) ? jobsRuntime : null).disconnected')
    expect(between(app, "// The selected Runtime's projects", '// Another project')).toContain(
      'paused: () => document.hidden || !jobsOpenRef.current || !sidebarOpenRef.current || serverLinkOf(jobsRuntime).disconnected'
    )
    const list = between(app, '// **The remote list**', '// 배경 재생성이 끝나면')
    expect(list).toContain('remotePollReady({ runtimeId: jobsRuntime, project: remoteProject, projectFor: remoteProjectFor, disconnected: jobsDisconnected })')
    expect(list).toMatch(/\}, \[jobsRuntime, remoteProject, remoteProjectFor, replyGate, remoteRefresh, jobsDisconnected\]\)/)
    expect(between(app, '<RuntimeSelector', '/>')).toMatch(/offline=\{offlineNote\([\s\S]*?jobsDisconnected\s*\)\}/)
  })
})

describe("the workspace's band and status bar", () => {
  it('the band says the disconnect and its button reconnects rather than pings', () => {
    const band = between(app, '<ServerLinkBanner', '/>')
    expect(band).toContain('disconnected={workspaceServerLink.disconnected}')
    expect(band).toContain('onReconnect={() => void (workspaceServerLink.disconnected ? reconnectServer(workspaceServerRoot.runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never))) : pingServer(workspaceServerRoot.runtimeId))}')
  })
  it('the status bar says 연결 끊음 with a grey dot', () => {
    const bar = between(app, '<div className="statusbar">', 'settings.remote.connect.readOnly')
    expect(bar).toContain("parts.state === 'disconnected'")
    expect(bar).toContain("'settings.remote.now.disconnected.state'")
    // The dot's colour is the parts' own word for it (serverDotClass, held in lib/serverStatus.test.ts): grey there
    expect(bar).toContain('<span className={serverDotClass(parts)} aria-hidden="true" />')
    expect(read('./lib/serverStatus.ts')).toMatch(/if \(parts\.state === 'disconnected'\) return 'server-dot'\n/)
  })
  it('a new terminal on it is off with that word, not "cannot be reached"', () => {
    expect(between(app, 'const workspaceShellOff = ', 'const workspaceShellPlace')).toContain("if (shellServerLink.disconnected) return t('settings.remote.now.disconnected.state')")
  })
})

describe('a remote terminal tab', () => {
  const view = read('./components/RemoteTerminalView.tsx')
  it('sets no timer when its stream is given up for a disconnect, and tells the link store', () => {
    const cut = between(view, "if (outcome === 'disconnected') {", "if (outcome === 'final') {")
    expect(cut).toContain('noteServerCode(runtimeId, e.code)')
    expect(cut).toContain('clearTimeout(retry)')
    expect(cut).toContain("setBanner({ kind: 'reconnecting' })")
    expect(cut).not.toContain('setTimeout')
    expect(cut).toMatch(/return\s*\}\s*$/)
  })
  it('attaches again when the link is no longer disconnected', () => {
    expect(view).toMatch(/const wasDisconnected = useRef\(serverLink\.disconnected\)/)
    expect(view).toMatch(/useEffect\(\(\) => \{\s*if \(wasDisconnected\.current && !serverLink\.disconnected\) reattachRef\.current\(\)\s*wasDisconnected\.current = serverLink\.disconnected\s*\}, \[serverLink\.disconnected\]\)/)
    expect(view).toMatch(/reattachRef\.current = \(\) => \{\s*clearTimeout\(retry\)\s*void window\.api\.remoteSessions\.detach\(key\)\.then\(\(\) => !disposed && attach\(\)\)\s*\}/)
  })
  it("a shell tab draws the disconnect's band, whose button reconnects", () => {
    expect(view).toContain("serverLink.disconnected ? { kind: 'disconnected', name: shell.serverName } : { kind: 'down', hostOff: serverLink.hostOff }")
    expect(view).toContain('onReconnect={() => (serverLink.disconnected ? void reconnectServer(runtimeId) : reconnectRef.current())}')
    expect(app).toMatch(/shell=\{\{\s*serverName: tab\.serverName,/)
  })
  it('output that was on its way when the stream was cut does not take the band away', () => {
    expect(view).toContain("setBanner((b) => (b?.kind === 'reconnecting' && !serverLinkOf(runtimeId).disconnected ? null : b))")
  })
})

describe('a remote chat and the tab watch', () => {
  it('the chat reads nothing while its Runtime is disconnected, says so, and reads at once when it is back', () => {
    const pane = read('./components/conversation/RemoteConversationPane.tsx')
    expect(pane).toContain('paused: () => document.hidden || serverLinkOf(runtimeId).disconnected')
    expect(pane).toContain('{(offline || serverLink.disconnected) && <span className="remote-chat-note">{t(reconnectingKey(serverLink))}</span>}')
    expect(pane).toMatch(/useEffect\(\(\) => \{\s*if \(wasDisconnected\.current && !serverLink\.disconnected\) pollRef\.current\?\.now\(\);\s*wasDisconnected\.current = serverLink\.disconnected;\s*\}, \[serverLink\.disconnected\]\)/)
  })
  it('the watch asks nothing of a disconnected Runtime, and its tabs stop showing their last status as current', () => {
    const watch = read('./hooks/useRemoteSessionWatch.ts')
    expect(watch).toContain('const asked = refs.filter((r) => !serverLinkOf(r.runtimeId).disconnected)')
    expect(watch).toMatch(/for \(const ref of refs\) if \(serverLinkOf\(ref\.runtimeId\)\.disconnected\) latest\.current\.onStatus\(ref\.key, 'unknown'\)/)
    expect(watch).toContain('for (const r of asked) byRuntime.set(')
    expect(watch).toMatch(/asked\.map\(async \(ref\) => \{/)
    // Its baselines are kept through the disconnect: a wait that began meanwhile is heard at the reconnect
    expect(watch).toContain('pruneBaseline(last, refs.map((r) => r.key))')
  })
})

describe("an answer that carries the disconnect's code", () => {
  it('is heard by the link store before it is taken for the Runtime answering', () => {
    const before = (f: string, code: string, answer: string): void => {
      const src = read(f)
      const at = src.indexOf(code)
      expect(at, `${f}: ${code}`).toBeGreaterThan(-1)
      expect(src.indexOf(answer, at), `${f}: ${answer}`).toBeGreaterThan(at)
    }
    before('./lib/serverSource.ts', 'noteServerCode(root.runtimeId,', 'noteServerAnswer(root.runtimeId, failure.offline')
    before('./lib/mediaSource.ts', 'noteServerCode(t.runtimeId,', 'noteServerAnswer(t.runtimeId,')
    before('./hooks/useServerShells.ts', 'if (noteServerCode(runtimeId, code, reason)) return', 'noteServerAnswer(runtimeId, offline')
    expect(read('./lib/remoteSessions.ts')).toContain('noteServerCode(runtimeId, codeOf(r), reasonOf(r))')
  })
  it("the shells' restore at start leaves a disconnected Runtime waiting, unasked", () => {
    const hook = read('./hooks/useServerShells.ts')
    expect(hook).toMatch(/for \(const id of still\) if \(!serverLinkOf\(id\)\.disconnected\) void restore\(id\)/)
    // And it is looked at when its link comes back even before App read a paired list of its own
    expect(hook).toContain('...tabsRef.current.map((t) => t.runtimeId), ...pendingRef.current])')
  })
})

// Remote status design §7.6, §7.12: the status bar's Runtime name opens the small window, and the bar reads the Runtime
// once a minute for its warning
describe("the status bar's Runtime item", () => {
  const bar = between(app, '<div className="statusbar">', '<GitStatusItem repo={projectRepo}')
  it('is a button that says it opens a dialog and whether that is open', () => {
    expect(bar).toMatch(/<button\s[\s\S]{0,400}className="status-item server-status status-remote-now"[\s\S]{0,400}aria-haspopup="dialog"\s+aria-expanded=\{remoteNowOpen\}/)
    expect(bar).not.toMatch(/<span className="status-item server-status"/)
  })
  it('pressed again it closes the window', () => {
    expect(bar).toMatch(/onClick=\{\(e\) => \{?\s*const anchor = e\.currentTarget\.getBoundingClientRect\(\)\s*setRemoteNow\(\(cur\) => \(cur !== null && cur\.runtimeId === runtimeId \? null : \{ runtimeId, anchor \}\)\)/)
  })
  it('draws its dot and its warning from the parts, the warning after the link state in the danger colour', () => {
    expect(bar).toContain('<span className={serverDotClass(parts)} aria-hidden="true" />')
    expect(bar).toMatch(/\{parts\.warning !== undefined && <span className="status-item status-remote-danger">\{t\(parts\.warning\.key, \{ free: parts\.warning\.free \}\)\}<\/span>\}/)
    expect(bar.indexOf('parts.warning !== undefined')).toBeGreaterThan(bar.indexOf("'workspace.server.status.lastRead'"))
    expect(bar.indexOf('parts.warning !== undefined')).toBeLessThan(bar.indexOf("'settings.remote.connect.readOnly'"))
  })
  it('the window is for the Runtime that is the root, with its previews counted, and closes with focus back on the button', () => {
    expect(bar).toMatch(/\{remoteNowOpen && info !== undefined && \(\s*<RemoteNowPopover/)
    expect(bar).toContain('previews={browserTabs.filter((b) => b.remote?.runtimeId === runtimeId).length}')
    expect(bar).toMatch(/onClose=\{\(\) => \{\s*setRemoteNow\(null\)\s*remoteNowButton\.current\?\.focus\(\)/)
    // Final review M7: closed when another root comes to the front, so it never comes back by itself
    expect(read('./App.tsx')).toMatch(/useEffect\(\(\) => \{\s*setRemoteNow\(\(cur\) => nowWindowFor\(cur, barRuntime\)\)\s*\}, \[barRuntime\]\)/)
    // Final review M4: a refused disconnect or reconnect is worded with its code, wherever it was pressed
    expect(read('./App.tsx')).toContain('reconnectServer(workspaceServerRoot.runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never)))')
    expect(read('./components/RemoteNowPopover.tsx')).toContain('disconnectServer(runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never)))')
    expect(read('./components/RemoteNowPopover.tsx')).toContain('reconnectServer(runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never)))')
  })
  it('자세히 opens Settings on that Runtime and closes the window', () => {
    expect(bar).toMatch(/onDetails=\{\(\) => \{\s*setRemoteNow\(null\)\s*setRuntimeFocus\(runtimeId\)\s*setSettingsTab\('remote'\)\s*setShowSettings\(true\)/)
  })
})

describe("the status bar's one-minute read", () => {
  it('runs only for a remote root whose link is usable and whose Astera has the overview', () => {
    expect(app).toContain('const barUsable = linkUsable(workspaceServerLink)')
    expect(app).toMatch(/const barCapable = [^\n]*capabilities\?\.includes\(OVERVIEW_CAPABILITY\) === true/)
    const effect = between(app, 'const barCapable = ', '}, [barRuntime, barUsable, barCapable])')
    expect(effect).toMatch(/setBarWarning\(null\)\s*if \(barRuntime === null \|\| !barUsable \|\| !barCapable\) return\s*return watchBarWarning\(\{/)
    // Asked as every overview is (remote short resources design §5.10): with the checks this app can read
    expect(effect).toContain("read: () => remoteCall(barRuntime, 'runtime-overview', overviewAsk({})),")
    expect(effect).toContain('everyMs: BAR_POLL_MS')
    expect(effect).toContain('hidden: () => document.hidden')
  })
  it('what it found reaches the parts', () => {
    expect(app).toMatch(/serverStatusParts\(\{[\s\S]{0,400}warning: barWarning\s*\}\)/)
  })
})
