import { describe, expect, it } from 'vitest'
import { STOP_ALL_START_WAIT_MS, stopAll } from './stopAll'

type Reply = { status: number; body: unknown }
const OK: Reply = { status: 200, body: {} }
const STARTING: Reply = { status: 409, body: { error: 'a worker is still starting', reason: 'still-starting' } }
const REFUSED: Reply = { status: 409, body: { error: 'refused' } }

const rig = (o: {
  runs?: Record<string, Reply[]>
  sessions?: Array<{ id: string; heldByApp?: boolean; run?: string; reply?: number }>
  serverRuns?: Record<string, boolean>
  shells?: number
} = {}) => {
  const log: string[] = []
  const answers = Object.fromEntries(Object.entries(o.runs ?? {}).map(([id, replies]) => [id, [...replies]]))
  const running = new Set(Object.keys(answers))
  const d: Parameters<typeof stopAll>[0] = {
    runningRunIds: () => [...running],
    stopRun: async (id) => {
      log.push(`run:${id}`)
      const list = answers[id]
      const r = list.length > 1 ? (list.shift() as Reply) : list[0]
      if (r.status === 200) running.delete(id)
      return r
    },
    sessionsOutside: async (runs) => {
      log.push(`sessions?${runs.join(',')}`)
      return (o.sessions ?? []).filter((s) => s.run === undefined || !runs.includes(s.run)).map((s) => ({ id: s.id, heldByApp: s.heldByApp === true }))
    },
    stopSession: async (id) => {
      log.push(`session:${id}`)
      return { status: (o.sessions ?? []).find((s) => s.id === id)?.reply ?? 200 }
    },
    serverRunIds: () => Object.keys(o.serverRuns ?? {}),
    stopServerRun: (id) => {
      log.push(`console:${id}`)
      return (o.serverRuns ?? {})[id]
    },
    endEveryShell: () => {
      log.push('shells')
      return o.shells ?? 0
    },
    sleep: async (ms) => void log.push(`sleep:${ms}`)
  }
  return { d, log, finish: (id: string) => running.delete(id) }
}
const none = { job: 0, session: 0, run: 0, terminal: 0 }

describe('stop-all on a Runtime', () => {
  it('ends runs, then the sessions outside them, then server runs, then every terminal, and counts each', async () => {
    const r = rig({ runs: { r1: [OK], r2: [OK] }, sessions: [{ id: 's1' }, { id: 's2' }], serverRuns: { c1: true }, shells: 3 })
    expect(await stopAll(r.d)).toEqual({ ended: { job: 2, session: 2, run: 1, terminal: 3 }, left: none })
    expect(r.log).toEqual(['run:r1', 'run:r2', 'sessions?r1,r2', 'session:s1', 'session:s2', 'console:c1', 'shells'])
  })

  it('with nothing running it ends nothing and asks nothing to stop', async () => {
    const r = rig()
    expect(await stopAll(r.d)).toEqual({ ended: none, left: none })
    expect(r.log).toEqual(['sessions?', 'shells'])
  })

  it('a run whose worker is still starting is tried again once a second', async () => {
    const r = rig({ runs: { r1: [STARTING, STARTING, OK], r2: [OK] } })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, job: 2 }, left: none })
    expect(r.log).toEqual(['run:r1', 'run:r2', 'sleep:1000', 'run:r1', 'sleep:1000', 'run:r1', 'sessions?r2,r1', 'shells'])
  })

  it('and after ten seconds it is left, with its sessions', async () => {
    const r = rig({ runs: { r1: [STARTING] }, sessions: [{ id: 'worker', run: 'r1' }, { id: 'loose' }] })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, session: 1 }, left: { ...none, job: 1 } })
    expect(r.log.filter((x) => x === 'sleep:1000')).toHaveLength(STOP_ALL_START_WAIT_MS / 1000)
    expect(r.log.filter((x) => x === 'run:r1')).toHaveLength(1 + STOP_ALL_START_WAIT_MS / 1000)
    expect(r.log).toContain('sessions?r1')
    expect(r.log).toContain('session:loose')
    expect(r.log).not.toContain('session:worker')
  })

  it('several runs still starting share the one wait', async () => {
    const r = rig({ runs: { r1: [STARTING], r2: [STARTING] } })
    await stopAll(r.d)
    expect(r.log.filter((x) => x === 'sleep:1000')).toHaveLength(STOP_ALL_START_WAIT_MS / 1000)
  })

  it('a run that refuses for another reason is left at once', async () => {
    const r = rig({ runs: { r1: [REFUSED], r2: [OK] } })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, job: 1 }, left: { ...none, job: 1 } })
    expect(r.log.filter((x) => x.startsWith('sleep'))).toEqual([])
    expect(r.log).toContain('sessions?r2,r1')
  })

  // Final review M2 (design §7.9 step 2, "every live session that belongs to no run"): the coordinator and workers of
  // a run step 1 just stopped are alive for a moment longer. They ended with their run, which is counted as a Job
  it('the sessions of a run it just stopped are not stopped again, nor counted as sessions', async () => {
    const r = rig({ runs: { r1: [OK] }, sessions: [{ id: 'coordinator', run: 'r1' }, { id: 'worker', run: 'r1' }, { id: 'loose' }] })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, job: 1, session: 1 }, left: none })
    expect(r.log).toEqual(['run:r1', 'sessions?r1', 'session:loose', 'shells'])
  })

  it('a run that finished by itself while it was being stopped is neither ended nor left', async () => {
    const r = rig({ runs: { r1: [REFUSED] }, sessions: [{ id: 'coordinator', run: 'r1' }] })
    const stop = r.d.stopRun
    r.d.stopRun = async (id) => {
      const answer = await stop(id)
      r.finish(id)
      return answer
    }
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, session: 1 }, left: none })
    expect(r.log).toContain('sessions?')
    expect(r.log).toContain('session:coordinator')
  })

  it('a chat the machine\u2019s own app holds is not stopped and not counted', async () => {
    const r = rig({ sessions: [{ id: 'held', heldByApp: true }, { id: 's1' }] })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, session: 1 }, left: none })
    expect(r.log).not.toContain('session:held')
  })

  it('a session that refuses is left, and one that had already ended is neither', async () => {
    const r = rig({ sessions: [{ id: 'busy', reply: 409 }, { id: 'gone', reply: 404 }, { id: 's1' }] })
    const stop = r.d.stopSession
    r.d.stopSession = async (id) => (id === 'gone' ? { status: 404 } : stop(id))
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, session: 1 }, left: { ...none, session: 1 } })
  })

  it('a session whose stop throws is left, and the rest still end', async () => {
    const r = rig({ sessions: [{ id: 'broken' }, { id: 's1' }], shells: 1 })
    const stop = r.d.stopSession
    r.d.stopSession = async (id) => (id === 'broken' ? Promise.reject(new Error('EPIPE')) : stop(id))
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, session: 1, terminal: 1 }, left: { ...none, session: 1 } })
  })

  it('a server run that could not be stopped is left', async () => {
    const r = rig({ serverRuns: { c1: true, c2: false } })
    expect(await stopAll(r.d)).toEqual({ ended: { ...none, run: 1 }, left: { ...none, run: 1 } })
  })
})
