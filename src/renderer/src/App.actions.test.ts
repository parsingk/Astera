import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring is pinned by its text, as
// App.layoutWriteThrough.test.ts does. Every UI action runs through the action registry (ADR-007): the keydown listener
// only routes keys, the handlers live in actionImplRef (a Record over ActionId, so the compiler proves each action has
// one), and one effect registers a delegate for every action in ACTIONS. Mutation: branch on an action id in the
// listener again, register a hand-picked subset, or run the palette's choice without closing the palette first, and
// this fails.
const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'App.tsx'), 'utf8')
const listener = src.slice(src.indexOf('  // The global shortcuts: one capture listener'), src.indexOf('  // One delegate per action'))
const pageKeys = src.slice(src.indexOf('  // A key pressed in a page shown in a <webview> never reaches this document'), src.indexOf("  // The Host's plugin list, kept current"))

describe('App.tsx runs shortcuts through the action registry', () => {
  it('has a keydown listener that routes keys and never branches on an action id', () => {
    expect(listener).toContain("window.addEventListener('keydown', onKey, true)")
    expect(listener).toContain('keyDecision(spec, keyFocusOf(document.activeElement), actionRegistry.state(action).ok)')
    expect(listener).toContain("if (decision === 'pass') return")
    expect(listener).toContain("if (decision === 'run') actionRegistry.run(action)")
    expect(listener).not.toMatch(/action === '/)
    expect(src).not.toMatch(/action === '[a-zA-Z]+\.[a-zA-Z]+'/)
  })

  // Test matrix T17, finding A1 and its browser follow-up: a key pressed in a page in a <webview> (a plugin panel, a
  // browser tab) reaches the app only through main, which takes the keys this says are the app's right now and hands each
  // press back; it then runs as from a text field
  it('tells main after each render which keys it takes from a page, and runs a key handed back as from a field', () => {
    // After the delegates are registered, so the first list sent knows which actions can run (review finding 5)
    expect(src.indexOf('  // A key pressed in a page shown in a <webview> never reaches this document')).toBeGreaterThan(src.indexOf('  // One delegate per action'))
    // A confirm dialog renders nothing here, so it is asked at the press only, never kept in the list (review finding 3)
    expect(pageKeys).toMatch(/const chords = modalOpenRef\.current \? \[\] : pageChords\(bindingsRef\.current, ACTIONS, \(id\) => actionRegistry\.state\(id\)\.ok\)/)
    // After every render, and sent only when it differs
    expect(pageKeys).toMatch(/if \(text === pageKeysSent\.current\) return\s*pageKeysSent\.current = text\s*window\.api\.keys\.forPages\(chords\)\s*\}\)\n/)
    expect(pageKeys).toMatch(/window\.api\.on\('keys:fromPage', \(chord\) => \{\s*if \(modalOpenRef\.current \|\| isConfirmOpen\(\)\) return/)
    expect(pageKeys).toContain('const spec = pageKeyAction(bindingsRef.current, chord, ACTIONS)')
    expect(pageKeys).toContain("if (spec && keyDecision(spec, PAGE_FOCUS, actionRegistry.state(spec.id).ok) === 'run') actionRegistry.run(spec.id)")
    expect(pageKeys).not.toMatch(/action === '/)
  })

  it('registers a delegate for every action in ACTIONS under the core owner', () => {
    expect(src).toMatch(/ACTIONS\.map\(\(a\) =>\s*actionRegistry\.register\('core', a\.id,/)
    expect(src).toMatch(/const actionImplRef = useRef<Record<ActionId, ActionHandler> \| null>\(null\)/)
    expect(src).toMatch(/actionImplRef\.current = \{/)
  })

  it('treats an open palette as a modal, and closes it before running the chosen action', () => {
    expect(src).toMatch(/modalOpenRef\.current = modalOpenRef\.current \|\| paletteOpen !== null \|\|/)
    expect(src).toMatch(/onRun=\{\(id\) => \{\s*setPaletteOpen\(null\)\s*actionRegistry\.run\(id\)/)
  })

  // A menu left open would stay drawn over the palette's backdrop (a tab's menu sits above it) and act on the workbench.
  it('closes the tab menu and the run configuration menu as the palette opens', () => {
    expect(src).toMatch(/const openPalette = \(query: PaletteStart\): void => \{[\s\S]*?setTabMenu\(null\)\s*setRunMenuOpen\(false\)\s*setPaletteOpen\(\{ query \}\)/)
    expect(src).toMatch(/'palette\.open': \{ run: \(\) => openPalette\('>'\) \}/)
  })

  // W2a: Ctrl+P is the same box on the explorer's project's files. With no project it still opens, and the box says why it
  // is empty (review M7): a key that does nothing explains nothing.
  it('goes to a file through the palette opened on files, with or without a project', () => {
    expect(src).toMatch(/'file\.quickOpen': \{ run: \(\) => openPalette\(''\) \}/)
  })

  // W2b: Ctrl+Shift+F is the same box on text in the project's files, behind a leading %.
  it('finds in files through the palette opened on text', () => {
    expect(src).toMatch(/'search\.text': \{ run: \(\) => openPalette\('%'\) \}/)
    expect(src).toMatch(/const openPalette = \(query: PaletteStart\): void =>/)
  })

  // A line from text search opens in the editor at the match, whatever the file is (an SVG's text is what matched).
  it('opens a chosen line in the editor at its line and column, closing the palette first', () => {
    expect(src).toMatch(/onOpenAt=\{\(path, at\) => \{\s*setPaletteOpen\(null\)\s*(?:\/\/[^\n]*\n\s*)?openFile\(path, at\)/)
  })

  // W4: the active pane's editor selection goes to an agent after a preview, pasted into its input and never submitted.
  it('sends the active editor selection through a preview, into a fitting session, unsubmitted', () => {
    expect(src).toMatch(/'context\.attachSelection': \{\s*blockedBy: \(\) =>\s*workspaceFeaturesRef\.current\?\.contextBridge !== true \? 'action\.blocked\.featureOff' : activeEditorSelection\(\) \? null : 'action\.blocked\.noSelection',\s*run: \(\) => openSelectionContext\(\)/)
    expect(src).toMatch(/const paneId = activePaneIdRef\.current\s*const view = paneId \? mdViews\[paneId\] : undefined/)
    expect(src).toMatch(/sessionsRef\.current\s*\.filter\(\(s\) => sessionFits\(ref, \{ cwd: s\.cwd, alive: s\.status !== 'exited' \}\)\)/)
    const attach = src.slice(src.indexOf('const attachContext = '), src.indexOf('const attachContext = ') + 2500)
    // Final review I3: the file is read again at attach, whatever the buffer or the watcher saw
    expect(attach).toMatch(/const disk = await window\.api\.files\.read\(p\.ref\.path\)/)
    expect(attach).toMatch(/contentRevision\(toLf\(disk\.content\)\) !== p\.ref\.revision\) return 'changed'/)
    // Final review I5: a terminal without bracketed paste does not take several lines
    expect(attach).toMatch(/!sessionBus\.canPaste\(sessionId, p\.text\)\) return 'notReady'/)
    // Final review M5: what is said is what happened
    expect(attach).toMatch(/const landed = sessionBus\.pasteInto\(sessionId, p\.text\)\s*toast\.info\(t\(landed \? 'context\.preview\.attached' : 'context\.preview\.notPasted', \{ name: s\.title \}\)\)/)
    expect(attach).toMatch(/isWaitingOnDialog\(screen\)\) return 'waiting'/)
    expect(attach).toMatch(/sessionBus\.pasteInto\(sessionId, p\.text\)/)
    expect(attach).not.toMatch(/pasteAndSubmit|submitInto/)
    expect(src).toMatch(/modalOpenRef\.current = modalOpenRef\.current \|\| paletteOpen !== null \|\| contextPreview !== null \|\|/)
    expect(src).toMatch(/account: accounts\.find\(\(a\) => a\.id === s\.accountId\)\?\.label \?\? s\.accountId/)
    // Final review M7: a session an agent or Astera started is offered last and marked, never the default
    expect(src).toMatch(/\.sort\(\(a, b\) => Number\(a\.startedBy === 'agent'\) - Number\(b\.startedBy === 'agent'\)\)/)
    expect(src).toMatch(/agent: s\.startedBy === 'agent'/)
    expect(src).toMatch(/chat: sessionKindOf\(s\) === 'chat'/)
    // Final review M8: the agent is told of unsaved edits, and the person that only the main selection goes
    expect(src).toMatch(/contextText\(made\.ref, made\.excerpt, made\.language, \{ dirty: made\.dirty \}\)/)
    expect(src).toMatch(/mainOnly: sel\.view\.state\.selection\.ranges\.length > 1/)
  })

  // Review M1: read once as the palette opens, in the handler, so a remount on the other list keeps it.
  it('reads where focus was as the palette opens from closed, and hands it to the box', () => {
    expect(src).toMatch(/if \(paletteOpen === null\) paletteRestoreRef\.current = document\.activeElement as HTMLElement \| null/)
    expect(src).toMatch(/restoreTo=\{paletteRestoreRef\.current\}/)
  })

  // The key remounts the box when it is reopened on the other list (going to a file chosen from the actions list).
  it("gives the palette the query it opens with, the explorer's project, and a file opener that closes it first", () => {
    expect(src).toMatch(/<CommandPalette\s+key=\{paletteOpen\.query\}\s+initialQuery=\{paletteOpen\.query\}\s+projectRoot=\{currentProject\}/)
    // The explorer's own opener: an image or a video goes to the media viewer, as a click in the explorer sends it
    expect(src).toMatch(/onOpenFile=\{\(path\) => \{\s*setPaletteOpen\(null\)\s*(?:\/\/[^\n]*\n\s*)?openProjectFile\(path\)/)
    expect(src).toMatch(/const \[paletteOpen, setPaletteOpen\] = useState<\{ query: PaletteStart \} \| null>\(null\)/)
    expect(src).toMatch(/type PaletteStart = '>' \| '' \| '%'/)
  })

  // Every dialog with a backdrop holds the shortcuts and the palette off the workbench behind it. These three had been
  // left out of the guard.
  it('counts the update gate, the remote sessions dialog and the first-run question as modals', () => {
    expect(src).toMatch(/remoteDialog !== null \|\| campaign\?\.mode === 'block' \|\| \(firstRunAsked === false && accounts\.length > 0\)/)
  })

  // The handlers are rebuilt every render, so nothing they call needs a ref against a stale closure any more.
  it('keeps no ref that existed only for the old listener', () => {
    expect(src).not.toMatch(/(splitActiveRef|cliRef|runStartRef|runStopSelectionRef|runRerunSelectedRef)/)
  })

  // Phase 2 step 3 (ADR-007, ADR-008): a plugin's commands are read from the Host's list each time the palette opens,
  // registered under the plugin as owner and their contribution key as id, listed beside the core actions with the
  // plugin's name, and run through the registry like them.
  it('lists and runs the commands plugins contribute through the registry', () => {
    const load = src.slice(src.indexOf('// The commands plugins contribute, read each time the palette opens'))
    expect(load).toMatch(/if \(paletteOpen === null\) return[\s\S]*?window\.api\.plugins\s*\.list\(\)[\s\S]*?if \(current\) applyPluginCommands\(r\.ok \? panelCommands\(pluginRowsOf\(r\.body\)\) : \[\]\)/)
    // Screen check: registered in an effect, after the render that drew the palette's rows, every plugin row read the
    // registry before its handler was there and stayed blocked. The registry has them before the rows are drawn.
    expect(src).toMatch(
      /const applyPluginCommands = \(cmds: PanelCommand\[\]\): void => \{\s*for \(const dispose of pluginDisposersRef\.current\) dispose\(\)\s*pluginDisposersRef\.current = cmds\.map\(\(c\) =>\s*actionRegistry\.register\(c\.pluginId, c\.key, \{ run: \(\) => openPluginPanelRef\.current\(c\) \}\)\s*\)\s*setPluginCommands\(cmds\)/
    )
    expect(src).not.toMatch(/pluginCommands\.map\(\(c\) =>\s*actionRegistry\.register/)
    expect(src).toMatch(/actionIds=\{\[\.\.\.ACTIONS\.map\(\(a\) => a\.id\), \.\.\.pluginCommands\.map\(\(c\) => c\.key\)\]\}/)
    expect(src).toMatch(/\.\.\.pluginCommands\.map\(\(c\) => \{\s*const state = actionRegistry\.state\(c\.key\)\s*return \{ id: c\.key, title: c\.title, source: c\.pluginName, blocked: state\.ok \? null : state\.reason \}/)
  })

  // A plugin tab is never a session: closing it drops its record and its tab, before the session fallthrough
  it('closes a plugin panel tab without reaching closeSession', () => {
    const close = src.slice(src.indexOf('const closeWorkbenchTab = (tabId: string): void => {'), src.indexOf('closeWorkbenchTabRef.current = closeWorkbenchTab'))
    expect(close).toMatch(/if \(ref\.kind === 'plugin'\) \{\s*(?:\/\/[^\n]*\n\s*)*setPluginTabs\(\(prev\) => prev\.filter\(\(x\) => x\.id !== tabId\)\)\s*setPluginNonces\([^\n]*\)\s*dropTabFromTree\(tabId\)\s*return\s*\}/)
    expect(close.indexOf("ref.kind === 'plugin'")).toBeLessThan(close.indexOf('closeSession(ref.id)'))
  })

  it('opens a plugin panel in its tab, recorded with the project it was opened in', () => {
    expect(src).toMatch(/const openPluginPanel = \(c: \{ pluginId: string; panelId: string; panelTitle: string; pluginName: string; projectRoot\?: string \}\): void => \{\s*const id = pluginTab\(c\.pluginId, c\.panelId\)\s*releaseTab\(id\)/)
    // Screen check: the tab took the command's title; it is the panel's. A waiting agent call opens it in the call's
    // project (plugin agent tools screen check), by the one rule for a tab's project (lib/pluginRemote.ts tabProject)
    expect(src).toMatch(/\{ id, pluginId: c\.pluginId, panelId: c\.panelId, title: c\.panelTitle, pluginName: c\.pluginName, projectRoot: tabProject\(undefined, c\.projectRoot, inView\) \}/)
    expect(src).toMatch(/placePluginTab\(layoutRef\.current, c\.pluginId, c\.panelId, \{ activePaneId: activePaneIdRef\.current \}\)/)
    expect(src).toMatch(/const inView = panelProject\(currentProject, pluginRemoteView\)/)
    expect(src).toMatch(/openPluginPanelRef\.current = openPluginPanel/)
  })

  // Plugin results in tabs: what a person picks in a plugin's sidebar view opens as a tab its panel asked for
  it('opens the tab a panel asks for, without asking one whose page is loaded to load again', () => {
    const open = src.slice(src.indexOf('const openPanelTab = '), src.indexOf('openPanelTabRef.current = openPanelTab'))
    expect(open).toMatch(/const id = pluginTab\(m\.pluginId, m\.panelId, m\.key\)\s*releaseTab\(id\)\s*setPluginTabs\(\(prev\) => openedPanelTab\(prev, m\)\)\s*if \(!m\.live\) setPluginNonces\(/)
    expect(open).toMatch(/placePluginTab\(layoutRef\.current, m\.pluginId, m\.panelId, \{ activePaneId: activePaneIdRef\.current \}, m\.key\)/)
    expect(src).toContain("window.api.on('plugins:panel-open', (m) => openPanelTabRef.current(m))")
    expect(src).toContain("window.api.on('plugins:panel-update', (m) => setPluginTabs((prev) => changedPanelTab(prev, m)))")
  })

  it('draws a plugin’s sidebar view as the sidebar’s, with a button for its tab', () => {
    expect(src).toMatch(/<SidebarPluginHead[\s\S]*?onOpenTab=\{\(\) => openPluginPanel\(\{ \.\.\.shownPluginView, panelTitle:/)
    expect(src).toContain('place={IN_SIDEBAR}')
  })
})

// Final review fixes for plugin commands and tabs
describe('plugin commands and tabs, final review', () => {
  // I1, M4: running the command again retries a tab that is not showing its page, and brings its record up to date
  it('bumps the tab’s retry nonce and refreshes its record when the command runs again', () => {
    const open = src.slice(src.indexOf('const openPluginPanel = '), src.indexOf('openPluginPanelRef.current = openPluginPanel'))
    expect(open).toMatch(/setPluginNonces\(\(prev\) => \(\{ \.\.\.prev, \[id\]: \(prev\[id\] \?\? 0\) \+ 1 \}\)\)/)
    expect(open).toMatch(/\{ \.\.\.x, title: c\.panelTitle, pluginName: c\.pluginName, projectRoot: tabProject\(x\.projectRoot, c\.projectRoot, inView\) \}/)
    const close = src.slice(src.indexOf("if (ref.kind === 'plugin') {"), src.indexOf('if (isRemoteSessionKey(ref.id)) {'))
    expect(close).toMatch(/setPluginNonces\(\(\{ \[tabId\]: _n, \.\.\.rest \}\) => rest\)/)
    expect(src).toMatch(/pluginNonces=\{pluginNonces\}/)
  })

  // M1: Ctrl+W closes a plugin's panel tab, a page as a browser tab is
  // Git panel design §6: a Git diff tab closes the same way
  it('lets Ctrl+W close a plugin tab', () => {
    expect(src).toMatch(/activeTab\?\.kind === 'kube' \|\| activeTab\?\.kind === 'plugin' \|\| activeTab\?\.kind === 'git'\s*\? activeTabId/)
  })

  // M3: a list that cannot be read (the Host stopped, or did not answer) takes the plugins' commands down with it
  it('drops the plugin commands when the Host cannot list plugins', () => {
    const load = src.slice(src.indexOf('// The commands plugins contribute, read each time the palette opens'))
    expect(load).toMatch(/if \(current\) applyPluginCommands\(r\.ok \? panelCommands\(pluginRowsOf\(r\.body\)\) : \[\]\)/)
    expect(load).toMatch(/\.catch\(\(\) => \{\s*if \(current\) applyPluginCommands\(\[\]\)\s*\}\)/)
  })
})
