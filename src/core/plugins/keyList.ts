// The official catalog's key list (PE-C, trust root design "Roles and files"): `keys.json`, signed by one of the root
// keys compiled into Astera, names the catalog keys that may sign `index.json`. Its version only grows, its expiry
// bounds how long it is trusted without renewal, and minIndexSequence is where the index floor restarts under it. Pure:
// the signature and whether each key is an Ed25519 key are the Host's (host/plugins/catalogVerify.ts).
import { parseStrictJson } from './strictJson'

export const KEY_LIST_SCHEMA_VERSION = 1
/** The key list is read up to this size. */
export const KEY_LIST_MAX_BYTES = 64 * 1024
export const KEY_LIST_MAX_KEYS = 8
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/
const BASE64 = /^[A-Za-z0-9+/]{16,2048}={0,2}$/

export interface KeyList {
  version: number
  /** When the list stops being trusted, in ms since the epoch. */
  expires: number
  minIndexSequence: number
  catalogKeys: { id: string; publicKey: string }[]
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

/** The key list `text` holds, or every problem with it. */
export function parseKeyList(text: string): { ok: true; list: KeyList } | { ok: false; problems: string[] } {
  const read = parseStrictJson(text)
  if (!read.ok) return { ok: false, problems: [read.problem === 'not JSON' ? 'the key list is not JSON' : `the key list is not read one way only: ${read.problem}`] }
  const raw = read.value
  if (!isObject(raw)) return { ok: false, problems: ['the key list is not a JSON object'] }
  const problems: string[] = []
  if (raw.schemaVersion !== KEY_LIST_SCHEMA_VERSION) problems.push(`schemaVersion ${String(raw.schemaVersion)} is not one this Astera reads (${KEY_LIST_SCHEMA_VERSION})`)
  if (!isCount(raw.version)) problems.push('version must be a whole number of 1 or more')
  if (!isCount(raw.minIndexSequence)) problems.push('minIndexSequence must be a whole number of 1 or more')
  const expires = typeof raw.expires === 'string' ? Date.parse(raw.expires) : NaN
  if (!Number.isFinite(expires)) problems.push('expires must be a date and time')
  const keys: { id: string; publicKey: string }[] = []
  if (!Array.isArray(raw.catalogKeys) || raw.catalogKeys.length === 0 || raw.catalogKeys.length > KEY_LIST_MAX_KEYS)
    problems.push(`catalogKeys must list 1 to ${KEY_LIST_MAX_KEYS} keys`)
  else
    for (const k of raw.catalogKeys) {
      if (!isObject(k) || typeof k.id !== 'string' || !KEY_ID.test(k.id)) {
        problems.push('catalogKeys: a key needs an id of letters, digits and . _ -')
        continue
      }
      if (typeof k.publicKey !== 'string' || !BASE64.test(k.publicKey)) {
        problems.push(`catalogKeys: ${k.id}: publicKey must be base64`)
        continue
      }
      if (keys.some((x) => x.id === k.id)) {
        problems.push(`catalogKeys names ${k.id} twice`)
        continue
      }
      keys.push({ id: k.id, publicKey: k.publicKey })
    }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, list: { version: raw.version as number, expires, minIndexSequence: raw.minIndexSequence as number, catalogKeys: keys } }
}
