// A server run's console (server runs design §5.5): the run's pty streamed by main under `<runtimeId>:<runId>` the way a
// server terminal tab's is (main/remote/remoteStreams.ts), drawn from a checkpoint; once the server no longer keeps the
// stream (the run ended long ago) its kept tail, and once it does not know the run either (its Astera restarted) a line
// saying so, unless the run had ended before that. Keys and sizes go as consoles commands, none from a read-only pairing; a link names a path in the project.
import { remoteSessionKey } from '../../../core/panes/tabId'
import { goneOutcome, InputCoalescer } from './remoteSessions'
import type * as sessionBus from './sessionBus'
import type { RunConsoleSource } from './runConsoleSource'

/** How long after a stream the server may give back it is asked for again. */
const RETRY_MS = 2_000

type Call = (runtimeId: string, cmd: string, args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

/** What a server run's source is keyed by: the console connects again when the run's pty or the pairing's reach moves. */
export const serverRunSourceKey = (a: { runtimeId: string; runId: string; ptyId: string | null; readOnly: boolean }): string =>
  `${remoteSessionKey(a.runtimeId, a.runId)}:${a.ptyId ?? ''}:${a.readOnly ? 'r' : 'w'}`

export function serverRunSource(a: {
  runtimeId: string
  runId: string
  ptyId: string | null
  readOnly: boolean
  /** Whether the run is known to have ended by itself or by a stop, read when it is needed. */
  endedItself(): boolean
  call: Call
  bus: Pick<typeof sessionBus, 'onReset' | 'attach' | 'discard'>
  api: Pick<Window['api']['remoteSessions'], 'attach' | 'detach'>
  on: Window['api']['on']
  t: (key: 'serverRun.endedWithHost') => string
}): RunConsoleSource {
  const key = remoteSessionKey(a.runtimeId, a.runId)
  const input = new InputCoalescer((data) => a.call(a.runtimeId, 'consoles-input', { id: a.runId, data }), { dropAfterFailure: true })
  return {
    key: serverRunSourceKey(a),
    connect: (h) => {
      let disposed = false
      let exited = false
      let retry: ReturnType<typeof setTimeout> | undefined
      /** The run's kept tail, or the line that the server's Astera ended it. */
      const tail = async (): Promise<void> => {
        const r = await a.call(a.runtimeId, 'consoles-output', { id: a.runId }).catch(() => null)
        if (disposed) return
        if (r?.status === 200) {
          const text = (r.body as { text?: unknown }).text
          h.reset(typeof text === 'string' ? text : '')
        } else if (r?.status === 404 && !a.endedItself()) h.ended?.(a.t('serverRun.endedWithHost'))
      }
      if (a.ptyId === null) {
        void tail()
        return () => {
          disposed = true
        }
      }
      const ptyId = a.ptyId
      const offReset = a.bus.onReset(key, (c) => {
        if (c.exitCode !== undefined) exited = true
        h.reset(c.state + c.pending)
      })
      const detachOutput = a.bus.attach(key, (d) => h.data(d))
      const attach = (): void => void a.api.attach(a.runtimeId, a.runId, ptyId)
      const offExit = a.on('session:remote-exit', (e) => {
        if (e.sessionId === key) exited = true
      })
      const offGone = a.on('session:remote-gone', (e) => {
        if (e.sessionId !== key) return
        const outcome = goneOutcome(e.code, { ended: false })
        if (outcome === 'final') {
          void tail()
          return
        }
        // An ended run's stream given back is the run gone from the stream: its tail is what is left to show
        if (exited) {
          void tail()
          return
        }
        clearTimeout(retry)
        retry = setTimeout(() => {
          void a.api.detach(key).then(() => !disposed && attach())
        }, RETRY_MS)
      })
      attach()
      return () => {
        disposed = true
        clearTimeout(retry)
        offReset()
        detachOutput()
        offExit()
        offGone()
        void a.api.detach(key)
        a.bus.discard(key)
      }
    },
    write: (data) => {
      if (!a.readOnly) input.push(data)
    },
    resize: (cols, rows) => {
      if (!a.readOnly) void a.call(a.runtimeId, 'consoles-resize', { id: a.runId, cols, rows }).catch(() => null)
    },
    resolveLink: async (target) => {
      const r = await a.call(a.runtimeId, 'consoles-link', { id: a.runId, target }).catch(() => null)
      const rel = r?.status === 200 ? (r.body as { rel?: unknown }).rel : null
      return typeof rel === 'string' ? rel : null
    }
  }
}
