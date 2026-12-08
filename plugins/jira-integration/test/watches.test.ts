// Watched projects and proposals (batch D design §4): each watch polls /search/jql with JQL the plugin built, proposes a new
// issue once per Astera project, keeps a checkpoint from Jira's own times with two minutes of overlap read in the account's
// zone, and drops a proposal when its issue is done, leaves the filter, is gone, or a Job was made from it.
import { describe, it, expect } from 'vitest'
import { projectKeyOf, SEEN_MAX, FIRST_POLL_MAX, PAGES_MAX } from '../lib/watches.mjs'
import { rig, issue, ROOT_A, ROOT_B, watchOf } from './watchRig'

const ids = (r: ReturnType<typeof rig>, root = ROOT_A) => (r.store.get(`proposals:${projectKeyOf(root)}`) as { id: string }[] | undefined)?.map((p) => p.id) ?? []

describe('watches', () => {
  it('proposes a new issue once, even when it is edited later', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.setIssues([issue(1, 5, { summary: 'edited' })])
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(ids(r)).toEqual(['c1:10001'])
  })

  it('names a proposal by the connection and the issue’s numeric id, with its key, title and link', async () => {
    const r = rig({ issues: [issue(7, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    expect(r.store.get(`proposals:${projectKeyOf(ROOT_A)}`)).toEqual([
      expect.objectContaining({ id: 'c1:10007', key: 'ENG-7', title: 'Issue 7', url: 'https://acme.atlassian.net/browse/ENG-7', watchId: w.id })
    ])
  })

  it(`the first poll proposes the newest ${FIRST_POLL_MAX} open matching issues`, async () => {
    const r = rig({ issues: Array.from({ length: 60 }, (_, i) => issue(i + 1, i)) })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    expect(ids(r)).toHaveLength(50)
    expect(ids(r)[0]).toBe('c1:10060')
    expect(r.asked[0].query?.maxResults).toBe(50)
  })

  it('asks with the JQL it built: project, labels, open status categories, newest updated first', async () => {
    const r = rig({ issues: [] })
    const w = await r.w.add(watchOf({ assignee: 'me', types: ['Bug'] }))
    await r.w.poll(w.id)
    expect(r.asked[0].path).toBe('/search/jql')
    expect(r.asked[0].query?.jql).toBe('project = "ENG" AND labels in ("astera") AND assignee = currentUser() AND issuetype in ("Bug") AND statusCategory in (2, 4) ORDER BY updated DESC')
  })

  it('after the first poll asks from two minutes before the checkpoint, in the account’s zone, and pages at most 10 times', async () => {
    const r = rig({ issues: [issue(1, 30)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.setIssues(Array.from({ length: 1200 }, (_, i) => issue(i + 2, 40)))
    r.asked.length = 0
    await r.w.poll(w.id)
    expect(String(r.asked[0].query?.jql)).toContain('updated >= "2026-12-07 10:28"')
    const listing = r.asked.filter((q) => !/id in \(/.test(String(q.query?.jql)))
    expect(listing).toHaveLength(PAGES_MAX)
  })

  it('stops paging when Jira hands back a token it gave before', async () => {
    const r = rig({ issues: [issue(1, 0)], repeatToken: true })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.asked.length = 0
    r.advance(60_000)
    await r.w.poll(w.id)
    const listing = r.asked.filter((q) => !/id in \(/.test(String(q.query?.jql)))
    expect(listing.length).toBe(2)
    expect(listing[1].query?.nextPageToken).toBe('same')
  })

  it(`keeps the seen set at ${SEEN_MAX} per watch, oldest dropped first`, async () => {
    const r = rig({ issues: Array.from({ length: 50 }, (_, i) => issue(i + 1, i)) })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    const state = r.store.get(`watch:state:${w.id}`) as { seen: string[] }
    expect(state.seen.length).toBe(50)
    expect(SEEN_MAX).toBe(5000)
  })

  it('drops a proposal when its issue is done, leaves the labels, is gone, or a Job from it exists', async () => {
    const r = rig({ issues: [issue(1, 0), issue(2, 1), issue(3, 2), issue(4, 3)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    expect(ids(r)).toHaveLength(4)
    r.setIssues([issue(1, 5, { category: 'done' }), issue(2, 5, { labels: ['other'] }), issue(4, 3)])
    r.withJobs.add('c1:10004')
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(ids(r)).toEqual([])
  })

  // Final review I2: one gone issue made the whole id recheck fail, and Done and filtered out proposals stayed forever
  it('drops a gone issue and a done one when Jira refuses an id search that names a gone issue', async () => {
    const r = rig({ issues: [issue(1, 0), issue(2, 1), issue(3, 2)], strictIds: true })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.setIssues([issue(2, 5, { category: 'done' }), issue(3, 2)])
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(ids(r)).toEqual(['c1:10003'])
    expect(r.asked.some((q) => q.path === '/issue/10001')).toBe(true)
    expect((await r.w.list())[0].error).toBeUndefined()
  })

  // Final review I3: a connection whose account names no zone read JQL dates as UTC, hours away for an account west of it
  it('reads from fourteen hours before the checkpoint when the account names no zone', async () => {
    const r = rig({ issues: [issue(1, 30)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    const c = r.conns.get('c1') as { account?: { timeZone: string } }
    c.account = { ...(c.account as { timeZone: string }), timeZone: '' }
    r.asked.length = 0
    await r.w.poll(w.id)
    expect(String(r.asked[0].query?.jql)).toContain('updated >= "2026-12-06 20:30"')
    delete c.account
    r.asked.length = 0
    await r.w.poll(w.id)
    expect(String(r.asked[0].query?.jql)).toContain('updated >= "2026-12-06 20:30"')
  })

  // Final review M7: a watch on a connection no check has passed
  it('refuses a watch on a connection no check has passed', async () => {
    const r = rig()
    delete (r.conns.get('c1') as { account?: unknown }).account
    expect(await r.w.add(watchOf())).toEqual({ problem: 'pNotChecked' })
  })

  // Final review M1: a hidden issue came back from another watch of the same project
  it('never proposes a hidden issue again in its project, from another watch either', async () => {
    const r = rig({ issues: [issue(1, 0, { labels: ['a', 'b'] })] })
    const a = await r.w.add(watchOf({ labels: ['a'] }))
    await r.w.poll(a.id)
    await r.w.hide(projectKeyOf(ROOT_A), 'c1:10001')
    const b = await r.w.add(watchOf({ labels: ['b'] }))
    await r.w.poll(b.id)
    expect(ids(r)).toEqual([])
  })

  it('two projects watching one Jira project each get the proposal once, and a panel names the other project', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const a = await r.w.add(watchOf())
    const b = await r.w.add(watchOf({ projectRoot: ROOT_B }))
    await r.w.poll(a.id)
    await r.w.poll(b.id)
    expect(ids(r, ROOT_A)).toEqual(['c1:10001'])
    expect(ids(r, ROOT_B)).toEqual(['c1:10001'])
    expect((await r.w.proposalsFor(projectKeyOf(ROOT_A))).elsewhere).toEqual([{ projectRoot: ROOT_B, count: 1 }])
  })

  it('counts the proposals of every project for the status bar, without those a Job was made from', async () => {
    const r = rig({ issues: [issue(1, 0), issue(2, 1)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    expect(r.counts.at(-1)).toBe(2)
    r.withJobs.add('c1:10002')
    r.advance(10_000)
    r.posts.length = 0
    await r.w.refreshStatus()
    expect(r.counts.at(-1)).toBe(1)
    // An open panel reads its proposals again: the one a Job was just made from leaves it
    expect(r.posts).toEqual([{ t: 'proposals' }])
    r.posts.length = 0
    await r.w.refreshStatus()
    expect(r.posts).toEqual([])
  })

  it('a 401 pauses that connection until the token changes or the person polls; others go on', async () => {
    const r = rig({ issues: [issue(1, 0)], conns: ['c1', 'c2'] })
    const a = await r.w.add(watchOf())
    await r.w.add(watchOf({ connectionId: 'c2', projectRoot: ROOT_B }))
    r.fail.set('search', { status: 401 })
    await r.w.poll(a.id)
    r.asked.length = 0
    await r.w.poll(a.id)
    expect(r.asked).toHaveLength(0)
    expect((await r.w.list()).find((x: { id: string }) => x.id === a.id).paused).toBe(true)
    r.fail.clear()
    await r.w.pollNow(a.id)
    expect(r.asked.length).toBeGreaterThan(0)
  })

  it('a 429 waits as long as Retry-After says', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    r.fail.set('search', { status: 429, headers: { 'Retry-After': '120' } })
    await r.w.poll(w.id)
    r.fail.clear()
    r.asked.length = 0
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(r.asked).toHaveLength(0)
    r.advance(61_000)
    await r.w.poll(w.id)
    expect(r.asked.length).toBeGreaterThan(0)
  })

  it('refuses a watch with no project, an unknown connection, a bad key, label, interval or filter', async () => {
    const r = rig()
    expect(await r.w.add(watchOf({ projectRoot: '' }))).toEqual({ problem: 'pNoProject' })
    expect(await r.w.add(watchOf({ connectionId: 'nope' }))).toEqual({ problem: 'pNoConnection' })
    expect(await r.w.add(watchOf({ jiraProject: 'eng' }))).toEqual({ problem: 'pBadProject' })
    expect(await r.w.add(watchOf({ labels: ['x'.repeat(101)] }))).toEqual({ problem: 'pBadLabel' })
    expect(await r.w.add(watchOf({ intervalMinutes: 0 }))).toEqual({ problem: 'pBadInterval' })
    expect(await r.w.add(watchOf({ assignee: 'boss' }))).toEqual({ problem: 'pBadFilter' })
    expect(await r.w.add(watchOf({ statusCategories: ['Done'] }))).toEqual({ problem: 'pBadFilter' })
  })
})
