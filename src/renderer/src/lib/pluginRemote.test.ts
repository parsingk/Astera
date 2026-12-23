import { describe, it, expect } from 'vitest'
import type { PluginRow } from '../../../core/plugins/pluginRows'
import { panelProject, panelRemoteBand, remoteOpenInItems, remoteUnsupported } from './pluginRemote'

// Plugin "remote unsupported" marks (design 2026-12-23): while a remote project is in view a plugin's panel is handed no
// project, never this computer's, and the app says so.
const row = (id: string, permissions: string[], fileTypes?: string[]): PluginRow => ({
  id,
  enabled: true,
  status: 'running',
  ui: 'ui/index.html',
  dir: `/p/${id}`,
  permissions,
  displayName: id,
  contributes: { commands: [], panels: [{ id: 'main', title: 'Main', ...(fileTypes ? { fileTypes } : {}) }] }
})

describe('panelProject', () => {
  it('is the project while a local project is in view', () => expect(panelProject('C:\\p', false)).toBe('C:\\p'))
  it('is none while a remote project is in view, whatever this computer had', () => {
    expect(panelProject('C:\\p', true)).toBe('')
    expect(panelProject(null, true)).toBe('')
  })
  it('is none with no project', () => {
    expect(panelProject(null, false)).toBe('')
    expect(panelProject(undefined, false)).toBe('')
  })
})

describe('panelRemoteBand', () => {
  const rows = [row('reads', ['panels.register', 'workspace.read']), row('blind', ['panels.register'])]
  it('shows for a plugin that reads the open project, with no project, in a remote view', () => expect(panelRemoteBand(rows, 'reads', '', true)).toBe(true))
  it('not in a local view', () => expect(panelRemoteBand(rows, 'reads', '', false)).toBe(false))
  it('not for a panel that has its own project', () => expect(panelRemoteBand(rows, 'reads', 'C:\\p', true)).toBe(false))
  it('not for a plugin never told the project', () => expect(panelRemoteBand(rows, 'blind', '', true)).toBe(false))
  it('not for a plugin gone from the list, or before the list is read', () => {
    expect(panelRemoteBand(rows, 'gone', '', true)).toBe(false)
    expect(panelRemoteBand(null, 'reads', '', true)).toBe(false)
  })
})

describe('remoteUnsupported', () => {
  it('is a plugin that reads the open project or opens files', () => {
    expect(remoteUnsupported(['workspace.read'])).toBe(true)
    expect(remoteUnsupported(['files.read'])).toBe(true)
    expect(remoteUnsupported(['panels.register', 'files.write', 'network.request'])).toBe(false)
    expect(remoteUnsupported([])).toBe(false)
  })
})

describe('remoteOpenInItems', () => {
  const rows = [row('md', ['panels.register', 'files.read'], ['md'])]
  const t = (k: string): string => k
  it('is a separator and one disabled line for a file a panel opens', () => {
    const items = remoteOpenInItems(rows, 'docs/a.md', t)
    expect(items).toHaveLength(2)
    expect(items[0]).toBe('separator')
    expect(items[1]).toMatchObject({ label: 'plugins.openIn.remote', disabled: true, title: 'plugins.openIn.remoteOff' })
  })
  it('is one line however many panels open the file', () => expect(remoteOpenInItems([...rows, row('md2', ['panels.register', 'files.read'], ['md'])], 'a.md', t)).toHaveLength(2))
  it('is nothing for a file no panel opens, a name with no extension, or before the list is read', () => {
    expect(remoteOpenInItems(rows, 'a.ts', t)).toEqual([])
    expect(remoteOpenInItems(rows, 'Makefile', t)).toEqual([])
    expect(remoteOpenInItems(null, 'a.md', t)).toEqual([])
  })
})
