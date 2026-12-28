// What a paired computer reads of the language servers (server language servers design §5.2): the latest report per file
// and every server's state, as the manager pushes them, and a waiting read that answers as soon as anything under the
// asking computer's roots changes past its cursor, or after its wait. An answer lists every file under those roots, not
// only what changed, so a computer that missed one keeps nothing stale; each is marked against the file on disk (gone:
// `missing`, newer than its problems: `changed`), as main marks this PC's. The cursor counts every report and state
// change; one the store never gave (a Host that started again) answers at once.
import { foldPathCase } from '../../core/files/paths'
import { isPathWithin } from '../../core/files/tree'
import type { LspFileDiagnostics, LspServerStatus } from '../../core/lsp/model'
import { changedAfter } from '../../core/lsp/stale'

export type StoredFile = LspFileDiagnostics & { stale?: 'changed' | 'missing' }

export interface LspProblemStore {
  files(f: readonly LspFileDiagnostics[]): void
  servers(s: readonly LspServerStatus[]): void
  /** Answers at once when anything under `roots` changed after `cursor` (or `cursor` is unknown), else when it does,
   *  else after `wait` ms; `signal` ends it early with the same answer shape. */
  wait(o: { cursor?: number; roots: readonly string[]; wait: number; signal?: AbortSignal }): Promise<{ cursor: number; files: StoredFile[]; servers: LspServerStatus[] }>
}

type Timer = { cancel(): void }

export function createLspProblemStore(d: {
  stat(abs: string): Promise<{ mtimeMs: number } | null>
  platform: string
  setTimer?: (fn: () => void, ms: number) => Timer
}): LspProblemStore {
  const setTimer =
    d.setTimer ??
    ((fn: () => void, ms: number): Timer => {
      const t = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(t) }
    })
  const fold = (p: string): string => foldPathCase(p, d.platform)
  const reports = new Map<string, LspFileDiagnostics>()
  let states: LspServerStatus[] = []
  let seq = 0
  /** The last change under each root, by folded root. */
  const rootSeq = new Map<string, number>()
  const waiters = new Set<{ roots: string[]; wake(): void }>()

  const under = (roots: readonly string[], p: string): boolean => roots.some((r) => isPathWithin(r, p, d.platform))
  const changedSince = (cursor: number, roots: readonly string[]): boolean => roots.some((r) => (rootSeq.get(fold(r)) ?? 0) > cursor)
  const touched = (roots: Iterable<string>): void => {
    const folded = new Set<string>()
    for (const r of roots) {
      rootSeq.set(fold(r), seq)
      folded.add(fold(r))
    }
    for (const w of [...waiters]) if (w.roots.some((r) => folded.has(fold(r)))) w.wake()
  }
  const answer = async (roots: readonly string[]): Promise<{ cursor: number; files: StoredFile[]; servers: LspServerStatus[] }> => {
    const cursor = seq
    const mine = [...reports.values()].filter((f) => under(roots, f.path))
    const files = await Promise.all(
      mine.map(async (f): Promise<StoredFile> => {
        const st = await d.stat(f.path)
        if (!st) return { ...f, stale: 'missing' }
        return changedAfter(st, f.producedAt) ? { ...f, stale: 'changed' } : { ...f }
      })
    )
    const folded = new Set(roots.map(fold))
    return { cursor, files, servers: states.filter((s) => folded.has(fold(s.root))) }
  }

  return {
    files(list) {
      if (list.length === 0) return
      seq++
      for (const f of list) {
        if (f.problems.length === 0 && f.skipped === undefined) reports.delete(fold(f.path))
        else reports.set(fold(f.path), { ...f })
      }
      touched(list.map((f) => f.root))
    },
    servers(list) {
      seq++
      const roots = new Set([...states.map((s) => s.root), ...list.map((s) => s.root)])
      states = [...list]
      touched(roots)
    },
    async wait(o) {
      const known = o.cursor !== undefined && o.cursor <= seq
      if (!known || changedSince(o.cursor as number, o.roots) || o.wait <= 0 || o.signal?.aborted) return answer(o.roots)
      await new Promise<void>((resolve) => {
        let timer: Timer | null = null
        const w = {
          roots: [...o.roots],
          wake: () => {
            waiters.delete(w)
            timer?.cancel()
            o.signal?.removeEventListener('abort', w.wake)
            resolve()
          }
        }
        waiters.add(w)
        timer = setTimer(w.wake, o.wait)
        o.signal?.addEventListener('abort', w.wake)
      })
      return answer(o.roots)
    }
  }
}
