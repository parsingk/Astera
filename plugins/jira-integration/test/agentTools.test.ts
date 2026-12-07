// Agent tools (batch D design §8): reads through connections with "allow AI agents" on, answers as data; a comment or a
// transition only after the person's Send on the panel's card, once per call, refused before any card without send access.
import { describe, it, expect } from 'vitest'
import { createAgentTools } from '../lib/agentTools.mjs'

type Req = { method: string; path: string; query?: Record<string, unknown>; body?: unknown }
const conn = { id: 'c1', label: 'Acme Jira', site: 'https://acme.atlassian.net', scoped: false, email: 'k@a.io', tokenSecret: 's', mayWrite: false, agents: { on: true } }
const T0 = Date.parse('2026-12-07T10:00:00Z')
const call = (id: string, effect: 'read' | 'change' = 'read') => ({
  id,
  effect,
  approveBy: effect === 'change' ? new Date(T0 + 600_000).toISOString() : null,
  project: { root: 'F:\\w\\web', name: 'web' },
  agent: { session: 's1', name: 'web', vendor: 'claude' }
})
const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const hit = (n: number) => ({ id: String(10000 + n), key: `ENG-${n}`, fields: { summary: `Issue ${n}`, status: { name: 'To Do' }, issuetype: { name: 'Bug' }, labels: ['astera'], assignee: null, updated: '2026-12-07T10:00:00.000+0000' } })

function rig(o: { allowed?: boolean; canSend?: boolean; routes?: Record<string, unknown>; status?: Record<string, number>; throwOn?: string } = {}) {
  const asked: Req[] = []
  let allowed = o.allowed !== false
  const posts: { type: string; request?: Record<string, unknown>; id?: string }[] = []
  let n = 0
  const tools = createAgentTools({
    connections: {
      get: async (id: string) => (id === 'c1' ? conn : undefined),
      allowedForAgents: async () => (allowed ? [conn] : []),
      canSend: async () => o.canSend !== false,
      request: async (_c: unknown, r: Req) => {
        asked.push(r)
        if (o.throwOn && `${r.method} ${r.path}` === o.throwOn) throw new Error('NOT_GRANTED: acme.atlassian.net was allowed for reading only')
        const key = `${r.method} ${r.path}`
        const status = o.status?.[key] ?? (key in (o.routes ?? {}) ? 200 : 404)
        const v = (o.routes ?? {})[key]
        return { status, headers: {}, text: '', ...(status < 300 && v !== undefined ? { json: v } : {}) }
      }
    },
    post: async (m: { type: string }) => void posts.push(m as never),
    now: () => T0,
    newId: () => `card${++n}`,
    setTimeout: (() => 1) as never,
    clearTimeout: (() => {}) as never
  })
  return { tools, asked, posts, switchOff: () => void (allowed = false) }
}

describe('read tools', () => {
  it('refuses a connection with agents off, naming the switch, and asks Jira nothing', async () => {
    const { tools, asked } = rig({ allowed: false })
    const r = await tools.callTool('search_issues', { connection: 'c1', project: 'ENG' }, call('k1'))
    expect(r).toEqual({ refused: { problem: 'not-allowed', detail: expect.stringContaining('Allow AI agents') } })
    expect(asked).toEqual([])
  })

  it('connections lists the allowed ones and whether they may send, no secret', async () => {
    const { tools } = rig()
    const r = await tools.callTool('connections', {}, call('k0'))
    expect(r.data).toEqual([{ id: 'c1', label: 'Acme Jira', site: 'https://acme.atlassian.net', canSend: true }])
    expect(JSON.stringify(r)).not.toContain('tokenSecret')
  })

  it('search_issues builds the JQL from its fields and answers the issues as data', async () => {
    const { tools, asked } = rig({ routes: { 'GET /search/jql': { issues: [hit(1)] } } })
    const r = await tools.callTool('search_issues', { connection: 'c1', project: 'ENG', labels: ['a"b'], statusCategories: ['Done'], text: 'x' }, call('k2'))
    expect(asked[0].query?.jql).toBe('project = "ENG" AND labels in ("a\\"b") AND statusCategory in (3) AND text ~ "x" ORDER BY updated DESC')
    expect(r.data).toEqual([{ id: '10001', key: 'ENG-1', summary: 'Issue 1', status: 'To Do', type: 'Bug', labels: ['astera'], assignee: null, updated: '2026-12-07T10:00:00.000+0000', url: 'https://acme.atlassian.net/browse/ENG-1' }])
  })

  it('search_issues refuses a project that is not a key', async () => {
    const { tools, asked } = rig()
    expect((await tools.callTool('search_issues', { connection: 'c1', project: 'eng"' }, call('k3'))).refused?.problem).toBe('bad-input')
    expect(asked).toEqual([])
  })

  it('issue answers the description and latest comments as text', async () => {
    const { tools, asked } = rig({
      routes: {
        'GET /issue/ENG-7': { id: '10007', key: 'ENG-7', fields: { summary: 'Login', status: { name: 'To Do' }, issuetype: { name: 'Bug' }, labels: [], assignee: { displayName: 'Kim' }, reporter: { displayName: 'Lee' }, description: adf('Steps') } },
        'GET /issue/ENG-7/comment': { comments: [{ author: { displayName: 'Park' }, created: '2026-12-07T10:00:00.000+0000', body: adf('Seen') }] }
      }
    })
    const r = await tools.callTool('issue', { connection: 'c1', issue: 'ENG-7' }, call('k4'))
    expect(r.data).toMatchObject({ key: 'ENG-7', description: 'Steps', assignee: 'Kim', reporter: 'Lee', comments: [{ author: 'Park', created: '2026-12-07T10:00:00.000+0000', text: 'Seen' }] })
    expect(asked[1].query).toEqual({ orderBy: '-created', maxResults: 10 })
  })

  // Final review M8: a long description and ten long comments came to more than Astera keeps of a tool's data
  it('issue keeps its answer within what Astera keeps of tool data, saying how many comments it left out', async () => {
    const long = (c: string, n: number) => adf(c.repeat(n))
    const { tools } = rig({
      routes: {
        'GET /issue/ENG-7': { id: '10007', key: 'ENG-7', fields: { summary: 'Login', description: long('d', 20_000) } },
        'GET /issue/ENG-7/comment': { comments: Array.from({ length: 10 }, (_, i) => ({ author: { displayName: `P${i}` }, created: 'x', body: long('c', 5_000) })) }
      }
    })
    const r = await tools.callTool('issue', { connection: 'c1', issue: 'ENG-7' }, call('k4b'))
    const data = r.data as { comments: { text: string }[]; commentsLeftOut?: number }
    expect(JSON.stringify(data).length).toBeLessThan(48_000)
    expect(data.comments.reduce((n, m) => n + m.text.length, 0)).toBeLessThanOrEqual(20_000)
    expect(data.comments.length + (data.commentsLeftOut ?? 0)).toBe(10)
    expect(data.commentsLeftOut).toBeGreaterThan(0)
  })

  it('transitions lists what Jira allows now', async () => {
    const { tools } = rig({ routes: { 'GET /issue/ENG-7/transitions': { transitions: [{ id: '31', name: 'Done', to: { name: 'Done' } }] } } })
    expect((await tools.callTool('transitions', { connection: 'c1', issue: 'ENG-7' }, call('k5'))).data).toEqual([{ id: '31', name: 'Done', to: 'Done' }])
  })

  it('says a refused token and a missing issue in words', async () => {
    const r1 = rig({ status: { 'GET /issue/ENG-7': 401 } })
    expect((await r1.tools.callTool('issue', { connection: 'c1', issue: 'ENG-7' }, call('k6'))).refused?.problem).toBe('token-refused')
    const r2 = rig()
    expect((await r2.tools.callTool('issue', { connection: 'c1', issue: 'ENG-7' }, call('k7'))).refused?.problem).toBe('not-found')
  })
})

describe('change tools', () => {
  it('comment_issue waits on a card with the exact comment, and Send posts it as ADF once', async () => {
    const r = rig({ routes: { 'POST /issue/ENG-7/comment': { id: '501' } } })
    const pending = r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'Fixed in a1b2c3d' }, call('k8', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    expect(r.tools.pending()).toEqual([expect.objectContaining({ tool: 'comment_issue', issue: 'ENG-7', body: 'Fixed in a1b2c3d', method: 'POST', url: 'https://acme.atlassian.net/rest/api/3/issue/ENG-7/comment' })])
    expect(r.asked).toEqual([])
    // the same call asked again waits on the same card
    const again = r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'Fixed in a1b2c3d' }, call('k8', 'change'))
    const { done } = r.tools.approve('card1')
    await done
    expect(await pending).toEqual({ summary: 'posted the comment on ENG-7', data: { id: '501' } })
    expect(await again).toEqual(await pending)
    expect(r.asked.filter((q) => q.method === 'POST')).toEqual([{ method: 'POST', path: '/issue/ENG-7/comment', body: { body: adf('Fixed in a1b2c3d') } }])
  })

  it('Decline answers declined and posts nothing', async () => {
    const r = rig()
    const pending = r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'x' }, call('k9', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    expect(r.tools.decline('card1')).toBe(true)
    expect((await pending).refused?.problem).toBe('declined')
    expect(r.asked).toEqual([])
  })

  it('is refused before any card when the connection may not send', async () => {
    const r = rig({ canSend: false })
    expect((await r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'x' }, call('k10', 'change'))).refused?.problem).toBe('read-only')
    expect(r.tools.pending()).toEqual([])
  })

  // Final review M10: a move on a read-only connection read the issue's transitions before it was refused
  it('refuses a move on a connection that may not send before asking Jira anything', async () => {
    const r = rig({ canSend: false })
    expect((await r.tools.callTool('transition_issue', { connection: 'c1', issue: 'ENG-7', transition: '31' }, call('k10b', 'change'))).refused?.problem).toBe('read-only')
    expect(r.asked).toEqual([])
  })

  it('transition_issue names the transition on its card and moves the issue on Send', async () => {
    const r = rig({ routes: { 'GET /issue/ENG-7/transitions': { transitions: [{ id: '31', name: 'Done', to: { name: 'Done' } }] }, 'POST /issue/ENG-7/transitions': {} }, status: { 'POST /issue/ENG-7/transitions': 204 } })
    const pending = r.tools.callTool('transition_issue', { connection: 'c1', issue: 'ENG-7', transition: '31' }, call('k11', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    expect(r.tools.pending()[0]).toMatchObject({ tool: 'transition_issue', body: 'Done' })
    await r.tools.approve('card1').done
    expect(await pending).toEqual({ summary: 'moved ENG-7 through Done', data: { transition: '31' } })
  })

  it('transition_issue refuses a transition Jira does not offer now', async () => {
    const r = rig({ routes: { 'GET /issue/ENG-7/transitions': { transitions: [{ id: '31', name: 'Done' }] } } })
    expect((await r.tools.callTool('transition_issue', { connection: 'c1', issue: 'ENG-7', transition: '99' }, call('k12', 'change'))).refused?.problem).toBe('bad-input')
  })

  it('Send after the agents switch went off sends nothing', async () => {
    const r = rig()
    const pending = r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'x' }, call('k13', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    r.switchOff()
    await r.tools.approve('card1').done
    expect((await pending).refused?.problem).toBe('not-allowed')
    expect(r.asked.filter((q) => q.method === 'POST')).toEqual([])
  })

  it('a broker refusal before sending says nothing went out', async () => {
    const r = rig({ throwOn: 'POST /issue/ENG-7/comment' })
    const pending = r.tools.callTool('comment_issue', { connection: 'c1', issue: 'ENG-7', body: 'x' }, call('k14', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    await r.tools.approve('card1').done
    expect((await pending).refused?.problem).toBe('not-sent')
  })
})
