// The connections an agent may use (plugin agent tools design §4, §6): the project's profiles as the panel keeps them,
// with "Allow AI agents" on and not production. The Host code finds them under the key the panel keeps them under.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { projectKey, allowedProfiles } = await import('../lib/agentProfiles.mjs')

const profile = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `db ${id}`,
  kind: 'postgres',
  host: 'localhost',
  port: 5432,
  database: 'shop',
  user: 'app',
  tls: 'off',
  production: false,
  ...over
})
const storageOf = (kept: Record<string, unknown>) => ({
  get: async (k: string) => kept[k],
  set: async () => {},
  delete: async () => {},
  keys: async () => Object.keys(kept)
})

describe('the connections agents may use', () => {
  it('keys a project as the panel does', () => {
    const ui = loadUi(['lib/profiles.js'])
    for (const root of ['C:\\Work\\A', 'c:\\work\\a', '/home/a', '', null]) expect(projectKey(root)).toBe(ui.profiles.projectKey(root))
    expect(projectKey('C:\\Work\\A')).toBe(projectKey('c:\\work\\a'))
    expect(projectKey(null)).toBe('none')
  })

  it('gives agents only allowed, non-production profiles of the project', async () => {
    const root = 'C:\\Work\\A'
    const storage = storageOf({
      [`p:${projectKey(root)}`]: [
        profile('aaaaaaaa1', { agents: true }),
        profile('aaaaaaaa2'),
        profile('aaaaaaaa3', { agents: false }),
        // Review Focus 5: allowed, then marked production
        profile('aaaaaaaa4', { agents: true, production: true }),
        profile('aaaaaaaa5', { agents: true, port: 'x' }),
        { agents: true }
      ],
      [`p:${projectKey('/other')}`]: [profile('bbbbbbbb1', { agents: true })]
    })
    const allowed = await allowedProfiles(storage, root)
    expect(allowed.map((p: { id: string }) => p.id)).toEqual(['aaaaaaaa1'])
    expect(allowed[0]).toEqual(profile('aaaaaaaa1'))
    expect(await allowedProfiles(storage, null)).toEqual([])
    expect(await allowedProfiles(storageOf({ [`p:${projectKey(root)}`]: 'not a list' }), root)).toEqual([])
  })
})
