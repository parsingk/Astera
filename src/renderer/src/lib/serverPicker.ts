/** The folder picker's server sections (remote workspace screens design §2.3): after this computer's folders, one per
 *  paired Runtime with its name, SSH or direct, its state and its projects. A Runtime that cannot be reached, or whose
 *  last hello lacks `remote.files` (every released build), lists no project and says why in one line. */
import type { RemoteRuntimeInfo } from '../../../core/types'
import type { ServerProjectRow } from './workspaceRoot'

export type ServerPickerSection = {
  runtimeId: string
  name: string
  method: 'ssh' | 'direct'
  state: 'up' | 'down' | 'unknown'
  note: 'offline' | 'update' | null
  projects: Array<{ id: string; name: string; path: string }>
}

/** Whether a paired Runtime serves its files to this app: not one whose last hello was heard without `remote.files`
 *  (every released build), and not one this app does not know. Unheard capabilities are let through: the first call
 *  then says what is missing. */
export const servesFiles = (r: RemoteRuntimeInfo | undefined): boolean =>
  r !== undefined && (r.capabilities === undefined || r.capabilities.includes('remote.files'))

export function serverSections(
  runtimes: ReadonlyArray<RemoteRuntimeInfo>,
  projects: Readonly<Record<string, ReadonlyArray<ServerProjectRow> | null | undefined>>
): ServerPickerSection[] {
  return runtimes.map((r) => {
    // The list has not heard from a Runtime just connected; its projects answering this run says it is up
    const answered = projects[r.runtimeId] !== undefined && projects[r.runtimeId] !== null
    const state = r.offline === true ? 'down' : r.offline === false || answered ? 'up' : 'unknown'
    const note = r.offline === true ? 'offline' : !servesFiles(r) ? 'update' : null
    const rows = note === null ? (projects[r.runtimeId] ?? []) : []
    return {
      runtimeId: r.runtimeId,
      name: r.name,
      method: r.ssh !== undefined ? 'ssh' : 'direct',
      state,
      note,
      projects: rows.flatMap((p) => (p.id === 'unregistered' || p.path === null || p.path === '' ? [] : [{ id: p.id, name: p.name ?? p.id, path: p.path }]))
    }
  })
}
