import { useEffect, useRef, useState } from 'react'
import { pollFileIndex, type FileIndexAnswer, type FileIndexState } from '../lib/fileIndexPoll'
import type { ServerSource } from '../lib/serverSource'
import type { QuickOpenFiles } from './useQuickOpenFiles'

/** The composer's and the local Quick Open's pace while a first walk lists (useQuickOpenFiles). */
const POLL_MS = 400

/** One ask of a server project's files by name (`files-find`). `first` asks the Runtime to walk the project again, as
 *  the local Quick Open does on its first ask for a project. A failure rejects, so the polling stops; its code is kept
 *  on the error, so a Runtime that cannot find by name (`RUNTIME_CAPABILITY_MISSING`) can be told apart. */
export function findAsk(source: ServerSource, query: string, first: boolean): () => Promise<FileIndexAnswer> {
  return async () => {
    const a = await source.find(query, first)
    if (a.ok) return a.value
    throw Object.assign(new Error(a.failure.message || a.failure.code), { code: a.failure.code })
  }
}

type Answered = FileIndexState & { answeredFor: string | null; update: boolean }
const NONE: Answered = { paths: [], indexing: false, unavailable: false, answeredFor: null, update: false }

/**
 * Quick Open on a server project (remote workspace screens design §2.6): the files matching `text`, relative to the
 * project with `/`, asked again while the Runtime's first walk lists, as useQuickOpenFiles does locally. An empty box asks
 * nothing (the Runtime refuses an empty query) and answers no rows. `update`: the Runtime is older than files-find.
 */
export function useServerQuickOpen(source: ServerSource | null, text: string, enabled: boolean): QuickOpenFiles & { update: boolean } {
  const [files, setFiles] = useState<Answered>(NONE)
  const refreshedFor = useRef<string | null>(null)
  const rootKey = source ? `${source.root.runtimeId}:${source.root.projectId}` : null
  const key = `${rootKey}\n${text}`
  useEffect(() => {
    if (!enabled || !source || rootKey === null) {
      setFiles(NONE)
      return
    }
    if (text.trim() === '') {
      setFiles({ ...NONE, answeredFor: key })
      return
    }
    let first = refreshedFor.current !== rootKey
    refreshedFor.current = rootKey
    let code: unknown = null
    return pollFileIndex(
      () => {
        const asked = findAsk(source, text, first)().catch((err: unknown) => {
          code = (err as { code?: unknown }).code
          throw err
        })
        first = false
        return asked
      },
      (s) => setFiles({ ...s, answeredFor: key, update: false }),
      () => setFiles({ paths: [], indexing: false, unavailable: code !== 'RUNTIME_CAPABILITY_MISSING', answeredFor: key, update: code === 'RUNTIME_CAPABILITY_MISSING' }),
      { pollMs: POLL_MS }
    )
    // The source is made again only when its root changes (App's memo), which rootKey follows
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey, text, enabled])
  return {
    paths: files.paths,
    indexing: files.indexing,
    unavailable: files.unavailable,
    ...(files.truncated ? { truncated: true as const } : {}),
    current: enabled && source !== null && files.answeredFor === key,
    update: files.update
  }
}
