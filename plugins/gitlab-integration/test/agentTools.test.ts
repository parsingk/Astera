// Agent tools (batch C design §8): reads through connections with "allow AI agents" on, answers as data; a merge request
// opened or commented on only after the person's Send on the panel's card, once per call.
import { describe, it, expect } from 'vitest'
import { createAgentTools, LOG_MAX } from '../lib/agentTools.mjs'

type Req = { method: string; path: string; query?: Record<string, unknown>; body?: unknown }
const conn = { id: 'c1', origin: 'https://gitlab.example.com', basePath: '', tokenSecret: 'gitlab.a', label: 'Company GitLab', agents: { on: true, grantedAt: 1, private: false } }
const T0 = Date.parse('2026-12-07T10:00:00Z')
const call = (id: string, effect: 'read' | 'change' = 'read') => ({
  id,
  effect,
  approveBy: effect === 'change' ? new Date(T0 + 600_000).toISOString() : null,
  project: { root: 'F:\\w\\web', name: 'web' },
  agent: { session: 's1', name: 'web', vendor: 'claude' }
})

function rig(o: { allowed?: boolean; routes?: Record<string, unknown>; status?: Record<string, number>; access?: 'read' | 'send' | null; throwOn?: string; truncated?: boolean } = {}) {
  const asked: (Req & { signal?: unknown })[] = []
  let allowed = o.allowed !== false
  const posts: { type: string; request?: Record<string, unknown>; id?: string }[] = []
  const timers: (() => void)[] = []
  let n = 0
  const tools = createAgentTools({
    connections: {
      get: async (id: string) => (id === 'c1' ? conn : undefined),
      allowedForAgents: async () => (allowed ? [conn] : []),
      access: async () => (o.access === undefined ? 'send' : o.access),
      request: async (_c: unknown, r: Req, signal?: unknown) => {
        asked.push(signal !== undefined ? { ...r, signal } : r)
        if (o.throwOn && `${r.method} ${r.path}` === o.throwOn) throw new Error('NOT_GRANTED: gitlab.example.com was allowed for reading only')
        const key = `${r.method} ${r.path}`
        const status = o.status?.[key] ?? (key in (o.routes ?? {}) ? 200 : 404)
        const v = (o.routes ?? {})[key]
        return { status, headers: {}, text: typeof v === 'string' ? v : '', ...(status < 300 && typeof v !== 'string' ? { json: v } : {}), ...(o.truncated ? { truncated: true } : {}) }
      }
    },
    post: async (m: { type: string }) => void posts.push(m as never),
    now: () => T0,
    newId: () => `card${++n}`,
    setTimeout: ((fn: () => void) => {
      timers.push(fn)
      return timers.length
    }) as never,
    clearTimeout: (() => {}) as never
  })
  return { tools, asked, posts, timers, switchOff: () => void (allowed = false) }
}

describe('read tools', () => {
  it('refuses a connection with agents off, naming the switch', async () => {
    const { tools, asked } = rig({ allowed: false })
    const r = await tools.callTool('issues', { connection: 'c1', project: 'g/web' }, call('k1'))
    expect(r).toEqual({ refused: { problem: 'not-allowed', detail: expect.stringContaining('Allow AI agents') } })
    expect(asked).toEqual([])
  })

  it('connections lists the allowed ones, whether they may send and the token scopes, no secret', async () => {
    const { tools } = rig({ routes: { 'GET /personal_access_tokens/self': { scopes: ['api', 'read_api'] } } })
    const r = await tools.callTool('connections', {}, call('k0'))
    expect(r.data).toEqual([{ id: 'c1', label: 'Company GitLab', address: 'https://gitlab.example.com', canSend: true, scopes: ['api', 'read_api'] }])
    expect(JSON.stringify(r)).not.toContain('gitlab.a')
  })

  it('issues passes state, labels, search and page, and answers the issues as data', async () => {
    const { tools, asked } = rig({
      routes: { 'GET /projects/g%2Fweb/issues': [{ iid: 3, title: 'T', state: 'opened', labels: ['bug'], author: { username: 'kim' }, assignees: [], updated_at: 'x', web_url: 'u' }] }
    })
    const r = await tools.callTool('issues', { connection: 'c1', project: 'g/web', state: 'all', labels: 'bug,ui', search: 'reset', page: 2 }, call('k2'))
    expect(asked[0].query).toMatchObject({ state: 'all', labels: 'bug,ui', search: 'reset', page: 2, per_page: 20 })
    expect(r.data).toEqual([{ iid: 3, title: 'T', state: 'opened', labels: ['bug'], author: 'kim', assignees: [], updatedAt: 'x', url: 'u' }])
  })

  it('merge_request answers its head commit and its pipeline', async () => {
    const { tools } = rig({
      routes: {
        'GET /projects/7/merge_requests/42': {
          iid: 42,
          title: 'Fix',
          description: 'd',
          state: 'opened',
          source_branch: 'fix',
          target_branch: 'main',
          sha: 'abc',
          head_pipeline: { id: 9, status: 'failed', sha: 'abc', web_url: 'p' },
          detailed_merge_status: 'ci_must_pass',
          web_url: 'm'
        }
      }
    })
    const r = await tools.callTool('merge_request', { connection: 'c1', project: '7', iid: 42 }, call('k3'))
    expect(r.data).toMatchObject({ iid: 42, head: 'abc', pipeline: { id: 9, status: 'failed', commit: 'abc', url: 'p' }, mergeStatus: 'ci_must_pass' })
  })

  it('job_log answers the last 16 KB of the log', async () => {
    const log = 'a'.repeat(20_000) + 'END'
    const { tools } = rig({ routes: { 'GET /projects/7/jobs/5/trace': log } })
    const r = await tools.callTool('job_log', { connection: 'c1', project: '7', job: 5 }, call('k4'))
    expect(Buffer.byteLength(r.data.log)).toBeLessThanOrEqual(LOG_MAX)
    expect(r.data.log.endsWith('END')).toBe(true)
    expect(r.data.cut).toBe(true)
  })

  // Real run D1: GitLab's job log carries colour escapes and section markers an agent has no use for
  it('job_log takes terminal escapes and GitLab section markers out', async () => {
    const log = 'section_start:1765:step_script\r\u001b[0K\u001b[32;1mRunning\u001b[0;m tests\nexpected 2, got 3\nsection_end:1766:step_script\r\u001b[0K\n'
    const { tools } = rig({ routes: { 'GET /projects/7/jobs/6/trace': log } })
    const r = await tools.callTool('job_log', { connection: 'c1', project: '7', job: 6 }, call('k4b'))
    expect(r.data.log).toBe('Running tests\nexpected 2, got 3\n')
  })

  // Final review M8: a log the broker cut at its 20 MiB says so, rather than calling the part before the cut the end
  it('job_log says when the broker cut the log', async () => {
    const { tools } = rig({ routes: { 'GET /projects/7/jobs/5/trace': 'start of a huge log' }, truncated: true })
    const r = await tools.callTool('job_log', { connection: 'c1', project: '7', job: 5 }, call('k4c'))
    expect(r.data).toMatchObject({ cut: true, brokerCut: true })
    expect(r.summary).toContain('20 MiB')
  })

  // Final review M10, M11: the call's own signal reaches GitLab requests; a path of . or .. is never one
  it('passes the call’s signal on, and refuses a project path with . or ..', async () => {
    const { tools, asked } = rig({ routes: { 'GET /projects/7/issues/1': { iid: 1 } } })
    const ac = new AbortController()
    await tools.callTool('issue', { connection: 'c1', project: '7', iid: 1 }, call('k12'), ac.signal)
    expect(asked[0].signal).toBe(ac.signal)
    for (const project of ['..', 'g/../x', '.']) expect(await tools.callTool('issues', { connection: 'c1', project }, call(`k13${project}`))).toEqual({ refused: { problem: 'bad-input', detail: expect.any(String) } })
  })

  it('a token GitLab refuses or a project it does not show is refused with its reason', async () => {
    const { tools } = rig({ status: { 'GET /projects/7/issues/1': 401 } })
    expect(await tools.callTool('issue', { connection: 'c1', project: '7', iid: 1 }, call('k5'))).toEqual({ refused: { problem: 'token-refused', detail: expect.any(String) } })
    const missing = rig()
    expect(await missing.tools.callTool('issue', { connection: 'c1', project: '7', iid: 1 }, call('k6'))).toEqual({ refused: { problem: 'not-found', detail: expect.any(String) } })
  })
})

describe('change tools', () => {
  it('create_merge_request with an open one from that branch into that target answers it and posts no card', async () => {
    const { tools, posts, asked } = rig({ routes: { 'GET /projects/7/merge_requests': [{ iid: 42, title: 'Fix', web_url: 'm', source_branch: 'fix', target_branch: 'main' }] } })
    const r = await tools.callTool('create_merge_request', { connection: 'c1', project: '7', source_branch: 'fix', target_branch: 'main', title: 'Fix' }, call('k7', 'change'))
    expect(r.summary).toContain('!42')
    expect(posts.filter((p) => p.type === 'agent.request')).toEqual([])
    expect(asked.filter((q) => q.method === 'POST')).toEqual([])
  })

  it('a change waits for the card and goes out only after Send', async () => {
    const { tools, posts, asked } = rig({ routes: { 'POST /projects/7/merge_requests/42/notes': { id: 900 } } })
    const pending = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'Fixed in the next commit.' }, call('k8', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    const card = posts.find((p) => p.type === 'agent.request')?.request as Record<string, unknown>
    expect(card).toMatchObject({ tool: 'comment_merge_request', connection: 'Company GitLab', project: '7', method: 'POST', url: 'https://gitlab.example.com/api/v4/projects/7/merge_requests/42/notes', body: 'Fixed in the next commit.' })
    expect(asked.filter((q) => q.method === 'POST')).toEqual([])
    expect(tools.pending()).toHaveLength(1)
    const sent = tools.approve(card.id)
    expect(sent.claimed).toBe(true)
    await sent.done
    const r = await pending
    expect(asked.filter((q) => q.method === 'POST')).toEqual([{ method: 'POST', path: '/projects/7/merge_requests/42/notes', body: { body: 'Fixed in the next commit.' } }])
    expect(r).toMatchObject({ summary: expect.stringContaining('comment') })
  })

  it('a declined change says so and sends nothing', async () => {
    const { tools, posts, asked } = rig()
    const pending = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('k9', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    const card = posts.find((p) => p.type === 'agent.request')?.request as Record<string, unknown>
    expect(tools.decline(card.id)).toBe(true)
    expect(await pending).toEqual({ refused: { problem: 'declined', detail: expect.stringContaining('declined') } })
    expect(asked.filter((q) => q.method === 'POST')).toEqual([])
  })

  it('not decided by the deadline: not approved, nothing sent', async () => {
    const { tools, timers, asked } = rig()
    const pending = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('k10', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    timers.forEach((f) => f())
    expect(await pending).toEqual({ refused: { problem: 'not-approved', detail: expect.any(String) } })
    expect(asked.filter((q) => q.method === 'POST')).toEqual([])
  })

  it('the same call asked twice waits on one card and posts once', async () => {
    const { tools, posts, asked } = rig({ routes: { 'POST /projects/7/merge_requests/42/notes': { id: 1 } } })
    const a = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('same', 'change'))
    const b = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('same', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    const cards = posts.filter((p) => p.type === 'agent.request')
    expect(cards).toHaveLength(1)
    await tools.approve((cards[0].request as Record<string, unknown>).id).done
    await Promise.all([a, b])
    expect(asked.filter((q) => q.method === 'POST')).toHaveLength(1)
  })

  // Final review I5: Astera lets the plugin only read from the address, so no card is shown for a change that cannot go out
  it('refuses a change before any card when the address may only be read', async () => {
    const { tools, posts } = rig({ access: 'read' })
    expect(await tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('k14', 'change'))).toEqual({
      refused: { problem: 'read-only', detail: expect.stringContaining('allow sending') }
    })
    expect(posts).toEqual([])
  })

  it('a send the broker refuses before sending answers that nothing went out', async () => {
    const { tools, posts } = rig({ throwOn: 'POST /projects/7/merge_requests/42/notes' })
    const pending = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('k15', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    await tools.approve((posts.find((p) => p.type === 'agent.request')?.request as Record<string, unknown>).id).done
    expect(await pending).toEqual({ refused: { problem: 'not-sent', detail: expect.stringContaining('nothing reached GitLab') } })
  })

  it('a Send after the connection’s agent switch went off sends nothing', async () => {
    const { tools, posts, asked, switchOff } = rig({ routes: { 'POST /projects/7/merge_requests/42/notes': { id: 1 } } })
    const pending = tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x' }, call('k16', 'change'))
    await new Promise((x) => setTimeout(x, 0))
    switchOff()
    await tools.approve((posts.find((p) => p.type === 'agent.request')?.request as Record<string, unknown>).id).done
    expect(await pending).toEqual({ refused: { problem: 'not-allowed', detail: expect.any(String) } })
    expect(asked.filter((q) => q.method === 'POST')).toEqual([])
  })

  it('refuses a comment over 10,000 characters before any card', async () => {
    const { tools, posts } = rig()
    expect(await tools.callTool('comment_merge_request', { connection: 'c1', project: '7', iid: 42, body: 'x'.repeat(10_001) }, call('k11', 'change'))).toEqual({
      refused: { problem: 'bad-input', detail: expect.stringContaining('10,000') }
    })
    expect(posts).toEqual([])
  })
})
