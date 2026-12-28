// The records of plugin panel tabs a panel opened for itself (plugin results in tabs, core/plugins/panelTabs.ts): what the
// window keeps of one when its panel asks for it, when the tab changes itself, and what it tells main and the saved
// layout. The panel's own tab, opened by its command, is App's openPluginPanel.
import { pluginTab } from '../../../core/panes/tabId'
import type { SavedTabs } from '../../../core/panes/savedLayout'
import type { PanelOpenMessage, PanelPlace, PanelUpdateMessage } from '../../../core/plugins/panelTabs'
import type { PluginPanelTabInfo } from '../components/WorkbenchTabs'

/** `tabs` with the tab `m` asks for: a new record, or the open one's brought up to date. A keyed tab takes the project it
 *  was asked from, so it is never left showing another project's thing; the panel's own tab keeps the one it was opened
 *  in, and takes the asker's when it had none, as when its command runs again. What an open tab of the same project
 *  keeps stays (the person may have written in it): its page is told what was asked, by main when it is loaded, with
 *  `asked` when it is not yet. */
export function openedPanelTab(tabs: readonly PluginPanelTabInfo[], m: PanelOpenMessage): PluginPanelTabInfo[] {
  const id = pluginTab(m.pluginId, m.panelId, m.key)
  const had = tabs.find((x) => x.id === id)
  const kept = had?.projectRoot === m.projectRoot ? had.data : undefined
  const data = kept ?? m.data
  const tab: PluginPanelTabInfo = {
    id,
    pluginId: m.pluginId,
    panelId: m.panelId,
    title: m.title ?? m.panelTitle,
    pluginName: m.pluginName,
    projectRoot: m.key === undefined && had ? had.projectRoot || m.projectRoot : m.projectRoot,
    ...(m.key !== undefined ? { key: m.key } : {}),
    ...(m.hint ? { hint: m.hint } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(!m.live && m.data !== undefined && m.data !== data ? { asked: m.data } : {}),
    ...(m.file !== undefined ? { file: m.file } : {})
  }
  return had ? tabs.map((x) => (x === had ? tab : x)) : [...tabs, tab]
}

/** `tabs` with what a keyed tab changed of itself; the same list when it is no longer open. */
export function changedPanelTab(tabs: PluginPanelTabInfo[], m: PanelUpdateMessage): PluginPanelTabInfo[] {
  const id = pluginTab(m.pluginId, m.panelId, m.key)
  if (!tabs.some((x) => x.id === id)) return tabs
  return tabs.map((x) => {
    if (x.id !== id) return x
    const { hint, asked, ...rest } = x
    const now = m.hint ?? hint
    return {
      ...rest,
      ...(now ? { hint: now } : {}),
      ...(m.title !== undefined ? { title: m.title } : {}),
      ...(m.data !== undefined ? { data: m.data } : asked !== undefined ? { asked } : {})
    }
  })
}

/** Where main is told the tab's panel is drawn, and what for. */
export const placeOfPluginTab = (p: PluginPanelTabInfo): PanelPlace => ({
  view: 'tab',
  ...(p.key !== undefined ? { key: p.key } : {}),
  ...(p.data !== undefined ? { data: p.data } : {}),
  ...(p.asked !== undefined ? { asked: p.asked } : {}),
  ...(p.file !== undefined ? { file: p.file } : {})
})

/** What the saved layout keeps of a plugin's tab beside its id. */
export const savedPluginTab = (p: PluginPanelTabInfo): SavedTabs['plugins'][string] => ({
  title: p.title,
  pluginName: p.pluginName,
  projectRoot: p.projectRoot,
  ...(p.hint ? { hint: p.hint } : {}),
  ...(p.data !== undefined ? { data: p.data } : {}),
  ...(p.file !== undefined ? { file: p.file } : {})
})
