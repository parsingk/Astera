// What the panel asks the Host code (batch D design §7): the project's state (connections, watches, proposals, report
// cards), connections added, checked and removed with all they carry, watches, proposals hidden, report cards sent or
// dismissed, and the agent cards.
import { describe, it, expect } from 'vitest'
import { createServer } from '../lib/server.mjs'
import { projectKeyOf } from '../lib/watches.mjs'

const ROOT = 'F:\\work\\web'
const KEY = projectKeyOf(ROOT)
const conn = { id: 'c1', label: 'Acme', site: 'https://acme.atlassian.net', email: 'k@a.io', scoped: false, tokenSecret: 's', mayWrite: false, agents: { on: false } }

function rig(o: { check?: unknown; proposals?: unknown[]; reports?: unknown[] } = {}) {
  const calls: unknown[][] = []
  const server = createServer({
    connections: {
      list: async () => [{ ...conn, agentsDropped: false, access: 'read', canSend: false }],
      add: async (i: Record<string, unknown>) => (i.site === 'bad' ? { problem: 'pNotHttps' } : (calls.push(['add', i]), { ...conn, id: 'c2' })),
      check: async (id: string) => (calls.push(['check', id]), o.check ?? { ok: true, account: { accountId: 'a', displayName: 'Kim', timeZone: 'UTC' }, deploymentType: 'Cloud' }),
      remove: async (id: string) => void calls.push(['remove', id]),
      setAgents: async (id: string, on: boolean) => (id === 'c1' ? (calls.push(['agents', id, on]), conn) : { problem: 'pNoConnection' }),
      setMayWrite: async (id: string, on: boolean) => (calls.push(['mayWrite', id, on]), conn)
    } as never,
    watches: {
      list: async () => [{ id: 'w1', projectKey: KEY }, { id: 'w2', projectKey: 'other' }],
      proposalsFor: async () => ({ proposals: o.proposals ?? [{ id: 'c1:10001' }], elsewhere: [] }),
      add: async (i: Record<string, unknown>) => (calls.push(['watch.add', i]), i.jiraProject === 'bad' ? { problem: 'pBadProject' } : { id: 'w3' }),
      remove: async (id: string) => void calls.push(['watch.remove', id]),
      pollNow: async (id: string) => void calls.push(['poll', id]),
      hide: async (key: string, id: string) => void calls.push(['hide', key, id]),
      onTokenChanged: (id: string) => void calls.push(['token', id]),
      removeByConnection: async (id: string) => void calls.push(['watches.removeByConnection', id])
    } as never,
    reports: {
      cardsFor: async (key: string) => (key === KEY ? (o.reports ?? [{ id: 'report:r1:completed' }]) : []),
      refresh: async () => void calls.push(['reports.refresh']),
      transitions: async (id: string) => (calls.push(['transitions', id]), [{ id: '31', name: 'Done', to: 'Done' }]),
      send: async (id: string, i: Record<string, unknown>) => (calls.push(['send', id, i]), id === 'report:r1:completed' ? { ok: true } : { ok: false, problem: 'pGone' }),
      dismiss: async (id: string) => void calls.push(['dismiss', id]),
      removeByConnection: async (id: string) => void calls.push(['reports.removeByConnection', id])
    } as never,
    tools: {
      pending: () => [{ id: 'card1', tool: 'comment_issue' }],
      approve: (id: unknown) => ({ claimed: id === 'card1', done: Promise.resolve() }),
      decline: (id: unknown) => id === 'card1'
    } as never,
    log: () => {}
  })
  const send = (type: string, body: Record<string, unknown> = {}) => server.handle({ v: 1, type, projectRoot: ROOT, ...body })
  return { server, calls, send }
}

describe('the panel’s Host side', () => {
  it('answers the project’s state: connections, its watches, proposals and report cards', async () => {
    const r = rig()
    expect(await r.send('state')).toEqual({
      v: 1,
      ok: true,
      connections: [{ ...conn, agentsDropped: false, access: 'read', canSend: false }],
      watches: [{ id: 'w1', projectKey: KEY }],
      proposals: [{ id: 'c1:10001' }],
      elsewhere: [],
      reports: [{ id: 'report:r1:completed' }]
    })
  })

  // Final review I4: 200 proposals with Korean titles came to more than a panel message's 64 KiB, and the panel stayed empty
  it('answers a state that fits a panel message, saying how many proposals and cards it left out', async () => {
    const title = '가'.repeat(60)
    const proposals = Array.from({ length: 200 }, (_, i) => ({ id: `c1:${10000 + i}`, watchId: 'w1', issueId: String(10000 + i), key: `ENG-${i}`, title, url: `https://acme.atlassian.net/browse/ENG-${i}`, createdAt: '2026-12-07T10:00:00.000Z' }))
    const reports = Array.from({ length: 100 }, (_, i) => ({ id: `report:r${i}:completed`, evidence: { jobTitle: title, tasks: Array.from({ length: 30 }, () => ({ title, status: 'completed' })) } }))
    const r = rig({ proposals, reports })
    const a = (await r.send('state')) as { proposals: unknown[]; reports: unknown[]; moreProposals?: number; moreReports?: number }
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(64 * 1024)
    expect(a.proposals.length).toBeGreaterThan(0)
    expect(a.reports.length).toBeGreaterThan(0)
    expect(a.proposals.length + (a.moreProposals ?? 0)).toBe(200)
    expect(a.reports.length + (a.moreReports ?? 0)).toBe(100)
  })

  it('adds a connection and names a refusal by its code', async () => {
    const r = rig()
    expect(await r.send('connection.add', { site: 'https://acme.atlassian.net', email: 'k@a.io', label: '', scoped: true, tokenSecret: 'jira.1' })).toMatchObject({ ok: true, connection: { id: 'c2' } })
    expect(r.calls[0]).toEqual(['add', { site: 'https://acme.atlassian.net', email: 'k@a.io', label: '', scoped: true, tokenSecret: 'jira.1' }])
    expect(await r.send('connection.add', { site: 'bad' })).toMatchObject({ ok: false, problem: 'pNotHttps' })
  })

  it('checks a connection, and a good check asks its watches again', async () => {
    const r = rig()
    expect(await r.send('connection.check', { id: 'c1' })).toMatchObject({ ok: true, check: { ok: true, account: { displayName: 'Kim' } } })
    expect(r.calls).toEqual([['check', 'c1'], ['token', 'c1']])
    const bad = rig({ check: { ok: false, problem: 'pAuth' } })
    expect(await bad.send('connection.check', { id: 'c1' })).toMatchObject({ ok: true, check: { ok: false, problem: 'pAuth' } })
    expect(bad.calls).toEqual([['check', 'c1']])
  })

  it('removes a connection with its watches and report cards', async () => {
    const r = rig()
    await r.send('connection.remove', { id: 'c1' })
    expect(r.calls).toEqual([['watches.removeByConnection', 'c1'], ['reports.removeByConnection', 'c1'], ['remove', 'c1']])
  })

  it('switches agents and a scoped connection’s own sending', async () => {
    const r = rig()
    expect(await r.send('connection.agents', { id: 'c1', on: true })).toMatchObject({ ok: true })
    expect(await r.send('connection.agents', { id: 'zz', on: true })).toMatchObject({ ok: false, problem: 'pNoConnection' })
    expect(await r.send('connection.mayWrite', { id: 'c1', on: true })).toMatchObject({ ok: true })
    expect(await r.send('connection.mayWrite', { id: 'c1' })).toMatchObject({ ok: false, problem: 'bad-message' })
    expect(r.calls).toContainEqual(['mayWrite', 'c1', true])
  })

  it('adds, polls and removes watches of the panel’s project', async () => {
    const r = rig()
    expect(await r.send('watch.add', { connectionId: 'c1', jiraProject: 'ENG', labels: ['astera'], assignee: 'me', types: [], statusCategories: [], intervalMinutes: 5 })).toMatchObject({ ok: true })
    expect(r.calls[0]).toEqual(['watch.add', { projectRoot: ROOT, connectionId: 'c1', jiraProject: 'ENG', labels: ['astera'], assignee: 'me', types: [], statusCategories: [], intervalMinutes: 5 }])
    expect(await r.send('watch.add', { jiraProject: 'bad' })).toMatchObject({ ok: false, problem: 'pBadProject' })
    await r.send('watch.poll', { id: 'w1' })
    await r.send('watch.remove', { id: 'w1' })
    await r.send('proposal.hide', { id: 'c1:10001' })
    expect(r.calls).toContainEqual(['hide', KEY, 'c1:10001'])
  })

  it('reads a card’s transitions, sends it and dismisses it', async () => {
    const r = rig()
    expect(await r.send('report.transitions', { id: 'report:r1:completed' })).toMatchObject({ ok: true, transitions: [{ id: '31' }] })
    expect(await r.send('report.send', { id: 'report:r1:completed', comment: 'Fixed', transitionId: '31' })).toMatchObject({ ok: true })
    expect(r.calls).toContainEqual(['send', 'report:r1:completed', { comment: 'Fixed', transitionId: '31' }])
    expect(await r.send('report.send', { id: 'gone', comment: 'x' })).toMatchObject({ ok: false, problem: 'pGone' })
    await r.send('report.dismiss', { id: 'report:r1:completed' })
    await r.send('report.refresh')
    expect(r.calls).toContainEqual(['dismiss', 'report:r1:completed'])
    expect(r.calls).toContainEqual(['reports.refresh'])
  })

  it('lists, sends and declines agent cards', async () => {
    const r = rig()
    expect(await r.send('agent.pending')).toMatchObject({ ok: true, requests: [{ id: 'card1' }], more: 0 })
    expect(await r.send('agent.send', { id: 'card1' })).toMatchObject({ ok: true, sending: true })
    expect(await r.send('agent.send', { id: 'nope' })).toMatchObject({ ok: false, problem: 'gone' })
    expect(await r.send('agent.decline', { id: 'card1' })).toMatchObject({ ok: true, declined: true })
  })

  it('refuses a message it does not know', async () => {
    const r = rig()
    expect(await r.server.handle({ type: 'state' })).toMatchObject({ ok: false, problem: 'bad-message' })
    expect(await r.send('nope')).toMatchObject({ ok: false, problem: 'bad-message' })
  })
})
