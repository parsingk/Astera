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
  /** False once it is placing the copy (from then on it finishes or fails whole), or once a cancel was taken. */
  cancellable: boolean
  /** A person's cancel was taken and the work is unwinding (final review minor 2). */
  cancelling?: true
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
  begin(id: string, stage: ProgressStage, operationId?: string): ProgressTracker
  list(): ProgressRecord[]
  cancel(id: string): 'cancelled' | 'cancelling' | 'committing' | 'none'
} {
  const live = new Map<object, { record: ProgressRecord; abort: AbortController }>()
  return {
    begin(id, stage, operationId) {
      const token = {}
      const abort = new AbortController()
      const record: ProgressRecord = { id, ...(operationId !== undefined ? { operationId } : {}), stage, startedAt: o.now(), cancellable: true }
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
      // A change of this plugin being placed wins: nothing of it is cancelled, and the person is told it is being placed
      // (final review minor 6)
      if (mine.some((l) => l.record.stage === 'committing')) return 'committing'
      const cancellable = mine.filter((l) => l.record.cancellable)
      if (cancellable.length === 0) return 'cancelling'
      for (const l of cancellable) {
        l.record.cancellable = false
        l.record.cancelling = true
        l.abort.abort(new OperationCancelled(id))
      }
      return 'cancelled'
    }
  }
}

/** Runs `work` under a record of `id` that starts at `stage`, and ends the record however it ends. A cancel taken while it
 *  could still be cancelled ends it cancelled even when the work had no check left (a download's file still being
 *  written, final review I1): a change that began placing its copy cannot be cancelled, so its result stands. */
export async function track<T>(
  progress: Pick<ReturnType<typeof createProgress>, 'begin'>,
  id: string,
  stage: ProgressStage,
  operationId: string | undefined,
  work: (t: ProgressTracker) => Promise<T>
): Promise<T> {
  const t = progress.begin(id, stage, operationId)
  try {
    const out = await work(t)
    if (t.signal.aborted) throw t.signal.reason
    return out
  } finally {
    t.end()
  }
}
