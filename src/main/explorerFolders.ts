/** IPC for the folders the person opened in the explorer without a session, and the rule the path guard reads them by.
 *  Only main's folder dialog adds a folder: no channel takes a path to add. A folder on the list is allowed by the list
 *  itself, so taking it off the list takes the permission back. */
import path from 'node:path'
import { isPathWithin } from '../core/files/tree'
import type { ExplorerFolder } from '../core/types'
import type { OpenedReposStore } from './git/openedRepos'

type Handle = (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void

export interface ExplorerFolderIpcDeps {
  folders: Pick<OpenedReposStore, 'list' | 'has' | 'add' | 'touch' | 'remove'>
  /** main's folder dialog; null when the person cancels. */
  pickFolder(): Promise<string | null>
  /** Whether a folder is there, asked off the main thread with a time limit: a raw stat on a dead share holds the process. */
  presence(p: string): Promise<'present' | 'missing' | 'unreachable'>
}

function str(v: unknown): string {
  if (typeof v !== 'string' || v === '') throw new Error('explorer: path must be a non-empty string')
  return v
}

/** The listed folder holding `p`, or undefined. */
export function explorerFolderRoot(folders: string[], p: string): string | undefined {
  return folders.find((f) => isPathWithin(f, p))
}

export function registerExplorerFolderIpc(ipcMain: { handle: Handle }, deps: ExplorerFolderIpcDeps): void {
  const { folders } = deps

  ipcMain.handle('explorer.folders', async (): Promise<ExplorerFolder[]> =>
    Promise.all(
      folders.list().map(async (p) => {
        const presence = await deps.presence(p)
        return { path: p, missing: presence === 'missing', unreachable: presence === 'unreachable' }
      })
    ),
  )

  // Takes no argument: the folder is the one the person chose in main's dialog.
  ipcMain.handle('explorer.openFolder', async () => {
    const picked = await deps.pickFolder()
    if (picked === null) return null
    await folders.add(picked)
    return picked
  })

  ipcMain.handle('explorer.forgetFolder', async (_e, p) => {
    const abs = path.resolve(str(p))
    if (!folders.has(abs)) throw new Error('explorer: not an opened folder')
    await folders.remove(abs)
  })

  ipcMain.handle('explorer.useFolder', async (_e, p) => {
    const abs = path.resolve(str(p))
    if (folders.has(abs)) await folders.touch(abs)
  })
}
