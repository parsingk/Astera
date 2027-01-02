import { describe, expect, it } from 'vitest'
import { EVENT_TYPES } from '../../client/src/fields'
import { askedCalls } from '../test/asked'
import { fakeClock, settled } from '../test/fakes'
import { createFollow, kindsOf, REST_TYPES, type Heard } from './follow'

const make = () => {
  const clock = fakeClock()
  const asked = askedCalls()
  const did: Array<string | Heard[]> = []
  const follow = createFollow({ calls: asked.calls, platform: clock, onAll: () => did.push('all'), onHeard: (e) => did.push(e) })
  return { clock, asked, did, follow, polls: () => asked.all.filter((a) => a.args.tail === undefined), tails: () => asked.all.filter((a) => a.args.tail === true) }
}
const page = (cursor: string, events: unknown[] = [], gap = false) => ({ events, cursor, gap })
const event = (type: string, over: Record<string, string> = {}) => ({ id: 'ev', type, sequence: 1, occurredAt: 't', ...over })

describe('following a computer', () => {
  it('takes a place in the events before anything is read, then waits for what comes', async () => {
    const f = make()
    f.follow.start()
    expect(f.asked.all).toMatchObject([{ cmd: 'events-poll', args: { tail: true } }])
    expect(f.did).toEqual([])
    await f.asked.all[0].give(page('c1'))
    expect(f.did).toEqual(['all'])
    expect(f.asked.all[1]).toMatchObject({ cmd: 'events-poll', args: { after: 'c1', waitMs: 25_000 }, ms: 45_000 })
    await f.asked.all[1].give(page('c2', [event('job.updated', { jobId: 'job_1', runId: 'run_1' }), event('session.input_needed', { sessionId: 's1' })]))
    expect(f.did[1]).toEqual([{ type: 'job.updated', jobId: 'job_1', runId: 'run_1' }, { type: 'session.input_needed', sessionId: 's1' }])
    expect(f.asked.all).toHaveLength(3)
    expect(f.asked.all[2].args).toMatchObject({ after: 'c2' })
  })

  it.each([
    ['events were lost', (a: ReturnType<typeof make>) => a.polls()[0].give(page('c9', [event('job.updated')], true))],
    ['the computer does not know the place', (a: ReturnType<typeof make>) => a.polls()[0].refuse(400, { error: 'not an event id' })]
  ])('reads everything again when %s', async (_what, then) => {
    const f = make()
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await then(f)
    expect(f.tails()).toHaveLength(2)
    await f.tails()[1].give(page('c10'))
    expect(f.did).toEqual(['all', 'all'])
    expect(f.polls().at(-1)!.args).toMatchObject({ after: 'c10' })
  })

  it.each([
    ['is refused', (a: ReturnType<typeof make>) => a.asked.all.at(-1)!.refuse(500)],
    ['is late', (a: ReturnType<typeof make>) => a.asked.all.at(-1)!.none('late')],
    ['has a shape nobody knows', (a: ReturnType<typeof make>) => a.asked.all.at(-1)!.give({ events: 7 })]
  ])('begins again after 5 seconds when an answer %s', async (_what, then) => {
    const f = make()
    f.follow.start()
    await then(f)
    await f.clock.pass(4_999)
    expect(f.asked.all).toHaveLength(1)
    await f.clock.pass(1)
    expect(f.tails()).toHaveLength(2)
    await f.tails()[1].give(page('c1'))
    await then(f)
    await f.clock.pass(5_000)
    expect(f.tails()).toHaveLength(3)
  })

  it('does not go round without a pause when the computer answers with nothing at once', async () => {
    const f = make()
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await f.polls()[0].give(page('c1'))
    expect(f.polls()).toHaveLength(1)
    await f.clock.pass(1_000)
    expect(f.polls()).toHaveLength(2)
    // After the wait it asked for, it goes on at once
    await f.clock.pass(25_000)
    await f.polls()[1].give(page('c1'))
    expect(f.polls()).toHaveLength(3)
  })

  it('does not go round without a pause when the place is lost again and again', async () => {
    const f = make()
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await f.polls()[0].refuse(400)
    await f.tails()[1].give(page('c1'))
    await f.polls()[1].give(page('c1', [], true))
    expect(f.tails()).toHaveLength(2)
    await f.clock.pass(5_000)
    expect(f.tails()).toHaveLength(3)
    // One good answer, and the next loss is made up for at once
    await f.tails()[2].give(page('c1'))
    await f.polls()[2].give(page('c2', [event('job.updated')]))
    await f.polls()[3].refuse(400)
    expect(f.tails()).toHaveLength(4)
  })

  it('at rest waits four minutes at a time, and reads everything once it wakes', async () => {
    const f = make()
    f.follow.rest(true)
    expect(f.asked.all).toEqual([])
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    expect(f.polls()[0]).toMatchObject({ args: { waitMs: 240_000 }, ms: 260_000 })
    f.follow.rest(false)
    expect(f.tails()).toHaveLength(2)
    // What the long wait still brings is nobody's
    await f.polls()[0].give(page('c2', [event('job.updated')]))
    await f.tails()[1].give(page('c3'))
    expect(f.did).toEqual(['all', 'all'])
    expect(f.polls().at(-1)).toMatchObject({ args: { after: 'c3', waitMs: 25_000 } })
    f.follow.stop()
    f.follow.rest(true)
    f.follow.rest(false)
    expect(f.tails()).toHaveLength(2)
  })

  it('at rest asks for what a person may be told of alone, and hears where a wait brought nothing', async () => {
    expect(REST_TYPES).toEqual(EVENT_TYPES.filter((t) => kindsOf(t).includes('activity')))
    const f = make()
    f.follow.rest(true)
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    expect(f.polls()[0].args).toEqual({ after: 'c1', waitMs: 240_000, types: REST_TYPES.join(',') })
    await f.clock.pass(240_000)
    await f.polls()[0].give(page('c2'))
    expect(f.did).toEqual(['all', []])
    // One that answers with nothing at once has not waited
    await f.polls()[1].give(page('c2'))
    expect(f.did).toHaveLength(2)
    f.follow.rest(false)
    await f.tails()[1].give(page('c3'))
    expect(f.polls().at(-1)!.args).toEqual({ after: 'c3', waitMs: 25_000 })
    await f.clock.pass(25_000)
    await f.polls().at(-1)!.give(page('c3'))
    expect(f.did).toEqual(['all', [], 'all'])
  })

  it('at rest asks a computer that does not know all of those for everything', async () => {
    const f = make()
    f.follow.rest(true)
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await f.polls()[0].refuse(400, { error: 'unknown event type' })
    expect([f.tails().length, f.polls()[1].args]).toEqual([1, { after: 'c1', waitMs: 240_000 }])
    await f.polls()[1].give(page('c2', [event('run.completed')]))
    expect(f.polls()[2].args).toEqual({ after: 'c2', waitMs: 240_000 })
    // It was the place that it did not know
    const g = make()
    g.follow.rest(true)
    g.follow.start()
    await g.tails()[0].give(page('c1'))
    await g.polls()[0].refuse(400)
    await g.polls()[1].refuse(400)
    await g.tails()[1].give(page('c9'))
    expect(g.polls()[2].args).toMatchObject({ after: 'c9', types: REST_TYPES.join(',') })
  })

  it('stops with the connection and starts again with the next', async () => {
    const f = make()
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await f.asked.drop()
    f.follow.stop()
    await f.clock.pass(60_000)
    expect(f.asked.all).toHaveLength(2)
    f.asked.at.live = true
    f.follow.start()
    expect(f.tails()).toHaveLength(2)
    // An answer of before the stop is not this one's
    const g = make()
    g.follow.start()
    g.follow.stop()
    await g.tails()[0].give(page('c1'))
    expect([g.did, g.asked.all.length]).toEqual([[], 1])
  })

  it('passes over an event it cannot read', async () => {
    const f = make()
    f.follow.start()
    await f.tails()[0].give(page('c1'))
    await f.polls()[0].give(page('c2', [7, { type: 7 }, event('task.failed', { taskId: 't' })]))
    expect(f.did[1]).toEqual([{ type: 'task.failed', taskId: 't' }])
    await settled()
  })
})

describe('what an event touches', () => {
  it('is said for every type there is, and is everything for one there is not', () => {
    const all = ['jobs', 'questions', 'sessions', 'activity']
    for (const t of EVENT_TYPES) {
      const family = t.split('.')[0]
      expect(kindsOf(t), t).toEqual(family === 'session' ? ['sessions', 'jobs', 'activity'] : family === 'question' || family === 'run' ? ['jobs', 'questions', 'activity'] : ['jobs'])
    }
    expect(kindsOf('made.up')).toEqual(all)
    expect(kindsOf('')).toEqual(all)
  })
})
