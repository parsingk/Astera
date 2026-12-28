import { describe, it, expect } from 'vitest'
import type { PluginRow } from '../../../core/plugins/pluginRows'
import { panelProject, panelRemoteBand, remoteOpenInItems, remoteOpenInLine, tabProject, usesProject } from './pluginRemote'

// Plugin "remote unsupported" marks (design 2026-12-23): while a remote project is in view a plugin's panel is handed no
// project, never this computer's, and the app says so.
const row = (id: string, permissions: string[], fileTypes?: string[], capabilities?: string[]): PluginRow => ({
  id,
  enabled: true,
  status: 'running',
  ui: 'ui/index.html',
  dir: `/p/${id}`,
  permissions,
  displayName: id,
  contributes: { commands: [], panels: [{ id: 'main', title: 'Main', ...(fileTypes ? { fileTypes } : {}) }] },
  ...(capabilities ? { capabilities } : {})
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
  it('not for a plugin whose panel makes no use of the project', () => expect(panelRemoteBand(rows, 'blind', '', true)).toBe(false))
  // Main opens, creates and offers a file only inside the panel's project, shows a waiting agent call only in its project
  // and starts a Job only there (main/plugins/panelGuests.ts): each of these plugins breaks with no project, so each
  // is told why (final review I1: a diagram editor that holds files.read and files.write but not workspace.read)
  it('shows for a plugin that opens or writes the project’s files, or serves agents or Jobs there', () => {
    const more = [row('opens', ['panels.register', 'files.read']), row('writes', ['panels.register', 'files.write']), row('tools', ['panels.register'], undefined, ['agent-tool']), row('jobs', ['panels.register'], undefined, ['job-source'])]
    for (const p of more) expect(panelRemoteBand(more, p.id, '', true)).toBe(true)
  })
  it('not for a plugin gone from the list, or before the list is read', () => {
    expect(panelRemoteBand(rows, 'gone', '', true)).toBe(false)
    expect(panelRemoteBand(null, 'reads', '', true)).toBe(false)
  })
})

// One rule for the band and the Inspector's line, so the two never disagree about a plugin (final review I1)
describe('usesProject', () => {
  it('is a plugin that reads the open project, or opens or writes its files', () => {
    expect(usesProject({ permissions: ['workspace.read'] })).toBe(true)
    expect(usesProject({ permissions: ['files.read'] })).toBe(true)
    expect(usesProject({ permissions: ['panels.register', 'files.write'] })).toBe(true)
  })
  it('is a plugin that serves agents or Jobs in the project', () => {
    expect(usesProject({ permissions: [], capabilities: ['agent-tool'] })).toBe(true)
    expect(usesProject({ permissions: [], capabilities: ['job-source'] })).toBe(true)
  })
  it('is not a plugin that only draws a page, asks the network or hears events', () => {
    expect(usesProject({ permissions: ['panels.register', 'commands.register', 'network.request'] })).toBe(false)
    expect(usesProject({ permissions: [], capabilities: ['event', 'notification', 'completion-check'] })).toBe(false)
    expect(usesProject({ permissions: [] })).toBe(false)
  })
})

// A panel's own tab: what it is opened in (final review I2, I3). A tab with no project is ordinary now, so whoever opens
// it for something of a project (a waiting agent call, a file) must be able to give it that project
describe('tabProject', () => {
  it('keeps the project a tab has', () => expect(tabProject('C:\\a', 'C:\\b', 'C:\\c')).toBe('C:\\a'))
  it('takes the project its opener names when it has none, in a remote view too', () => {
    expect(tabProject('', 'C:\\b', '')).toBe('C:\\b')
    expect(tabProject(undefined, 'C:\\b', 'C:\\c')).toBe('C:\\b')
  })
  it('takes the project in view when nothing names one, none in a remote view', () => {
    expect(tabProject('', undefined, 'C:\\c')).toBe('C:\\c')
    expect(tabProject(undefined, undefined, '')).toBe('')
    expect(tabProject('', undefined, '')).toBe('')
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
  // A remote file's own tab says the same in its menu, where the plugin lines come first and bring no separator of
  // their own (final review, declined 7: the explorer said it and the tab of the same file did not)
  it('is the line alone for a tab’s menu, and nothing for a file no panel opens', () => {
    expect(remoteOpenInLine(rows, '/home/u/proj/docs/a.md', t)).toEqual([expect.objectContaining({ label: 'plugins.openIn.remote', disabled: true, title: 'plugins.openIn.remoteOff' })])
    expect(remoteOpenInLine(rows, '/home/u/proj/a.ts', t)).toEqual([])
    expect(remoteOpenInLine(null, 'a.md', t)).toEqual([])
  })
  it('is nothing for a file no panel opens, a name with no extension, or before the list is read', () => {
    expect(remoteOpenInItems(rows, 'a.ts', t)).toEqual([])
    expect(remoteOpenInItems(rows, 'Makefile', t)).toEqual([])
    expect(remoteOpenInItems(null, 'a.md', t)).toEqual([])
  })
})
