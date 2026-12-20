// The `files` commands' service as one port (remote files design): the file service and the project's git reads, with
// search over one file index. Built once per process: by the Host's orch (host/orch.ts) and by the app (main/ipc.ts),
// over the index the app's own search already keeps.
import { listFiles, readFile, searchFiles, writeFile } from './remoteFiles'
import type { FileIndex } from './fileIndex'
import { readProjectChanges, readProjectFileDiff } from '../git/projectChanges'

export interface FilesPort {
  list: typeof listFiles
  read: typeof readFile
  write: typeof writeFile
  search(root: string, query: string, o: { dir?: string }): ReturnType<typeof searchFiles>
  changes: typeof readProjectChanges
  diff: typeof readProjectFileDiff
}

export function createFilesPort(index: Pick<FileIndex, 'list'>): FilesPort {
  return {
    list: listFiles,
    read: readFile,
    write: writeFile,
    search: (root, query, o) => searchFiles(root, query, { ...o, index }),
    changes: (root) => readProjectChanges(root),
    diff: (root, fileId) => readProjectFileDiff(root, fileId)
  }
}
