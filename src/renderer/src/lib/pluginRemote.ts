// Plugin "remote unsupported" marks (design 2026-12-23, remote workspace spec §4.2, RW-43). A plugin's page works with
// this computer's project only: nothing in the plugin API reaches a remote computer's files. So while a remote project is
// in view a panel is handed no project, never this computer's last one, and the app says the plugin does not work there.
// Every place that gives a panel its project goes through here.
import { panelsForFile, type PluginRow } from '../../../core/plugins/pluginRows'
import type { MenuItem } from '../components/ContextMenu'

/** The project a plugin panel is prepared with: none while a remote project is in view. */
export function panelProject(project: string | null | undefined, remoteView: boolean): string {
  return remoteView ? '' : (project ?? '')
}

/** Whether a panel wears the band: a remote project in view, the panel prepared with no project, and its plugin granted
 *  `workspace.read` (one never told the project loses nothing, so it says nothing). */
export function panelRemoteBand(rows: readonly PluginRow[] | null, pluginId: string, project: string, remoteView: boolean): boolean {
  if (!remoteView || project !== '') return false
  return rows?.find((p) => p.id === pluginId)?.permissions.includes('workspace.read') === true
}

/** Whether a plugin gets the Inspector's line: it reads the open project or opens files. */
export function remoteUnsupported(permissions: readonly string[]): boolean {
  return permissions.includes('workspace.read') || permissions.includes('files.read')
}

/** The remote explorer's lines for a file a panel would offer to open on this computer: a separator and one disabled item
 *  saying why, however many panels open it; none otherwise. */
export function remoteOpenInItems(rows: readonly PluginRow[] | null, path: string, t: (key: 'plugins.openIn.remote' | 'plugins.openIn.remoteOff') => string): MenuItem[] {
  if (rows === null || panelsForFile(rows, path).length === 0) return []
  return ['separator', { label: t('plugins.openIn.remote'), onSelect: () => {}, disabled: true, title: t('plugins.openIn.remoteOff') }]
}
