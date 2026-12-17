import { describe, it, expect } from 'vitest'
import { changedPanelTab, openedPanelTab, placeOfPluginTab, savedPluginTab } from './pluginTabs'
import type { PluginPanelTabInfo } from '../components/WorkbenchTabs'
import type { PanelOpenMessage } from '../../../core/plugins/panelTabs'

// The tabs a plugin's panel opens for what a person picked in it (plugin results in tabs): what each records
const asked: PanelOpenMessage = {
  pluginId: 'db',
  panelId: 'explorer',
  panelTitle: 'Database',
  pluginName: 'Database Explorer',
  projectRoot: '/p',
  key: 'table:orders',
  title: 'orders',
  hint: 'shop',
  data: '{"table":"orders"}',
  live: false
}
const ID = 'plugin:db:explorer:table%3Aorders'
const TAB: PluginPanelTabInfo = { id: ID, pluginId: 'db', panelId: 'explorer', key: 'table:orders', title: 'orders', hint: 'shop', data: '{"table":"orders"}', pluginName: 'Database Explorer', projectRoot: '/p' }

describe('openedPanelTab', () => {
  it('adds the tab with what it is for', () => {
    expect(openedPanelTab([], asked)).toEqual([TAB])
  })

  it('brings an open one up to date: its name, what it is for, and the project it was asked from', () => {
    const other = { ...TAB, id: 'plugin:db:explorer:b', key: 'b' }
    expect(openedPanelTab([other, TAB], { ...asked, title: 'orders 2', hint: undefined, data: undefined, projectRoot: '/q' })).toEqual([
      other,
      { id: ID, pluginId: 'db', panelId: 'explorer', key: 'table:orders', title: 'orders 2', pluginName: 'Database Explorer', projectRoot: '/q' }
    ])
  })

  it('opens the panel’s own tab under the panel’s title, and leaves an open one in its project', () => {
    const own: PanelOpenMessage = { pluginId: 'db', panelId: 'explorer', panelTitle: 'Database', pluginName: 'Database Explorer', projectRoot: '/p', live: false }
    const tab = { id: 'plugin:db:explorer', pluginId: 'db', panelId: 'explorer', title: 'Database', pluginName: 'Database Explorer', projectRoot: '/p' }
    expect(openedPanelTab([], own)).toEqual([tab])
    expect(openedPanelTab([{ ...tab, projectRoot: '/q' }], own)).toEqual([{ ...tab, projectRoot: '/q' }])
  })

  it('keeps the file a tab was opened for', () => {
    expect(openedPanelTab([], { ...asked, key: 'file:ab', title: 'flow.mmd', hint: undefined, data: undefined, file: '/p/docs/flow.mmd' })[0]).toMatchObject({ key: 'file:ab', file: '/p/docs/flow.mmd' })
  })
})

describe('changedPanelTab', () => {
  it('changes only what the tab said, and takes an empty hint away', () => {
    expect(changedPanelTab([TAB], { pluginId: 'db', panelId: 'explorer', key: 'table:orders', title: 'orders *' })).toEqual([{ ...TAB, title: 'orders *' }])
    const { hint: _h, ...bare } = TAB
    expect(changedPanelTab([TAB], { pluginId: 'db', panelId: 'explorer', key: 'table:orders', hint: '', data: 'null' })).toEqual([{ ...bare, data: 'null' }])
  })

  it('changes nothing for a tab that was closed meanwhile', () => {
    const tabs = [TAB]
    expect(changedPanelTab(tabs, { pluginId: 'db', panelId: 'explorer', key: 'gone', title: 'x' })).toBe(tabs)
  })
})

describe('what is told to main and kept for a restart', () => {
  it('says where a tab is and what for, and saves the same', () => {
    expect(placeOfPluginTab(TAB)).toEqual({ view: 'tab', key: 'table:orders', data: '{"table":"orders"}' })
    expect(savedPluginTab(TAB)).toEqual({ title: 'orders', pluginName: 'Database Explorer', projectRoot: '/p', hint: 'shop', data: '{"table":"orders"}' })
    const own: PluginPanelTabInfo = { id: 'plugin:db:explorer', pluginId: 'db', panelId: 'explorer', title: 'Database', pluginName: 'Database Explorer', projectRoot: '' }
    expect(placeOfPluginTab(own)).toEqual({ view: 'tab' })
    expect(savedPluginTab(own)).toEqual({ title: 'Database', pluginName: 'Database Explorer', projectRoot: '' })
    expect(placeOfPluginTab({ ...TAB, data: undefined, file: '/p/a.mmd' })).toEqual({ view: 'tab', key: 'table:orders', file: '/p/a.mmd' })
    expect(savedPluginTab({ ...TAB, file: '/p/a.mmd' })).toMatchObject({ file: '/p/a.mmd' })
  })
})
