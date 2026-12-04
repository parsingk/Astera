// What each plugin change is doing now (PE-E part 1, spec §6.1 "실제 backend operation 상태와 error를 표시하고 버튼을
// 클릭했다고 성공으로 처리하지 않는다"): an install and a catalog inspect's download each keep a record, read by the app and the
// CLI, and a person may cancel one until it starts placing the copy. The record goes when the work ends, however it ends.

export type ProgressStage = 'downloading' | 'installing-dependencies' | 'copying' | 'committing'

export interface ProgressRecord {
  id: string
  operationId?: string
  stage: ProgressStage
  /** For a download: the bytes so far, and the size when it is known. */
  bytes?: number
  total?: number
  startedAt: number
  /** False once it is placing the copy: from then on it finishes or fails whole. */
  cancellable: boolean
}

/** A change a person cancelled; its message names the plugin. */
export class OperationCancelled extends Error {
  constructor(readonly id: string) {
    super(`${id}: cancelled`)
  }
}

export interface ProgressTracker {
  /** Aborted, with an OperationCancelled, when a person cancels the change while it may still be cancelled. */
  readonly signal: AbortSignal
  stage(s: ProgressStage, o?: { total?: number }): void
  bytes(got: number): void
  /** Removes the record; called however the work ends. */
  end(): void
}

export function createProgress(o: { now: () => number }): {
  begin(id: string, operationId?: string): ProgressTracker
  list(): ProgressRecord[]
  cancel(id: string): 'cancelled' | 'committing' | 'none'
} {
  const live = new Map<object, { record: ProgressRecord; abort: AbortController }>()
  return {
    begin(id, operationId) {
      const token = {}
      const abort = new AbortController()
      const record: ProgressRecord = { id, ...(operationId !== undefined ? { operationId } : {}), stage: 'downloading', startedAt: o.now(), cancellable: true }
      live.set(token, { record, abort })
      return {
        signal: abort.signal,
        stage(s, so) {
          delete record.bytes
          delete record.total
          record.stage = s
          if (so?.total !== undefined) record.total = so.total
          if (s === 'committing') record.cancellable = false
        },
        bytes(got) {
          record.bytes = got
        },
        end() {
          live.delete(token)
        }
      }
    },
    list() {
      return [...live.values()].map((l) => ({ ...l.record }))
    },
    cancel(id) {
      const mine = [...live.values()].filter((l) => l.record.id === id)
      if (mine.length === 0) return 'none'
      const cancellable = mine.filter((l) => l.record.cancellable)
      if (cancellable.length === 0) return 'committing'
      for (const l of cancellable) l.abort.abort(new OperationCancelled(id))
      return 'cancelled'
    }
  }
}
