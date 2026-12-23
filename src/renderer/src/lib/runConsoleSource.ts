// Where a run console's output comes from and its keys go (server runs design §5.8): the app's own run over IPC, or a
// server run over its pty's stream and the consoles commands (serverRunSource.ts). RunPanel draws either the same way.
import { createReplayJoin } from './runReplay'

export interface RunConsoleSource {
  /** Changes when the console must connect again (another run, a server run's pty come or gone). */
  key: string
  /** Draws from scratch with `reset`, then streams with `data`; `ended` once, with the line to show. Returns stop. */
  connect(h: { reset(text: string): void; data(chunk: string): void; ended?(note: string): void }): () => void
  write(data: string): void
  resize(cols: number, rows: number): void
  /** A path a link names: what onOpenFile is given (absolute here, relative to the project root on a server). */
  resolveLink(target: string): Promise<string | null>
}

type LocalApi = { run: Pick<Window['api']['run'], 'replay' | 'write' | 'resize' | 'resolveLink'>; on: Window['api']['on'] }

/** The app's own run: the buffered output replayed first, live output that raced it held and written past where the
 *  replay ends (second pass R2-7), keys and sizes to the run, links resolved by main. */
export function localRunSource(runId: string, api: LocalApi = window.api): RunConsoleSource {
  return {
    key: `local:${runId}`,
    connect: (h) => {
      let cancelled = false
      const join = createReplayJoin((s) => h.data(s))
      void api.run.replay(runId).then(
        (r) => {
          if (!cancelled) join.replay(r.text, r.end)
        },
        () => {
          if (!cancelled) join.replay('', 0)
        }
      )
      const off = api.on('run:data', (e) => {
        if (e.runId === runId) join.live(e.data, e.end)
      })
      return () => {
        cancelled = true
        off()
      }
    },
    write: (data) => void api.run.write(runId, data),
    resize: (cols, rows) => void api.run.resize(runId, cols, rows),
    resolveLink: (target) => api.run.resolveLink(runId, target).then((r) => r?.path ?? null, () => null)
  }
}
