// What the computer's answers are read with. Nothing of an answer is trusted to have the shape it should: a value that is not
// what it is taken for is left out, and a row without what makes it one.
import { isRecord } from './wire'

export const text = (v: unknown): v is string => typeof v === 'string'
export const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
export const oneOf = <T extends string>(v: unknown, all: readonly T[], other: T): T => (all.includes(v as T) ? (v as T) : other)
/** Those of a row's values that are texts. */
export const textsOf = <K extends string>(v: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> =>
  Object.fromEntries(keys.flatMap((k) => (text(v[k]) ? [[k, v[k]]] : []))) as Partial<Record<K, string>>
/** Those that are numbers. */
export const numbersOf = <K extends string>(v: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, number>> =>
  Object.fromEntries(keys.flatMap((k) => (typeof v[k] === 'number' ? [[k, v[k]]] : []))) as Partial<Record<K, number>>
/** A list by its rows: one that is wrong is left out, and what is no list is null. */
export const rows =
  <T>(row: (v: Record<string, unknown>) => T | null) =>
  (body: unknown): T[] | null =>
    Array.isArray(body) ? body.flatMap((v) => (isRecord(v) && text(v.id) ? (row(v) ?? []) : [])) : null
