// The words of the app, by key. A text that is the computer's or an agent's own is never one of them.
import { en } from './en'
import { ko } from './ko'

export type Key = keyof typeof ko
export type Language = 'ko' | 'en'
export type Say = (key: Key, values?: Record<string, string | number>) => string

const CATALOGS: Readonly<Record<Language, Record<Key, string>>> = { ko, en }

export const sayIn =
  (language: Language): Say =>
  (key, values = {}) =>
    CATALOGS[language][key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))

/** The first of the phone's languages that the app has, by its two letters. */
export const languageOf = (codes: ReadonlyArray<string | null>): Language => codes.find((c): c is Language => c !== null && Object.hasOwn(CATALOGS, c)) ?? 'en'
