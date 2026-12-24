import { describe, expect, it } from 'vitest'
import { addTab, createGroup, leaves, splitAndMove, type PaneNode } from './tree'
import { asBottomTab, mergeTabs, readSaved, restoreTree, toSaved, type SavedNode, type SavedPanels, type SavedTabs } from './savedLayout'

const panels: SavedPanels = { sidebar: { open: true, view: 'explorer' }, bottom: { open: true, tab: 'problems' } }
const noTabs: SavedTabs = { files: {}, records: {}, browsers: {}, plugins: {} }
const keepAll = (): boolean => true
/** Each group's tabs and active tab, in leaf order. */
const shape = (root: PaneNode): Array<[string[], string]> => leaves(root).map((l) => [l.tabIds, l.activeTabId])
const leaf = (tabs: string[], active = tabs[0]): SavedNode => ({ kind: 'leaf', tabs, active })
/** A stored record around `tree`, as JSON, for readSaved. */
const stored = (tree: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ v: 1, tree, active: 0, panels, tabs: noTabs, ...extra })

describe('saved layout', () => {
  it('round-trips a two-group layout', () => {
    const g = createGroup('session:s1')
    const withFile = addTab(g, g.id, 'file:/p/a.ts')
    const split = splitAndMove(withFile, 'session:s2', g.id, 'row', false)!
    const tabs: SavedTabs = { ...noTabs, files: { 'file:/p/a.ts': { path: '/p/a.ts', projectRoot: '/p' } } }
    const saved = readSaved(JSON.stringify(toSaved(split.root, split.paneId, panels, tabs)))!
    expect(saved.panels).toEqual(panels)
    expect(saved.tabs).toEqual(tabs)
    const back = restoreTree(saved.tree, saved.active, keepAll)!
    expect(shape(back.root)).toEqual(shape(split.root))
    expect(back.root.kind === 'split' ? [back.root.dir, back.root.ratio] : null).toEqual(
      split.root.kind === 'split' ? [split.root.dir, split.root.ratio] : null
    )
    expect(leaves(back.root).findIndex((l) => l.id === back.activePaneId)).toBe(
      leaves(split.root).findIndex((l) => l.id === split.paneId)
    )
  })

  it('reads junk, another version or a thrown parse as nothing saved', () => {
    for (const raw of [null, '', '{', '[]', 'null', '{"v":2}', '{"v":1}', stored(leaf(['session:s1']), { v: 2 })]) {
      expect(readSaved(raw)).toBeNull()
    }
  })

  it('skips tabs it cannot read or keep, and collapses the groups they leave empty', () => {
    const tree: SavedNode = {
      kind: 'split',
      dir: 'row',
      ratio: 0.3,
      a: leaf(['widget:x', 'session:dead']),
      b: leaf(['session:s1', 'nonsense'])
    }
    const back = restoreTree(tree, 1, (id) => id !== 'session:dead')!
    expect(back.root.kind).toBe('leaf')
    expect(shape(back.root)).toEqual([[['session:s1'], 'session:s1']])
    expect(back.activePaneId).toBe(leaves(back.root)[0].id)
    expect(restoreTree(leaf(['widget:x']), 0, keepAll)).toBeNull()
    expect(restoreTree(null, -1, keepAll)).toBeNull()
  })

  it('keeps a tab in the first group that names it', () => {
    const tree: SavedNode = {
      kind: 'split',
      dir: 'row',
      ratio: 0.5,
      a: leaf(['session:s1', 'file:/p/a.ts'], 'file:/p/a.ts'),
      b: leaf(['file:/p/a.ts', 'session:s2'], 'file:/p/a.ts')
    }
    const back = restoreTree(tree, 0, keepAll)!
    expect(shape(back.root)).toEqual([
      [['session:s1', 'file:/p/a.ts'], 'file:/p/a.ts'],
      [['session:s2'], 'session:s2']
    ])
  })

  it('falls back to the first tab and the first group', () => {
    const lost = restoreTree(leaf(['session:s1', 'session:s2'], 'session:gone'), 5, keepAll)!
    expect(shape(lost.root)).toEqual([[['session:s1', 'session:s2'], 'session:s1']])
    expect(lost.activePaneId).toBe(leaves(lost.root)[0].id)
    const refused = restoreTree(leaf(['session:s1', 'session:s2'], 'session:s2'), 0, (id) => id !== 'session:s2')!
    expect(shape(refused.root)).toEqual([[['session:s1'], 'session:s1']])
    // The active group is the one dropped: the first that is left takes its place
    const tree: SavedNode = { kind: 'split', dir: 'col', ratio: 0.5, a: leaf(['session:s1']), b: leaf(['session:dead']) }
    const gone = restoreTree(tree, 1, (id) => id !== 'session:dead')!
    expect(gone.activePaneId).toBe(leaves(gone.root)[0].id)
  })

  it('keeps the saved active group when it is still there', () => {
    const tree: SavedNode = { kind: 'split', dir: 'row', ratio: 0.5, a: leaf(['session:dead']), b: leaf(['session:s1']) }
    const tree2: SavedNode = { kind: 'split', dir: 'row', ratio: 0.5, a: tree, b: leaf(['session:s2']) }
    const back = restoreTree(tree2, 1, (id) => id !== 'session:dead')!
    expect(leaves(back.root).find((l) => l.id === back.activePaneId)?.tabIds).toEqual(['session:s1'])
  })

  it('clamps what tampering could put there', () => {
    const ratioOf = (ratio: unknown): number | null => {
      const s = readSaved(stored({ kind: 'split', dir: 'col', ratio, a: leaf(['session:s1']), b: leaf(['session:s2']) }))
      return s?.tree?.kind === 'split' ? s.tree.ratio : null
    }
    expect(ratioOf(7)).toBe(0.9)
    expect(ratioOf(-1)).toBe(0.1)
    expect(ratioOf(null)).toBe(0.5)
    expect(ratioOf('x')).toBe(0.5)
    // Five groups: more than MAX_PANES
    const five = ['s1', 's2', 's3', 's4', 's5'].map((s) => leaf([`session:${s}`]))
    const deep = five.reduce((acc: unknown, l) => (acc === null ? l : { kind: 'split', dir: 'row', ratio: 0.5, a: acc, b: l }), null)
    expect(readSaved(stored(deep))).toBeNull()
    expect(readSaved(stored(leaf(Array.from({ length: 501 }, (_, i) => `session:s${i}`))))).toBeNull()
    expect(readSaved(stored({ kind: 'leaf', tabs: ['session:s1', 7], active: 'session:s1' }))).toBeNull()
    expect(readSaved(stored({ kind: 'split', dir: 'up', ratio: 0.5, a: leaf(['session:s1']), b: leaf(['session:s2']) }))).toBeNull()
    expect(readSaved(stored({ kind: 'leaf', tabs: [], active: '' }))).toBeNull()
    expect(readSaved(stored(leaf(['session:s1']), { tabs: { files: { 'file:/a': { path: 1 } }, records: {}, browsers: {} } }))).toBeNull()
    expect(readSaved(stored(leaf(['session:s1']), { tabs: { ...noTabs, plugins: { 'plugin:a:b': { title: 'B', pluginName: 7, projectRoot: '' } } } }))).toBeNull()
  })

  it('reads a panel value it does not know as the default, so a newer version does not lose the record', () => {
    const s = readSaved(stored(leaf(['session:s1']), { panels: { sidebar: { open: true, view: 'plugins' }, bottom: { open: false, tab: 'terminal-3' } } }))!
    expect(s.panels).toEqual({ sidebar: { open: true, view: 'sessions' }, bottom: { open: false, tab: 'run' } })
    expect(readSaved(stored(leaf(['session:s1']), { panels: { sidebar: { open: 'yes', view: 'jobs' }, bottom: { open: false, tab: 'run' } } }))).toBeNull()
  })

  // Phase 2 remaining: a plugin's sidebar view is remembered by its key; whether the plugin still offers it is the app's
  it('keeps a plugin sidebar view by its key, and reads a malformed one as the session list', () => {
    const at = (view: string): unknown => readSaved(stored(leaf(['session:s1']), { panels: { sidebar: { open: true, view }, bottom: { open: false, tab: 'run' } } }))!.panels.sidebar.view
    expect(at('plugin:hello-panel:side')).toBe('plugin:hello-panel:side')
    expect(at('plugin:')).toBe('sessions')
    expect(at('plugin:nokey')).toBe('sessions')
  })

  it("gives restored groups ids that never meet createGroup's", () => {
    const tree: SavedNode = { kind: 'split', dir: 'row', ratio: 0.5, a: leaf(['session:s1']), b: leaf(['session:s2']) }
    const back = restoreTree(tree, 0, keepAll)!
    const later = createGroup('session:s9')
    const ids = [...leaves(back.root).map((l) => l.id), ...(back.root.kind === 'split' ? [back.root.id] : [])]
    expect(ids).not.toContain(later.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  // Final review M7: a record readSaved would refuse whole must never be written
  it('saves at most 500 tabs a group, so a long run does not cost the next start its whole layout', () => {
    const tabs = Array.from({ length: 600 }, (_, i) => `session:s${i}`)
    const g = createGroup(tabs[0])
    const root = { ...g, tabIds: tabs, activeTabId: 'session:s550' }
    const saved = toSaved(root, g.id, panels, noTabs)
    expect(saved.tree?.kind === 'leaf' && [saved.tree.tabs.length, saved.tree.active]).toEqual([500, 'session:s0'])
    expect(readSaved(JSON.stringify(saved))).not.toBeNull()
  })

  // Final review C1: whatever reached the window while the restore waited stays in it
  it('merges the tabs already on screen into a restored tree, behind its first group’s active tab', () => {
    const restored: SavedNode = { kind: 'split', dir: 'row', ratio: 0.5, a: leaf(['file:/p/a.ts']), b: leaf(['session:s1']) }
    const back = restoreTree(restored, 0, keepAll)!
    // On screen meanwhile: s1 (also restored, so not added twice), and a session and an agent preview that arrived
    const g = createGroup('session:s1')
    const now = addTab(addTab(g, g.id, 'session:new'), g.id, 'browser:agent')
    const merged = mergeTabs(back.root, now)
    expect(shape(merged)).toEqual([
      [['file:/p/a.ts', 'session:new', 'browser:agent'], 'file:/p/a.ts'],
      [['session:s1'], 'session:s1']
    ])
    expect(mergeTabs(back.root, null)).toBe(back.root)
  })

  // Phase 1 gate screen check: an app's mirror tab reaches the window while the restore waits, and went to the first
  // group, away from its session (applySaved already puts it beside its session)
  it('merges an app mirror tab into its session’s group, and into the first group when its session is not there', () => {
    const restored: SavedNode = { kind: 'split', dir: 'row', ratio: 0.5, a: leaf(['file:/p/a.ts']), b: leaf(['session:s1']) }
    const back = restoreTree(restored, 0, keepAll)!
    const g = createGroup('app:s1')
    const now = addTab(g, g.id, 'app:s9')
    expect(shape(mergeTabs(back.root, now))).toEqual([
      [['file:/p/a.ts', 'app:s9'], 'file:/p/a.ts'],
      [['session:s1', 'app:s1'], 'session:s1']
    ])
  })

  it('saves no app mirror or remote session tab, and no info for a tab not in the tree', () => {
    const g = createGroup('session:s1')
    const root = addTab(addTab(g, g.id, 'app:s1'), g.id, 'session:rt1:s5')
    const tabs: SavedTabs = { ...noTabs, files: { 'file:/p/gone.ts': { path: '/p/gone.ts', projectRoot: '/p' } } }
    const saved = toSaved(root, g.id, panels, tabs)
    expect(saved.tree).toEqual({ kind: 'leaf', tabs: ['session:s1'], active: 'session:s1' })
    expect(saved.tabs.files).toEqual({})
    expect(toSaved(null, null, panels, noTabs)).toMatchObject({ v: 1, tree: null, active: -1 })
  })

  // Remote workspace screens design §2.5, §2.7: a server file tab comes back, a server diff tab does not
  it('saves a server file tab with its names, and no server diff tab', () => {
    const g = createGroup('rfile:rt_box:p1:src/a.ts')
    const root = addTab(g, g.id, 'rdiff:rt_box:p1:f1')
    const remoteFiles = {
      'rfile:rt_box:p1:src/a.ts': { runtimeName: 'build-box', projectName: 'repo', serverPath: '/srv/repo/src/a.ts' },
      'rfile:rt_box:p1:gone.ts': { runtimeName: 'build-box', projectName: 'repo', serverPath: '/srv/repo/gone.ts' }
    }
    const saved = readSaved(JSON.stringify(toSaved(root, g.id, panels, { ...noTabs, remoteFiles })))!
    expect(saved.tree).toEqual({ kind: 'leaf', tabs: ['rfile:rt_box:p1:src/a.ts'], active: 'rfile:rt_box:p1:src/a.ts' })
    expect(saved.tabs.remoteFiles).toEqual({ 'rfile:rt_box:p1:src/a.ts': remoteFiles['rfile:rt_box:p1:src/a.ts'] })
    expect(readSaved(stored(leaf(['session:s1']), { tabs: { files: {}, records: {}, browsers: {} } }))!.tabs.remoteFiles).toBeUndefined()
  })

  // Remote preview design §7.8: a remote preview tab is remembered by where it is on the remote, never by a local port
  describe('a remote preview tab', () => {
    const local = { url: 'http://localhost:3000/', title: 'shop', projectRoot: '/p' }
    const part = { runtimeId: 'rt_box', runtimeName: 'build-box', target: 'localhost', port: 5173 }
    const inProject = { ...part, projectId: 'p1', projectName: 'shop', path: '/srv/shop' }
    const read = (browsers: Record<string, unknown>) => readSaved(stored(leaf(['session:s1', ...Object.keys(browsers)]), { tabs: { ...noTabs, browsers } }))

    it('round-trips with its Runtime, target and port, and its project when it has one', () => {
      const g = createGroup('session:s1')
      const root = addTab(addTab(addTab(g, g.id, 'browser:a'), g.id, 'browser:b'), g.id, 'browser:c')
      const browsers = {
        'browser:a': { url: 'http://localhost:5173/admin', title: 'admin', projectRoot: '', remote: inProject },
        'browser:b': { url: 'http://127.0.0.2:8080/', title: '', projectRoot: '', remote: { ...part, target: '127.0.0.2', port: 8080 } },
        'browser:c': local
      }
      const saved = readSaved(JSON.stringify(toSaved(root, g.id, panels, { ...noTabs, browsers })))!
      expect(saved.tabs.browsers).toEqual(browsers)
    })
    it('a tab without a remote part reads as before', () => {
      expect(read({ 'browser:c': local })!.tabs.browsers).toEqual({ 'browser:c': local })
      expect(read({ 'browser:c': local })!.tabs.browsers['browser:c']).not.toHaveProperty('remote')
    })
    it('drops the one tab whose remote part does not read, and still reads the layout', () => {
      const bad: Array<[string, unknown]> = [
        ['a port that is not a number', { ...part, port: '5173' }],
        ['a port no listener can have', { ...part, port: 0 }],
        ['a port past the last one', { ...part, port: 65536 }],
        ['a port with a fraction', { ...part, port: 5173.5 }],
        ['a target on another computer', { ...part, target: 'example.com' }],
        ['a target that is every address', { ...part, target: '0.0.0.0' }],
        ['a target that only looks like loopback', { ...part, target: '127.0.0.1.example.com' }],
        ['no Runtime', { ...part, runtimeId: '' }],
        ['a name that is not text', { ...part, runtimeName: 7 }],
        ['half of a project', { ...part, projectId: 'p1' }],
        ['a project without its path', { ...part, projectId: 'p1', projectName: 'shop' }],
        ['a project id that is not text', { ...inProject, projectId: 3 }],
        ['something that is no part at all', 'rt_box']
      ]
      for (const [why, remote] of bad) {
        const saved = read({ 'browser:a': { ...local, remote }, 'browser:c': local })
        expect(saved, why).not.toBeNull()
        expect(saved!.tabs.browsers, why).toEqual({ 'browser:c': local })
      }
    })
    // Never as a local tab: its address would then be opened on this computer, another program's port under its title
    it('never reads a tab with a broken remote part as a local one', () => {
      const saved = read({ 'browser:a': { ...local, remote: { ...part, port: 'x' } } })!
      expect(saved.tabs.browsers['browser:a']).toBeUndefined()
    })
    it('keeps nothing else a record put in the part', () => {
      const saved = read({ 'browser:a': { ...local, remote: { ...inProject, forwardId: 'f1', local: 5174, ipv6: true } } })!
      expect(saved.tabs.browsers['browser:a'].remote).toEqual(inProject)
    })
    it('a browser entry that is not text where it must be still refuses the record, as before', () => {
      expect(read({ 'browser:a': { url: 1, title: '', projectRoot: '' } })).toBeNull()
    })
  })

  // Phase 2 step 3: a plugin panel tab keeps its title, its plugin's name and its project beside its id
  it('keeps a plugin panel tab’s record, and reads a record an older app wrote without plugins', () => {
    const g = createGroup('session:s1')
    const root = addTab(g, g.id, 'plugin:hello-panel:hello')
    const tabs: SavedTabs = {
      ...noTabs,
      plugins: { 'plugin:hello-panel:hello': { title: 'Hello', pluginName: 'Hello', projectRoot: '/p' }, 'plugin:gone:x': { title: 'X', pluginName: 'gone', projectRoot: '' } }
    }
    const saved = readSaved(JSON.stringify(toSaved(root, g.id, panels, tabs)))!
    expect(saved.tabs.plugins).toEqual({ 'plugin:hello-panel:hello': { title: 'Hello', pluginName: 'Hello', projectRoot: '/p' } })
    const older = readSaved(stored(leaf(['session:s1']), { tabs: { files: {}, records: {}, browsers: {} } }))!
    expect(older.tabs.plugins).toEqual({})
  })

  it('keeps what a panel opened a tab for: its hint and its data', () => {
    const id = 'plugin:db:explorer:table%3Aa'
    const info = { title: 'orders', pluginName: 'Database Explorer', projectRoot: '/p', hint: 'shop', data: '{"t":"orders"}', file: '/p/a.mmd' }
    const root = createGroup(id)
    const saved = toSaved(root, root.id, panels, { ...noTabs, plugins: { [id]: info } })
    expect(readSaved(JSON.stringify(saved))!.tabs.plugins).toEqual({ [id]: info })
    // One that reads as no text is dropped, never the record
    const odd = { ...saved, tabs: { ...saved.tabs, plugins: { [id]: { ...info, hint: 3, data: null, file: '' } } } }
    expect(readSaved(JSON.stringify(odd))!.tabs.plugins).toEqual({ [id]: { title: 'orders', pluginName: 'Database Explorer', projectRoot: '/p' } })
  })

  // S5 fix round 1, finding 1: an ACP agent session's tab keeps the folder its calls go through, the session's own folder,
  // its title and its agent's name beside its id, so it can come back while the Host still lists it
  it('keeps an ACP agent session tab’s record, and reads a record written without one', () => {
    const g = createGroup('session:acp_0123456789ab')
    const kept = { route: 'D:/p', cwd: 'D:/elsewhere', title: '', agentName: 'Gemini CLI' }
    const tabs: SavedTabs = { ...noTabs, acp: { 'session:acp_0123456789ab': kept, 'session:acp_00000000000c': { ...kept, title: 'gone' } } }
    const saved = readSaved(JSON.stringify(toSaved(g, g.id, panels, tabs)))!
    expect(saved.tree).toEqual({ kind: 'leaf', tabs: ['session:acp_0123456789ab'], active: 'session:acp_0123456789ab' })
    expect(saved.tabs.acp).toEqual({ 'session:acp_0123456789ab': kept })
    expect(readSaved(stored(leaf(['session:s1'])))!.tabs.acp).toBeUndefined()
    expect(readSaved(stored(leaf(['session:s1']), { tabs: { ...noTabs, acp: { 'session:acp_0123456789ab': { ...kept, route: 7 } } } }))).toBeNull()
  })

  // S5b Task 9: an agent terminal session's tab keeps what it is drawn by and called through beside its id, so it can come
  // back while the Host still lists the session (alive or ended)
  it('keeps an agent terminal tab’s record, and reads a record written without one', () => {
    const g = createGroup('session:agt_0123456789ab')
    const kept = { route: 'D:/p', cwd: 'D:/p/app', title: '', name: 'Antigravity (work)', preset: 'antigravity' }
    const tabs: SavedTabs = { ...noTabs, agentTerminals: { 'session:agt_0123456789ab': kept, 'session:agt_00000000000c': { ...kept, title: 'gone' } } }
    const saved = readSaved(JSON.stringify(toSaved(g, g.id, panels, tabs)))!
    expect(saved.tree).toEqual({ kind: 'leaf', tabs: ['session:agt_0123456789ab'], active: 'session:agt_0123456789ab' })
    expect(saved.tabs.agentTerminals).toEqual({ 'session:agt_0123456789ab': kept })
    expect(readSaved(stored(leaf(['session:s1'])))!.tabs.agentTerminals).toBeUndefined()
    expect(readSaved(stored(leaf(['session:s1']), { tabs: { ...noTabs, agentTerminals: { 'session:agt_0123456789ab': { ...kept, preset: 7 } } } }))).toBeNull()
  })

  // Release step 7, Task 2 fix round 1: a name the person gave an agent session's tab is kept with its record, so the tab
  // comes back under that name, as a renamed Claude tab does. A record written before has none and reads as before; a
  // name that is not text is dropped, never the layout
  it('keeps the name a person gave an agent session’s tab, and reads a record written without one as before', () => {
    const g = createGroup('session:agt_0123456789ab')
    const term = { route: 'D:/p', cwd: 'D:/p/app', title: 'Fix', name: 'OpenCode', preset: 'opencode', customTitle: 'README 정리' }
    const chat = { route: 'D:/p', cwd: 'D:/p', title: 'Fix', agentName: 'OpenCode', customTitle: '정리' }
    const both = addTab(g, g.id, 'session:acp_0123456789ab')
    const tabs: SavedTabs = { ...noTabs, acp: { 'session:acp_0123456789ab': chat }, agentTerminals: { 'session:agt_0123456789ab': term } }
    const saved = readSaved(JSON.stringify(toSaved(both, g.id, panels, tabs)))!
    expect(saved.tabs.agentTerminals).toEqual({ 'session:agt_0123456789ab': term })
    expect(saved.tabs.acp).toEqual({ 'session:acp_0123456789ab': chat })
    // Written before: no name, read as it always was
    const { customTitle: _t, ...olderTerm } = term
    const { customTitle: _c, ...olderChat } = chat
    const older = readSaved(stored(saved.tree, { tabs: { ...noTabs, acp: { 'session:acp_0123456789ab': olderChat }, agentTerminals: { 'session:agt_0123456789ab': olderTerm } } }))!
    expect(older.tabs.agentTerminals).toEqual({ 'session:agt_0123456789ab': olderTerm })
    expect(older.tabs.acp).toEqual({ 'session:acp_0123456789ab': olderChat })
    // A name that is not text is dropped, and the rest of the record kept
    const odd = readSaved(stored(saved.tree, { tabs: { ...noTabs, agentTerminals: { 'session:agt_0123456789ab': { ...term, customTitle: 7 } } } }))!
    expect(odd.tabs.agentTerminals).toEqual({ 'session:agt_0123456789ab': olderTerm })
  })
})

describe('asBottomTab', () => {
  it('keeps the Git tab, so the panel comes back on it after a restart', () => {
    expect(asBottomTab('git')).toBe('git')
    expect(asBottomTab('kube')).toBe('kube')
    expect(asBottomTab('t1')).toBe('run')
  })

  // Remote render and outputs design §7.2: a remote media tab's id is its whole record, so the tree alone keeps it
  it('keeps a remote media tab in the saved record', () => {
    const g = createGroup('rmedia:rt:p1:out/a.mp4')
    const saved = readSaved(JSON.stringify(toSaved(g, g.id, panels, noTabs)))!
    expect(saved.tree).toEqual({ kind: 'leaf', tabs: ['rmedia:rt:p1:out/a.mp4'], active: 'rmedia:rt:p1:out/a.mp4' })
  })
})
