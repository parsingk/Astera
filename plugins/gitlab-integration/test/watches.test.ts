// Label watches and proposals (batch C design §4): the plugin polls each watched GitLab project for open issues with the
// person's label, proposes a new one once, remembers where it got to across restarts, and keeps the proposal list small.
import { describe, it, expect } from 'vitest'
import { createWatches, projectKeyOf, SEEN_MAX } from '../lib/watches.mjs'

type Issue = { iid: number; title: string; state: string; labels: string[]; updated_at: string; created_at: string; web_url: string }
type Req = { method: string; path: string; query?: Record<string, unknown> }

const T0 = Date.parse('2026-12-07T10:00:00Z')
const iso = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString()
const issue = (iid: number, minutes: number, over: Partial<Issue> = {}): Issue => ({
  iid,
  title: `Issue ${iid}`,
  state: 'opened',
  labels: ['astera'],
  updated_at: iso(minutes),
  created_at: iso(minutes),
  web_url: `https://gitlab.example.com/g/p/-/issues/${iid}`,
  ...over
})

function rig(o: { issues?: Issue[]; conns?: string[] } = {}) {
  const store = new Map<string, unknown>()
  let issues: Issue[] = o.issues ?? []
  const asked: Req[] = []
  const status: [string, string][] = []
  const posts: unknown[] = []
  const withJobs = new Set<string>()
  let clock = T0
  const fail = new Map<string, { status: number; headers?: Record<string, string> }>()
  const conns = new Map((o.conns ?? ['c1']).map((id) => [id, { id, origin: 'https://gitlab.example.com', basePath: '', tokenSecret: 'gitlab.a', label: id, agents: { on: false } }]))
  const answer = (r: Req) => {
    const f = fail.get(r.path.startsWith('/projects/g%2F') ? 'project' : 'issues')
    if (f) return { status: f.status, headers: f.headers ?? {}, text: '' }
    if (r.path.startsWith('/projects/g%2F')) return { status: 200, headers: {}, text: '', json: { id: 77, path_with_namespace: 'g/p' } }
    if (r.path === '/projects/77/issues') {
      const q = r.query ?? {}
      let list = issues
      if (Array.isArray(q['iids'])) {
        const want = new Set((q['iids'] as unknown[]).map(Number))
        list = list.filter((i) => want.has(i.iid))
      } else {
        list = list.filter((i) => i.state === 'opened' && i.labels.includes(String(q.labels)))
        if (typeof q.updated_after === 'string') list = list.filter((i) => Date.parse(i.updated_at) >= Date.parse(q.updated_after as string))
        list = [...list].sort((a, b) => (q.sort === 'desc' ? Date.parse(b.updated_at) - Date.parse(a.updated_at) : Date.parse(a.updated_at) - Date.parse(b.updated_at)))
        const per = Number(q.per_page ?? 20)
        const page = Number(q.page ?? 1)
        const slice = list.slice((page - 1) * per, page * per)
        const more = list.length > page * per
        return { status: 200, headers: more ? { 'x-next-page': String(page + 1) } : { 'x-next-page': '' }, text: '', json: slice }
      }
      return { status: 200, headers: {}, text: '', json: list }
    }
    return { status: 404, headers: {}, text: '' }
  }
  const w = createWatches({
    storage: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v) },
    connections: {
      get: async (id: string) => conns.get(id),
      request: async (_c: unknown, r: Req) => {
        asked.push(r)
        return answer(r)
      }
    },
    jobs: { itemsWithJobs: async () => withJobs },
    statusBar: { set: async (id: string, text: string) => void status.push([id, text]) },
    post: (m: unknown) => void posts.push(m),
    now: () => clock,
    setTimeout: () => 0,
    clearTimeout: () => {},
    newId: (() => {
      let n = 0
      return () => `w${++n}`
    })(),
    log: () => {}
  })
  return {
    w,
    store,
    asked,
    status,
    posts,
    withJobs,
    fail,
    setIssues: (x: Issue[]) => void (issues = x),
    advance: (ms: number) => void (clock += ms)
  }
}

const ROOT_A = 'F:\\work\\web-app'
const ROOT_B = 'F:\\work\\billing'

describe('watches and proposals', () => {
  it('proposes a new labelled issue once, even when it is edited later', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals.map((p: { iid: number }) => p.iid)).toEqual([1])
    await r.w.hide(projectKeyOf(ROOT_A), 'c1:77#1')
    r.setIssues([issue(1, 5, { title: 'Edited' })])
    r.advance(60_000)
    await r.w.pollNow(watch.id)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals).toEqual([])
  })

  it('names a proposal by the connection, the numeric project id and the iid', async () => {
    const r = rig({ issues: [issue(3, 0)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals[0]).toMatchObject({ id: 'c1:77#3', iid: 3, title: 'Issue 3', webUrl: 'https://gitlab.example.com/g/p/-/issues/3', watchId: watch.id })
  })

  it('the first poll of a new watch proposes the newest 50 open labelled issues', async () => {
    const r = rig({ issues: Array.from({ length: 70 }, (_, i) => issue(i + 1, i)) })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    const iids = (await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals.map((p: { iid: number }) => p.iid)
    expect(iids).toHaveLength(50)
    expect(iids[0]).toBe(70)
    expect(iids.at(-1)).toBe(21)
  })

  it('asks with updated_after one second before the checkpoint after the first poll, and pages at most 10 times', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    r.setIssues(Array.from({ length: 1200 }, (_, i) => issue(i + 2, 10 + i / 100)))
    r.asked.length = 0
    await r.w.pollNow(watch.id)
    const lists = r.asked.filter((q) => q.path === '/projects/77/issues' && !Array.isArray(q.query?.iids))
    expect(lists[0].query).toMatchObject({ state: 'opened', labels: 'astera', updated_after: new Date(T0 - 1000).toISOString(), order_by: 'updated_at', sort: 'asc', per_page: 100 })
    expect(lists).toHaveLength(10)
  })

  it('keeps the seen set at 5,000 per watch, oldest dropped first', async () => {
    const r = rig()
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    for (let round = 0; round < 6; round++) {
      r.setIssues(Array.from({ length: 1000 }, (_, i) => issue(round * 1000 + i + 1, 10 + round * 20 + i / 100)))
      r.advance(60_000)
      await r.w.pollNow(watch.id)
    }
    const st = r.store.get(`watch:state:${watch.id}`) as { seen: number[] }
    expect(st.seen).toHaveLength(SEEN_MAX)
    expect(st.seen[0]).toBe(1001)
    expect(st.seen.at(-1)).toBe(6000)
  })

  it('drops a proposal when the issue closes, loses the label, or a Job from it exists', async () => {
    const r = rig({ issues: [issue(1, 0), issue(2, 1), issue(3, 2)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    r.setIssues([issue(1, 3, { state: 'closed' }), issue(2, 4, { labels: [] }), issue(3, 2)])
    r.withJobs.add('c1:77#3')
    r.advance(60_000)
    await r.w.pollNow(watch.id)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals).toEqual([])
  })

  it('keeps at most 200 proposals per project, oldest first out', async () => {
    const r = rig({ issues: [issue(999, 0)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    r.setIssues(Array.from({ length: 250 }, (_, i) => issue(i + 1, 10 + i)))
    r.advance(60_000)
    await r.w.pollNow(watch.id)
    const list = (await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals.map((p: { iid: number }) => p.iid)
    expect(list).toHaveLength(200)
    expect(list[0]).toBe(250)
    expect(list.at(-1)).toBe(51)
  })

  it('two projects watching one GitLab project each get the proposal once, and a panel names the other project', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const a = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    const b = await r.w.add({ projectRoot: ROOT_B, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(a.id)
    await r.w.pollNow(b.id)
    await r.w.pollNow(a.id)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).proposals).toHaveLength(1)
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_B))).proposals).toHaveLength(1)
    await r.w.hide(projectKeyOf(ROOT_A), 'c1:77#1')
    expect(await r.w.proposalsFor(projectKeyOf(ROOT_A))).toEqual({ proposals: [], elsewhere: [{ projectRoot: ROOT_B, count: 1 }] })
  })

  it('sets the status bar to GitLab N over all projects, and back to the manifest text at none', async () => {
    const r = rig({ issues: [issue(1, 0), issue(2, 1)] })
    const a = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    const b = await r.w.add({ projectRoot: ROOT_B, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(a.id)
    await r.w.pollNow(b.id)
    expect(r.status.at(-1)).toEqual(['proposals', 'GitLab 4'])
    for (const id of ['c1:77#1', 'c1:77#2']) {
      await r.w.hide(projectKeyOf(ROOT_A), id)
      await r.w.hide(projectKeyOf(ROOT_B), id)
    }
    expect(r.status.at(-1)).toEqual(['proposals', ''])
  })

  // Review Focus 3
  it('after a restart, comes back from storage and proposes nothing again', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const watch = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    await r.w.pollNow(watch.id)
    await r.w.hide(projectKeyOf(ROOT_A), 'c1:77#1')
    const again = createWatches({
      storage: { get: async (k: string) => r.store.get(k), set: async (k: string, v: unknown) => void r.store.set(k, v) },
      connections: {
        get: async () => ({ id: 'c1', origin: 'https://gitlab.example.com', basePath: '', tokenSecret: 'gitlab.a', label: 'c1', agents: { on: false } }),
        request: async (_c: unknown, q: Req) =>
          q.path.startsWith('/projects/g%2F') ? { status: 200, headers: {}, text: '', json: { id: 77 } } : { status: 200, headers: { 'x-next-page': '' }, text: '', json: [issue(1, 1)] }
      },
      jobs: { itemsWithJobs: async () => new Set<string>() },
      statusBar: { set: async () => {} },
      post: () => {},
      now: () => T0 + 120_000,
      setTimeout: () => 0,
      clearTimeout: () => {},
      newId: () => 'x',
      log: () => {}
    })
    await again.start()
    await again.pollNow(watch.id)
    expect((await again.proposalsFor(projectKeyOf(ROOT_A))).proposals).toEqual([])
    again.stop()
  })

  // Review Focus 4
  it('a 401 pauses that connection until the token changes or the person polls; others go on', async () => {
    const r = rig({ issues: [issue(1, 0)], conns: ['c1', 'c2'] })
    const a = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    const b = await r.w.add({ projectRoot: ROOT_B, connectionId: 'c2', projectPath: 'g/p' })
    r.fail.set('project', { status: 401 })
    await r.w.pollNow(a.id)
    expect((await r.w.list()).find((x: { id: string }) => x.id === a.id)).toMatchObject({ paused: true, error: { kind: 'auth' } })
    r.asked.length = 0
    await r.w.poll(a.id)
    expect(r.asked).toEqual([])
    r.fail.delete('project')
    await r.w.poll(b.id)
    expect(r.asked.length).toBeGreaterThan(0)
    r.w.onTokenChanged('c1')
    r.asked.length = 0
    await r.w.poll(a.id)
    expect(r.asked.length).toBeGreaterThan(0)
    expect((await r.w.list()).find((x: { id: string }) => x.id === a.id)).toMatchObject({ paused: false })
  })

  it('a 429 waits as long as GitLab asks, capped at 10 minutes', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const a = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    r.fail.set('project', { status: 429, headers: { 'retry-after': '120' } })
    await r.w.poll(a.id)
    r.fail.delete('project')
    r.asked.length = 0
    r.advance(60_000)
    await r.w.poll(a.id)
    expect(r.asked).toEqual([])
    r.advance(61_000)
    await r.w.poll(a.id)
    expect(r.asked.length).toBeGreaterThan(0)
  })

  it('a 403 or 404 is shown on the watch row and polling goes on at the interval', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const a = await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })
    r.fail.set('project', { status: 404 })
    await r.w.poll(a.id)
    expect((await r.w.list())[0]).toMatchObject({ paused: false, error: { kind: 'not-found' } })
    r.fail.set('project', { status: 403 })
    r.asked.length = 0
    await r.w.poll(a.id)
    expect(r.asked.length).toBe(1)
    expect((await r.w.list())[0]).toMatchObject({ error: { kind: 'forbidden' } })
  })

  it('refuses a watch with no project, an unknown connection, a project path that is not one, or a bad interval or label', async () => {
    const r = rig()
    expect(await r.w.add({ projectRoot: '', connectionId: 'c1', projectPath: 'g/p' })).toEqual({ problem: 'no-project' })
    expect(await r.w.add({ projectRoot: ROOT_A, connectionId: 'nope', projectPath: 'g/p' })).toEqual({ problem: 'no-connection' })
    expect(await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: '/g/p/' })).toEqual({ problem: 'bad-project' })
    expect(await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p', intervalMinutes: 0 })).toEqual({ problem: 'bad-interval' })
    expect(await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p', label: '' })).toEqual({ problem: 'bad-label' })
    expect(await r.w.add({ projectRoot: ROOT_A, connectionId: 'c1', projectPath: 'g/p' })).toMatchObject({ label: 'astera', intervalMinutes: 5 })
  })
})
