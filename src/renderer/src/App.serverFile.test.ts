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
  it('opens a file from the server explorer into a tab, or brings its open tab forward', () => {
    expect(app).toContain('onOpenFile={(rel, o) => openServerFile(explorerServerRoot, rel, undefined, o)}')
    const open = between('const openServerFile = ', '\n  }\n')
    expect(open).toMatch(/selectWorkbenchTabRef\.current\(tab\.id\)/)
    expect(open).toMatch(/readServerFile\(tab\)/)
    expect(open).toMatch(/placeTab\(layoutRef\.current, tab\.id/)
  })
  it('closes a server tab through its own close, which asks first when its text was not saved', () => {
    expect(between('const closeWorkbenchTab = ', "if (ref.kind === 'record')")).toMatch(/ref\.kind === 'rfile'\) \{\s*void closeServerFileTab\(tabId\)/)
    const close = between('const closeServerFileTab = ', '\n  }\n')
    expect(close).toMatch(/isServerDirty\(buf\)[\s\S]*confirmModal/)
    expect(close).toContain('editorCacheRef.current.drop(id)')
  })
  it('keeps the open server tabs in the layout and brings them back waiting for their Runtime', () => {
    expect(app).toMatch(/remoteFiles: Object\.fromEntries\(serverFileTabs\.map/)
    expect(app).toMatch(/restoredServerTab\(id, server\)/)
    expect(app).toMatch(/restoredServer\.map\(\(t\) => \[t\.id, waitingBuffer\(\)\]\)/)
  })
  it('draws the editor keyed by the tab id, read-only while locked, loading or failed', () => {
    const body = between('const renderServerFile = ', '\n  }\n')
    expect(body).toContain('path={f.id}')
    expect(body).toContain('readOnly={buf.lock !== null || buf.loading || buf.error !== null}')
    expect(body).toContain('onRetire={retireServerEditorState}')
  })
  it("saves over the revision the tab was read at, and asks on a conflict, overwriting only by the person's choice", () => {
    const save = between('const saveServerFile = async ', '\n  }\n')
    expect(save).toMatch(/if \(!canSaveServer\(buf, serverLinkOf\(tab\.runtimeId\)\)\) return/)
    expect(save).toMatch(/source\.write\(tab\.rel, applyEol\(sent, buf\.eol\), over \?\? \{ expect: buf\.revision as string \}\)/)
    expect(save).toMatch(/const choice = await askServerConflict\(tab\.title\)\s*if \(choice === 'overwrite'\) return saveServerFile\(id, overwriteArgs\(a\.failure\)\)/)
    expect(save).toContain('setServerRefreshKey((n) => n + 1)')
    expect(app).toContain('onSave={(fromId) => void saveServerFileRef.current(fromId)}')
  })
  it('reads the open server tab again on focus and every 10 s, never over a save that answered since', () => {
    const poll = between('const activeServerTabId = ', '}, [activeServerTabId])')
    expect(poll).toMatch(/pollWhileVisible\(\(\) => \{\s*if \(document\.hasFocus\(\)\) check\(\)\s*\}, 10_000\)/)
    expect(poll).toContain("window.addEventListener('focus', onFocus)")
    expect(poll).toMatch(/serverWritesRef\.current\.get\(id\) \?\? 0\) !== writes/)
    expect(poll).toContain('onServerRevision(b, a, permission')
  })
  it('hands the palette the workspace root\'s server project, whose rows open server tabs, and names it in the title bar', () => {
    expect(app).toMatch(/const workspaceServerRoot = workspaceRoot\?\.kind === 'remote' \? workspaceRoot : null/)
    expect(app).toMatch(/server: \{\s*label: `\$\{workspaceServerRoot\.projectName\} · \$\{workspaceServerRoot\.runtimeName\}`,\s*source: workspaceServerSource,/)
    expect(app).toContain('openServerFile(workspaceServerRoot, rel, at)')
    expect(app).toContain('titlebarSearchTarget(currentProject !== null || workspaceServerRoot !== null)')
  })
  it("puts the server Git view in the Git panel's place while a server project is the workspace root, and opens its diffs in tabs", () => {
    expect(app).toMatch(/gitInstalled && gitMounted && workspaceServerRoot !== null && workspaceServerSource !== null &&\s*createPortal\(\s*<ServerGitPanel/)
    expect(app).toContain("gitHostEl().classList.toggle('is-server', gitServerShown)")
    expect(app).toContain('onOpenDiff={(f) => openServerDiff(workspaceServerRoot, f)}')
    expect(between('const openServerDiff = ', '\n  }\n')).toContain('placeRemoteDiffTab(layoutRef.current, target')
    expect(between('const closeWorkbenchTab = ', "if (ref.kind === 'record')")).toMatch(/ref\.kind === 'rdiff'\) \{\s*setServerDiffTabs/)
  })
  it('locks the open tabs of a Runtime whose link dropped, lifts only that lock when it is back, and asks it every 10 s while down', () => {
    expect(app).toMatch(/const moved = lockedForLink\(b, serverLinkOf\(t\.runtimeId\)\.down\)/)
    expect(app).toMatch(/subscribeServerLinks\(\(\) => \{\s*(\/\/[^\n]*\n\s*)?flushPendingEdits\(\)\s*lockForLinks\(\)\s*readWaiting\(false\)/)
    expect(app).toMatch(/return pollWhileVisible\(\(\) => void pingServer\(runtimeId\), 10_000\)/)
  })
  it('shows the banner over the workspace while its server is down, and the server line in place of the Git item', () => {
    expect(app).toMatch(/\{workspaceServerDown && workspaceServerRoot !== null && \(\s*<ServerLinkBanner name=\{workspaceServerRoot\.runtimeName\} onReconnect=\{\(\) => void pingServer\(workspaceServerRoot\.runtimeId\)\} \/>/)
    expect(app).toMatch(/\{workspaceServerRoot !== null \? \([\s\S]*serverStatusParts\([\s\S]*\) : \(\s*<GitStatusItem repo=\{projectRepo\} onOpen=\{openGitTab\} \/>\s*\)\}/)
  })
  it('spends a 프로젝트 열기 request when the menu opens, so an explorer drawn after a choice does not open it again', () => {
    expect(app).toMatch(/onMenuOpen: \(\) => \{[^}]*setExplorerPickerRequest\(null\)/)
  })
  it('sends what is typed but not yet in App before a server answer changes the buffer, so a reload or a lock never drops it', () => {
    expect(app).toMatch(/subscribeServerLinks\(\(\) => \{\s*(\/\/[^\n]*\n\s*)?flushPendingEdits\(\)\s*lockForLinks\(\)/)
    expect(app).toMatch(/\.then\(\(a\) => \{\s*if \(\(serverWritesRef[^\n]*\n\s*(\/\/[^\n]*\n\s*)?flushPendingEdits\(\)/)
    expect(app).toContain('const r = onServerRevision(b, a, permission, { outside: tab.outside })')
  })
  it('a save asked while one is on its way waits for it and goes out once after, against the revision it brought', () => {
    expect(between('const saveServerFile = ', 'const saveServerFileRef')).toMatch(/if \(serverWritingRef\.current\.has\(id\)\) \{\s*serverSaveAgainRef\.current\.add\(id\)/)
    expect(between('const saveServerFile = ', 'const saveServerFileRef')).toMatch(/serverSaveAgainRef\.current\.delete\(id\)\) return saveServerFile\(id\)/)
  })
  it('a remote session on a Runtime that serves no files does not make its server project the workspace', () => {
    expect(between('const activeWorkspaceRoot', 'const activeRootKey')).toMatch(/if \(!servesFiles\(runtime\)\) return null/)
  })
})
