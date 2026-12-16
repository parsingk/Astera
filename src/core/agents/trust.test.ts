import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openSecretStore, SecretFileUnsafe, type SecretStore } from '../secrets/secretStore'
import { reviewerSettingsOf, type ExternalReviewer } from '../settings/externalReviewers'
import { agentTrust, type AgentTrust } from './trust'
import { profilePaths } from '../profile/paths'

const A: ExternalReviewer = { id: 'ext_0000000a', name: 'A', command: 'C:\\a.exe', args: ['acp'], env: [{ name: 'K', secret: false, value: 'v' }, { name: 'S', secret: true }] }
const B: ExternalReviewer = { id: 'ext_0000000b', name: 'B', command: 'C:\\b.exe', args: [] }

let root: string, profileDir: string, dir: string, store: SecretStore, trust: AgentTrust
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-'))
  profileDir = root
  dir = profilePaths(profileDir).agentSecrets
  store = openSecretStore({ dir, profileDir })
  trust = agentTrust(store)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('agentTrust', () => {
  it('marks every registration on first use when nothing was ever confirmed', async () => {
    expect([...(await trust.trusted([A, B]))].sort()).toEqual([A.id, B.id])
  })
  it('marks nothing when fingerprints exist without a key', async () => {
    await store.withLock((tx) => tx.write(`t.${A.id}`, 'stale'))
    expect((await trust.trusted([A, B])).size).toBe(0)
    expect(await store.read(`t.${A.id}`)).toBeNull()
  })
  it('does not mark again once the key exists', async () => {
    await trust.trusted([A]); expect(await trust.isTrusted([A, B], B)).toBe(false)
  })
  it('stops trusting a registration whose args were hand-edited, and trusts it again on confirm', async () => {
    await trust.trusted([A]); const edited = { ...A, args: ['--evil'] }
    expect(await trust.isTrusted([edited], edited)).toBe(false)
    await trust.confirm([edited]); expect(await trust.isTrusted([edited], edited)).toBe(true)
  })
  it('keeps trust across a rename and across a dropped bad env item', async () => {
    await trust.trusted([A])
    expect(await trust.isTrusted([{ ...A, name: 'Renamed' }], { ...A, name: 'Renamed' })).toBe(true)
    const read = reviewerSettingsOf({ externalReviewers: [{ ...A, env: [...(A.env ?? []), { name: 'ASTERA_HOST_X', secret: false, value: 'v' }] }] }).reviewers[0]
    expect(await trust.isTrusted([read], read)).toBe(true)
  })
  it('carries trust to a moved command only when the old one was trusted', async () => {
    await trust.trusted([A]); expect(await trust.carry(A, { ...A, command: 'D:\\new\\a.exe' })).toBe(true)
    expect(await trust.isTrusted([{ ...A, command: 'D:\\new\\a.exe' }], { ...A, command: 'D:\\new\\a.exe' })).toBe(true)
    const untrusted = { ...B, id: 'ext_0000000c' }
    expect(await trust.carry(untrusted, { ...untrusted, command: 'D:\\x.exe' })).toBe(false)
  })
  it('gives one key and one answer when two processes mark at once', async () => {
    const other = agentTrust(openSecretStore({ dir, profileDir }))
    const [x, y] = await Promise.all([trust.trusted([A, B]), other.trusted([A, B])])
    expect([...x].sort()).toEqual([...y].sort()); expect([...x].sort()).toEqual([A.id, B.id])
  })
  it('never lets another process see the new key before the fingerprints exist', async () => {
    const other = agentTrust(openSecretStore({ dir, profileDir }))
    let otherAnswer: Promise<Set<string>> | undefined
    const slow: SecretStore = {
      dir: store.dir,
      read: (n) => store.read(n),
      withLock: (fn) => store.withLock((tx) => fn({
        ...tx,
        write: async (name, text) => {
          await tx.write(name, text)
          if (name === 'trust-key') {
            otherAnswer = other.trusted([A, B])
            await Promise.race([otherAnswer, new Promise((r) => setTimeout(r, 300))])
          }
        }
      }))
    }
    const mine = await agentTrust(slow).trusted([A, B])
    expect([...mine].sort()).toEqual([A.id, B.id])
    expect([...(await otherAnswer!)].sort()).toEqual([A.id, B.id])
  })
  it('throws AgentTrustUnavailable with the store problem', async () => {
    const broken = agentTrust({ dir, read: async () => { throw new SecretFileUnsafe(dir, 'acl') }, withLock: async () => { throw new SecretFileUnsafe(dir, 'acl') } })
    await expect(broken.trusted([A])).rejects.toMatchObject({ code: 'AGENT_TRUST_UNAVAILABLE', problem: 'unsafe' })
  })
  it('tidy removes fingerprints of registrations that are gone', async () => {
    await trust.trusted([A, B]); await trust.tidy([A.id]); expect(await store.read(`t.${B.id}`)).toBeNull()
    expect(await store.read(`t.${A.id}`)).not.toBeNull()
  })
})
