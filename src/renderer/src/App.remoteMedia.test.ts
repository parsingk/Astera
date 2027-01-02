// Remote render and outputs design §7.2: a remote video or image opens in a media tab from every place a remote file
// opens, and the tab follows a second open, a close, a rename, a delete and a restart. App is not drawn in a test, so
// its text is held.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const app = readFileSync(path.join(__dirname, 'App.tsx'), 'utf8')

describe('App, remote media tabs', () => {
  it('a media path opens the media tab before the file flow is asked', () =>
    expect(app).toMatch(/if \(mediaKindOf\(rel\) !== null\) \{\s*openServerMedia\(root, rel\)\s*return\s*\}\s*const \{ tab, existed \} = serverFlow\.open\(root, rel, o\)/))
  it('a link out of the project still opens nothing', () => {
    const outside = app.indexOf("toast.info(t('workspace.server.outsideLink'))")
    expect(outside).toBeGreaterThan(-1)
    expect(outside).toBeLessThan(app.indexOf('if (mediaKindOf(rel) !== null) {'))
  })
  it('a second open asks the viewer to look again, for a project\'s file and for a Task\'s', () => {
    expect(app).toMatch(/const openServerMedia = [^\n]*\n\s+showPlacedMedia\(placeRemoteMediaTab\(/)
    expect(app).toMatch(/const openTaskMedia = [^\n]* showPlacedMedia\(placeTaskMediaTab\(/)
    expect(app).toMatch(/const showPlacedMedia = [\s\S]{0,300}setMediaNonces\(/)
  })
  it('closing follows the tab, and Ctrl+W closes it', () => {
    expect(app).toMatch(/ref\.kind === 'media' \|\| ref\.kind === 'rmedia' \|\| ref\.kind === 'tmedia'/)
    expect(app).toMatch(/closableTabIdRef\.current =[^\n]*\n[^\n]*activeTab\?\.kind === 'rmedia' \|\| activeTab\?\.kind === 'tmedia'/)
  })
  it('a rename moves the tab, with its nonce, even when no file tab moved', () => {
    expect(app).toMatch(/const handleServerRenamed = [\s\S]{0,1600}remoteMediaTabsUnder\(/)
    const fn = app.slice(app.indexOf('const handleServerRenamed = '), app.indexOf('const handleServerDeleted = '))
    expect(fn.indexOf('remoteMediaTabsUnder(')).toBeLessThan(fn.indexOf('if (moved.size === 0) return'))
    expect(fn).toMatch(/of media\) if \(groupOfTab\(next, oldId\)\) next = replaceTabId\(next, oldId, newId\)[\s\S]{0,400}setMediaNonces\(/)
  })
  it('a delete closes the tab', () => expect(app).toMatch(/const handleServerDeleted = [\s\S]{0,600}remoteMediaTabsUnder\(/))
  // Closing the remote project in the explorer closes its file and diff tabs: a media tab left behind would bring the
  // closed project straight back into view
  it('closing the remote project closes its media tabs too', () =>
    expect(app).toMatch(/const closeServerExplorer = [\s\S]{0,1400}remoteMediaTabsUnder\(layoutRef\.current, \{ runtimeId: root\.runtimeId, projectId: root\.projectId, rel: '' \}\)/))
  // The paired list is asked in the restore itself: the one read at start may not have answered yet, and a tab must
  // not be dropped for that
  it('the restore keeps a remote media tab by a paired list it asked for', () => {
    expect(app).toMatch(/paired: await window\.api\.remote\.list\(\)\.catch\(\(\) => null\)/)
    expect(app).toMatch(/keepSavedTab\(saved, checked, [^\n]*, new Set\(\(paired \?\? pairedRuntimesRef\.current\)\.map\(\(r\) => r\.runtimeId\)\)\)/)
  })
  it('the tab brings its project into view, and reads its Runtime\'s projects when they are not known', () => {
    expect(app).toMatch(/if \(activeTab\?\.kind === 'rmedia'\) \{\s*const m = parseRemoteMediaTab\(activeTab\.id\)\s*return m \? knownRemoteRoot\(m\.runtimeId, m\.projectId\) : null/)
    expect(app).toMatch(/const remoteMediaRuntime = [\s\S]{0,300}useEffect\(\(\) => \{\s*if \(remoteMediaRuntime !== null && serverProjects\[remoteMediaRuntime\] === undefined\) void readServerProjects\(remoteMediaRuntime\)/)
  })
  it('hands the grid the Runtime\'s name and whether it can read facts', () =>
    expect(app).toMatch(/remoteMedia=\{\{ runtimeName, canProbe: \(id\) => pairedRuntimes\.find\(\(r\) => r\.runtimeId === id\)\?\.capabilities\?\.includes\(SERVER_MEDIA_CAPABILITY\) === true \}\}/))
  // Final review, set aside: a media tab renamed to a name that is no video's or image's (a.mp4 to a.mp4.bak) kept its
  // place and said the file cannot be opened. It has nothing to show, so it closes, here and for a file of this computer
  it('a rename to a name that is no video or image closes the tab', () => {
    const fn = app.slice(app.indexOf('const handleServerRenamed = '), app.indexOf('const handleServerDeleted = '))
    expect(fn).toMatch(/if \(mediaKindOf\(rel\) === null\) unshown\.push\(oldId\)\s*else media\.set\(oldId, remoteMediaTab\(\{ \.\.\.target, path: rel \}\)\)/)
    expect(fn).toMatch(/for \(const id of unshown\) \{\s*dropTabFromTree\(id\)\s*setMediaNonces\(\(\{ \[id\]: _n, \.\.\.rest \}\) => rest\)\s*\}/)
  })
  it('a local media tab renamed to such a name closes too', () => {
    const fn = app.slice(app.indexOf('const handlePathRenamed = '), app.indexOf('const affected = fileTabsRef.current.filter((t) => isSubPath(from, t.path))'))
    expect(fn).toMatch(/const moved = rebasePath\(old, from, to\)\s*(?:\/\/[^\n]*\s*)?if \(mediaKindOf\(moved\) === null\) \{\s*dropTabFromTree\(mediaTab\(old\)\)\s*setMediaNonces\(\(\{ \[mediaTab\(old\)\]: _n, \.\.\.rest \}\) => rest\)\s*continue\s*\}/)
  })
})
