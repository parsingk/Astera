// What the person chose for this app. It is the phone's own, not of a computer.
import type { Language } from '../words'

export interface Prefs {
  theme: 'system' | 'light' | 'dark'
  language: 'system' | Language
  /** The computer whose lists the tabs show; null until one was chosen. */
  computer: string | null
  /** The app asks who holds the phone, where the phone can. */
  lock: boolean
}
export const THEMES = ['system', 'light', 'dark'] as const satisfies readonly Prefs['theme'][]
export const LANGUAGES = ['system', 'ko', 'en', 'ja', 'es'] as const satisfies readonly Prefs['language'][]

const KEY = 'prefs'
const NONE: Prefs = { theme: 'system', language: 'system', computer: null, lock: true }

const read = (text: string | null): Prefs => {
  let v: unknown = null
  try {
    v = JSON.parse(text ?? 'null')
  } catch {
    /* what nobody can read is nothing chosen */
  }
  if (typeof v !== 'object' || v === null) return NONE
  const { theme, language, computer, lock } = v as Record<string, unknown>
  return {
    theme: THEMES.find((x) => x === theme) ?? NONE.theme,
    language: LANGUAGES.find((x) => x === language) ?? NONE.language,
    computer: typeof computer === 'string' ? computer : null,
    lock: lock !== false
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
      if (next.theme === prefs.theme && next.language === prefs.language && next.computer === prefs.computer && next.lock === prefs.lock) return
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
