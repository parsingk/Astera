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
  /** `disconnected`: this computer disconnected from it (remote status design §7.8); its projects are not read. */
  note: 'offline' | 'update' | 'disconnected' | null
  projects: Array<{ id: string; name: string; path: string }>
}

/** Whether a paired Runtime serves its files to this app: not one whose last hello was heard without `remote.files`
 *  (every released build), and not one this app does not know. Unheard capabilities are let through: the first call
 *  then says what is missing. */
export const servesFiles = (r: RemoteRuntimeInfo | undefined): boolean =>
  r !== undefined && (r.capabilities === undefined || r.capabilities.includes('remote.files'))

/** What the explorer may offer for a Runtime's project (server file operations design): make, rename, delete and restore
 *  (`ops`), the waiting watch (`watch`, else the old poll) and downloads in pieces (`chunk`); and the Git view's git
 *  commands (`gitWrite`, server Git writes, design Part 2). Unlike servesFiles, a Runtime whose hello was never heard
 *  offers none of them until it is: the actions appear once it answers. */
export const serverCaps = (r: RemoteRuntimeInfo | undefined): { ops: boolean; watch: boolean; chunk: boolean; gitWrite: boolean; lsp: boolean; run: boolean; tests: boolean } => {
  const c = r?.capabilities
  return {
    ops: c?.includes('remote.files-ops') === true,
    watch: c?.includes('remote.files-watch') === true,
    chunk: c?.includes('remote.files-chunk') === true,
    gitWrite: c?.includes('remote.git-write') === true,
    // Server language servers (design §5.2)
    lsp: c?.includes('remote.lsp') === true,
    // Server runs (design §5.3)
    run: c?.includes('remote.run') === true,
    // Server tests (design §5.3)
    tests: c?.includes('remote.tests') === true
  }
}

export function serverSections(
  runtimes: ReadonlyArray<RemoteRuntimeInfo>,
  projects: Readonly<Record<string, ReadonlyArray<ServerProjectRow> | null | undefined>>
): ServerPickerSection[] {
  return runtimes.map((r) => {
    // The list has not heard from a Runtime just connected; its projects answering this run says it is up
    const answered = projects[r.runtimeId] !== undefined && projects[r.runtimeId] !== null
    const cut = r.disconnected === true
    const state = cut || r.offline === true ? 'down' : r.offline === false || answered ? 'up' : 'unknown'
    const note = cut ? 'disconnected' : r.offline === true ? 'offline' : !servesFiles(r) ? 'update' : null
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
