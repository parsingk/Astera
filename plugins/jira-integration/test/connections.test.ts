// Jira Cloud connections (batch D design §3): an email and an API token turned into Basic auth by the broker, a token with
// scopes reaching api.atlassian.com by the site's cloud id, Data Center refused, and the per-connection "may send" flag a
// scoped connection keeps on top of api.atlassian.com's one grant.
import { describe, it, expect } from 'vitest'
import { createConnections, CONNECTIONS_MAX } from '../lib/connections.mjs'

type Req = { method: string; url: string; headers?: Record<string, string>; body?: string }
type Grant = { origin: string; access: 'read' | 'send'; private: boolean; grantedAt: number }

/** A broker answering by URL, recording what it was asked. */
function rig(answers: Record<string, { status: number; json?: unknown; text?: string; base64?: boolean }>, grants: Grant[] = [], o: { slow?: boolean; gate?: Promise<void> } = {}) {
  const store = new Map<string, unknown>()
  const asked: { req: Req; origins?: string[] }[] = []
  const net = {
    async request(req: Req, o: { origins?: string[] } = {}) {
      asked.push({ req, origins: o.origins })
      await gate
      const key = Object.keys(answers).find((k) => req.url.startsWith(k))
      if (key === undefined) throw new Error(`NETWORK: nothing at ${req.url}`)
      const a = answers[key]
      const text = a.text ?? (a.json !== undefined ? JSON.stringify(a.json) : '')
      return { status: a.status, headers: { 'content-type': a.json !== undefined ? 'application/json' : 'text/plain' }, body: a.base64 ? Buffer.from(text).toString('base64') : text, bodyEncoding: a.base64 ? 'base64' : 'text' }
    },
    async origins() {
      return grants
    }
  }
  let n = 0
  const gate = o.gate
  // A store that answers after a delay, as the Host's does
  const later = async (): Promise<void> => {
    if (o.slow) await new Promise((x) => setTimeout(x, 2))
  }
  const storage = {
    get: async (k: string) => (await later(), structuredClone(store.get(k))),
    set: async (k: string, v: unknown) => (await later(), void store.set(k, structuredClone(v))),
    delete: async (k: string) => void store.delete(k)
  }
  const connections = createConnections({ storage, net, newId: () => `c${++n}`, now: () => 1000 })
  return { connections, asked, store, grants }
}

const SITE = 'https://acme.atlassian.net'
const myself = { status: 200, json: { accountId: 'acc-1', displayName: 'Kim Dev', timeZone: 'Asia/Seoul' } }
const cloud = { status: 200, json: { deploymentType: 'Cloud', version: '1001.0.0' } }
/** Marks a connection as checked, as a good check leaves it. */
const checked = (r: ReturnType<typeof rig>, id: string): void => {
  const list = r.store.get('conn:list') as { id: string; account?: unknown }[]
  for (const x of list) if (x.id === id) x.account = { accountId: 'acc-1', displayName: 'Kim', timeZone: 'Asia/Seoul' }
}

describe('connections', () => {
  it('sends Basic auth as a broker reference with the email encoded, to the connection’s origin only', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: myself })
    const c = await r.connections.add({ site: SITE, email: 'kim+dev@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    await r.connections.request(c, { method: 'GET', path: '/myself' })
    expect(r.asked[0].req.headers?.Authorization).toBe('Basic {{basic:jira-c1:kim%2Bdev%40acme.io}}')
    expect(r.asked[0].req.headers?.Accept).toBe('application/json')
    expect(r.asked[0].origins).toEqual([SITE])
  })

  it('checks a Cloud site and keeps the account and its time zone', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: myself, [`${SITE}/rest/api/3/serverInfo`]: cloud })
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    expect(await r.connections.check(c.id)).toMatchObject({ ok: true, account: { accountId: 'acc-1', displayName: 'Kim Dev', timeZone: 'Asia/Seoul' } })
    expect((await r.connections.get(c.id)).account.timeZone).toBe('Asia/Seoul')
  })

  it('refuses a Jira that is not Cloud', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: myself, [`${SITE}/rest/api/3/serverInfo`]: { status: 200, json: { deploymentType: 'Server' } } })
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    expect(await r.connections.check(c.id)).toEqual({ ok: false, problem: 'pNotCloud' })
  })

  it('reads a scoped connection’s cloud id from the site, then asks api.atlassian.com', async () => {
    const api = 'https://api.atlassian.com/ex/jira/cloud-9/rest/api/3'
    const r = rig({ [`${SITE}/_edge/tenant_info`]: { status: 200, json: { cloudId: 'cloud-9' } }, [`${api}/myself`]: myself, [`${api}/serverInfo`]: cloud })
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: true, tokenSecret: 'jira-c1' })
    expect(await r.connections.check(c.id)).toMatchObject({ ok: true })
    expect(r.asked.map((a) => a.req.url)).toEqual([`${SITE}/_edge/tenant_info`, `${api}/myself`, `${api}/serverInfo`])
    // The tenant lookup carries no token
    expect(r.asked[0].req.headers?.Authorization).toBeUndefined()
    expect(r.asked[1].origins).toEqual(['https://api.atlassian.com'])
    expect((await r.connections.get(c.id)).cloudId).toBe('cloud-9')
  })

  it('says to use the atlassian.net address when a custom domain refuses Basic auth', async () => {
    const r = rig({ ['https://jira.acme.com/rest/api/3/myself']: { status: 401, json: { message: 'no' } } })
    const c = await r.connections.add({ site: 'https://jira.acme.com', email: 'kim@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    expect(await r.connections.check(c.id)).toEqual({ ok: false, problem: 'pCustomDomain' })
  })

  it('says the token was refused on an atlassian.net site', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: { status: 401, json: {} } })
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    expect(await r.connections.check(c.id)).toEqual({ ok: false, problem: 'pAuth' })
  })

  it('lets a scoped connection send only when its own flag is on as well as the address’s send grant', async () => {
    const grants: Grant[] = [{ origin: 'https://api.atlassian.com', access: 'send', private: false, grantedAt: 5 }]
    const r = rig({}, grants)
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: true, tokenSecret: 'jira-c1' })
    expect(await r.connections.canSend(await r.connections.get(c.id))).toBe(false)
    await r.connections.setMayWrite(c.id, true)
    expect(await r.connections.canSend(await r.connections.get(c.id))).toBe(true)
    grants[0].access = 'read'
    expect(await r.connections.canSend(await r.connections.get(c.id))).toBe(false)
  })

  it('lets a site connection send on its site’s send grant alone', async () => {
    const r = rig({}, [{ origin: SITE, access: 'send', private: false, grantedAt: 5 }])
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: false, tokenSecret: 'jira-c1' })
    expect(await r.connections.canSend(c)).toBe(true)
  })

  it('ties the agents switch to the site’s grant, and a scoped connection’s also to its flag', async () => {
    const grants: Grant[] = [{ origin: SITE, access: 'read', private: false, grantedAt: 5 }, { origin: 'https://api.atlassian.com', access: 'send', private: false, grantedAt: 9 }]
    const r = rig({}, grants)
    const c = await r.connections.add({ site: SITE, email: 'kim@acme.io', scoped: true, tokenSecret: 'jira-c1' })
    checked(r, c.id)
    await r.connections.setMayWrite(c.id, true)
    await r.connections.setAgents(c.id, true)
    expect((await r.connections.allowedForAgents()).map((x: { id: string }) => x.id)).toEqual([c.id])
    // api.atlassian.com granted again (as at a plugin update) changes nothing
    grants[1].grantedAt = 99
    expect((await r.connections.allowedForAgents()).length).toBe(1)
    // the site granted again switches it off
    grants[0].grantedAt = 6
    expect((await r.connections.allowedForAgents()).length).toBe(0)
    expect((await r.connections.list())[0].agentsDropped).toBe(true)
    // turning the flag off switches agents off too
    grants[0].grantedAt = 5
    await r.connections.setAgents(c.id, true)
    await r.connections.setMayWrite(c.id, false)
    expect((await r.connections.allowedForAgents()).length).toBe(0)
  })

  // Final review I3: connection writes were not queued, so two checks at once lost one's account
  it('keeps both accounts when two connections are checked at once', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: myself, [`${SITE}/rest/api/3/serverInfo`]: cloud }, [], { slow: true })
    const a = await r.connections.add({ site: SITE, email: 'a@acme.io', scoped: false, tokenSecret: 's1' })
    const b = await r.connections.add({ site: SITE, email: 'b@acme.io', scoped: false, tokenSecret: 's2' })
    const answers = await Promise.all([r.connections.check(a.id), r.connections.check(b.id)])
    expect(answers.every((x: { ok: boolean }) => x.ok)).toBe(true)
    expect((await r.connections.get(a.id)).account?.accountId).toBe('acc-1')
    expect((await r.connections.get(b.id)).account?.accountId).toBe('acc-1')
  })

  it('a check that ends after its connection was removed does not bring it back', async () => {
    let open: () => void = () => {}
    const r = rig({ [`${SITE}/rest/api/3/myself`]: myself, [`${SITE}/rest/api/3/serverInfo`]: cloud }, [], { gate: new Promise<void>((x) => (open = x)) })
    const c = await r.connections.add({ site: SITE, email: 'k@acme.io', scoped: false, tokenSecret: 's1' })
    const checking = r.connections.check(c.id)
    await r.connections.remove(c.id)
    open()
    expect(await checking).toEqual({ ok: false, problem: 'pNoConnection' })
    expect(r.store.get('conn:list')).toEqual([])
  })

  it('keeps no time zone for an account that names none, so JQL dates are not read as UTC', async () => {
    const r = rig({ [`${SITE}/rest/api/3/myself`]: { status: 200, json: { accountId: 'acc-1', displayName: 'Kim' } }, [`${SITE}/rest/api/3/serverInfo`]: cloud })
    const c = await r.connections.add({ site: SITE, email: 'k@acme.io', scoped: false, tokenSecret: 's1' })
    await r.connections.check(c.id)
    expect((await r.connections.get(c.id)).account?.timeZone).toBe('')
  })

  // Final review I5: the switch turned on and sprang back off saying the site was allowed again
  it('refuses agents on a scoped connection that may not send, saying so', async () => {
    const r = rig({}, [{ origin: SITE, access: 'read', private: false, grantedAt: 5 }])
    const c = await r.connections.add({ site: SITE, email: 'k@acme.io', scoped: true, tokenSecret: 's1' })
    checked(r, c.id)
    expect(await r.connections.setAgents(c.id, true)).toEqual({ problem: 'pAgentsNeedSending' })
    expect((await r.connections.list())[0]).toMatchObject({ agents: { on: false }, agentsDropped: false })
  })

  // Final review M7: a connection no check has passed stays out of agents' reach, and a scoped one without its cloud id asks nothing
  it('keeps a connection no check has passed from agents', async () => {
    const r = rig({}, [{ origin: SITE, access: 'read', private: false, grantedAt: 5 }])
    const c = await r.connections.add({ site: SITE, email: 'k@acme.io', scoped: false, tokenSecret: 's1' })
    expect(await r.connections.setAgents(c.id, true)).toEqual({ problem: 'pNotChecked' })
    const list = r.store.get('conn:list') as { agents: unknown }[]
    list[0].agents = { on: true, grantedAt: 5, private: false }
    expect(await r.connections.allowedForAgents()).toEqual([])
  })

  it('asks nothing for a scoped connection whose cloud id is not known yet', async () => {
    const r = rig({})
    const c = await r.connections.add({ site: SITE, email: 'k@acme.io', scoped: true, tokenSecret: 's1' })
    await expect(r.connections.request(c, { method: 'GET', path: '/myself' })).rejects.toThrow(/cloud id/)
    expect(r.asked).toEqual([])
  })

  // Final review M5: a long non-ASCII email encodes past what Basic auth's reference carries
  it('refuses an email that encodes to more than 320 characters', async () => {
    const r = rig({})
    expect(await r.connections.add({ site: SITE, email: `${'김'.repeat(40)}@acme.io`, scoped: false, tokenSecret: 's1' })).toEqual({ problem: 'pEmailTooLong' })
  })

  it(`keeps at most ${10} connections`, async () => {
    const r = rig({})
    expect(CONNECTIONS_MAX).toBe(10)
    for (let i = 0; i < 10; i++) await r.connections.add({ site: SITE, email: `k${i}@acme.io`, scoped: false, tokenSecret: `s${i}` })
    expect(await r.connections.add({ site: SITE, email: 'k10@acme.io', scoped: false, tokenSecret: 's10' })).toEqual({ problem: 'pTooMany' })
  })

  it('refuses a bad site, email, label or secret name', async () => {
    const r = rig({})
    expect(await r.connections.add({ site: 'http://acme.atlassian.net', email: 'k@a.io', scoped: false, tokenSecret: 's' })).toEqual({ problem: 'pNotHttps' })
    expect(await r.connections.add({ site: SITE, email: 'not an email', scoped: false, tokenSecret: 's' })).toEqual({ problem: 'pBadEmail' })
    expect(await r.connections.add({ site: SITE, email: 'k@a.io', label: 'x'.repeat(61), scoped: false, tokenSecret: 's' })).toEqual({ problem: 'pBadLabel' })
    expect(await r.connections.add({ site: SITE, email: 'k@a.io', scoped: false, tokenSecret: 'bad name' })).toEqual({ problem: 'pBadSecret' })
  })

  it('names a connection by its site when no label is given, and removes it', async () => {
    const r = rig({})
    const c = await r.connections.add({ site: SITE, email: 'k@a.io', scoped: false, tokenSecret: 's' })
    expect(c.label).toBe('acme.atlassian.net')
    await r.connections.remove(c.id)
    expect(await r.connections.list()).toEqual([])
  })

  it('reads an answer the broker handed over as base64 as text', async () => {
    const r = rig({ [`${SITE}/rest/api/3/issue/1`]: { status: 200, json: { key: 'ENG-1', note: 'é' }, base64: true } })
    const c = await r.connections.add({ site: SITE, email: 'k@a.io', scoped: false, tokenSecret: 's' })
    expect((await r.connections.request(c, { method: 'GET', path: '/issue/1' })).json).toEqual({ key: 'ENG-1', note: 'é' })
  })

  it('puts a query and a JSON body on a request', async () => {
    const r = rig({ [`${SITE}/rest/api/3/search/jql`]: { status: 200, json: { issues: [] } } })
    const c = await r.connections.add({ site: SITE, email: 'k@a.io', scoped: false, tokenSecret: 's' })
    await r.connections.request(c, { method: 'POST', path: '/search/jql', query: { maxResults: 50 }, body: { jql: 'project = "ENG"' } })
    expect(r.asked[0].req.url).toBe(`${SITE}/rest/api/3/search/jql?maxResults=50`)
    expect(r.asked[0].req.headers?.['Content-Type']).toBe('application/json')
    expect(r.asked[0].req.body).toBe('{"jql":"project = \\"ENG\\""}')
  })
})
