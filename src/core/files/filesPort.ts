// The `files` commands' service as one port (remote files design): the file service and the project's git reads, with
// search over one file index. Built once per process: by the Host's orch (host/orch.ts) and by the app (main/ipc.ts),
// over the index the app's own search already keeps.
//
// Server file operations design: the tree's changes, the watch and the pieces are members too. Each is optional, so a
// port built without them (a test's, or one with no snapshot store) answers 409 NOT_OFFERED for that command; delete,
// history and restore need the snapshot store, which the Host keeps in its profile and the app shares with Local History.
import { findFiles, listFiles, readFile, readImage, searchFiles, writeFile } from './remoteFiles'
import type { FileIndex } from './fileIndex'
import { readProjectChanges, readProjectFileDiff } from '../git/projectChanges'
import { listHistory, makeFolder, removeEntry, renameEntry, restoreEntry, type OpsHistory } from './remoteFileOps'
import { createWatchService, type WatchAnswer, type WatchArgs } from './remoteWatch'
import { readChunk } from './remoteChunk'
import type { Refused } from './remoteFiles'

type Who = { credentials: boolean; folders: boolean }

export interface FilesPort {
  list: typeof listFiles
  read: typeof readFile
  /** One picture for the markdown preview (`files-image`). */
  image: typeof readImage
  write: typeof writeFile
  search(root: string, query: string, o: { dir?: string }): ReturnType<typeof searchFiles>
  /** The project's files by name (`files-find`). */
  find(root: string, query: string, o: { refresh?: boolean; credentials: boolean }): ReturnType<typeof findFiles>
  changes: typeof readProjectChanges
  diff: typeof readProjectFileDiff
  mkdir?(root: string, rel: string, o: Who): ReturnType<typeof makeFolder>
  rename?(root: string, rel: string, to: string, o: Who): ReturnType<typeof renameEntry>
  rm?(root: string, rel: string, o: Who): ReturnType<typeof removeEntry>
  history?(root: string, o: { credentials: boolean }): ReturnType<typeof listHistory>
  restore?(root: string, id: string, o: Who): ReturnType<typeof restoreEntry>
  watch?(root: string, a: WatchArgs, o: { credentials: boolean }): Promise<WatchAnswer | Refused>
  chunk?: typeof readChunk
}

export function createFilesPort(
  index: Pick<FileIndex, 'list' | 'lookup' | 'expire'>,
  o: {
    /** The snapshot store for delete, history and restore: a loaded one, or how to get it loaded on first use (the
     *  Host's, read from its profile only when a delete first needs it). */
    history?: OpsHistory | (() => Promise<OpsHistory>)
  } = {}
): FilesPort {
  // One watch service a port: its count of waiting calls is this process's
  const watches = createWatchService()
  const h = o.history
  const historyOf = h === undefined ? null : typeof h === 'function' ? h : async () => h
  return {
    list: listFiles,
    read: readFile,
    image: readImage,
    write: writeFile,
    search: (root, query, so) => searchFiles(root, query, { ...so, index }),
    find: (root, query, fo) => findFiles(root, query, { ...fo, index }),
    changes: (root) => readProjectChanges(root),
    diff: (root, fileId) => readProjectFileDiff(root, fileId),
    mkdir: (root, rel, w) => makeFolder(root, rel, w),
    rename: (root, rel, to, w) => renameEntry(root, rel, to, w),
    watch: (root, a, w) => watches.watch(root, a, w),
    chunk: readChunk,
    ...(historyOf
      ? {
          rm: async (root: string, rel: string, w: Who) => removeEntry(root, rel, { ...w, history: await historyOf() }),
          history: async (root: string, w: { credentials: boolean }) => listHistory(root, { ...w, history: await historyOf() }),
          restore: async (root: string, id: string, w: Who) => restoreEntry(root, id, { ...w, history: await historyOf() })
        }
      : {})
  }
}
