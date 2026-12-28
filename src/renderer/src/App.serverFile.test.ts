// Remote workspace screens design §2.5: App's server file tabs, as source text (the App is not rendered in tests).
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8')
const between = (from: string, to: string): string => {
  const i = app.indexOf(from)
  expect(i).toBeGreaterThanOrEqual(0)
  return app.slice(i, app.indexOf(to, i + from.length))
}

describe('App and server file tabs', () => {
  // Server file operations design: the explorer's changes reach the open tabs
  it('a server rename replaces the tab ids in the layout', () => {
    const body = between('const handleServerRenamed = ', '\n  }\n')
    expect(body).toContain('serverFlow.retarget(root, from, to)')
    expect(body).toMatch(/replaceTabId\(next, oldId, newId\)/)
    expect(body).toMatch(/setMdModes\(/)
    expect(app).toContain('onRenamed={(from, to) => handleServerRenamed(explorerServerRoot, from, to)}')
  })
  it('a server delete closes the tabs under it one at a time', () => {
    const body = between('const handleServerDeleted = ', '\n  }\n')
    expect(body).toMatch(/for \(const id of serverFlow\.tabsUnder\(root, rel\)\) await closeServerFileTab\(id\)/)
    expect(app).toContain('onDeleted={(rel) => void handleServerDeleted(explorerServerRoot, rel)}')
  })
  it('runs one waiting watch per server project shown or open, on a Runtime that serves it', () => {
    const body = between('const watchRoots = ', '\n  }, [')
    expect(body).toContain('serverCaps(')
    expect(body).toContain('.watch')
    const loop = between('createWatchLoop({', '\n      })')
    expect(loop).toContain('targets: () => ({ dirs: watchedDirsOf(key), files: watchFiles(')
    expect(loop).toContain('onActive: (on) => setWatchActive(key, on)')
    // A hidden window pauses the watch (final review I2)
    expect(loop).toContain('paused: () => document.hidden')
    expect(loop).toMatch(/onChanged: \(c\) => \{\s*emitWatch\(key, c\.dirs\)/)
    expect(loop).toMatch(/void serverFlow\.checkActive\(tab\.id\)/)
  })
  it("the active server tab's 10 s poll skips while its project's watch is active", () => {
    const body = between('const activeServerTabId = ', '}, [activeServerTabId])')
    expect(body).toMatch(/document\.hasFocus\(\) && !watchOf\(id\)/)
    // A large or binary tab is not watched, so its 10 s read stays (final review I2)
    expect(body).toMatch(/watchActive\(watchKeyOf\(tab\)\) && watchesTab\(serverFlow\.getState\(\)\.buffers\[tabId\]\)/)
  })
  it("a large or binary server tab's read-only line offers the download on a Runtime that serves pieces, and so does the explorer", () => {
    const body = between('const renderServerFile = ', '<MarkdownSplit')
    expect(body).toMatch(/\(buf\.lock === 'large' \|\| buf\.lock === 'binary'\) && serverCaps\(pairedRuntimes\.find\(\(r\) => r\.runtimeId === f\.runtimeId\)\)\.chunk/)
    expect(body).toContain("startServerDownload(f, f.rel, t('workspace.server.download.failed'))")
    expect(app).toContain("onDownload={(rel) => void startServerDownload(explorerServerRoot, rel, t('workspace.server.download.failed'))}")
  })
  it('hears the downloads from the start, so a download begun before any server explorer showed keeps its rows (final review)', () => {
    // and is told of each download that ends while no strip is on screen (ServerDownloads.test.ts has the rule)
    expect(app).toMatch(/useEffect\(\(\) => \{\s*listenServerDownloads\(\(row\) => [^\n]*\)\s*\}, \[\]\)/)
  })
  it('a created server file opens in a tab', () => {
    expect(app).toContain('onCreatedFile={(rel) => openServerFile(explorerServerRoot, rel)}')
  })
  it('opens a file from the server explorer into a tab, or brings its open tab forward', () => {
    expect(app).toContain('onOpenFile={(rel, o) => openServerFile(explorerServerRoot, rel, undefined, o)}')
    const open = between('const openServerFile = ', '\n  }\n')
    expect(open).toMatch(/selectWorkbenchTabRef\.current\(tab\.id\)/)
    expect(open).toContain('const { tab, existed } = serverFlow.open(root, rel, o)')
    expect(open).toMatch(/placeTab\(layoutRef\.current, tab\.id/)
  })
  it('closes a server tab through its own close, which asks first when its text was not saved', () => {
    expect(between('const closeWorkbenchTab = ', "if (ref.kind === 'record')")).toMatch(/ref\.kind === 'rfile'\) \{\s*void closeServerFileTab\(tabId\)/)
    const close = between('const closeServerFileTab = ', '\n  }\n')
    expect(close).toMatch(/if \(!\(await serverFlow\.close\(id\)\)\) return\s*editorCacheRef\.current\.drop\(id\)/)
    expect(between('createServerFileFlow({', 'useServerFileFlow(serverFlow)')).toMatch(/confirmClose: \(title\) =>\s*confirmModal\(/)
  })
  it('keeps the open server tabs in the layout and brings them back waiting for their Runtime', () => {
    expect(app).toMatch(/remoteFiles: Object\.fromEntries\(serverFileTabs\.map/)
    expect(app).toMatch(/restoredServerTab\(id, server\)/)
    expect(app).toContain('if (restoredServer.length > 0) serverFlow.restore(restoredServer)')
  })
  it('draws the editor keyed by the tab id, read-only while locked, loading or failed', () => {
    const body = between('const renderServerFile = ', '\n  }\n')
    expect(body).toContain('path={f.id}')
    expect(body).toContain('readOnly={buf.lock !== null || buf.loading || buf.error !== null}')
    expect(body).toContain('onRetire={retireServerEditorState}')
    // a gone tab shows its gone line, not the error its last read met
    expect(body).toContain("{!buf.loading && buf.error && buf.lock !== 'gone' && <div className=\"file-overlay\">{buf.error}</div>}")
  })
  it('saves through the flow, whose save is tested by what it does (serverFileFlow.test.ts), and reads the tree again after', () => {
    expect(app).toContain('onSave={(fromId) => void serverFlow.save(fromId)}')
    expect(app).toContain('onSaved: () => setServerRefreshKey((n) => n + 1)')
    expect(app).toContain('askConflict: (name) => new Promise((resolve) => setServerConflict({ name, resolve }))')
  })
  it('App drives the server file flow: the link subscription calls onLinks, the polls call checkActive and readWaiting', () => {
    const poll = between('const activeServerTabId = ', '}, [activeServerTabId])')
    expect(poll).toMatch(/pollWhileVisible\(\(\) => \{\s*if \(document\.hasFocus\(\) && !watchOf\(id\)\) void serverFlow\.checkActive\(id\)\s*\}, 10_000\)/)
    expect(poll).toContain("window.addEventListener('focus', onFocus)")
    expect(app).toContain('const stopLinks = subscribeServerLinks(() => serverFlow.onLinks())')
    expect(app).toContain('const stopPoll = pollWhileVisible(() => serverFlow.readWaiting(), 10_000)')
    expect(app).toContain('flush: flushPendingEdits,')
  })
  it('hands the palette the workspace root\'s server project, whose rows open server tabs, and names it in the title bar', () => {
    expect(app).toMatch(/const workspaceServerRoot = workspaceRoot\?\.kind === 'remote' \? workspaceRoot : null/)
    expect(app).toMatch(/server: \{\s*label: `\$\{workspaceServerRoot\.projectName\} · \$\{workspaceServerRoot\.runtimeName\}`,\s*source: workspaceServerSource,/)
    expect(app).toContain('openServerFile(workspaceServerRoot, rel, at)')
    expect(app).toContain('titlebarSearchTarget(currentProject !== null || workspaceServerRoot !== null)')
  })
  it("puts the server Git view in the Git panel's place while a server project is the workspace root, and opens its diffs in tabs", () => {
    expect(app).toMatch(/gitInstalled && gitMounted && serverGitRoot !== null && serverGitSource !== null &&\s*createPortal\(\s*<ServerGitPanel/)
    expect(app).toContain("gitHostEl().classList.toggle('is-server', gitServerShown)")
    expect(app).toContain('onOpenDiff={(f) => openServerDiff(serverGitRoot, f)}')
    expect(app).toContain('const openServerDiff = (root: RemoteRoot, file: ChangedFile): void => openServerDiffTab(root, file.id, file.path)')
    expect(between('const openServerDiffTab = ', '\n  }\n')).toContain('placeRemoteDiffTab(layoutRef.current, target')
    expect(between('const closeWorkbenchTab = ', "if (ref.kind === 'record')")).toMatch(/ref\.kind === 'rdiff'\) \{\s*setServerDiffTabs/)
  })
  // Server Git writes (design Part 2)
  it('the server Git view gets its mode, its diff by side and the server terminal', () => {
    const panel = between('<ServerGitPanel', '/>')
    expect(panel).toContain('mode={serverGitMode}')
    expect(panel).toContain('onOpenGitDiff={(path, side) => openServerGitDiff(serverGitRoot, path, side)}')
    expect(panel).toContain('onOpenTerminal={serverGitTerminal}')
    const mode = between('const serverGitMode = ', '\n  const ')
    expect(mode).toMatch(/const full = [^\n]*permission === 'full-control'/)
    expect(mode).toMatch(/if \(!serverCaps\(r\)\.gitWrite\) return full \? 'old' : 'old-read'/)
    expect(mode).toMatch(/return full \? 'write' : 'read'/)
    expect(between('const openServerGitDiff = ', '\n')).toContain('openServerDiffTab(root, remoteGitDiffKey(side, path), path)')
    // The terminal link opens the project's live server terminal, else a new one, and is not offered where none can open
    const term = between('const serverGitTerminal = ', '\n  const ')
    expect(term).toContain('workspaceShellOff !== null')
    expect(term).toContain('serverShells.open(workspaceShellPlace(root))')
  })
  // Real check (server Git writes): a server project opened from the explorer's list is pinned there; the Git view shows
  // it, as the terminal does, rather than the local panel with no repository
  it("shows the server Git view for the server project in view, the explorer's before the workspace root's", () => {
    expect(app).toContain('const serverGitRoot = shellServerRoot')
    expect(app).toContain('const serverGitSource = explorerServerRoot !== null ? explorerServerSource : workspaceServerSource')
    expect(app).toContain('const gitServerShown = serverGitRoot !== null')
  })
  // Real check (server runs): the explorer's server project too, not only the workspace root's, so its Run tab and
  // terminals come back with the link rather than waiting for a click in the explorer
  it('asks every server in view whose link is down every 10 s, the explorer\'s as well as the workspace root\'s', () => {
    // And the Runtimes of open remote preview tabs: their forwards start again once the link is known to be back
    expect(app).toMatch(/const downInViewKey = downServers\(\[workspaceServerRoot\?\.runtimeId \?\? null, shellServerRoot\?\.runtimeId \?\? null, \.\.\.remoteTabRuntimes\]\)\.join\(' '\)/)
    expect(app).toMatch(/pollWhileVisible\(\(\) => \{\s*if \(pingDue\(serverLinkOf\(id\)\)\) void pingServer\(id\)\s*\}, 10_000\)[\s\S]{0,200}\}, \[downInViewKey\]\)/)
    expect(app).not.toMatch(/if \(!workspaceServerDown \|\| workspaceServerRoot === null\) return/)
  })
  it('shows the banner over the workspace while its server is down, and the server line in place of the Git item', () => {
    expect(app).toMatch(/\{workspaceServerDown && workspaceServerRoot !== null && \(\s*<ServerLinkBanner\s+name=\{workspaceServerRoot\.runtimeName\}[\s\S]{0,300}onReconnect=\{\(\) => void \(workspaceServerLink\.disconnected \? reconnectServer\(workspaceServerRoot\.runtimeId, \(why\) => toast\.error\(failureLine\(\{ ok: false, \.\.\.why \}, t as never\)\)\) : pingServer\(workspaceServerRoot\.runtimeId\)\)\}/)
    expect(app).toMatch(/\{workspaceServerRoot !== null \? \([\s\S]*serverStatusParts\([\s\S]*\) : \(\s*<GitStatusItem repo=\{projectRepo\} onOpen=\{openGitTab\} \/>\s*\)\}/)
  })
  it('spends a 프로젝트 열기 request when the menu opens, so an explorer drawn after a choice does not open it again', () => {
    expect(app).toMatch(/onMenuOpen: \(\) => \{[^}]*setExplorerPickerRequest\(null\)/)
  })
  it('a remote session on a Runtime that serves no files does not make its server project the workspace', () => {
    expect(between('const activeWorkspaceRoot', 'const activeRootKey')).toMatch(/if \(!servesFiles\(runtime\)\) return null/)
  })
  it('follows the paired list: a read list goes to the flow, a removal reads it at once, and a gone Runtime keeps no root', () => {
    expect(between('const takeWorkspacePaired = ', '\n  }\n')).toContain('serverFlow.takePaired(list)')
    expect(app).toMatch(/pollWhileVisible\(\(\) => void window\.api\.remote\.list\(\)\.then\(takeWorkspacePaired, \(\) => \{\}\), 10_000\)[\s\S]{0,200}\}, \[anyServerRoot, pairedChanged\]\)/)
    expect(between('const knownRemoteRoot = ', '\n  }\n')).toMatch(/^[^\n]*\n\s*if \(runtimeGone\(runtimeId\)\) return null/)
    expect(app).toContain('gone={runtimeGone(d.root.runtimeId)}')
    // Deferred ruling, now fixed: a diff tab left alone (no file tab, no explorer) still reads the list, so its gone
    // mark does not outlive the Runtime's return
    expect(between('const anyServerRoot =', 'useEffect')).toContain('serverDiffTabs.length > 0')
  })
  it("the server explorer's changes answer keeps the status bar's branch fresh when it shows the workspace project", () => {
    expect(between('<ServerExplorer', '/>')).toMatch(/onChanges=\{\(c\) => \{\s*if \(sameRoot\(explorerServerRoot, workspaceServerRoot\)\) setWorkspaceServerBranch\(c\.git\?\.branch \?\? null\)\s*\}\}/)
  })
  it('an outside link opens no tab: the explorer and openServerFile both say why', () => {
    expect(between('<ServerExplorer', '/>')).toContain("onOutside={() => toast.info(t('workspace.server.outsideLink'))}")
    expect(between('const openServerFile = ', '\n  }\n')).toMatch(/if \(o\.outside\) \{\s*toast\.info\(t\('workspace\.server\.outsideLink'\)\)\s*return\s*\}/)
  })
  it("the server explorer's close ends that server project's tabs, its hold and its pin, and nothing of this computer's", () => {
    expect(between('<ServerExplorer', '/>')).toContain('onClose={() => void closeServerExplorer(explorerServerRoot)}')
    const close = between('const closeServerExplorer = ', '\n  }\n')
    expect(close).toContain('const closed = await serverFlow.closeProject(root)')
    expect(close).toMatch(/if \(closed === null\) return/)
    expect(close).toContain('setServerDiffTabs((prev) => prev.filter((d) => !sameRoot(d.root, root)))')
    // Deferred ruling, now fixed: after the unsaved-changes question this reads the state as it is then, not as it was
    // when the close was clicked
    expect(close).toMatch(/setHeldRemote\(\(h\) => \{\s*if \(!sameRoot\(h, root\)\) return h\s*writeHeldRemote\(null\)\s*return null/)
    expect(close).toMatch(/setExplorerPinRemote\(\(p\) => \{\s*if \(!sameRoot\(p, root\)\) return p\s*explorerPinStore\.clear\(\)\s*return null/)
    expect(close).toContain('for (const d of serverDiffTabsRef.current) if (sameRoot(d.root, root)) dropTabFromTree(d.id)')
    expect(close).not.toMatch(/sameRoot\((heldRemote|explorerPinRemote), root\)|of serverDiffTabs\)/)
    expect(close).toContain('setExplorerOpen(false)')
    expect(close).not.toMatch(/fileTabsRef|setFileTabs|remoteSessions|closeSession/)
  })
  it('a server markdown tab previews through its Runtime, and its links open server tabs or say why not', () => {
    const body = between('const renderServerFile = ', '\n  }\n')
    expect(body).toContain('<MarkdownSplit')
    expect(body).toContain('markdown={isMarkdownPath(f.rel)}')
    expect(body).toContain('docPath={f.serverPath}')
    expect(body).toContain('images={serverImagesOf(f)}')
    // a link that starts with a slash resolves from the project's root on the server, not from the document's folder
    expect(body).toContain('rootPath={rootOfServerTab(f).path}')
    expect(between('const renderEditor = ', '\n  }\n')).toContain('rootPath={isUnder(f.projectRoot, f.path) ? f.projectRoot : undefined}')
    const split = readFileSync(join(__dirname, 'components', 'MarkdownSplit.tsx'), 'utf8')
    expect(split).toMatch(/<MarkdownPreview[^>]*rootPath=\{rootPath\}/)
    expect(body).toContain('onOpenFile={(abs) => openServerLink(f, abs)}')
    expect(body).toContain('editorView={serverMdViews[paneId] ?? null}')
    expect(body).toContain('onViewChange={(view) => setServerMdViews((prev) => ({ ...prev, [paneId]: view }))}')
    const link = between('const openServerLink = ', '\n  }\n')
    expect(link).toContain('const rel = relOfServerPath(rootOfServerTab(f), abs, runtimePlatformOf(f.runtimeId))')
    expect(link).toMatch(/if \(rel === null\) \{\s*toast\.info\(t\('workspace\.server\.outsideLink'\)\)\s*return\s*\}/)
    expect(link).toContain('openServerFile(rootOfServerTab(f), rel)')
  })
  it("a server tab that took the server's text, closed, or whose project closed lets go of that project's pictures", () => {
    // only a markdown tab's reload: an agent saving a .ts file must not make the README's pictures load again (final review m5)
    expect(between('createServerFileFlow({', '\n    []\n')).toContain('onReloaded: (tab) => {\n          if (isMarkdownPath(tab.rel)) dropServerImages(rootOfServerTab(tab))')
    expect(between('const dropServerImages = ', '\n  }\n')).toContain('invalidateImagesWhere((k) => k.startsWith(serverImageKeyPrefix(root)))')
    const close = between('const closeServerFileTab = ', '\n  }\n')
    expect(close).toContain('dropServerImages(rootOfServerTab(tab))')
    expect(close).toMatch(/setMdModes\(\(prev\) => \{\s*const \{ \[id\]: _drop, \.\.\.rest \} = prev/)
    expect(between('const closeServerExplorer = ', '\n  }\n')).toContain('dropServerImages(root)')
  })
})
