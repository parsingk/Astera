import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring is pinned by its text, as
// App.pluginRail.test.ts does. Plugin "remote unsupported" marks (design 2026-12-23, remote workspace spec RW-43): while a
// remote project is in view no plugin panel is handed this computer's project, and the app says the plugin does not work
// there. lib/pluginRemote.ts holds the rules; this pins that every place a panel gets its project goes through them.
// Mutation: hand a panel `currentProject` directly again, drop the band from the sidebar or a tab, or judge the view by
// another rule than the Run tab's, and this fails.
const dir = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(dir, 'App.tsx'), 'utf8')

describe('App.tsx hands a plugin panel no project while a remote project is in view', () => {
  it('judges the view by the Run tab’s rule', () => {
    expect(src).toMatch(/const runServerRoot = [^\n]+\n(?:\s*\/\*\*[^\n]*\n(?:\s*\*[^\n]*\n)*)?\s*const pluginRemoteView = runServerRoot !== null\n/)
  })

  it('the sidebar panel takes its project, its key and its band from the rules', () => {
    expect(src).toContain('const sidebarPanelProject = panelProject(currentProject, pluginRemoteView)')
    const at = src.indexOf('<div className="sidebar-plugin">')
    const area = src.slice(at, src.indexOf('<SidebarSplit', at))
    expect(area).toContain('key={`${shownPluginView.key}|${sidebarPanelProject}`}')
    expect(area).toContain('projectRoot={sidebarPanelProject}')
    expect(area).toContain('remoteBand={panelRemoteBand(pluginRows, shownPluginView.pluginId, sidebarPanelProject, pluginRemoteView)}')
  })

  it('a tab its command opens takes the view’s project only through the rules, and keeps one it was given', () => {
    const at = src.indexOf('const openPluginPanel = (')
    const area = src.slice(at, src.indexOf('openPluginPanelRef.current = openPluginPanel', at))
    expect(area).toContain('const inView = panelProject(currentProject, pluginRemoteView)')
    // A panel opened for a waiting agent call, or for a file, names that one's own project: a new tab opens in it, a
    // remote view or not, and an open tab that had none takes it (final review I2, I3)
    expect(area).toContain('projectRoot: tabProject(undefined, c.projectRoot, inView) }')
    expect(area).toContain('projectRoot: tabProject(x.projectRoot, c.projectRoot, inView) }')
    // This computer's project reaches a tab through that one line alone
    expect(area.match(/currentProject/g)).toHaveLength(1)
  })

  // "Open in <panel>": main offers a file only to a guest whose project holds it, so the tab is opened in the file's own
  // project, never left to the view's (none in a remote view; final review I2)
  it('a file opened in a panel names the file’s own project', () => {
    const at = src.indexOf('const openFileInPanel = (')
    const area = src.slice(at, src.indexOf('/** A plugin panel’s save into a file open in the editor', at))
    expect(area).toContain('openPluginPanel(projectRoot ? { ...p, projectRoot } : p)')
    expect(area).toContain('onSelect: () => openFileInPanel(p, path, projectRoot) }))')
    // The explorer's file by the explorer's rule, a file tab's by its own record
    expect(src).toContain('openWith={(path) => openWithItems(path, explorerProjectOf([path], explorerRoot, currentProject))}')
    expect(src).toContain('const openWith = fileTab ? openWithItems(fileTab.path, fileTab.projectRoot) : ')
  })

  it('a tab with no project wears the band while a remote project is in view', () => {
    const at = src.indexOf('const pluginTabsShown = useMemo(')
    const area = src.slice(at, src.indexOf('\n  )\n', at))
    expect(area).toContain('const remoteBand = panelRemoteBand(pluginRows, p.pluginId, p.projectRoot, pluginRemoteView)')
    expect(area).toContain('[pluginTabs, pluginRows, pluginRemoteView]')
  })

  it('hands no panel this computer’s project directly', () => {
    expect(src).not.toContain("projectRoot={currentProject ?? ''}")
    expect(src).not.toContain("c.projectRoot ?? currentProject ?? ''")
    expect(src).not.toContain("x.projectRoot || (currentProject ?? '')")
    // However it is spelled (final review M5): the one panel App draws itself is the sidebar's, whose markup never names
    // the current project; main is asked for a panel only by PluginPanelTab; and no line that writes or draws a plugin
    // tab names the current project
    expect(src.match(/<PluginPanelTab\b/g)).toHaveLength(1)
    const at = src.indexOf('<div className="sidebar-plugin">')
    expect(src.slice(at, src.indexOf('<SidebarSplit', at))).not.toContain('currentProject')
    expect(src).not.toContain('plugins.preparePanel(')
    expect(src.split('\n').filter((l) => /setPluginTabs|PluginPanelTab|openedPanelTab|changedPanelTab/.test(l) && /\bcurrentProject\b/.test(l))).toEqual([])
  })

  // A tab that has a project keeps it: a file of another project opened in it cannot be taken, and main says so instead
  // of the tab coming forward with nothing in it (final review, declined 12)
  it('says a file opened in a panel is outside the project its tab has open', () => {
    expect(src).toContain("window.api.on('plugins:open-refused', (m) => toast.error(tRef.current('plugins.openIn.outside', { name: m.file.split(/[\\\\/]/).pop() || m.file })))")
  })

  it('a remote file’s tab says plugins cannot open it, where a local file’s tab offers them', () => {
    expect(src).toContain('const serverTab = tabRef?.kind === \'rfile\' ? serverFileTabs.find((f) => f.id === tid) : undefined')
    expect(src).toContain('const openWith = fileTab ? openWithItems(fileTab.path, fileTab.projectRoot) : serverTab ? remoteOpenInLine(pluginRows, serverTab.serverPath, t) : []')
  })

  it('the remote explorer says plugins cannot open its files', () => {
    const at = src.indexOf('<ServerExplorer')
    const area = src.slice(at, src.indexOf('/>', at))
    expect(area).toContain('openWith={(rel) => remoteOpenInItems(pluginRows, rel, t)}')
  })
})
