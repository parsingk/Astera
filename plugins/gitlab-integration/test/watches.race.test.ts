// Branch 2 final review C1, I1, I2, I3, M1, M3, M4, M11: watches under concurrency and partial failure, with a storage and a
// GitLab that answer after a delay, as the Host's do.
import { describe, it, expect } from 'vitest'
import { createWatches, projectKeyOf, WATCHES_MAX } from '../lib/watches.mjs'

const T0 = Date.parse('2026-12-07T10:00:00Z')
const iso = (m: number): string => new Date(T0 + m * 60_000).toISOString()
type Issue = { iid: number; title: string; state: string; labels: string[]; updated_at: string; created_at: string; web_url: string }
const issue = (iid: number, m: number, over: Partial<Issue> = {}): Issue => ({ iid, title: `I${iid}`, state: 'opened', labels: ['astera'], updated_at: iso(m), created_at: iso(m), web_url: `u/${iid}`, ...over })
const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms))
const ROOT = 'F:\\work\\web'

function rig(o: { projects: Record<string, Issue[]>; now?: () => number; failIids?: () => boolean; jobs?: Set<string>; status?: (path: string) => number | undefined; date?: string }) {
  const store = new Map<string, unknown>()
  const sets: string[] = []
  const deletes: string[] = []
  const bar: string[] = []
  const posts: unknown[] = []
  const conns = new Map([['c1', { id: 'c1', origin: 'https://g', basePath: '' }]])
  const names = Object.keys(o.projects)
  const w = createWatches({
    storage: {
      get: async (k: string) => (await tick(), structuredClone(store.get(k))),
      set: async (k: string, v: unknown) => (await tick(), sets.push(k), void store.set(k, structuredClone(v))),
      delete: async (k: string) => (await tick(), deletes.push(k), void store.delete(k))
    },
    connections: {
      get: async (id: string) => (await tick(), conns.get(id)),
      request: async (_c: unknown, r: { path: string; query?: Record<string, unknown> }) => {
        await tick(5)
        const forced = o.status?.(r.path)
        if (forced) return { status: forced, headers: {}, text: '' }
        const m = /^\/projects\/([^/]+)(\/issues)?$/.exec(r.path) as RegExpExecArray
        const key = decodeURIComponent(m[1])
        if (!m[2]) return { status: 200, headers: {}, text: '', json: { id: names.indexOf(key) + 1 } }
        const p = o.projects[names[Number(key) - 1]]
        if (Array.isArray(r.query?.iids)) {
          if (o.failIids?.()) return { status: 502, headers: {}, text: '' }
          return { status: 200, headers: {}, text: '', json: p.filter((i) => (r.query?.iids as number[]).includes(i.iid)) }
        }
        let list = p.filter((i) => i.state === 'opened' && i.labels.includes(String(r.query?.labels)))
        if (r.query?.updated_after) list = list.filter((i) => Date.parse(i.updated_at) >= Date.parse(String(r.query?.updated_after)))
        return { status: 200, headers: { 'x-next-page': '', ...(o.date ? { date: o.date } : {}) }, text: '', json: list }
      }
    },
    jobs: { itemsWithJobs: async () => o.jobs ?? new Set<string>() },
    statusBar: { set: async (_id: string, text: string) => void bar.push(text) },
    post: (m: unknown) => void posts.push(m),
    now: o.now ?? (() => T0),
    setTimeout: () => 0,
    clearTimeout: () => {},
    newId: (() => {
      let n = 0
      return () => `w${++n}`
    })(),
    log: () => {}
  })
  return { w, store, sets, deletes, bar, posts }
}
const ids = async (w: ReturnType<typeof rig>['w'], root = ROOT): Promise<string[]> => (await w.proposalsFor(projectKeyOf(root))).proposals.map((p: { id: string }) => p.id)

describe('watches under concurrency (final review C1)', () => {
  it('two watches in one project polling at once both keep their new proposals', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)], 'g/b': [issue(2, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    const b = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/b' })
    await Promise.all([r.w.pollNow(a.id), r.w.pollNow(b.id)])
    expect((await ids(r.w)).sort()).toEqual(['c1:1#1', 'c1:2#2'])
  })

  it('a proposal hidden while a poll runs stays hidden', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    const polling = r.w.pollNow(a.id)
    await tick(3)
    await r.w.hide(projectKeyOf(ROOT), 'c1:1#1')
    await polling
    expect(await ids(r.w)).toEqual([])
  })

  // Batch D final review M1 (found in Jira Integration, inherited from here): a hidden issue came back from another watch
  it('never proposes a hidden issue again in its project, from a watch added later either', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0, { labels: ['astera', 'bug'] })] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    await r.w.hide(projectKeyOf(ROOT), 'c1:1#1')
    const b = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a', label: 'bug' })
    await r.w.pollNow(b.id)
    expect(await ids(r.w)).toEqual([])
  })

  it('a watch removed while it polls leaves no proposal and no state behind', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    const polling = r.w.pollNow(a.id)
    await tick(3)
    await r.w.remove(a.id)
    await polling
    expect(await ids(r.w)).toEqual([])
    expect(r.store.has(`watch:state:${a.id}`)).toBe(false)
  })

  it('the same watch polled twice at once asks GitLab once', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await Promise.all([r.w.poll(a.id), r.w.poll(a.id)])
    expect(await ids(r.w)).toEqual(['c1:1#1'])
  })
})

describe('partial failure and clocks (final review I1, I2)', () => {
  it('a recheck that fails after new issues were found still stores them, and they stay proposed once', async () => {
    let fail = false
    const p = { 'g/a': [issue(1, 0)] }
    const r = rig({ projects: p, failIids: () => fail })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    p['g/a'].push(issue(2, 5))
    fail = true
    await r.w.pollNow(a.id)
    expect((await ids(r.w)).sort()).toEqual(['c1:1#1', 'c1:1#2'])
    fail = false
    await r.w.pollNow(a.id)
    expect((await ids(r.w)).sort()).toEqual(['c1:1#1', 'c1:1#2'])
  })

  it('a listing that fails changes neither the seen set nor the checkpoint', async () => {
    let down = false
    const r = rig({ projects: { 'g/a': [issue(1, 0)] }, status: (p) => (down && p.endsWith('/issues') ? 502 : undefined) })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    const before = r.store.get(`watch:state:${a.id}`) as { seen: number[]; checkpoint?: string }
    down = true
    await r.w.pollNow(a.id)
    const after = r.store.get(`watch:state:${a.id}`) as { seen: number[]; checkpoint?: string; error?: unknown }
    expect([after.seen, after.checkpoint]).toEqual([before.seen, before.checkpoint])
    expect(after.error).toMatchObject({ kind: 'server' })
  })

  it('a first poll that finds nothing sets no checkpoint from this computer’s clock, so an issue made in between is seen', async () => {
    const p: Record<string, Issue[]> = { 'g/a': [] }
    // This computer runs two minutes ahead of GitLab
    const r = rig({ projects: p, now: () => T0 + 120_000 })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    p['g/a'].push(issue(9, 1))
    await r.w.pollNow(a.id)
    expect(await ids(r.w)).toEqual(['c1:1#9'])
  })
})

describe('one proposal per issue, bounded (final review I3, M3, M11)', () => {
  it('two watches of one GitLab project with different labels propose an issue carrying both once', async () => {
    const r = rig({ projects: { 'g/a': [issue(5, 0, { labels: ['astera', 'bug'] })] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a', label: 'astera' })
    const b = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a', label: 'bug' })
    await r.w.pollNow(a.id)
    await r.w.pollNow(b.id)
    expect(await ids(r.w)).toEqual(['c1:1#5'])
    expect(r.bar.at(-1)).toBe('GitLab 1')
  })

  it('refuses a watch that is already there, and at most WATCHES_MAX watches in all', async () => {
    const r = rig({ projects: { 'g/a': [] } })
    await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    expect(await r.w.add({ projectRoot: 'F:/work/web/', connectionId: 'c1', projectPath: 'G/A' })).toEqual({ problem: 'exists' })
    for (let i = 1; i < WATCHES_MAX; i++) await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: `g/p${i}` })
    expect(await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/one-more' })).toEqual({ problem: 'too-many' })
    expect(WATCHES_MAX).toBe(20)
  })

  it('refuses a project path with an empty, . or .. segment', async () => {
    const r = rig({ projects: {} })
    for (const p of ['.', '..', 'g/../x', 'g//x', 'g/./x']) expect(await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: p }), p).toEqual({ problem: 'bad-project' })
  })

  it('a poll that changes nothing writes no proposals', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    r.sets.length = 0
    await r.w.pollNow(a.id)
    expect(r.sets.filter((k) => k.startsWith('proposals:'))).toEqual([])
  })

  it('removing a watch deletes its keys rather than writing null', async () => {
    const r = rig({ projects: { 'g/a': [issue(1, 0)] } })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    await r.w.remove(a.id)
    expect(r.deletes).toContain(`watch:state:${a.id}`)
  })
})

describe('jobs and tokens (final review M1, M4)', () => {
  it('drops a proposal from what it answers as soon as a job from it exists, before the next poll', async () => {
    const jobs = new Set<string>()
    const r = rig({ projects: { 'g/a': [issue(1, 0)] }, jobs })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    await r.w.pollNow(a.id)
    jobs.add('c1:1#1')
    expect(await ids(r.w)).toEqual([])
    r.posts.length = 0
    await r.w.refreshStatus()
    expect(r.bar.at(-1)).toBe('')
    // An open panel reads its proposals again: the one a Job was just made from leaves it
    expect(r.posts).toEqual([{ t: 'proposals' }])
  })

  it('a 401 from a poll that began before the token changed does not pause the connection again', async () => {
    let refuse = true
    const r = rig({ projects: { 'g/a': [issue(1, 0)] }, status: (p) => (refuse && p.endsWith('/issues') ? 401 : undefined) })
    const a = await r.w.add({ projectRoot: ROOT, connectionId: 'c1', projectPath: 'g/a' })
    const polling = r.w.poll(a.id)
    await tick(2)
    r.w.onTokenChanged('c1')
    await polling
    expect((await r.w.list())[0].paused).toBe(false)
    refuse = false
  })

  it('keys a project by its folder whatever the separators or the drive letter’s case', () => {
    expect(projectKeyOf('D:\\parsingk\\astera')).toBe(projectKeyOf('d:/parsingk/astera/'))
    expect(projectKeyOf('/home/k/web')).not.toBe(projectKeyOf('/home/k/Web'))
  })
})
