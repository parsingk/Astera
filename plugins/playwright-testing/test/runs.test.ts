// Runs (PE-06, design "Common to the three"): listing, a test run and the browser install outlive a panel call, so each
// reports by posts within Astera's limits (64 KiB a post, 20 posts a second: the plugin keeps to 10). A run is not tied
// to the panel view that started it: Host code is not told when a panel closes, and a test run's results are worth
// having after it was closed (planning ruling 3). Progress comes from Playwright's own `[n/total]` lines.
import { describe, it, expect } from 'vitest'

const { createRuns, FLUSH_MS, POSTS_PER_SECOND, RUN_BUFFER_MAX } = await import('../lib/runs.mjs')

type Msg = { v: 1; type: string; runId: string; kind?: string; text?: string; dropped?: number; done?: number; total?: number; summary?: Record<string, unknown> }
type End = { code: number | null; failure?: string; detail?: string }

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
    let settle: (r: End) => void = () => {}
    let tail = ''
    const s = {
      stopped: false,
      say: (text: string) => {
        tail += text
        out(text)
      },
      finish: (r: End) => settle(r),
      begin: (onOutput: (text: string) => void) => {
        out = onOutput
        const done = new Promise<End & { stdout: string; stderr: string }>((resolve) => {
          settle = (r) => resolve({ stdout: '', stderr: '', ...r })
        })
        return {
          done,
          stop() {
            s.stopped = true
            settle({ code: null, failure: 'cancelled' })
          },
          tail: () => tail.slice(-65_536)
        }
      }
    }
    return s
  }
  const echo = (r: End) => ({ code: r.code, ...(r.failure !== undefined ? { failure: r.failure } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) })
  return { runs, posted, advance, stream, echo }
}

describe('runs', () => {
  it('keeps a flood within Astera’s limits', async () => {
    const { runs, posted, advance, stream, echo } = rig()
    const s = stream()
    const id = runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    const piece = 'x'.repeat(1023) + '\n'
    for (let i = 0; i < 5 * 1024; i++) s.say(piece)
    s.finish({ code: 0 })
    await advance(20_000)
    const out = posted.filter((p) => p.m.type === 'run.output')
    const end = posted.findIndex((p) => p.m.type === 'run.end')
    expect(end).toBe(posted.length - 1)
    expect(posted[end].m).toEqual({ v: 1, type: 'run.end', runId: id, kind: 'test', summary: { code: 0 } })
    const perSecond = new Map<number, number>()
    for (const p of posted) perSecond.set(Math.floor((p.at - 1) / 1000), (perSecond.get(Math.floor((p.at - 1) / 1000)) ?? 0) + 1)
    for (const n of perSecond.values()) expect(n).toBeLessThanOrEqual(POSTS_PER_SECOND)
    for (const p of posted) expect(Buffer.byteLength(JSON.stringify(p.m))).toBeLessThan(60_000)
    const received = out.reduce((n, p) => n + Buffer.byteLength(p.m.text ?? ''), 0)
    const dropped = out.reduce((n, p) => n + (p.m.dropped ?? 0), 0)
    expect(received).toBeLessThanOrEqual(RUN_BUFFER_MAX)
    expect(received + dropped).toBe(5 * 1024 * 1024)
    expect(out.some((p) => (p.m.dropped ?? 0) > 0)).toBe(true)
    expect(out.map((p) => p.m.text).join('').endsWith(piece)).toBe(true)
  })

  it('keeps a post of text that JSON writes larger within the limit', async () => {
    const { runs, posted, advance, stream, echo } = rig()
    const s = stream()
    runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    s.say('\u0001"\\\n'.repeat(60_000))
    s.finish({ code: 0 })
    await advance(10_000)
    for (const p of posted) expect(Buffer.byteLength(JSON.stringify(p.m))).toBeLessThan(60_000)
    expect(posted.filter((p) => p.m.type === 'run.output').map((p) => p.m.text).join('')).toBe('\u0001"\\\n'.repeat(60_000))
  })

  it('posts progress from Playwright’s own [n/total] lines, once for each change', async () => {
    const { runs, posted, advance, stream, echo } = rig()
    const s = stream()
    const id = runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    expect(runs.progress(id)).toBeNull()
    s.say('Running 6 tests using 1 worker\n[1/6] [chromium] › basic.spec.ts:5:5 › passes\n[2/6] [chro')
    s.say('mium] › basic.spec.ts:24:5 › flaky\n')
    await advance(FLUSH_MS * 4)
    s.say('\u001b[1A\u001b[2K[3/6] [chromium] › basic.spec.ts:11:7 › group › fails\n')
    await advance(FLUSH_MS * 4)
    s.say('  1) some error text [9/9] inside a line\n')
    await advance(FLUSH_MS * 4)
    expect(runs.progress(id)).toEqual({ done: 3, total: 6 })
    const progress = posted.filter((p) => p.m.type === 'run.progress').map((p) => p.m)
    expect(progress).toEqual([
      { v: 1, type: 'run.progress', runId: id, done: 2, total: 6 },
      { v: 1, type: 'run.progress', runId: id, done: 3, total: 6 }
    ])
  })

  it('ends with what onEnd answered, after the run’s output', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    let seen: End | null = null
    const id = runs.start({
      kind: 'list',
      begin: s.begin,
      onEnd: async (r: End) => {
        seen = r
        return { ok: true, tests: 6 }
      }
    })
    s.say('last words\n')
    s.finish({ code: 1, failure: undefined })
    await advance(FLUSH_MS * 8)
    expect(seen).toMatchObject({ code: 1 })
    expect(posted.map((p) => p.m.type)).toEqual(['run.output', 'run.end'])
    expect(posted[1].m).toEqual({ v: 1, type: 'run.end', runId: id, kind: 'list', summary: { ok: true, tests: 6 } })
  })

  // The final review: Astera refuses a post past 64 KiB, and a refused end was tried again every flush, forever
  it('ends with a short summary when onEnd answered one too large to post', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    const id = runs.start({ kind: 'list', begin: s.begin, onEnd: () => ({ ok: true, errors: ['가'.repeat(40_000)] }) })
    s.finish({ code: 0 })
    await advance(FLUSH_MS * 4)
    const end = posted.find((p) => p.m.type === 'run.end')!.m
    expect(end).toEqual({ v: 1, type: 'run.end', runId: id, kind: 'list', summary: { ok: false, problem: 'too-large', detail: 'the run’s summary was too large to send' } })
  })

  it('ends with a summary saying so when onEnd throws', async () => {
    const { runs, posted, advance, stream } = rig()
    const s = stream()
    runs.start({
      kind: 'test',
      begin: s.begin,
      onEnd: () => {
        throw new Error('disk full')
      }
    })
    s.finish({ code: 0 })
    await advance(FLUSH_MS * 4)
    expect(posted.at(-1)?.m.summary).toEqual({ ok: false, problem: 'failed', detail: 'disk full' })
  })

  it('knows the one test or install run that is active, and not a list', async () => {
    const { runs, advance, stream, echo } = rig()
    const list = stream()
    runs.start({ kind: 'list', begin: list.begin, onEnd: echo })
    expect(runs.active()).toBeNull()
    const test = stream()
    const id = runs.start({ kind: 'test', begin: test.begin, onEnd: echo })
    expect(runs.active()).toEqual({ runId: id, kind: 'test' })
    test.finish({ code: 0 })
    await advance(FLUSH_MS)
    expect(runs.active()).toBeNull()
  })

  it('keeps a run’s output tail and progress, also after it ended', async () => {
    const { runs, advance, stream, echo } = rig()
    const s = stream()
    const id = runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    s.say('[1/2] a\n')
    expect(runs.tail(id)).toBe('[1/2] a\n')
    s.say('[2/2] b\n')
    s.finish({ code: 0 })
    await advance(FLUSH_MS * 8)
    expect(runs.tail(id)).toBe('[1/2] a\n[2/2] b\n')
    expect(runs.progress(id)).toEqual({ done: 2, total: 2 })
    expect(runs.tail('nope')).toBe('')
    expect(runs.progress('nope')).toBeNull()
  })

  // The real run: the install's output showed Playwright's colour codes as text
  it('takes Playwright’s colour codes out of what it posts and of the tail', async () => {
    const { runs, posted, advance, stream, echo } = rig()
    const s = stream()
    const id = runs.start({ kind: 'install', begin: s.begin, onEnd: echo })
    s.say('Downloading Chrome\u001b[2m from https://cdn.example/x.zip\u001b[22m\n')
    expect(runs.tail(id)).toBe('Downloading Chrome from https://cdn.example/x.zip\n')
    s.finish({ code: 0 })
    await advance(FLUSH_MS * 8)
    expect(posted.filter((p) => p.m.type === 'run.output').map((p) => p.m.text).join('')).toBe('Downloading Chrome from https://cdn.example/x.zip\n')
    expect(runs.tail(id)).toBe('Downloading Chrome from https://cdn.example/x.zip\n')
  })

  it('lets a run outlive any panel: nothing stops it but its end, Cancel or the plugin stopping', async () => {
    const { runs, advance, stream, echo } = rig()
    const s = stream()
    runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    await advance(10 * 60_000)
    expect(s.stopped).toBe(false)
  })

  it('names each run by a new id', () => {
    const { runs, stream, echo } = rig()
    expect([runs.start({ kind: 'list', begin: stream().begin, onEnd: echo }), runs.start({ kind: 'list', begin: stream().begin, onEnd: echo })]).toEqual(['run-1', 'run-2'])
  })

  it('takes the id it is given, for a run whose folder is made first', () => {
    const { runs, stream, echo } = rig()
    expect(runs.start({ id: 'made-first', kind: 'test', begin: stream().begin, onEnd: echo })).toBe('made-first')
    expect(runs.active()).toEqual({ runId: 'made-first', kind: 'test' })
  })

  it('stops every run when the plugin stops', () => {
    const { runs, stream, echo } = rig()
    const s1 = stream()
    const s2 = stream()
    runs.start({ kind: 'list', begin: s1.begin, onEnd: echo })
    runs.start({ kind: 'test', begin: s2.begin, onEnd: echo })
    runs.stopAll()
    expect([s1.stopped, s2.stopped]).toEqual([true, true])
    expect(runs.active()).toBeNull()
  })

  it('cancels a run by its id, once', async () => {
    const { runs, posted, advance, stream, echo } = rig()
    const s = stream()
    const id = runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    expect(runs.cancel(id)).toBe(true)
    expect(s.stopped).toBe(true)
    await advance(1000)
    expect(posted.at(-1)?.m).toMatchObject({ type: 'run.end', runId: id, summary: { failure: 'cancelled' } })
    expect(runs.cancel(id)).toBe(false)
    expect(runs.cancel('nope')).toBe(false)
  })

  it('tries a refused post again', async () => {
    let refuse = 1
    const { runs, posted, advance, stream, echo } = rig({
      post: async () => {
        if (refuse-- > 0) throw new Error('at most 20 panel messages a second')
      }
    })
    const s = stream()
    runs.start({ kind: 'test', begin: s.begin, onEnd: echo })
    s.say('first line\n')
    await advance(FLUSH_MS)
    expect(posted).toEqual([])
    await advance(FLUSH_MS)
    expect(posted.map((p) => p.m.text)).toEqual(['first line\n'])
  })

  it('says how a run that could not start ended', async () => {
    const { runs, posted, advance, echo } = rig()
    const id = runs.start({
      kind: 'test',
      begin: () => {
        throw new Error('spawn EACCES')
      },
      onEnd: echo
    })
    await advance(FLUSH_MS * 2)
    expect(posted.map((p) => p.m)).toEqual([{ v: 1, type: 'run.end', runId: id, kind: 'test', summary: { code: null, failure: 'spawn', detail: 'spawn EACCES' } }])
    expect(runs.active()).toBeNull()
  })
})
