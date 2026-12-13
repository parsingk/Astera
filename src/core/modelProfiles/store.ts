// Reading and writing the model profile store. The Host writes it. Same shape as the agent profile store: a file that is
// there but cannot be read or parsed is kept aside and reported, never taken for "no profiles", since the next write
// would erase them.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { profilePaths } from '../profile/paths'
import { keepDamaged, readStoreFile } from '../storeFile'
import { writeThroughTmp } from '../accounts/fileQueue'
import { RepairNeeded } from '../settings/repairNeeded'
import { isModelBillingKind, type ModelBinding, type ModelBindingChange, type ModelProfile, type ModelProfileInput, type ModelProfileRejection, type ModelProfileStore } from './types'

const FILE = 'model-profiles.json'
const NAME_MAX = 60
const MODEL_MAX = 200

const empty = (): ModelProfileStore => ({ version: 1, profiles: [], allowedEndpoints: [] })

/** The hash of the damaged text this process last kept aside, by file: one copy per distinct damage, and every read
 *  still refuses. */
const keptDamage = new Map<string, string>()

/** The profile's store; empty when there is none. Throws RepairNeeded when the file is damaged or unreadable. */
export async function readModelProfiles(profileDir: string): Promise<ModelProfileStore> {
  const file = profilePaths(profileDir).modelProfiles
  const read = await readStoreFile(file)
  if (read.kind === 'missing') return empty()
  if (read.kind === 'unreadable') throw new RepairNeeded(`${FILE} could not be read (${String(read.error)})`, FILE)
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch {
    parsed = null
  }
  const s = parsed as ModelProfileStore | null
  if (!s || s.version !== 1 || !Array.isArray(s.profiles)) {
    const hash = createHash('sha256').update(read.text).digest('hex')
    if (keptDamage.get(file) !== hash) {
      keptDamage.set(file, hash)
      await keepDamaged(file, read.text)
    }
    throw new RepairNeeded(`${FILE} is damaged; a copy was kept beside it`, FILE)
  }
  return { ...s, allowedEndpoints: Array.isArray(s.allowedEndpoints) ? s.allowedEndpoints : [] }
}

/** Writes the store atomically. */
export async function writeModelProfiles(profileDir: string, s: ModelProfileStore): Promise<void> {
  const file = profilePaths(profileDir).modelProfiles
  await fs.mkdir(path.dirname(file), { recursive: true })
  await writeThroughTmp(file, JSON.stringify(s, null, 2) + '\n')
}

export const newModelProfileId = (): string => `mp_${randomBytes(6).toString('hex')}`

/** The origin of an http(s) URL with no userinfo, no path beyond `/`, no query and no hash; else null. */
export function normalizeBaseUrl(url: string): string | null {
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (u.pathname !== '' && u.pathname !== '/') return null
  if (u.search || u.hash) return null
  return u.origin
}

/** Checks an input against the other profiles and returns the profile whole (trimmed, defaults filled). `others` are the
 *  profiles it must not share a name with: pass the store without the one being updated. With `prev`, the id, creation
 *  time and status are kept, and the revision moves only when the model or the endpoint does. */
export function validateModelProfile(
  input: ModelProfileInput,
  others: readonly ModelProfile[],
  prev: ModelProfile | null,
  now: string
): { ok: true; profile: ModelProfile } | { ok: false; reason: ModelProfileRejection } {
  const name = input.name.trim()
  if (name.length < 1) return { ok: false, reason: 'name-empty' }
  if (name.length > NAME_MAX) return { ok: false, reason: 'name-too-long' }
  const lower = name.toLowerCase()
  if (others.some((o) => o.name.toLowerCase() === lower)) return { ok: false, reason: 'name-taken' }
  const modelId = input.modelId.trim()
  if (modelId.length < 1) return { ok: false, reason: 'model-empty' }
  if (modelId.length > MODEL_MAX || /\s/.test(modelId)) return { ok: false, reason: 'model-invalid' }
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  if (baseUrl === null) return { ok: false, reason: 'url-invalid' }
  const moved = prev !== null && (prev.modelId !== modelId || prev.endpoint.baseUrl !== baseUrl)
  return {
    ok: true,
    profile: {
      id: prev?.id ?? newModelProfileId(),
      revision: prev ? (moved ? prev.revision + 1 : prev.revision) : 1,
      name,
      agentProviderId: 'opencode',
      modelProviderId: 'ollama',
      modelId,
      runtimeId: 'local',
      authKind: 'local-no-auth',
      endpoint: { baseUrl },
      billingKind: 'local',
      allowInCollaboration: input.allowInCollaboration ?? prev?.allowInCollaboration ?? false,
      status: prev?.status ?? 'active',
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      ...(prev?.archivedAt !== undefined ? { archivedAt: prev.archivedAt } : {})
    }
  }
}

/** By id exactly, else by name in any case. Null for none, and for a value that is not text (a damaged state's, final
 *  review M2): never a TypeError, so a start on it is refused as an unknown profile. */
export function findModelProfile(s: ModelProfileStore, idOrName: unknown): ModelProfile | null {
  if (typeof idOrName !== 'string') return null
  const byId = s.profiles.find((p) => p.id === idOrName)
  if (byId) return byId
  const lower = idOrName.trim().toLowerCase()
  return s.profiles.find((p) => p.name.toLowerCase() === lower) ?? null
}

export function bindingOf(p: ModelProfile): ModelBinding {
  return {
    profileId: p.id,
    revision: p.revision,
    name: p.name,
    modelProviderId: p.modelProviderId,
    modelId: p.modelId,
    baseUrl: p.endpoint.baseUrl,
    runtimeId: p.runtimeId,
    billingKind: p.billingKind,
    authKind: p.authKind
  }
}

/** A record's binding as a row shows it: its own fields, copied, when it has them all; undefined for anything else (a
 *  record an edit spoiled shows none). A billing that is not one of the billing kinds (isModelBillingKind) reads as
 *  `unknown` (final review M3), never cast: it would flow into usage keys and the status bar's local test. */
export function modelBindingOf(v: unknown): ModelBinding | undefined {
  if (v === null || typeof v !== 'object') return undefined
  const b = v as Record<string, unknown>
  const text = ['profileId', 'name', 'modelProviderId', 'modelId', 'baseUrl', 'runtimeId', 'billingKind', 'authKind'] as const
  if (!text.every((k) => typeof b[k] === 'string') || typeof b.revision !== 'number') return undefined
  const s = b as unknown as ModelBinding
  return {
    profileId: s.profileId,
    revision: s.revision,
    name: s.name,
    modelProviderId: s.modelProviderId,
    modelId: s.modelId,
    baseUrl: s.baseUrl,
    runtimeId: s.runtimeId,
    billingKind: isModelBillingKind(s.billingKind) ? s.billingKind : 'unknown',
    authKind: s.authKind
  }
}

/** What moved under a binding: null when the profile is the same revision, `gone` when it is deleted or archived. */
export function bindingChange(b: ModelBinding, now: ModelProfile | null): ModelBindingChange | null {
  const from = { modelId: b.modelId, baseUrl: b.baseUrl }
  if (!now || now.status === 'archived') return { kind: 'gone', name: b.name, from }
  if (now.revision === b.revision) return null
  return { kind: 'changed', name: now.name, from, to: { modelId: now.modelId, baseUrl: now.endpoint.baseUrl } }
}
