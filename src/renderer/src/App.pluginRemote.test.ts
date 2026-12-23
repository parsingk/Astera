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
    // A panel opened for a waiting agent call names that call's own project, which it keeps in a remote view
    expect(area).toContain('projectRoot: c.projectRoot ?? panelProject(currentProject, pluginRemoteView) }')
    expect(area).toContain('projectRoot: x.projectRoot || panelProject(currentProject, pluginRemoteView) }')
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
  })

  it('the remote explorer says plugins cannot open its files', () => {
    const at = src.indexOf('<ServerExplorer')
    const area = src.slice(at, src.indexOf('/>', at))
    expect(area).toContain('openWith={(rel) => remoteOpenInItems(pluginRows, rel, t)}')
  })
})
