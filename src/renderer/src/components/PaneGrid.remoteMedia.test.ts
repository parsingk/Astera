// Remote render and outputs design §7.2: the grid keeps one slot per remote media tab for the tab's whole life, by the
// rule the media slots have, and names the tab by its file and its Runtime. The grid is not drawn in a test: its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const grid = readFileSync(path.join(__dirname, 'PaneGrid.tsx'), 'utf8')

describe('PaneGrid, remote media tabs', () => {
  it('keeps one slot per remote media tab, in tab-id order', () => {
    expect(grid).toMatch(/else if \(ref\?\.kind === 'rmedia' \|\| ref\?\.kind === 'tmedia'\) paneOfRemoteMedia\.set\(tabId, l\)/)
    expect(grid).toMatch(/\[\.\.\.paneOfRemoteMedia\.entries\(\)\]\.sort\([\s\S]{0,1300}<RemoteMediaViewer[\s\S]{0,400}<TaskMediaViewer/)
  })
  it('hides a slot that is not its pane\'s active tab instead of unmounting it', () => {
    const slot = grid.slice(grid.indexOf('[...paneOfRemoteMedia.entries()]'))
    expect(slot.slice(0, 1400)).toMatch(/const visible = rect != null && pane\.activeTabId === tabId[\s\S]{0,900}: \{ display: 'none' \}/)
  })
  it('gives the viewer its target, its Runtime\'s name, whether facts can be asked, and the nonce', () =>
    expect(grid).toMatch(/<RemoteMediaViewer\s+target=\{target\}\s+runtimeName=\{remoteMedia\?\.runtimeName\(target\.runtimeId\) \?\? target\.runtimeId\}\s+canProbe=\{remoteMedia\?\.canProbe\(target\.runtimeId\) === true\}\s+active=\{visible\}\s+nonce=\{mediaNonces\[tabId\] \?\? 0\}/))
  it('gives a Task\'s file the computer it is on, not the one whose Run it is', () => {
    expect(grid).toMatch(/<TaskMediaViewer target=\{task\} runtimeName=\{remoteMedia\?\.runtimeName\(task\.computer\) \?\? task\.computer\} active=\{visible\} nonce=\{mediaNonces\[tabId\] \?\? 0\} \/>/)
    expect(grid).toMatch(/if \(ref\?\.kind === 'tmedia'\) \{[\s\S]{0,400}kind: 'media', path: m\.file, title, video: mediaKindOf\(m\.file\) === 'video', server: remoteMedia\?\.runtimeName\(m\.computer\)/)
  })
  it('names the tab by its file and its Runtime', () =>
    expect(grid).toMatch(/if \(ref\?\.kind === 'rmedia'\) \{[\s\S]{0,400}kind: 'media', path: m\.path, title, video: mediaKindOf\(m\.path\) === 'video', server: /))
})
