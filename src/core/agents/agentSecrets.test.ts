import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openSecretStore, type SecretStore } from '../secrets/secretStore'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { profilePaths } from '../profile/paths'
import { agentSecrets, secretFileOf, type AgentSecrets } from './agentSecrets'
import { AgentTrustUnavailable } from './trust'

const R: ExternalReviewer = { id: 'ext_0000000a', name: 'R', command: 'C:\\r.exe', args: [], env: [{ name: 'MY_API_KEY', secret: true }] }

let root: string, store: SecretStore, secrets: AgentSecrets
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agsec-'))
  store = openSecretStore({ dir: profilePaths(root).agentSecrets, profileDir: root })
  secrets = agentSecrets(store)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('agentSecrets', () => {
  it('stores values, answers them for the start and names the missing ones', async () => {
    await secrets.put([{ id: R.id, name: 'MY_API_KEY', value: 'sk-test-12345678' }])
    expect(await secrets.values(R)).toEqual({ ok: true, env: { MY_API_KEY: 'sk-test-12345678' } })
    expect(await secrets.values({ ...R, env: [...R.env!, { name: 'OTHER', secret: true }] })).toEqual({ ok: false, missing: ['OTHER'] })
    expect(await secrets.stored([R])).toEqual({ [R.id]: ['MY_API_KEY'] })
  })
  it('tidy removes values of a dropped variable and of a removed registration', async () => {
    await secrets.put([{ id: R.id, name: 'MY_API_KEY', value: 'v1v1v1v1' }, { id: 'ext_0000000b', name: 'K', value: 'v2v2v2v2' }])
    await store.withLock((tx) => tx.write('trust-key', 'keep'))
    await secrets.tidy([{ ...R, env: [] }])
    expect(await store.read(secretFileOf(R.id, 'MY_API_KEY'))).toBeNull()
    expect(await store.read(secretFileOf('ext_0000000b', 'K'))).toBeNull()
    expect(await store.read('trust-key')).toBe('keep')
  })
  it('tidy keeps a value still listed as a secret variable', async () => {
    await secrets.put([{ id: R.id, name: 'MY_API_KEY', value: 'v1v1v1v1' }])
    await secrets.tidy([R])
    expect(await store.read(secretFileOf(R.id, 'MY_API_KEY'))).toBe('v1v1v1v1')
  })
  it('refuses a write that is too long, empty or holds NUL, and writes nothing of the batch', async () => {
    await expect(secrets.put([{ id: R.id, name: 'MY_API_KEY', value: '가'.repeat(2731) }])).rejects.toThrow()
    await expect(secrets.put([{ id: R.id, name: 'MY_API_KEY', value: '' }])).rejects.toThrow()
    await expect(secrets.put([
      { id: R.id, name: 'A', value: 'goodvalue' }, { id: R.id, name: 'B', value: 'a\0b' }
    ])).rejects.toThrow()
    expect(await secrets.stored([{ ...R, env: [{ name: 'A', secret: true }] }])).toEqual({})
  })
  it('surfaces store failures as AgentTrustUnavailable', async () => {
    const broken = { dir: 'x', read: async () => { throw new Error('boom') }, withLock: async () => { throw new Error('boom') } } as SecretStore
    const s = agentSecrets(broken)
    await expect(s.values(R)).rejects.toBeInstanceOf(AgentTrustUnavailable)
    await expect(s.put([{ id: R.id, name: 'K', value: 'valuevalue' }])).rejects.toBeInstanceOf(AgentTrustUnavailable)
    await expect(s.stored([R])).rejects.toBeInstanceOf(AgentTrustUnavailable)
    await expect(s.tidy([R])).rejects.toBeInstanceOf(AgentTrustUnavailable)
  })
})
