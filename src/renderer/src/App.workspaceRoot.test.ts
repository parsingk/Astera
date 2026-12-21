// Remote workspace screens design §2.2: the views that read files take a workspace root, local or a server project,
// while sessions, Jobs, agents and run seeds keep currentProject, which never holds a server project. App cannot run
// without a React harness, so the wiring is pinned by text; the rules are tested in lib/workspaceRoot.test.ts.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const app = readFileSync(path.join(__dirname, 'App.tsx'), 'utf8')
const between = (start: string, end: string): string => {
  const i = app.indexOf(start)
  expect(i, start).toBeGreaterThan(-1)
  const j = app.indexOf(end, i)
  expect(j).toBeGreaterThan(i)
  return app.slice(i, j)
}

describe('App and the workspace root', () => {
  it('currentProject is still activeTabRoot ?? stickyRoot: a server root never reaches it', () => {
    expect(between('const currentProject =', '\n')).toContain('activeTabRoot ?? stickyRoot')
  })
  it('the workspace root is computed by workspaceRootOf over the active root, the held server root and the sticky local one', () => {
    expect(app).toContain('workspaceRootOf(activeWorkspaceRoot, heldRemote, stickyRoot)')
  })
  it('the held server root follows the active root and is kept under its own key', () => {
    expect(app).toContain('heldRemoteAfter(')
    expect(app).toContain('writeHeldRemote(')
    expect(app).toMatch(/useState<RemoteRoot \| null>\(\(\) => readHeldRemote\(\)\)/)
  })
  it('a server root and a server pin are dropped once their Runtime is no longer paired, and only on a list that was read', () => {
    const onList = between('const takeWorkspacePaired = ', '\n  }\n')
    expect(onList).toContain('stillPaired(')
    expect(onList).toContain('noteServerList(')
  })
  it('pinning a local folder or following the tab clears a server pin too', () => {
    expect(between('const pinExplorer = ', '\n  }')).toContain('setExplorerPinRemote(null)')
    expect(between('const followExplorerTab = ', '\n  }')).toContain('setExplorerPinRemote(null)')
  })
})
