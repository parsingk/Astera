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

/** The permissions and capabilities by which a plugin's panel uses the project it is opened in. Main gives a panel with
 *  no project nothing of these (main/plugins/panelGuests.ts, panelFiles.ts): it is told no project (`workspace.read`); a
 *  file is picked, created, saved or offered only inside the panel's project (`files.read`, `files.write`); a waiting
 *  agent call is shown only in the call's project (`agent-tool`) and a Job starts only in one (`job-source`). */
const PROJECT_PERMISSIONS: readonly string[] = ['workspace.read', 'files.read', 'files.write']
const PROJECT_CAPABILITIES: readonly string[] = ['agent-tool', 'job-source']

/** Whether a plugin's panel uses the project it is opened in, so it breaks when handed none: the one rule behind the band
 *  and the Inspector's line, which must never disagree about a plugin (final review I1). */
export function usesProject(p: { permissions: readonly string[]; capabilities?: readonly string[] }): boolean {
  return p.permissions.some((x) => PROJECT_PERMISSIONS.includes(x)) || (p.capabilities ?? []).some((x) => PROJECT_CAPABILITIES.includes(x))
}

/** Whether a panel wears the band: a remote project in view, the panel prepared with no project, and its plugin one whose
 *  panel uses the project (a page that makes no use of it loses nothing, so the app says nothing). */
export function panelRemoteBand(rows: readonly PluginRow[] | null, pluginId: string, project: string, remoteView: boolean): boolean {
  if (!remoteView || project !== '') return false
  const row = rows?.find((p) => p.id === pluginId)
  return row !== undefined && usesProject(row)
}

/** The project a panel's own tab is opened in: the one it has; else the one its opener names (a waiting agent call's, a
 *  file's to open: that is not the view's project, and holds in a remote view); else the one in view, none in a remote
 *  view (`panelProject`). A tab with no project is ordinary since a remote view hands none, so an opener that names
 *  one must reach it (final review I2, I3). */
export function tabProject(had: string | undefined, named: string | undefined, inView: string): string {
  return had || (named ?? inView)
}

type RemoteOpenInKey = 'plugins.openIn.remote' | 'plugins.openIn.remoteOff'

/** A remote file's line where a panel would offer to open the file on this computer: one disabled item saying why, however
 *  many panels open it; none otherwise. As it is for a remote file's own tab, whose menu puts the plugin lines first. */
export function remoteOpenInLine(rows: readonly PluginRow[] | null, path: string, t: (key: RemoteOpenInKey) => string): MenuItem[] {
  if (rows === null || panelsForFile(rows, path).length === 0) return []
  return [{ label: t('plugins.openIn.remote'), onSelect: () => {}, disabled: true, title: t('plugins.openIn.remoteOff') }]
}

/** The remote explorer's lines for such a file: a separator and that line, at the end of the file's menu. */
export function remoteOpenInItems(rows: readonly PluginRow[] | null, path: string, t: (key: RemoteOpenInKey) => string): MenuItem[] {
  const line = remoteOpenInLine(rows, path, t)
  return line.length === 0 ? [] : ['separator', ...line]
}
