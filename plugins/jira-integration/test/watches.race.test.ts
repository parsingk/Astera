// Watches under concurrency and failure (batch D design §4, as GitLab's batch C final review C1): every write goes through
// one queue, a failed recheck keeps what the listing found, a failed listing changes nothing, and limits hold.
import { describe, it, expect } from 'vitest'
import { projectKeyOf, WATCHES_MAX } from '../lib/watches.mjs'
import { rig, issue, ROOT_A, watchOf } from './watchRig'

const ids = (r: ReturnType<typeof rig>) => (r.store.get(`proposals:${projectKeyOf(ROOT_A)}`) as { id: string }[] | undefined)?.map((p) => p.id) ?? []

describe('watches under concurrency', () => {
  it('two watches in one project polling at once both keep their new proposals', async () => {
    const r = rig({ issues: [issue(1, 0, { labels: ['a'] }), issue(2, 0, { labels: ['b'] })] })
    const a = await r.w.add(watchOf({ labels: ['a'] }))
    const b = await r.w.add(watchOf({ labels: ['b'] }))
    await Promise.all([r.w.poll(a.id), r.w.poll(b.id)])
    expect(ids(r).sort()).toEqual(['c1:10001', 'c1:10002'])
  })

  it('a proposal hidden while a poll runs stays hidden', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.advance(60_000)
    const release = r.holdRequests()
    const p = r.w.poll(w.id)
    await r.w.hide(projectKeyOf(ROOT_A), 'c1:10001')
    release()
    await p
    expect(ids(r)).toEqual([])
  })

  it('a watch removed while it polls leaves no proposal and no state behind', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    const release = r.holdRequests()
    const p = r.w.poll(w.id)
    await r.w.remove(w.id)
    release()
    await p
    expect(ids(r)).toEqual([])
    expect(r.store.has(`watch:state:${w.id}`)).toBe(false)
  })

  it('the same watch polled twice at once asks Jira once', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await Promise.all([r.w.poll(w.id), r.w.poll(w.id)])
    expect(r.asked.filter((q) => !/id in \(/.test(String(q.query?.jql)))).toHaveLength(1)
  })

  it('a recheck that fails after new issues were found still stores them, and they stay proposed once', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    r.setIssues([issue(1, 0), issue(2, 5)])
    r.fail.set('recheck', { status: 500 })
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(ids(r).sort()).toEqual(['c1:10001', 'c1:10002'])
    // Final review I2: the watch row says the proposals could not be checked again
    expect((await r.w.list())[0].error?.kind).toBe('recheck')
  })

  it('a listing that fails changes neither the seen set nor the checkpoint', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    const before = JSON.stringify(r.store.get(`watch:state:${w.id}`))
    r.fail.set('search', { status: 503 })
    r.advance(60_000)
    await r.w.poll(w.id)
    const after = r.store.get(`watch:state:${w.id}`) as { seen: string[]; checkpoint: string; error?: { kind: string } }
    expect(after.error?.kind).toBe('server')
    expect(JSON.stringify({ ...after, error: undefined, lastPollAt: undefined })).toBe(JSON.stringify({ ...JSON.parse(before), error: undefined, lastPollAt: undefined }))
  })

  it('a first poll that finds nothing sets no checkpoint from this computer’s clock', async () => {
    const r = rig({ issues: [] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    expect((r.store.get(`watch:state:${w.id}`) as { checkpoint?: string }).checkpoint).toBeUndefined()
  })

  it('refuses a watch that is already there, and more than WATCHES_MAX in all', async () => {
    const r = rig()
    await r.w.add(watchOf())
    expect(await r.w.add(watchOf({ jiraProject: 'ENG', labels: ['astera'] }))).toEqual({ problem: 'pExists' })
    for (let i = 1; i < WATCHES_MAX; i++) await r.w.add(watchOf({ labels: [`l${i}`] }))
    expect(await r.w.add(watchOf({ labels: ['one-too-many'] }))).toEqual({ problem: 'pTooMany' })
  })

  it('a poll that changes nothing writes no proposals', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    await r.w.poll(w.id)
    const before = r.store.get(`proposals:${projectKeyOf(ROOT_A)}`)
    r.advance(60_000)
    await r.w.poll(w.id)
    expect(r.store.get(`proposals:${projectKeyOf(ROOT_A)}`)).toBe(before)
  })

  it('a 401 from a poll that began before the token changed does not pause the connection again', async () => {
    const r = rig({ issues: [issue(1, 0)] })
    const w = await r.w.add(watchOf())
    r.fail.set('search', { status: 401 })
    const release = r.holdRequests()
    const p = r.w.poll(w.id)
    r.w.onTokenChanged('c1')
    release()
    await p
    expect((await r.w.list())[0].paused).toBe(false)
  })
})
