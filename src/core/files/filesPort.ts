// The `files` commands' service as one port (remote files design): the file service and the project's git reads, with
// search over one file index. Built once per process: by the Host's orch (host/orch.ts) and by the app (main/ipc.ts),
// over the index the app's own search already keeps.
import { findFiles, listFiles, readFile, readImage, searchFiles, writeFile } from './remoteFiles'
import type { FileIndex } from './fileIndex'
import { readProjectChanges, readProjectFileDiff } from '../git/projectChanges'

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
}

export function createFilesPort(index: Pick<FileIndex, 'list' | 'lookup' | 'expire'>): FilesPort {
  return {
    list: listFiles,
    read: readFile,
    image: readImage,
    write: writeFile,
    search: (root, query, o) => searchFiles(root, query, { ...o, index }),
    find: (root, query, o) => findFiles(root, query, { ...o, index }),
    changes: (root) => readProjectChanges(root),
    diff: (root, fileId) => readProjectFileDiff(root, fileId)
  }
}
