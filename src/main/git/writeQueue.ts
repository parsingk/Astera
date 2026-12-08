// One Git panel write at a time per repository (design §11.4). A second write of the same work tree waits for the first
// to settle; other repositories run side by side. The panel shows the running write from the events.
import { comparablePath } from '../../core/files/tree'
import type { GitWriteEvent, GitWriteKind } from '../../core/git/panelTypes'

export interface WriteQueue {
  run<T>(root: string, kind: GitWriteKind, job: () => Promise<T>): Promise<T>
}

const noop = (): void => {}

/** `onEvent({ root, kind })` when a job starts, `onEvent({ root, kind: null })` when the root's queue is empty again. */
export function createWriteQueue(onEvent: (e: GitWriteEvent) => void, platform: string = process.platform): WriteQueue {
  const queues = new Map<string, { tail: Promise<void>; pending: number }>()
  return {
    run<T>(root: string, kind: GitWriteKind, job: () => Promise<T>): Promise<T> {
      const key = comparablePath(root, platform)
      const q = queues.get(key) ?? { tail: Promise.resolve(), pending: 0 }
      queues.set(key, q)
      q.pending++
      const result = q.tail.then(() => {
        onEvent({ root, kind })
        return job()
      })
      q.tail = result.then(noop, noop).then(() => {
        if (--q.pending > 0) return
        queues.delete(key)
        onEvent({ root, kind: null })
      })
      return result
    },
  }
}
