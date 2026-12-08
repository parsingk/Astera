// Runs (PE-04, design "Common to the three"): a log follow or an action outlives a panel call, so it reports by posts,
// within Astera's limits (64 KiB a post, 20 posts a second: the plugin keeps to 10), and ends when the panel view that
// started it stops renewing it, since Host code is not told when a panel closes.
import { describe, it, expect } from 'vitest'

const { createRuns, LEASE_MS, LEASE_HIDDEN_MS, FLUSH_MS, POSTS_PER_SECOND, RUN_BUFFER_MAX } = await import('../lib/runs.mjs')

type Msg = { v: 1; type: string; runId: string; text?: string; dropped?: number; code?: number | null; failure?: string; detail?: string }

function rig(o: { post?: (m: Msg) => Promise<void> } = {}) {
  let clock = 0
  const ticks: Array<() => void> = []
  const posted: Array<{ at: number; m: Msg }> = []
  let ids = 0
  const runs = createRuns({
    post: async (m: Msg) => {
      if (o.post) await o.post(m)
      posted.push({ at: clock, m })
    },
    now: () => clock,
    newId: () => `run-${++ids}`,
    setInterval: ((fn: () => void) => {
      ticks.push(fn)
      return ticks.length
    }) as unknown as typeof setInterval,
    clearInterval: ((id: number) => {
      ticks[id - 1] = () => {}
    }) as unknown as typeof clearInterval
  })
  /** Moves the clock on by `ms`, a flush at a time, letting each flush's posts settle. */
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += FLUSH_MS) {
      clock += FLUSH_MS
      for (const fn of [...ticks]) fn()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
  }
  /** A stream the test drives. */
  const stream = () => {
    let out: (text: string) => void = () => {}
    let settle: (r: { code: number | null; failure?: string }) => void = () => {}
    const s = {
      stopped: false,
      say: (text: string) => out(text),
      finish: (r: { code: number | null; failure?: string }) => settle(r),
      begin: (onOutput: (text: string) => void) => {
        out = onOutput
        const done = new Promise<{ code: number | null; failure?: string; stdout: string; stderr: string }>((resolve) => {
          settle = (r) => resolve({ stdout: '', stderr: '', ...r })
        })
        return {
          done,
          stop() {
            s.stopped = true
            settle({ code: null, failure: 'cancelled' })
          }
        }
      }
    }
    return s
  }
  return { runs, posted, advance, stream }
}

describe('runs', () => {
  it('keeps a flood within Astera’s limits', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    const id = runs.start({ view: 'viewAAAA1', kind: 'logs', begin: s.begin })
    const piece = 'x'.repeat(1023) + '\n'
    for (let i = 0; i < 5 * 1024; i++) s.say(piece)
    s.finish({ code: 0 })
    await advance(20_000)
    const out = posted.filter((p) => p.m.type === 'run.output')
    const end = posted.findIndex((p) => p.m.type === 'run.end')
    expect(end).toBe(posted.length - 1)
    expect(posted[end].m).toMatchObject({ runId: id, code: 0 })
    const perSecond = new Map<number, number>()
    for (const p of posted) perSecond.set(Math.floor((p.at - 1) / 1000), (perSecond.get(Math.floor((p.at - 1) / 1000)) ?? 0) + 1)
    for (const n of perSecond.values()) expect(n).toBeLessThanOrEqual(POSTS_PER_SECOND)
    for (const p of posted) expect(Buffer.byteLength(JSON.stringify(p.m))).toBeLessThan(60_000)
    const received = out.reduce((n, p) => n + Buffer.byteLength(p.m.text ?? ''), 0)
    const dropped = out.reduce((n, p) => n + (p.m.dropped ?? 0), 0)
    expect(received).toBeLessThanOrEqual(RUN_BUFFER_MAX)
    expect(received + dropped).toBe(5 * 1024 * 1024)
    expect(out.some((p) => (p.m.dropped ?? 0) > 0)).toBe(true)
    // What arrived is the end of what was written, whole lines of it
    expect(out.map((p) => p.m.text).join('').endsWith(piece)).toBe(true)
  })

  it('keeps a post of text that JSON writes larger within the limit', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    runs.start({ view: 'viewAAAA1', kind: 'logs', begin: s.begin })
    s.say('\u0001"\\\n'.repeat(60_000))
    s.finish({ code: 0 })
    await advance(10_000)
    for (const p of posted) expect(Buffer.byteLength(JSON.stringify(p.m))).toBeLessThan(60_000)
    expect(posted.filter((p) => p.m.type === 'run.output').map((p) => p.m.text).join('')).toBe('\u0001"\\\n'.repeat(60_000))
  })

  it('stops a log run whose view stopped renewing 30 s after its last renewal', async () => {
    const { runs, posted, advance, stream } = rig()
    const lapsed = stream()
    const kept = stream()
    const a = runs.start({ view: 'viewAAAA1', kind: 'logs', begin: lapsed.begin })
    const b = runs.start({ view: 'viewBBBB2', kind: 'logs', begin: kept.begin })
    for (let t = 10_000; t <= 120_000; t += 10_000) {
      await advance(10_000)
      if (t <= 20_000) expect(runs.renew('viewAAAA1', [a], false)).toEqual([a])
      expect(runs.renew('viewBBBB2', [b], false)).toEqual([b])
      if (t === 40_000) expect(lapsed.stopped).toBe(false)
    }
    expect(LEASE_MS).toBe(30_000)
    expect(lapsed.stopped).toBe(true)
    expect(posted.find((p) => p.m.type === 'run.end' && p.m.runId === a)?.m).toMatchObject({ failure: 'cancelled', detail: 'lease' })
    expect(kept.stopped).toBe(false)
    // Another view cannot renew a run it did not start
    expect(runs.renew('viewAAAA1', [b], false)).toEqual([])
  })

  // Final review I3: Chromium wakes the timers of a page hidden for 5 minutes once a minute, so a hidden view's renewals
  // can be a minute apart while it is still open: a view that said it is hidden keeps its log runs for 2.5 minutes, and
  // one that is shown again is back to 30 s
  it('keeps a hidden view’s log runs with renewals a minute apart', async () => {
    const { runs, advance, stream } = rig()
    const s = stream()
    const id = runs.start({ view: 'viewAAAA1', kind: 'logs', begin: s.begin })
    expect(runs.renew('viewAAAA1', [id], true)).toEqual([id])
    for (let t = 60_000; t <= 600_000; t += 60_000) {
      await advance(60_000)
      expect(runs.renew('viewAAAA1', [id], true), String(t)).toEqual([id])
    }
    expect(LEASE_HIDDEN_MS).toBe(150_000)
    expect(s.stopped).toBe(false)
    runs.renew('viewAAAA1', [id], false)
    await advance(40_000)
    expect(s.stopped).toBe(true)
  })

  // Final review I3: an approved action is not stopped because its view went (the sidebar switched, the window hidden):
  // a half-done Compose up is worse than a finished one, and the action has its own time limit and Cancel
  it('lets an approved action outlive its view', async () => {
    const { runs, advance, stream } = rig()
    const s = stream()
    runs.start({ view: 'viewAAAA1', kind: 'action', begin: s.begin })
    await advance(10 * 60_000)
    expect(s.stopped).toBe(false)
  })

  // Final review M6: ids that repeat after a plugin restart would let an old view's Cancel stop another run
  it('names each run by a new id', () => {
    const { runs, stream } = rig()
    expect([runs.start({ view: 'viewAAAA1', kind: 'logs', begin: stream().begin }), runs.start({ view: 'viewAAAA1', kind: 'logs', begin: stream().begin })]).toEqual(['run-1', 'run-2'])
  })

  it('stops every run when the plugin stops', () => {
    const { runs, stream } = rig()
    const s1 = stream()
    const s2 = stream()
    runs.start({ view: 'viewAAAA1', kind: 'logs', begin: s1.begin })
    runs.start({ view: 'viewBBBB2', kind: 'action', begin: s2.begin })
    runs.stopAll()
    expect([s1.stopped, s2.stopped]).toEqual([true, true])
  })

  it('cancels a run by its id, once', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    const id = runs.start({ view: 'viewAAAA1', kind: 'action', begin: s.begin })
    expect(runs.cancel(id)).toBe(true)
    expect(s.stopped).toBe(true)
    await advance(1000)
    expect(posted.at(-1)?.m).toMatchObject({ type: 'run.end', runId: id, failure: 'cancelled' })
    expect(runs.cancel(id)).toBe(false)
    expect(runs.cancel('nope')).toBe(false)
  })

  it('tries a refused post again', async () => {
    let refuse = 1
    const { runs, posted, advance, stream } = rig({
      post: async () => {
        if (refuse-- > 0) throw new Error('at most 20 panel messages a second')
      }
    })
    const s = stream()
    runs.start({ view: 'viewAAAA1', kind: 'logs', begin: s.begin })
    s.say('first line\n')
    await advance(FLUSH_MS)
    expect(posted).toEqual([])
    await advance(FLUSH_MS)
    expect(posted.map((p) => p.m.text)).toEqual(['first line\n'])
  })

  it('says how a run that could not start ended', async () => {
    const { runs, posted, advance } = rig()
    const id = runs.start({
      view: 'viewAAAA1',
      kind: 'logs',
      begin: () => {
        throw new Error('spawn EACCES')
      }
    })
    await advance(FLUSH_MS)
    expect(posted.map((p) => p.m)).toEqual([{ v: 1, type: 'run.end', runId: id, code: null, failure: 'spawn', detail: 'spawn EACCES' }])
  })
})
