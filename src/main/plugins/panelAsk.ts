// What main asks the person for a plugin panel (Plugin Ecosystem PE-B part 1): a new origin, a secret, a file to pick
// or to name, and whether an open editor tab takes a panel's save. Main never waits inside a Host call for a person
// (whose deadline is 15 s): it sends the ask to the window on `plugins:ask`, and the window answers on `plugins.answer`
// by the ask's id. An ask nobody answers, a window that is not there, and an answer of the wrong shape are all null,
// which the caller reads as a refusal.
import type { OriginAccess } from '../../core/plugins/broker'

export type PanelAsk =
  | { kind: 'origin'; pluginName: string; origin: string; place: 'public' | 'loopback' | 'private'; need: OriginAccess }
  | { kind: 'secret'; pluginName: string; name: string; label: string; origins: string[] }
  | { kind: 'pick'; pluginName: string; panelTitle: string; root: string; extensions: string[] }
  | { kind: 'create'; pluginName: string; panelTitle: string; root: string; suggestedName: string; extensions: string[] }
  | { kind: 'editorSave'; path: string; text: string }

export type PanelAnswer =
  | { origin: 'read' | 'send' | 'refuse' }
  | { secret: { value: string; origins: string[] } | null }
  | { path: string | null }
  | { editor: 'absent' | 'dirty' | 'saved' | 'failed' }

/** How long a person has for a prompt, and how long the window has to say whether a tab takes a save. */
const PERSON_MS = 120_000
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
      return a.origin === 'read' || a.origin === 'send' || a.origin === 'refuse' ? { origin: a.origin } : null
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
  /** Tells the window an ask timed out, so it takes it off the screen. */
  gone?: (id: string) => void
  timeoutMs?: number
}): { ask(a: PanelAsk): Promise<PanelAnswer | null>; answer(id: unknown, answer: unknown): void } {
  const pending = new Map<string, { kind: PanelAsk['kind']; settle: (a: PanelAnswer | null) => void }>()
  return {
    ask(a) {
      return new Promise((resolve) => {
        const id = d.token()
        const ms = a.kind === 'editorSave' ? Math.min(EDITOR_MS, d.timeoutMs ?? EDITOR_MS) : (d.timeoutMs ?? PERSON_MS)
        const timer = setTimeout(() => {
          if (!pending.delete(id)) return
          d.gone?.(id)
          resolve(null)
        }, ms)
        timer.unref?.()
        pending.set(id, {
          kind: a.kind,
          settle: (answer) => {
            clearTimeout(timer)
            resolve(answer)
          }
        })
        if (!d.send(id, a)) {
          pending.delete(id)
          clearTimeout(timer)
          resolve(null)
        }
      })
    },
    answer(id, answer) {
      if (typeof id !== 'string') return
      const p = pending.get(id)
      if (!p) return
      pending.delete(id)
      p.settle(answerOf(p.kind, answer))
    }
  }
}

export type PanelAsker = ReturnType<typeof createPanelAsker>
