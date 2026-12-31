// What the person chose for this app. It is the phone's own, not of a computer.
import type { Language } from '../words'

export interface Prefs {
  theme: 'system' | 'light' | 'dark'
  language: 'system' | Language
  /** The computer whose lists the tabs show; null until one was chosen. */
  computer: string | null
  /** The app asks who holds the phone, where the phone can. */
  lock: boolean
  /** Whether they want to be told was asked. */
  asked: boolean
  /** The person wants to be told. It is off until they said so, and what follows is of no use before. */
  notices: boolean
  asks: boolean
  ends: boolean
  replies: boolean
  /** Android keeps the app at work off the screen. */
  hold: boolean
  /** A notice says which work it is of. */
  content: boolean
  /** No notice from the one to the other, each in minutes of the day. */
  quiet: { on: boolean; from: number; to: number }
}
export const THEMES = ['system', 'light', 'dark'] as const satisfies readonly Prefs['theme'][]
export const LANGUAGES = ['system', 'ko', 'en', 'ja', 'es'] as const satisfies readonly Prefs['language'][]

const KEY = 'prefs'
export const NONE: Prefs = {
  theme: 'system', language: 'system', computer: null, lock: true,
  asked: false, notices: false, asks: true, ends: true, replies: true, hold: true, content: false, quiet: { on: false, from: 22 * 60, to: 8 * 60 }
}

const minuteOf = (v: unknown, other: number): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 24 * 60 ? (v as number) : other)
const quietOf = (v: unknown): Prefs['quiet'] => {
  const { on, from, to } = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  return { on: on === true, from: minuteOf(from, NONE.quiet.from), to: minuteOf(to, NONE.quiet.to) }
}

const read = (text: string | null): Prefs => {
  let v: unknown = null
  try {
    v = JSON.parse(text ?? 'null')
  } catch {
    /* what nobody can read is nothing chosen */
  }
  if (typeof v !== 'object' || v === null) return NONE
  const { theme, language, computer, lock, asked, notices, asks, ends, replies, hold, content, quiet } = v as Record<string, unknown>
  return {
    theme: THEMES.find((x) => x === theme) ?? NONE.theme,
    language: LANGUAGES.find((x) => x === language) ?? NONE.language,
    computer: typeof computer === 'string' ? computer : null,
    lock: lock !== false,
    asked: asked === true,
    notices: notices === true,
    asks: asks !== false,
    ends: ends !== false,
    replies: replies !== false,
    hold: hold !== false,
    content: content === true,
    quiet: quietOf(quiet)
  }
}

export interface PrefStore {
  /** Never rejects: the app starts without them. */
  load(): Promise<void>
  now(): Prefs
  /** Shown at once. One that cannot be kept holds until the app ends. */
  set(over: Partial<Prefs>): void
  on(cb: () => void): () => void
}

export function createPrefs(store: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> }): PrefStore {
  let prefs = NONE
  let writes: Promise<unknown> = Promise.resolve()
  const listeners = new Set<() => void>()
  return {
    load: async () => {
      prefs = read(await store.get(KEY).catch(() => null))
    },
    now: () => prefs,
    set: (over) => {
      const next = { ...prefs, ...over }
      if (JSON.stringify(next) === JSON.stringify(prefs)) return
      prefs = next
      writes = writes.then(() => store.set(KEY, JSON.stringify(prefs))).catch(() => {})
      listeners.forEach((cb) => cb())
    },
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}
