// GitLab connections (batch C design §3): kept in the plugin's storage, the token a panel secret Astera fills in for the
// connection's address, and an "allow AI agents" switch tied to the address's grant as HTTP Client's is.
import { describe, it, expect } from 'vitest'
import { createConnections, CONNECTIONS_KEY } from '../lib/connections.mjs'

type Held = { origin: string; access: 'read' | 'send'; private: boolean; grantedAt: number }

function rig(grants: Held[] = [{ origin: 'https://gitlab.example.com', access: 'send', private: false, grantedAt: 100 }]) {
  const store = new Map<string, unknown>()
  const sent: { req: Record<string, unknown>; options: Record<string, unknown> }[] = []
  let answer: { status: number; headers: Record<string, string>; body: string; bodyEncoding: 'text' | 'base64'; ms: number } = {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: '{"version":"19.6.2"}',
    bodyEncoding: 'text',
    ms: 5
  }
  let ids = 0
  const c = createConnections({
    storage: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => void store.set(k, v)
    },
    net: {
      request: async (req: Record<string, unknown>, options: Record<string, unknown> = {}) => {
        sent.push({ req, options })
        return answer
      },
      origins: async () => grants
    },
    newId: () => `id${++ids}`
  })
  return { c, store, sent, grants, answer: (a: typeof answer) => void (answer = a) }
}

describe('connections', () => {
  it('adds a connection from the address the person typed, with a short id, and lists it', async () => {
    const { c, store } = rig()
    const added = await c.add({ url: 'https://gitlab.example.com/gitlab/', label: 'Company GitLab', tokenSecret: 'gitlab.ab12cd34' })
    expect(added).toEqual({ id: 'id1', origin: 'https://gitlab.example.com', basePath: '/gitlab', tokenSecret: 'gitlab.ab12cd34', label: 'Company GitLab', agents: { on: false } })
    expect(await c.list()).toEqual([{ ...added, agentsDropped: false, access: 'send' }])
    expect(store.get(CONNECTIONS_KEY)).toEqual([added])
  })

  it('refuses an address normalizeBase refuses, a label that is not 1 to 60 characters, and a secret name that is not one', async () => {
    const { c } = rig()
    expect(await c.add({ url: 'http://gitlab.example.com', label: 'x', tokenSecret: 'gitlab.a' })).toEqual({ problem: 'not-https' })
    expect(await c.add({ url: 'https://h', label: ' ', tokenSecret: 'gitlab.a' })).toEqual({ problem: 'bad-label' })
    expect(await c.add({ url: 'https://h', label: 'x'.repeat(61), tokenSecret: 'gitlab.a' })).toEqual({ problem: 'bad-label' })
    expect(await c.add({ url: 'https://h', label: 'x', tokenSecret: 'no spaces' })).toEqual({ problem: 'bad-secret' })
    expect(await c.list()).toEqual([])
  })

  it('keeps two connections to one origin under different paths apart', async () => {
    const { c } = rig()
    await c.add({ url: 'https://gitlab.example.com/a', label: 'A', tokenSecret: 'gitlab.a' })
    await c.add({ url: 'https://gitlab.example.com/b', label: 'B', tokenSecret: 'gitlab.b' })
    expect((await c.list()).map((x: { basePath: string }) => x.basePath)).toEqual(['/a', '/b'])
  })

  // Final review I5: whether Astera lets the plugin send to the address, so a change is refused before its card
  it('says the access its address is granted: send, read, or none', async () => {
    const { c, grants } = rig()
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    expect(await c.access(a)).toBe('send')
    grants[0] = { ...grants[0], access: 'read' }
    expect(await c.access(a)).toBe('read')
    grants.length = 0
    expect(await c.access(a)).toBeNull()
  })

  it('removes a connection', async () => {
    const { c } = rig()
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    await c.remove(a.id)
    expect(await c.list()).toEqual([])
  })

  it('turns agents on under the grant held now, and off again when the address is granted again', async () => {
    const { c, grants } = rig()
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    expect(await c.setAgents(a.id, true)).toMatchObject({ agents: { on: true, grantedAt: 100, private: false } })
    expect((await c.allowedForAgents()).map((x: { id: string }) => x.id)).toEqual([a.id])
    grants[0] = { ...grants[0], grantedAt: 200 }
    expect(await c.allowedForAgents()).toEqual([])
    expect(await c.list()).toMatchObject([{ id: a.id, agents: { on: false }, agentsDropped: true }])
  })

  it('turns agents off when the address now reaches this computer or the local network and did not', async () => {
    const { c, grants } = rig()
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    await c.setAgents(a.id, true)
    grants[0] = { ...grants[0], private: true }
    expect(await c.allowedForAgents()).toEqual([])
  })

  it('refuses agents for an address the plugin holds no grant for, or a connection that does not exist', async () => {
    const { c } = rig([])
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    expect(await c.setAgents(a.id, true)).toEqual({ problem: 'not-granted' })
    expect(await c.setAgents('nope', true)).toEqual({ problem: 'no-connection' })
  })

  it('sends a request through the broker to its own origin only, the token as a secret reference, a body as JSON', async () => {
    const { c, sent } = rig()
    const a = await c.add({ url: 'https://gitlab.example.com/gitlab', label: 'A', tokenSecret: 'gitlab.a' })
    const r = await c.request(a, { method: 'POST', path: '/projects/7/merge_requests/3/notes', body: { body: 'hi' } })
    expect(sent).toHaveLength(1)
    expect(sent[0].req).toEqual({
      method: 'POST',
      url: 'https://gitlab.example.com/gitlab/api/v4/projects/7/merge_requests/3/notes',
      headers: { 'PRIVATE-TOKEN': '{{secret:gitlab.a}}', 'Content-Type': 'application/json' },
      body: '{"body":"hi"}'
    })
    expect(sent[0].options).toMatchObject({ origins: ['https://gitlab.example.com'] })
    expect(r).toMatchObject({ status: 200, json: { version: '19.6.2' } })
  })

  // Real run D1: a CI log holds terminal escapes, so the broker hands it over base64, and it is still read as text
  it('reads a base64 body the broker sent for text holding control characters', async () => {
    const { c, answer } = rig()
    answer({ status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('a\u001b[0Kb\n').toString('base64'), bodyEncoding: 'base64', ms: 1 })
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    expect((await c.request(a, { method: 'GET', path: '/projects/7/jobs/1/trace' })).text).toBe('a\u001b[0Kb\n')
  })

  it('answers a body that is not JSON as text, and no json', async () => {
    const { c, answer } = rig()
    answer({ status: 200, headers: { 'content-type': 'text/plain' }, body: 'log line', bodyEncoding: 'text', ms: 1 })
    const a = await c.add({ url: 'https://gitlab.example.com', label: 'A', tokenSecret: 'gitlab.a' })
    const r = await c.request(a, { method: 'GET', path: '/projects/7/jobs/1/trace' })
    expect(r.text).toBe('log line')
    expect(r.json).toBeUndefined()
  })
})
