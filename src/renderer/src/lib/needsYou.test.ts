import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NeedItem } from '../../../core/types'
import { askingSessions, jobsProjectOf, markNeedsSeen, needSections, projectChoices, projectKeyOf, readNeedsSeen, shownNeeds, unsureNeeds, waitingCount, type Need } from './needsYou'

const item = (key: string, kind: NeedItem['kind'], over: Partial<Need> = {}): Need => ({ key, kind, title: key, project: { path: '/p/a', name: 'a' }, open: { runId: 'r' }, ...over })
const fresh = { since: 100, seen: [] }

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
})

describe('what was seen', () => {
  it('begins at the first use, and keeps what was marked', () => {
    const first = readNeedsSeen(500)
    expect(first).toEqual({ since: 500, seen: [] })
    expect(readNeedsSeen(900)).toEqual({ since: 500, seen: [] })
    const next = markNeedsSeen(first, [item('run:1', 'done', { at: 600 })], [])
    expect(next.seen).toEqual(['run:1@600'])
    expect(readNeedsSeen(900)).toEqual(next)
    expect(markNeedsSeen(next, [item('run:1', 'done', { at: 600 })], [])).toBe(next)
  })

  it('lets go of the oldest marks of what is listed no more, and of none that is', () => {
    const many = Array.from({ length: 600 }, (_, i) => item(`run:${i}`, 'done', { at: 600 }))
    const all = markNeedsSeen(readNeedsSeen(0), many, many)
    expect(shownNeeds(many, all)).toEqual([])
    // A hundred and fifty of them were deleted since
    const left = many.slice(150)
    const next = markNeedsSeen(all, [item('run:new', 'done', { at: 700 })], [...left, item('run:new', 'done', { at: 700 })])
    expect(next.seen).toHaveLength(500)
    expect(shownNeeds([...left, item('run:new', 'done', { at: 700 })], next)).toEqual([])
  })

  it('works from what it holds where storage refuses or holds something else', () => {
    store.set('astera.needsSeen', '{"since":"x","seen":[1,"a"]}')
    expect(readNeedsSeen(700)).toEqual({ since: 700, seen: [] })
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('no') } })
    const first = readNeedsSeen(700)
    expect(markNeedsSeen(first, [item('run:1', 'done', { at: 800 })], [])).toEqual({ since: 700, seen: ['run:1@800'] })
  })
})

describe('shownNeeds', () => {
  it('leaves out an end from before the first use, one that was seen, and one no time is known for', () => {
    const items = [item('run:1', 'done', { at: 50 }), item('run:2', 'failed', { at: 50 }), item('run:3', 'done', { at: 200 }), item('run:4', 'done', { at: 200 }), item('run:5', 'failed')]
    expect(shownNeeds(items, { since: 100, seen: ['run:3@200'] }).map((i) => i.key)).toEqual(['run:4'])
  })

  it('shows a Run that failed again after it was seen', () => {
    expect(shownNeeds([item('run:1', 'failed', { at: 300 })], { since: 100, seen: ['run:1@200'] })).toHaveLength(1)
  })

  it('never hides what waits or stands at a limit', () => {
    expect(shownNeeds([item('q', 'waiting', { at: 1 }), item('l', 'limit')], { since: 100, seen: ['q@1'] })).toHaveLength(2)
  })
})

describe('the list', () => {
  const remote = { id: 'rt', name: 'mac-mini' }
  it('counts what waits for an answer, and not what may be over', () => {
    expect(waitingCount([item('a', 'waiting'), item('b', 'waiting', { runtime: remote, unsure: true }), item('c', 'failed'), item('d', 'limit')])).toBe(1)
  })

  it('puts the longest wait, the nearest reset and the latest end first', () => {
    const items = [
      item('w?', 'waiting'), item('w2', 'waiting', { at: 20 }), item('w1', 'waiting', { at: 10 }), item('w0', 'waiting', { at: 5, unsure: true }),
      item('l?', 'limit'), item('l2', 'limit', { resetsAt: 20 }), item('l1', 'limit', { resetsAt: 10 }),
      item('d1', 'done', { at: 1 }), item('d2', 'done', { at: 2 }), item('f1', 'failed', { at: 1 }), item('f2', 'failed', { at: 2 })
    ]
    expect(needSections(items, { kind: 'all', project: null }).map((s) => [s.kind, s.items.map((i) => i.key)])).toEqual([
      ['waiting', ['w1', 'w2', 'w?']],
      ['limit', ['l1', 'l2', 'l?']],
      ['failed', ['f2', 'f1']],
      ['done', ['d2', 'd1']]
    ])
  })

  it('keeps what a Runtime that does not answer last said out of the sections, in their order', () => {
    const old = { runtime: remote, unsure: true as const }
    const items = [item('d', 'done', old), item('w2', 'waiting', { ...old, at: 2 }), item('w1', 'waiting', { ...old, at: 1 }), item('now', 'waiting')]
    expect(unsureNeeds(items, { kind: 'all', project: null }).map((n) => n.key)).toEqual(['w1', 'w2', 'd'])
    expect(unsureNeeds(items, { kind: 'done', project: null }).map((n) => n.key)).toEqual(['d'])
    expect(needSections(items, { kind: 'all', project: null }).flatMap((s) => s.items.map((n) => n.key))).toEqual(['now'])
  })

  it('narrows to a kind and a project, one of another computer being another project', () => {
    const items = [item('a', 'waiting'), item('b', 'waiting', { runtime: remote }), item('c', 'done')]
    expect(projectChoices(items)).toEqual([
      { key: projectKeyOf(items[0]), name: 'a' },
      { key: projectKeyOf(items[1]), name: 'a', runtime: 'mac-mini' }
    ])
    expect(needSections(items, { kind: 'all', project: projectKeyOf(items[1]) }).flatMap((s) => s.items.map((i) => i.key))).toEqual(['b'])
    expect(needSections(items, { kind: 'done', project: null }).flatMap((s) => s.items.map((i) => i.key))).toEqual(['c'])
    expect(needSections(items, { kind: 'limit', project: null })).toEqual([])
  })
})

describe('askingSessions', () => {
  it("says what each session asks, a Job's worker and a paired Runtime's too, and nothing that may be over", () => {
    const remote = { id: 'rt', name: 'mac-mini' }
    expect(
      askingSessions([
        item('session:s1', 'waiting', { ask: 'permission', open: { sessionId: 's1' } }),
        item('session:s2', 'waiting', { ask: 'input' }),
        item('rt|session:s3', 'waiting', { ask: 'question', runtime: remote }),
        item('rt|session:s4', 'waiting', { ask: 'question', runtime: remote, unsure: true }),
        item('question:q1', 'waiting', { ask: 'question' }),
        item('session:s5', 'limit')
      ])
    ).toEqual({ s1: 'permission', s2: 'question', 'rt:s3': 'question' })
  })
})

describe('jobsProjectOf', () => {
  it('shows the chosen project over the one it was chosen over, and the open one otherwise', () => {
    expect(jobsProjectOf(null, '/p/a')).toBe('/p/a')
    expect(jobsProjectOf({ project: '/p/b', over: '/p/a' }, '/p/a')).toBe('/p/b')
    expect(jobsProjectOf({ project: '/p/b', over: '/p/a' }, '/p/c')).toBe('/p/c')
    expect(jobsProjectOf({ project: '/p/b', over: null }, null)).toBe('/p/b')
  })
})
