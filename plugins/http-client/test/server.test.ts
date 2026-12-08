// What the HTTP client's panel asks its Host code (HTTP Client agent tools design §3): the origins it holds with their
// allow switches, and a switch turned.
import { describe, it, expect } from 'vitest'

const { createServer } = await import('../lib/server.mjs')
const { AGENTS_KEY } = await import('../lib/agentOrigins.mjs')

const A = 'https://api.example.com'
let ids = 0
function rig(over: Record<string, unknown> = {}) {
  const kept: Record<string, unknown> = {}
  const posts: unknown[] = []
  const origins = [{ origin: A, access: 'send', private: false, grantedAt: 5 }]
  const server = createServer({
    net: { origins: async () => origins, secrets: async () => [], request: async () => ({ status: 200, headers: {}, body: '', bodyEncoding: 'text', ms: 1 }) },
    storage: {
      get: async (k: string) => kept[k],
      set: async (k: string, v: unknown) => void (kept[k] = v),
      delete: async (k: string) => void delete kept[k],
      keys: async () => Object.keys(kept)
    },
    post: async (m: unknown) => void posts.push(m),
    now: Date.now,
    newId: () => `id${++ids}`,
    setTimeout,
    clearTimeout,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    ...over
  })
  return { server, kept, posts, origins }
}

describe('the HTTP client’s Host code answering its panel', () => {
  it('lists the origins with their switches, and turns one', async () => {
    const { server, kept } = rig()
    const from = { panel: 'client' }
    expect(await server.handle({ v: 1, type: 'agents.origins' }, from)).toEqual({
      v: 1,
      ok: true,
      origins: [{ origin: A, access: 'send', local: false, allowed: false, dropped: false }]
    })
    expect(await server.handle({ v: 1, type: 'agents.allow', origin: A, on: true }, from)).toEqual({
      v: 1,
      ok: true,
      origins: [{ origin: A, access: 'send', local: false, allowed: true, dropped: false }]
    })
    expect(kept[AGENTS_KEY]).toEqual([{ origin: A, private: false, grantedAt: 5 }])
  })

  it('says why it cannot answer', async () => {
    const { server } = rig()
    const from = { panel: 'client' }
    expect(await server.handle({ v: 1, type: 'agents.allow', origin: 'https://gone.test', on: true }, from)).toMatchObject({ v: 1, ok: false, problem: 'not-held' })
    expect(await server.handle({ v: 1, type: 'agents.allow', origin: A }, from)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await server.handle({ v: 2, type: 'agents.origins' }, from)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await server.handle({ v: 1, type: 'nope' }, from)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
  })

  it('says a request to send or decline is gone when it no longer waits, and lists none waiting', async () => {
    const { server } = rig()
    const from = { panel: 'client' }
    expect(await server.handle({ v: 1, type: 'agent.send', id: 'nope' }, from)).toMatchObject({ v: 1, ok: false, problem: 'gone' })
    expect(await server.handle({ v: 1, type: 'agent.decline', id: 'nope' }, from)).toEqual({ v: 1, ok: true, declined: false })
    expect(await server.handle({ v: 1, type: 'agent.pending' }, from)).toEqual({ v: 1, ok: true, requests: [], more: 0 })
  })

  // Final review I1 and minor 9: the waiting requests a panel is answered fit its 64 KiB in bytes, and how many more wait
  it('answers the waiting requests that fit 48,000 bytes and how many more', async () => {
    const { server, kept } = rig()
    kept['agents:origins'] = [{ origin: A, private: false, grantedAt: 5 }]
    const c = { id: 'c', effect: 'change', approveBy: new Date(Date.now() + 60_000).toISOString(), project: null, agent: null }
    const body = `{"k":"${'\uac00'.repeat(6_000)}"}`
    const results: unknown[] = []
    for (let i = 0; i < 3; i++) void server.callTool('send', { method: 'POST', url: `${A}/x${i}`, body }, c, new AbortController().signal).then((r: unknown) => results.push(r))
    await new Promise((r) => setTimeout(r, 50))
    const a = await server.handle({ v: 1, type: 'agent.pending' }, { panel: 'client' })
    expect(a.requests, JSON.stringify(results).slice(0, 300)).toHaveLength(2)
    expect(a.more).toBe(1)
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(64 * 1024)
    server.stop()
  })

  // Final review minor 5: two panels turning switches at once lose neither
  it('turns switches one after another', async () => {
    const { server, kept, origins } = rig()
    origins.push({ origin: 'https://b.example.com', access: 'send', private: false, grantedAt: 6 })
    const from = { panel: 'client' }
    await Promise.all([
      server.handle({ v: 1, type: 'agents.allow', origin: A, on: true }, from),
      server.handle({ v: 1, type: 'agents.allow', origin: 'https://b.example.com', on: true }, from)
    ])
    expect((kept[AGENTS_KEY] as Array<{ origin: string }>).map((e) => e.origin).sort()).toEqual([A, 'https://b.example.com'])
  })

  it('without the network permission, lists no origin', async () => {
    const { server } = rig({ net: undefined })
    expect(await server.handle({ v: 1, type: 'agents.origins' }, { panel: 'client' })).toMatchObject({ v: 1, ok: false, problem: 'no-network' })
  })
})
