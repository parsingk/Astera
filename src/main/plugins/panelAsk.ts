// What main asks the person for a plugin panel (Plugin Ecosystem PE-B part 1): a new origin, a secret, a file to pick
// or to name, and whether an open editor tab takes a panel's save. Main never waits inside a Host call for a person
// (whose deadline is 15 s): it sends the ask to the window on `plugins:ask`, and the window answers on `plugins.answer`
// by the ask's id. An ask nobody answers, a window that is not there, and an answer of the wrong shape are all null,
// which the caller reads as a refusal.
import type { PanelAnswer, PanelAsk } from '../../core/plugins/broker'

export type { PanelAnswer, PanelAsk }

/** How long a person has for a prompt once it is on screen, how long an ask may wait behind others before it is, and
 *  how long the window has to say whether a tab takes a save. */
const PERSON_MS = 120_000
const QUEUE_MS = 600_000
const EDITOR_MS = 15_000
/** The longest secret value, as the plugin's store keeps it (pluginData SECRET_VALUE_MAX). */
const SECRET_VALUE_MAX = 64 * 1024

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** The answer when it has the shape its kind of ask takes, else null. */
function answerOf(kind: PanelAsk['kind'], a: unknown): PanelAnswer | null {
  if (!isObject(a)) return null
  switch (kind) {
    case 'origin':
      return a.origin === 'read' || a.origin === 'send' || a.origin === 'refuse' || a.origin === 'later' ? { origin: a.origin } : null
    case 'secret': {
      if (a.secret === null) return { secret: null }
      const s = a.secret
      if (!isObject(s) || typeof s.value !== 'string' || s.value === '' || s.value.length > SECRET_VALUE_MAX || !strings(s.origins)) return null
      return { secret: { value: s.value, origins: [...s.origins] } }
    }
    case 'pick':
    case 'create':
      return a.path === null || typeof a.path === 'string' ? { path: a.path } : null
    case 'editorSave':
      return a.editor === 'absent' || a.editor === 'dirty' || a.editor === 'saved' || a.editor === 'failed' ? { editor: a.editor } : null
  }
}

export function createPanelAsker(d: {
  /** Hands the ask to the window; false when there is no window to take it. */
  send: (id: string, ask: PanelAsk) => boolean
  token: () => string
  /** Tells the window an ask timed out, or its panel went, so it takes it off the screen. */
  gone?: (id: string) => void
  /** How long a person has once the ask is on screen. */
  timeoutMs?: number
  /** How long an ask may wait in the window's queue before it is shown. */
  queueMs?: number
}): {
  ask(a: PanelAsk, o?: { signal?: AbortSignal }): Promise<PanelAnswer | null>
  answer(id: unknown, answer: unknown): void
  /** The window put the ask on screen: the person's time starts now (final review I4). */
  shown(id: unknown): void
} {
  const pending = new Map<string, { kind: PanelAsk['kind']; settle: (a: PanelAnswer | null) => void; restart: (ms: number) => void }>()
  return {
    ask(a, o = {}) {
      return new Promise((resolve) => {
        const id = d.token()
        let timer: ReturnType<typeof setTimeout> | undefined
        const end = (answer: PanelAnswer | null, tellWindow: boolean): void => {
          if (!pending.delete(id)) return
          clearTimeout(timer)
          if (tellWindow) d.gone?.(id)
          resolve(answer)
        }
        const restart = (ms: number): void => {
          clearTimeout(timer)
          timer = setTimeout(() => end(null, true), ms)
          timer.unref?.()
        }
        pending.set(id, { kind: a.kind, settle: (answer) => end(answer, false), restart })
        restart(a.kind === 'editorSave' ? Math.min(EDITOR_MS, d.timeoutMs ?? EDITOR_MS) : (d.queueMs ?? QUEUE_MS))
        if (o.signal?.aborted) return end(null, false)
        o.signal?.addEventListener('abort', () => end(null, true), { once: true })
        if (!d.send(id, a)) end({ noWindow: true }, false)
      })
    },
    shown(id) {
      if (typeof id !== 'string') return
      const p = pending.get(id)
      if (p && p.kind !== 'editorSave') p.restart(d.timeoutMs ?? PERSON_MS)
    },
    answer(id, answer) {
      if (typeof id !== 'string') return
      // end() takes it out of the pending ones as it settles
      pending.get(id)?.settle(answerOf(pending.get(id)!.kind, answer))
    }
  }
}

export type PanelAsker = ReturnType<typeof createPanelAsker>
