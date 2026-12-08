// Jobs (PE-05, design "Common to the three"): a running statement or an open write transaction belongs to the panel view
// that started it, which renews it every 10 s; one not renewed for 30 s (2.5 minutes after a renewal that said the view
// is hidden) is stopped, since Host code is not told when a panel closes. Each job's end is posted once.
import { describe, it, expect } from 'vitest'

const { createJobs, LEASE_MS, LEASE_HIDDEN_MS, SWEEP_MS } = await import('../lib/jobs.mjs')

type Msg = { v: 1; type: string; jobId: string; failure?: string; detail?: string; [k: string]: unknown }

function rig(o: { post?: (m: Msg) => Promise<void> } = {}) {
  let clock = 0
  let ids = 0
  const ticks: Array<() => void> = []
  const posted: Msg[] = []
  const jobs = createJobs({
    post: async (m: Msg) => {
      if (o.post) await o.post(m)
      posted.push(m)
    },
    now: () => clock,
    newId: () => `job-${++ids}`,
    setInterval: ((fn: () => void) => {
      ticks.push(fn)
      return ticks.length
    }) as unknown as typeof setInterval,
    clearInterval: ((id: number) => {
      ticks[id - 1] = () => {}
    }) as unknown as typeof clearInterval
  })
  const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += SWEEP_MS) {
      clock += SWEEP_MS
      for (const fn of [...ticks]) fn()
      await settle()
    }
  }
  const stopper = () => {
    const s = { stopped: 0, stop: async () => void s.stopped++ }
    return s
  }
  return { jobs, posted, advance, settle, stopper }
}

describe('jobs', () => {
  it('stops a job 30 s after its view’s last renewal', async () => {
    const { jobs, posted, advance, stopper } = rig()
    const lapsed = stopper()
    const kept = stopper()
    const a = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: lapsed.stop })
    const b = jobs.start({ view: 'viewBBBB2', kind: 'transaction', stop: kept.stop })
    for (let t = 10_000; t <= 120_000; t += 10_000) {
      await advance(10_000)
      if (t <= 20_000) expect(jobs.renew('viewAAAA1', [a], false)).toEqual([a])
      expect(jobs.renew('viewBBBB2', [b], false)).toEqual([b])
      if (t === 40_000) expect(lapsed.stopped).toBe(0)
    }
    expect(LEASE_MS).toBe(30_000)
    expect(lapsed.stopped).toBe(1)
    expect(posted).toEqual([{ v: 1, type: 'job.end', jobId: a, failure: 'cancelled', detail: 'lease' }])
    expect(kept.stopped).toBe(0)
  })

  // Schema export and import design: an approved import is not stopped when its view goes away
  it('never stops an import by its lease, and still posts its end once', async () => {
    const { jobs, posted, advance, stopper } = rig()
    const s = stopper()
    const id = jobs.start({ view: 'viewAAAA1', kind: 'import', stop: s.stop })
    await advance(LEASE_HIDDEN_MS * 3)
    expect(s.stopped).toBe(0)
    expect(posted).toEqual([])
    jobs.finish(id, { state: 'done', total: 1, done: 1 })
    await advance(SWEEP_MS)
    expect(posted).toEqual([{ v: 1, type: 'job.end', jobId: id, state: 'done', total: 1, done: 1 }])
  })

  it('keeps a hidden view’s jobs with renewals a minute apart', async () => {
    const { jobs, advance, stopper } = rig()
    const s = stopper()
    const id = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: s.stop })
    jobs.renew('viewAAAA1', [id], true)
    for (let t = 0; t < 10; t++) {
      await advance(60_000)
      expect(jobs.renew('viewAAAA1', [id], true)).toEqual([id])
    }
    expect(LEASE_HIDDEN_MS).toBe(150_000)
    expect(s.stopped).toBe(0)
    jobs.renew('viewAAAA1', [id], false)
    await advance(40_000)
    expect(s.stopped).toBe(1)
  })

  it('stops every job when the plugin stops, posting nothing', async () => {
    const { jobs, posted, settle, stopper } = rig()
    const s1 = stopper()
    const s2 = stopper()
    jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: s1.stop })
    jobs.start({ view: 'viewBBBB2', kind: 'transaction', stop: s2.stop })
    jobs.stopAll()
    await settle()
    expect([s1.stopped, s2.stopped]).toEqual([1, 1])
    expect(posted).toEqual([])
  })

  it('posts each end once, again after a refused post', async () => {
    let refuse = 1
    const { jobs, posted, advance, settle, stopper } = rig({
      post: async () => {
        if (refuse-- > 0) throw new Error('at most 20 panel messages a second')
      }
    })
    const id = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: stopper().stop })
    jobs.finish(id, { resultId: 'r1', rowCount: 3 })
    jobs.finish(id, { failure: 'failed', detail: 'late' })
    await settle()
    expect(posted).toEqual([])
    await advance(SWEEP_MS)
    expect(posted).toEqual([{ v: 1, type: 'job.end', jobId: id, resultId: 'r1', rowCount: 3 }])
    await advance(5000)
    expect(posted.length).toBe(1)
    expect(jobs.get(id)).toBeUndefined()
  })

  // Final review M8: a job whose end was decided but not yet delivered was answered as gone, and the panel said
  // "Stopped." for a finished statement
  it('answers a job as still going until its end has been delivered', async () => {
    let refuse = 2
    const { jobs, advance, settle, stopper } = rig({
      post: async () => {
        if (refuse-- > 0) throw new Error('at most 20 panel messages a second')
      }
    })
    const id = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: stopper().stop })
    jobs.finish(id, { resultId: 'r1', rowCount: 3 })
    await settle()
    expect(jobs.renew('viewAAAA1', [id], false)).toEqual([id])
    await advance(SWEEP_MS * 2)
    expect(jobs.renew('viewAAAA1', [id], false)).toEqual([])
  })

  // Final review M8: an end Astera kept refusing (too large) was tried again every second, forever
  it('sends a short end after an end is refused five times, and gives up after ten', async () => {
    const tried: Msg[] = []
    const { jobs, posted, advance, settle, stopper } = rig({
      post: async (m) => {
        tried.push(m)
        throw new Error('REPLY_TOO_LARGE')
      }
    })
    const id = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: stopper().stop })
    jobs.finish(id, { resultId: 'r1', columns: ['x'.repeat(70_000)] })
    await settle()
    await advance(SWEEP_MS * 20)
    expect(tried.length).toBe(10)
    expect(tried[4]).toMatchObject({ resultId: 'r1' })
    expect(tried[5]).toEqual({ v: 1, type: 'job.end', jobId: id, failure: 'failed', detail: 'its end could not be sent to the panel' })
    expect(posted).toEqual([])
    expect(jobs.get(id)).toBeUndefined()
  })

  it('cancels a job once, and its own end after that is not posted', async () => {
    const { jobs, posted, settle, stopper } = rig()
    const s = stopper()
    const id = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: s.stop })
    expect(jobs.cancel(id)).toBe(true)
    await settle()
    expect(s.stopped).toBe(1)
    jobs.finish(id, { failure: 'failed', detail: 'Query execution was interrupted' })
    await settle()
    expect(posted).toEqual([{ v: 1, type: 'job.end', jobId: id, failure: 'cancelled' }])
    expect(jobs.cancel(id)).toBe(false)
    expect(jobs.cancel('nope')).toBe(false)
  })

  it('names each job by a new id, and lets no other view renew one', () => {
    const { jobs, stopper } = rig()
    const a = jobs.start({ view: 'viewAAAA1', kind: 'statement', stop: stopper().stop })
    const b = jobs.start({ view: 'viewAAAA1', kind: 'transaction', stop: stopper().stop })
    expect([a, b]).toEqual(['job-1', 'job-2'])
    expect(jobs.renew('viewBBBB2', [a, b], false)).toEqual([])
    expect(jobs.get(a)).toMatchObject({ view: 'viewAAAA1', kind: 'statement' })
  })
})
