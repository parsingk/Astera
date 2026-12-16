// The model profile store: a versioned file under the profile, written atomically; a damaged file is kept aside and
// reported, never read as "no profiles"; an input is checked and its binding tracked by revision.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeFixture } from '../testFixtures'
import { profilePaths } from '../profile/paths'
import { RepairNeeded } from '../settings/repairNeeded'
import { MODEL_PROFILE_ID, type ModelProfile, type ModelProfileStore } from './types'
import {
  readModelProfiles, writeModelProfiles, validateModelProfile, findModelProfile, bindingOf, bindingChange, modelBindingOf, normalizeBaseUrl
} from './store'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeFixture(d)
})
const profile = async (): Promise<string> => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-modelprof-'))
  dirs.push(d)
  return d
}

const T = '2026-12-13T00:00:00.000Z'
const T2 = '2026-12-14T00:00:00.000Z'
const URL0 = 'http://127.0.0.1:11434'
const input = (over: Record<string, unknown> = {}) => ({ name: 'Local', modelId: 'gpt-oss:20b', baseUrl: URL0, ...over })
const made = (over: Record<string, unknown> = {}, others: ModelProfile[] = []): ModelProfile => {
  const r = validateModelProfile(input(over), others, null, T)
  if (!r.ok) throw new Error(r.reason)
  return r.profile
}

describe('model profile store', () => {
  it('reads a missing file as an empty store', async () => {
    expect(await readModelProfiles(await profile())).toEqual({ version: 1, profiles: [], allowedEndpoints: [] })
  })

  it('round trips, allowed endpoints included', async () => {
    const p = await profile()
    const s: ModelProfileStore = { version: 1, profiles: [made(), made({ name: 'Two' })], allowedEndpoints: ['http://10.0.0.5:11434'] }
    await writeModelProfiles(p, s)
    expect(await readModelProfiles(p)).toEqual(s)
    expect(path.basename(profilePaths(p).modelProfiles)).toBe('model-profiles.json')
  })

  it('reads a missing allowedEndpoints as none', async () => {
    const p = await profile()
    await fs.writeFile(profilePaths(p).modelProfiles, JSON.stringify({ version: 1, profiles: [made()] }))
    expect((await readModelProfiles(p)).allowedEndpoints).toEqual([])
  })

  it('keeps a damaged file aside once and reports it instead of starting empty', async () => {
    const p = await profile()
    const file = profilePaths(p).modelProfiles
    await fs.writeFile(file, '{ not json')
    for (let i = 0; i < 3; i++) await expect(readModelProfiles(p)).rejects.toBeInstanceOf(RepairNeeded)
    const kept = (await fs.readdir(path.dirname(file))).filter((f) => f.endsWith('.bak'))
    expect(kept).toHaveLength(1)
    expect(await fs.readFile(file, 'utf8')).toBe('{ not json')
  })
})

describe('validateModelProfile', () => {
  it('fills the fixed fields and trims', () => {
    const r = validateModelProfile({ name: ' A ', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434/' }, [], null, T)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.profile).toMatchObject({
      name: 'A', revision: 1, agentProviderId: 'opencode', modelProviderId: 'ollama', runtimeId: 'local', authKind: 'local-no-auth',
      billingKind: 'local', allowInCollaboration: false, status: 'active', endpoint: { baseUrl: URL0 }, createdAt: T, updatedAt: T
    })
    expect(r.profile.id).toMatch(MODEL_PROFILE_ID)
  })

  it('rejects names and models', () => {
    const reason = (i: Record<string, unknown>, others: ModelProfile[] = []) => {
      const r = validateModelProfile(input(i), others, null, T)
      return r.ok ? 'ok' : r.reason
    }
    expect(reason({ name: '  ' })).toBe('name-empty')
    expect(reason({ name: 'x'.repeat(61) })).toBe('name-too-long')
    expect(reason({ name: 'x'.repeat(60) })).toBe('ok')
    expect(reason({ name: 'a' }, [made({ name: 'A' })])).toBe('name-taken')
    expect(reason({ modelId: '  ' })).toBe('model-empty')
    expect(reason({ modelId: 'gpt oss' })).toBe('model-invalid')
    expect(reason({ modelId: 'a\tb' })).toBe('model-invalid')
    expect(reason({ modelId: 'm'.repeat(201) })).toBe('model-invalid')
    expect(reason({ modelId: 'm'.repeat(200) })).toBe('ok')
  })

  it('rejects an endpoint that is not a bare http(s) origin', () => {
    for (const baseUrl of ['ftp://x', 'http://u:p@127.0.0.1:11434', 'http://127.0.0.1:11434/v1', 'http://h?q=1', 'http://h/#f', 'not a url']) {
      expect(validateModelProfile(input({ baseUrl }), [], null, T), baseUrl).toEqual({ ok: false, reason: 'url-invalid' })
    }
    expect(normalizeBaseUrl('https://Host.example:8443/')).toBe('https://host.example:8443')
  })

  it('on update keeps id, creation, status and archive, and the revision only moves with the model or endpoint', () => {
    const prev: ModelProfile = { ...made({ allowInCollaboration: true }), status: 'archived', archivedAt: T }
    const rename = validateModelProfile(input({ name: 'Renamed' }), [], prev, T2)
    expect(rename.ok && rename.profile).toMatchObject({
      id: prev.id, revision: 1, name: 'Renamed', createdAt: T, updatedAt: T2, status: 'archived', archivedAt: T, allowInCollaboration: true
    })
    const model = validateModelProfile(input({ modelId: 'llama3:8b' }), [], prev, T2)
    expect(model.ok && model.profile.revision).toBe(2)
    const url = validateModelProfile(input({ baseUrl: 'http://10.0.0.5:11434' }), [], prev, T2)
    expect(url.ok && url.profile.revision).toBe(2)
    const off = validateModelProfile(input({ allowInCollaboration: false }), [], prev, T2)
    expect(off.ok && off.profile.allowInCollaboration).toBe(false)
  })
})

describe('find and binding', () => {
  it('finds by id or by name in any case', () => {
    const a = made()
    const s: ModelProfileStore = { version: 1, profiles: [a], allowedEndpoints: [] }
    expect(findModelProfile(s, a.id)).toBe(a)
    expect(findModelProfile(s, ' LOCAL ')).toBe(a)
    expect(findModelProfile(s, 'nope')).toBeNull()
  })

  // Final review M2: an id that is not text (a damaged state's) is no profile, never a TypeError
  it('finds nothing for an id that is not text', () => {
    const s: ModelProfileStore = { version: 1, profiles: [made()], allowedEndpoints: [] }
    for (const bad of [7, null, undefined, {}, ['LOCAL']]) expect(findModelProfile(s, bad as never)).toBeNull()
  })

  // Final review M3: a record's billing is one of the billing kinds; any other value reads as unknown, never cast
  it("reads a record's binding with a billing it does not know as unknown billing", () => {
    const b = bindingOf(made())
    expect(modelBindingOf(b)).toEqual(b)
    expect(modelBindingOf({ ...b, billingKind: 'free' })).toEqual({ ...b, billingKind: 'unknown' })
    expect(modelBindingOf({ ...b, billingKind: 'metered-api' })?.billingKind).toBe('metered-api')
    expect(modelBindingOf({ ...b, billingKind: 7 })).toBeUndefined()
  })

  it('tells what moved under a binding', () => {
    const a = made()
    const b = bindingOf(a)
    expect(b).toMatchObject({ profileId: a.id, revision: 1, modelId: 'gpt-oss:20b', baseUrl: URL0, modelProviderId: 'ollama' })
    expect(bindingChange(b, a)).toBeNull()
    const moved = { ...a, revision: 2, modelId: 'llama3:8b' }
    expect(bindingChange(b, moved)).toEqual({
      kind: 'changed', name: 'Local', from: { modelId: 'gpt-oss:20b', baseUrl: URL0 }, to: { modelId: 'llama3:8b', baseUrl: URL0 }
    })
    const gone = { kind: 'gone', name: 'Local', from: { modelId: 'gpt-oss:20b', baseUrl: URL0 } }
    expect(bindingChange(b, null)).toEqual(gone)
    expect(bindingChange(b, { ...a, status: 'archived' })).toEqual(gone)
  })
})
