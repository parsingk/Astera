// What the panel asks the Host code (batch C design §7): the project's state, connections added and checked, watches,
// proposals hidden, the branch's merge request and pipelines, a project linked by hand, and the agent cards.
import { describe, it, expect } from 'vitest'
import { createServer, MAP_PREFIX } from '../lib/server.mjs'
import { projectKeyOf } from '../lib/watches.mjs'

const ROOT = 'F:\\work\\web'
const conn = { id: 'c1', origin: 'https://gitlab.example.com', basePath: '', tokenSecret: 'gitlab.a', label: 'GitLab', agents: { on: false } }

function rig(routes: Record<string, { status?: number; json?: unknown }> = {}, remote: string | null = 'https://gitlab.example.com/g/web.git') {
  const store = new Map<string, unknown>()
  const calls: unknown[][] = []
  const server = createServer({
    connections: {
      list: async () => [{ ...conn, agentsDropped: false }],
      get: async (id: string) => (id === 'c1' ? conn : undefined),
      add: async (i: Record<string, unknown>) => (i.url === 'bad' ? { problem: 'not-https' } : { ...conn, id: 'c2' }),
      remove: async (id: string) => void calls.push(['remove', id]),
      setAgents: async (id: string, on: boolean) => (id === 'c1' ? (calls.push(['agents', id, on]), conn) : { problem: 'no-connection' }),
      request: async (_c: unknown, r: { path: string }) => {
        const x = routes[r.path]
        return x ? { status: x.status ?? 200, headers: {}, text: '', ...(x.json !== undefined ? { json: x.json } : {}) } : { status: 404, headers: {}, text: '' }
      }
    } as never,
    watches: {
      list: async () => [{ id: 'w1', projectKey: projectKeyOf(ROOT) }, { id: 'w2', projectKey: 'other' }],
      proposalsFor: async () => ({ proposals: [{ id: 'c1:7#1' }], elsewhere: [] }),
      add: async (i: Record<string, unknown>) => (calls.push(['watch.add', i]), { id: 'w3' }),
      remove: async (id: string) => void calls.push(['watch.remove', id]),
      pollNow: async (id: string) => void calls.push(['poll', id]),
      hide: async (key: string, id: string) => void calls.push(['hide', key, id]),
      onTokenChanged: (id: string) => void calls.push(['token', id]),
      removeByConnection: async (id: string) => void calls.push(['watches.removeByConnection', id])
    } as never,
    tools: {
      pending: () => [{ id: 'card1', tool: 'comment_merge_request' }],
      approve: (id: unknown) => ({ claimed: id === 'card1', done: Promise.resolve() }),
      decline: (id: unknown) => id === 'card1'
    } as never,
    storage: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      keys: async () => [...store.keys()]
    },
    git: { remote: async () => remote, branch: async () => 'fix', head: async () => 'abc' },
    log: () => {}
  })
  return { server, store, calls }
}

describe('the panel’s messages', () => {
  it('answers the state of the panel’s project only', async () => {
    const { server } = rig()
    const r = await server.handle({ v: 1, type: 'state', projectRoot: ROOT })
    expect(r).toMatchObject({ ok: true, watches: [{ id: 'w1' }], proposals: [{ id: 'c1:7#1' }], mapping: null })
  })

  it('adds a connection or says why not', async () => {
    const { server } = rig()
    expect(await server.handle({ v: 1, type: 'connection.add', url: 'https://x', label: 'X', tokenSecret: 'gitlab.b' })).toMatchObject({ ok: true, connection: { id: 'c2' } })
    expect(await server.handle({ v: 1, type: 'connection.add', url: 'bad', label: 'X', tokenSecret: 'gitlab.b' })).toMatchObject({ ok: false, problem: 'not-https' })
  })

  it('checks a connection: its version and its token scopes, null where GitLab does not say', async () => {
    const { server } = rig({ '/version': { json: { version: '19.6.2' } }, '/personal_access_tokens/self': { json: { scopes: ['read_api'] } } })
    expect(await server.handle({ v: 1, type: 'connection.check', id: 'c1' })).toEqual({ v: 1, ok: true, id: 'c1', tokenRefused: false, version: '19.6.2', scopes: ['read_api'] })
    const old = rig({ '/version': { json: { version: '15.11.0' } } })
    expect(await old.server.handle({ v: 1, type: 'connection.check', id: 'c1' })).toMatchObject({ version: '15.11.0', scopes: null })
    const refused = rig({ '/version': { status: 401 } })
    expect(await refused.server.handle({ v: 1, type: 'connection.check', id: 'c1' })).toMatchObject({ tokenRefused: true })
  })

  it('passes watches, polls, hides and a changed token on, in the panel’s project', async () => {
    const { server, calls } = rig()
    await server.handle({ v: 1, type: 'watch.add', projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/web', label: 'astera', intervalMinutes: 5 })
    await server.handle({ v: 1, type: 'watch.poll', id: 'w1' })
    await server.handle({ v: 1, type: 'proposal.hide', projectRoot: ROOT, id: 'c1:7#1' })
    await server.handle({ v: 1, type: 'connection.tokenChanged', id: 'c1' })
    expect(calls).toEqual([
      ['watch.add', { projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/web', label: 'astera', intervalMinutes: 5 }],
      ['poll', 'w1'],
      ['hide', projectKeyOf(ROOT), 'c1:7#1'],
      ['token', 'c1']
    ])
  })

  it('answers the branch’s merge request, its failed jobs and the latest pipelines', async () => {
    const { server } = rig({
      '/projects/g%2Fweb': { json: { id: 7 } },
      '/projects/7/merge_requests': { json: [{ iid: 42, title: 'Fix', source_branch: 'fix', target_branch: 'main', sha: 'abc', web_url: 'm' }] },
      '/projects/7/merge_requests/42': { json: { head_pipeline: { id: 9, status: 'failed', web_url: 'p' } } },
      '/projects/7/pipelines/9/jobs': { json: [{ id: 5, name: 'test', stage: 'test', duration: 12, web_url: 'j' }] },
      '/projects/7/pipelines': { json: [{ id: 9, status: 'failed', sha: 'abc', ref: 'fix', created_at: 't', web_url: 'p' }] }
    })
    const r = await server.handle({ v: 1, type: 'mr.view', projectRoot: ROOT })
    expect(r).toMatchObject({
      ok: true,
      match: { connection: 'GitLab', projectPath: 'g/web' },
      branch: 'fix',
      head: 'abc',
      mr: { iid: 42, head: 'abc', pipeline: { id: 9, status: 'failed' } },
      failedJobs: [{ id: 5, name: 'test' }],
      pipelines: [{ id: 9, status: 'failed' }]
    })
  })

  // Final review I4: the panel's folder and git's spelling of it are one project
  it('finds a link by any spelling of the folder', async () => {
    const { server } = rig()
    await server.handle({ v: 1, type: 'map.set', projectRoot: 'D:\\work\\web', connectionId: 'c1', projectPath: 'team/web' })
    expect(await server.mapping('d:/work/web/')).toEqual({ connectionId: 'c1', projectPath: 'team/web' })
  })

  // Final review M1: a check that finds the token good again resumes the connection's watches
  it('resumes a connection’s watches when a check finds its token good', async () => {
    const { server, calls } = rig({ '/version': { json: { version: '19.6.2' } } })
    await server.handle({ v: 1, type: 'connection.check', id: 'c1' })
    expect(calls).toContainEqual(['token', 'c1'])
  })

  // Final review M5: a removed connection takes its watches and the links to it along
  it('removes a connection with its watches and the projects linked to it', async () => {
    const { server, calls, store } = rig()
    await server.handle({ v: 1, type: 'map.set', projectRoot: ROOT, connectionId: 'c1', projectPath: 'team/web' })
    await server.handle({ v: 1, type: 'connection.remove', id: 'c1' })
    expect(calls).toContainEqual(['watches.removeByConnection', 'c1'])
    expect([...store.keys()].filter((k) => k.startsWith(MAP_PREFIX))).toEqual([])
  })

  // Final review I6
  it('shows the remote without its user and token when nothing matches it', async () => {
    const { server } = rig({}, 'https://oauth2:glpat-x1@github.com/g/web.git')
    expect(await server.handle({ v: 1, type: 'mr.view', projectRoot: ROOT })).toMatchObject({ match: null, remote: 'https://github.com/g/web.git' })
  })

  it('links a project by hand and unlinks it', async () => {
    const { server, store } = rig()
    await server.handle({ v: 1, type: 'map.set', projectRoot: ROOT, connectionId: 'c1', projectPath: ' team/web ' })
    expect(store.get(MAP_PREFIX + projectKeyOf(ROOT))).toEqual({ connectionId: 'c1', projectPath: 'team/web' })
    expect(await server.mapping(ROOT)).toEqual({ connectionId: 'c1', projectPath: 'team/web' })
    await server.handle({ v: 1, type: 'map.clear', projectRoot: ROOT })
    expect(await server.mapping(ROOT)).toBeNull()
  })

  it('lists the cards, sends one once and declines', async () => {
    const { server } = rig()
    expect(await server.handle({ v: 1, type: 'agent.pending' })).toMatchObject({ ok: true, requests: [{ id: 'card1' }], more: 0 })
    expect(await server.handle({ v: 1, type: 'agent.send', id: 'card1' })).toMatchObject({ ok: true, sending: true })
    expect(await server.handle({ v: 1, type: 'agent.send', id: 'gone' })).toMatchObject({ ok: false, problem: 'gone' })
    expect(await server.handle({ v: 1, type: 'agent.decline', id: 'card1' })).toMatchObject({ ok: true, declined: true })
  })

  it('refuses a message it does not know', async () => {
    const { server } = rig()
    expect(await server.handle({ v: 1, type: 'nope' })).toMatchObject({ ok: false, problem: 'bad-message' })
    expect(await server.handle('x')).toMatchObject({ ok: false, problem: 'bad-message' })
  })
})
