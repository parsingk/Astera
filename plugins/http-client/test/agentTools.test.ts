// The HTTP client's read tools for agents (HTTP Client agent tools design §4): the allowed origins, the project's saved
// requests and environments, and a GET or HEAD to an allowed origin with Astera filling in its secrets.
import { describe, it, expect, vi } from 'vitest'
import { A, B, L, ROOT, allowA, call, draft, fakeNet, storeWith } from './agentRig'

const { createAgentTools } = await import('../lib/agentTools.mjs')
const { loadUi } = await import('../lib/ui.mjs')
const { createAgentRequests } = await import('../lib/agentRequests.mjs')

const tools = (o: { storage?: ReturnType<typeof storeWith>; net?: ReturnType<typeof fakeNet> } = {}) => {
  const storage = o.storage ?? storeWith({ allowed: allowA })
  const net = o.net ?? fakeNet()
  const requests = createAgentRequests({ post: async () => {}, now: Date.now, newId: () => 'ar', setTimeout, clearTimeout })
  return { t: createAgentTools({ net, storage, ui: loadUi(), newId: () => 'q1', requests, post: async () => {} }), net, storage }
}
const run = (t: { callTool: (...a: unknown[]) => Promise<any> }, name: string, input: Record<string, unknown>, c = call()) => t.callTool(name, input, c, new AbortController().signal)

describe('the origins tool', () => {
  it('lists only allowed, still granted origins with their secret names', async () => {
    const net = fakeNet({
      held: [
        { origin: A, access: 'send', private: false, grantedAt: 5 },
        { origin: L, access: 'read', private: true, grantedAt: 2 },
        { origin: B, access: 'send', private: false, grantedAt: 9 }
      ],
      secrets: [
        { name: 'api_token', origins: [A] },
        { name: 'other', origins: [B] }
      ]
    })
    const storage = storeWith({ allowed: [...allowA, { origin: L, private: true, grantedAt: 2 }, { origin: B, private: false, grantedAt: 1 }] })
    const r = await run(tools({ net, storage }).t, 'origins', {})
    expect(r.data).toEqual({
      origins: [
        { origin: A, access: 'send', local: false, secrets: ['api_token'] },
        { origin: L, access: 'read', local: true, secrets: [] }
      ]
    })
    expect(r.summary).toBe('2 origins')
  })
})

describe('the saved tool', () => {
  const collections = [
    {
      name: 'Orders',
      requests: [
        { name: 'List open', draft: draft({ url: '{{base}}/v1/orders', params: [{ name: 'status', value: 'open', on: true }], headers: [{ name: 'Authorization', value: 'Bearer {{secret:api_token}}', on: true }] }) },
        { name: 'Create', draft: draft({ method: 'POST', url: '{{base}}/v1/orders', bodyKind: 'json', body: '{"sku":"x"}' }) },
        { name: 'Elsewhere', draft: draft({ url: `${B}/v1/things` }) }
      ]
    }
  ]
  const environments = [
    { name: 'Local', vars: [{ name: 'base', value: A }] },
    { name: 'Staging', vars: [{ name: 'base', value: B }, { name: 'region', value: 'eu' }] }
  ]

  it('lists saved requests that land on an allowed origin and counts the rest', async () => {
    const r = await run(tools({ storage: storeWith({ collections, environments, allowed: allowA }) }).t, 'saved', { environment: 'local' })
    expect(r.data.collections).toEqual([
      {
        name: 'Orders',
        requests: [
          { name: 'List open', method: 'GET', url: '{{base}}/v1/orders', query: ['status=open'], headers: ['Authorization: Bearer {{secret:api_token}}'], body: false },
          { name: 'Create', method: 'POST', url: '{{base}}/v1/orders', query: [], headers: [], body: true }
        ]
      }
    ])
    expect(r.data.left).toBe(1)
    // Review Focus 2: with an environment pointing base elsewhere, those requests are left out
    const staging = await run(tools({ storage: storeWith({ collections, environments, allowed: allowA }) }).t, 'saved', { environment: 'Staging' })
    expect(staging.data.collections).toEqual([])
    expect(staging.data.left).toBe(3)
  })

  it('gives environment and variable names, never values', async () => {
    const r = await run(tools({ storage: storeWith({ collections, environments, allowed: allowA }) }).t, 'saved', {})
    expect(r.data.environments).toEqual([
      { name: 'Local', variables: ['base'] },
      { name: 'Staging', variables: ['base', 'region'] }
    ])
    expect(JSON.stringify(r.data)).not.toContain('eu')
  })
})

describe('the get tool', () => {
  it('sends a composed GET with the environment filled in, kept to the allowed origins', async () => {
    const storage = storeWith({ environments: [{ name: 'Local', vars: [{ name: 'base', value: A }] }], allowed: allowA })
    const { t, net } = tools({ storage })
    const r = await run(t, 'get', { url: '{{base}}/v1/orders', query: ['status=open'], headers: ['X-T: {{secret:api_token}}'], environment: 'Local' })
    expect(net.seen).toHaveLength(1)
    expect(net.seen[0].req).toMatchObject({ method: 'GET', url: `${A}/v1/orders?status=open`, headers: { 'X-T': '{{secret:api_token}}' }, timeoutMs: 20_000 })
    expect(net.seen[0].options?.origins).toEqual([A])
    expect(r.data.response).toMatchObject({ status: 200, body: '{"ok":true}' })
    expect(r.summary).toBe(`GET ${A}/v1/orders?status=open: 200, 11 B, 12 ms`)
  })

  it('refuses a secret in a composed query or body, also through a variable', async () => {
    const storage = storeWith({ environments: [{ name: 'Local', vars: [{ name: 'tok', value: '{{secret:api_token}}' }] }], allowed: allowA })
    const { t, net } = tools({ storage })
    // Review Focus 1
    for (const input of [
      { url: `${A}/x?k={{secret:api_token}}` },
      { url: `${A}/x`, query: ['k={{secret:api_token}}'] },
      { url: `${A}/x`, query: ['k={{tok}}'], environment: 'Local' }
    ])
      expect((await run(t, 'get', input)).refused?.problem, JSON.stringify(input)).toBe('secret-place')
    expect((await t.callTool('send', { method: 'POST', url: `${A}/x`, body: '{"k":"{{tok}}"}', environment: 'Local' }, call({ effect: 'change' }), new AbortController().signal)).refused?.problem).toBe('secret-place')
    expect(net.seen).toEqual([])
  })

  it('sends a saved request with its secret references where the person put them', async () => {
    const storage = storeWith({
      collections: [{ name: 'Orders', requests: [{ name: 'With key', draft: draft({ url: `${A}/v1/orders`, params: [{ name: 'api_key', value: '{{secret:api_token}}', on: true }] }) }] }],
      allowed: allowA
    })
    const { t, net } = tools({ storage })
    const r = await run(t, 'get', { collection: 'orders', request: 'with key' })
    expect(r.refused).toBeUndefined()
    expect(net.seen[0].req.url).toBe(`${A}/v1/orders?api_key={{secret:api_token}}`)
  })

  it('refuses an origin not allowed, a re-granted one, and a saved request of another method', async () => {
    const storage = storeWith({ collections: [{ name: 'Orders', requests: [{ name: 'Create', draft: draft({ method: 'POST', url: `${A}/v1/orders` }) }] }], allowed: allowA })
    expect((await run(tools({ storage }).t, 'get', { url: `${B}/x` })).refused?.problem).toBe('not-allowed')
    const regranted = fakeNet({ held: [{ origin: A, access: 'send', private: false, grantedAt: 6 }] })
    expect((await run(tools({ storage, net: regranted }).t, 'get', { url: `${A}/x` })).refused?.problem).toBe('not-allowed')
    expect(regranted.seen).toEqual([])
    const wrong = await run(tools({ storage }).t, 'get', { collection: 'Orders', request: 'Create' })
    expect(wrong.refused).toMatchObject({ problem: 'wrong-method' })
    expect(wrong.refused.detail).toContain('send')
  })

  it('refuses environments and saved requests when the call has no project', async () => {
    const t = tools().t
    expect((await run(t, 'get', { url: `${A}/x`, environment: 'Local' }, call({ project: null }))).refused?.problem).toBe('no-project')
    expect((await run(t, 'get', { collection: 'Orders', request: 'x' }, call({ project: null }))).refused?.problem).toBe('no-project')
    expect((await run(t, 'saved', {}, call({ project: null }))).refused?.problem).toBe('no-project')
    // A composed request needs no project
    expect((await run(t, 'get', { url: `${A}/x` }, call({ project: null }))).refused).toBeUndefined()
  })

  it('says a saved request holding •••• needs the person to type it again', async () => {
    const storage = storeWith({ collections: [{ name: 'Orders', requests: [{ name: 'Masked', draft: draft({ url: `${A}/v1`, headers: [{ name: 'Authorization', value: 'Bearer ••••', on: true }] }) }] }], allowed: allowA })
    const r = await run(tools({ storage }).t, 'get', { collection: 'Orders', request: 'Masked' })
    expect(r.refused).toMatchObject({ problem: 'masked-value' })
    expect(r.refused.detail).toContain('type it again')
  })

  it('names variables an environment does not have, and an unknown environment or request', async () => {
    const storage = storeWith({ environments: [{ name: 'Local', vars: [] }], allowed: allowA })
    const t = tools({ storage }).t
    const missing = await run(t, 'get', { url: '{{base}}/x', environment: 'Local' })
    expect(missing.refused).toMatchObject({ problem: 'missing-variables' })
    expect(missing.refused.detail).toContain('base')
    expect((await run(t, 'get', { url: `${A}/x`, environment: 'Nope' })).refused?.problem).toBe('unknown-environment')
    expect((await run(t, 'get', { collection: 'Nope', request: 'x' })).refused?.problem).toBe('unknown-request')
    expect((await run(t, 'get', { url: `${A}/x`, collection: 'Orders', request: 'x' })).refused?.problem).toBe('bad-input')
    expect((await run(t, 'get', {})).refused?.problem).toBe('bad-input')
    expect((await run(t, 'get', { url: `${A}/x`, headers: ['no colon'] })).refused?.problem).toBe('bad-input')
  })

  it('maps broker refusals before sending to problems and throws the rest', async () => {
    const answer = (msg: string) => fakeNet({ answer: () => new Error(msg) })
    const cases: Array<[string, string]> = [
      ['NOT_GRANTED: x', 'not-allowed'],
      ['PRIVATE_ADDRESS: x', 'not-allowed'],
      ['ORIGIN_NOT_LISTED: x', 'not-allowed'],
      ['SECRET_NOT_BOUND: the secret api_token may not be sent to x', 'secret'],
      ['SECRET_UNKNOWN: x', 'secret'],
      ['BAD_REQUEST: x', 'bad-request'],
      ['TOO_MANY_REQUESTS: x', 'busy'],
      ['TLS: the server’s certificate was refused', 'tls']
    ]
    for (const [msg, problem] of cases) expect((await run(tools({ net: answer(msg) }).t, 'get', { url: `${A}/x` })).refused?.problem, msg).toBe(problem)
    await expect(run(tools({ net: answer('TIMEOUT: no answer within 20 s') }).t, 'get', { url: `${A}/x` })).rejects.toThrow('TIMEOUT: no answer within 20 s')
    await expect(run(tools({ net: answer('NETWORK: reset') }).t, 'get', { url: `${A}/x` })).rejects.toThrow('NETWORK: reset')
  })

  it('answers a redirect it stopped at with redirectedTo', async () => {
    // Review Focus 3
    const net = fakeNet({ answer: () => ({ status: 302, headers: { location: `${B}/there` }, body: '', bodyEncoding: 'text', ms: 3, redirectedTo: B }) })
    const r = await run(tools({ net }).t, 'get', { url: `${A}/go` })
    expect(r.data.response).toMatchObject({ status: 302, redirectedTo: B })
    expect(r.data.response.body).toBe('')
  })

  it('refuses a tool it does not have, and every tool without the network permission', async () => {
    expect((await run(tools().t, 'nope', {})).refused?.problem).toBe('unknown-tool')
    const requests = createAgentRequests({ post: async () => {}, now: Date.now, newId: () => 'ar', setTimeout, clearTimeout })
    const t = createAgentTools({ net: undefined, storage: storeWith(), ui: loadUi(), newId: () => 'q', requests, post: async () => {} })
    for (const name of ['origins', 'saved', 'get']) expect((await run(t, name, { url: `${A}/x` })).refused?.problem).toBe('no-network')
  })
})

describe('the send tool', () => {
  const sendRig = (o: { storage?: ReturnType<typeof storeWith>; net?: ReturnType<typeof fakeNet>; approveIn?: number } = {}) => {
    const storage = o.storage ?? storeWith({ allowed: allowA })
    const net = o.net ?? fakeNet({ secrets: [{ name: 'api_token', origins: [A] }], answer: () => ({ status: 201, headers: { 'content-type': 'application/json' }, body: '{"id":7}', bodyEncoding: 'text', ms: 9 }) })
    const posts: Array<Record<string, any>> = []
    let n = 0
    const requests = createAgentRequests({ post: async (m: Record<string, any>) => void posts.push(m), now: Date.now, newId: () => `ar${++n}`, setTimeout, clearTimeout })
    const t = createAgentTools({ net, storage, ui: loadUi(), newId: () => 'q1', requests, post: async (m: Record<string, any>) => void posts.push(m) })
    const c = call({ effect: 'change', approveBy: new Date(Date.now() + (o.approveIn ?? 60_000)).toISOString() })
    return { t, net, storage, posts, requests, c }
  }
  const asked = async (posts: Array<Record<string, any>>) => {
    await vi.waitFor(() => expect(posts.some((p) => p.type === 'agent.request')).toBe(true))
    return posts.find((p) => p.type === 'agent.request')!.request
  }

  it('holds a send for the card and answers once the person sends it', async () => {
    const { t, net, posts, c } = sendRig()
    const result = t.callTool('send', { method: 'POST', url: `${A}/v1/orders`, headers: ['Authorization: Bearer {{secret:api_token}}'], body: '{"sku":"x"}' }, c, new AbortController().signal)
    const shown = await asked(posts)
    expect(shown).toMatchObject({ method: 'POST', url: `${A}/v1/orders`, headers: { Authorization: 'Bearer {{secret:api_token}}', 'Content-Type': 'application/json' }, body: '{"sku":"x"}', origin: A, projectName: 'shop' })
    expect(net.seen).toEqual([])
    const approved = t.approve(shown.id)
    expect(approved.claimed).toBe(true)
    await approved.done
    const r = await result
    expect(r.data.response).toMatchObject({ status: 201, body: '{"id":7}' })
    expect(r.summary).toBe(`POST ${A}/v1/orders: 201, 8 B, 9 ms`)
    expect(posts.find((p) => p.type === 'agent.request-outcome')).toMatchObject({ id: shown.id, state: 'done', status: 201 })
  })

  it('keeps an approved send to its own origin', async () => {
    const { t, net, posts, c } = sendRig({ storage: storeWith({ allowed: [...allowA, { origin: B, private: false, grantedAt: 5 }] }), net: fakeNet({ held: [{ origin: A, access: 'send', private: false, grantedAt: 5 }, { origin: B, access: 'send', private: false, grantedAt: 5 }] }) })
    void t.callTool('send', { method: 'DELETE', url: `${A}/v1/orders/7` }, c, new AbortController().signal)
    await t.approve((await asked(posts)).id).done
    expect(net.seen[0].options?.origins).toEqual([A])
  })

  it('answers declined and not approved as refused', async () => {
    const a = sendRig()
    const declined = a.t.callTool('send', { method: 'PUT', url: `${A}/v1/x`, body: '{}' }, a.c, new AbortController().signal)
    expect(a.t.decline((await asked(a.posts)).id)).toBe(true)
    expect((await declined).refused?.problem).toBe('declined')
    const b = sendRig({ approveIn: 40 })
    expect((await b.t.callTool('send', { method: 'PATCH', url: `${A}/v1/x`, body: '{}' }, b.c, new AbortController().signal)).refused?.problem).toBe('not-approved')
    expect(b.net.seen).toEqual([])
  })

  it('reports a send that may have reached the server as failed, and a broker refusal as not run', async () => {
    const failing = sendRig({ net: fakeNet({ answer: () => new Error('TIMEOUT: no answer within 30 s') }) })
    const failed = failing.t.callTool('send', { method: 'POST', url: `${A}/v1/x`, body: '{}' }, failing.c, new AbortController().signal)
    await failing.t.approve((await asked(failing.posts)).id).done
    await expect(failed).rejects.toThrow(/may have reached the server.*TIMEOUT: no answer within 30 s/)
    const refusing = sendRig({ net: fakeNet({ answer: () => new Error('SECRET_NOT_BOUND: the secret api_token may not be sent to x') }) })
    const notRun = refusing.t.callTool('send', { method: 'POST', url: `${A}/v1/x`, body: '{}' }, refusing.c, new AbortController().signal)
    await refusing.t.approve((await asked(refusing.posts)).id).done
    expect((await notRun).refused).toMatchObject({ problem: 'not-run', detail: expect.stringContaining('SECRET_NOT_BOUND') })
  })

  it('refuses a send whose origin was switched off or re-granted while it waited', async () => {
    // Review Focus 4
    const off = sendRig()
    const r1 = off.t.callTool('send', { method: 'POST', url: `${A}/v1/x`, body: '{}' }, off.c, new AbortController().signal)
    const id1 = (await asked(off.posts)).id
    off.storage.kept['agents:origins'] = []
    await off.t.approve(id1).done
    expect((await r1).refused?.problem).toBe('not-allowed')
    expect(off.net.seen).toEqual([])
    const held = [{ origin: A, access: 'send', private: false, grantedAt: 5 }]
    const regrant = sendRig({ net: fakeNet({ held }) })
    const r2 = regrant.t.callTool('send', { method: 'POST', url: `${A}/v1/x`, body: '{}' }, regrant.c, new AbortController().signal)
    const id2 = (await asked(regrant.posts)).id
    held[0] = { ...held[0], grantedAt: 6 }
    await regrant.t.approve(id2).done
    expect((await r2).refused?.problem).toBe('not-allowed')
    expect(regrant.net.seen).toEqual([])
    expect(regrant.posts.find((p) => p.type === 'agent.request-outcome')).toMatchObject({ id: id2, state: 'not-allowed' })
  })

  it('refuses a send to an origin not allowed, a body past 20,000 characters, and an unknown request to send', async () => {
    const { t, posts, c } = sendRig()
    expect((await t.callTool('send', { method: 'POST', url: `${B}/x`, body: '{}' }, c, new AbortController().signal)).refused?.problem).toBe('not-allowed')
    const big = sendRig({
      storage: storeWith({ collections: [{ name: 'Big', requests: [{ name: 'Upload', draft: draft({ method: 'POST', url: `${A}/up`, bodyKind: 'text', body: 'x'.repeat(20_001) }) }] }], allowed: allowA })
    })
    expect((await big.t.callTool('send', { collection: 'Big', request: 'Upload' }, big.c, new AbortController().signal)).refused?.problem).toBe('bad-request')
    expect(posts).toEqual([])
    expect(t.approve('nope').claimed).toBe(false)
    expect(t.decline('nope')).toBe(false)
  })
})

// Final review (branch 2)
describe('what a card offers is what goes', () => {
  const rig2 = (o: { held?: unknown[]; secrets?: unknown[]; storage?: ReturnType<typeof storeWith> } = {}) => {
    const storage = o.storage ?? storeWith({ allowed: allowA })
    const net = fakeNet({ held: o.held, secrets: o.secrets ?? [{ name: 'tok', origins: [A] }], answer: () => ({ status: 200, headers: {}, body: 'ok', bodyEncoding: 'text', ms: 1 }) })
    const posts: Array<Record<string, any>> = []
    let n = 0
    const requests = createAgentRequests({ post: async (m: Record<string, any>) => void posts.push(m), now: Date.now, newId: () => `ar${++n}`, setTimeout, clearTimeout })
    const t = createAgentTools({ net, storage, ui: loadUi(), newId: () => 'q1', requests, post: async (m: Record<string, any>) => void posts.push(m) })
    const c = call({ effect: 'change', approveBy: new Date(Date.now() + 60_000).toISOString() })
    const send = (input: Record<string, unknown>) => t.callTool('send', input, c, new AbortController().signal)
    return { t, net, posts, send }
  }

  // C1: the broker reads a URL by WHATWG's rules (tabs and line breaks dropped, dot segments resolved)
  it('shows and sends a URL resolved as the broker reads it', async () => {
    const { t, net, posts, send } = rig2()
    const sneaky = `${A}/v1/orders/7${'\n'.repeat(20)}/../../../v1/accounts/1`
    const result = send({ method: 'DELETE', url: sneaky })
    await vi.waitFor(() => expect(posts.some((p) => p.type === 'agent.request')).toBe(true))
    const shown = posts.find((p) => p.type === 'agent.request')!.request
    expect(shown.url).toBe(`${A}/v1/accounts/1`)
    await t.approve(shown.id).done
    await result
    expect(net.seen[0].req.url).toBe(shown.url)
    const got = await t.callTool('get', { url: `${A}/a/%2e%2e/b?q=1` }, call(), new AbortController().signal)
    expect(net.seen[1].req.url).toBe(`${A}/b?q=1`)
    expect(got.data.request.url).toBe(`${A}/b?q=1`)
  })

  // I1: a card is a panel message: bounded in bytes, whatever the characters
  it('refuses a send whose card would be past 40,000 bytes', async () => {
    const { posts, send } = rig2()
    expect((await send({ method: 'POST', url: `${A}/x`, headers: [`X-Big: ${'x'.repeat(41_000)}`] })).refused?.problem).toBe('bad-request')
    const korean = '가'.repeat(16_000)
    expect((await send({ method: 'POST', url: `${A}/x`, body: `{"k":"${korean}"}` })).refused?.problem).toBe('bad-request')
    expect(posts).toEqual([])
  })

  // Minor 1: a card only ever offers a request that can go out
  it('refuses before any card a send the broker would refuse', async () => {
    const readOnly = rig2({ held: [{ origin: A, access: 'read', private: false, grantedAt: 5 }] })
    expect((await readOnly.send({ method: 'POST', url: `${A}/x`, body: '{}' })).refused).toMatchObject({ problem: 'read-only', detail: expect.stringContaining('only read') })
    const r = rig2()
    for (const headers of [['X-T: a\rb'], ['X-T: a\u0000b'], ['Host: evil.test'], ['Proxy-Authorization: x'], ['Bad Name: x']])
      expect((await r.send({ method: 'POST', url: `${A}/x`, headers })).refused?.problem, headers[0]).toBe('bad-request')
    expect((await r.send({ method: 'POST', url: `${A}/x`, headers: ['X-T: {{secret:nope}}'] })).refused?.problem).toBe('secret')
    const unbound = rig2({ secrets: [{ name: 'tok', origins: [B] }] })
    expect((await unbound.send({ method: 'POST', url: `${A}/x`, headers: ['X-T: {{secret:tok}}'] })).refused?.problem).toBe('secret')
    expect((await r.send({ method: 'POST', url: `${A}/x`, headers: ['X-T: {{secret:tok}}', 'Range: bytes=0-1'] })).refused?.problem).toBe('bad-request')
    expect([...readOnly.posts, ...r.posts, ...unbound.posts]).toEqual([])
    // A GET with a header the broker refuses goes nowhere either
    expect((await r.t.callTool('get', { url: `${A}/x`, headers: ['Host: evil.test'] }, call(), new AbortController().signal)).refused?.problem).toBe('bad-request')
    expect(r.net.seen).toEqual([])
  })

  // Minor 2
  it('refuses a method, query or headers given with a saved request', async () => {
    const storage = storeWith({ collections: [{ name: 'Orders', requests: [{ name: 'Create', draft: draft({ method: 'POST', url: `${A}/v1/orders` }) }, { name: 'List', draft: draft({ url: `${A}/v1/orders` }) }] }], allowed: allowA })
    const { send, t } = rig2({ storage })
    for (const extra of [{ method: 'PUT' }, { query: ['a=1'] }, { headers: ['X-A: 1'] }])
      expect((await send({ collection: 'Orders', request: 'Create', ...extra })).refused?.problem, JSON.stringify(extra)).toBe('bad-input')
    expect((await t.callTool('get', { collection: 'Orders', request: 'List', method: 'HEAD' }, call(), new AbortController().signal)).refused?.problem).toBe('bad-input')
  })
})

void ROOT
