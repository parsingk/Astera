// IDE-04: this computer's list of what needs a person, out of its Jobs, its sessions and the Host's agent sessions
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createNeeds, promptDetailOf, type NeedSession, type NeedsDeps } from './needs'
import type { HostMessage } from '../core/host/protocol'
import type { NeedItem, RollStateEvent } from '../core/types'

const claude = { id: 'claude' as const, name: 'Claude' }
const session = (id: string, over: Partial<NeedSession> = {}): NeedSession => ({ id, title: `title ${id}`, cwd: '/p/shop', agent: claude, wait: null, ...over })
const jobLine = (key: string, over: Partial<NeedItem> = {}): NeedItem => ({ key, kind: 'waiting', title: 'job', project: { path: '/p/pay', name: 'pay' }, open: { runId: 'run_1' }, ...over })

const acp = (over: Record<string, unknown> = {}): HostMessage =>
  ({ t: 'acp-session-state', id: 'acp_1', status: 'waiting', prompt: 'permission', title: 'Cart', customTitle: null, name: 'Copilot', cwd: '/p/shop', slack: false, ...over }) as unknown as HostMessage

const harness = (over: Partial<NeedsDeps> = {}) => {
  const sent: NeedItem[][] = []
  const ticks: Array<() => void> = []
  const logs: string[] = []
  const box = { sessions: [] as NeedSession[], jobs: { items: [] as NeedItem[], sessions: new Set<string>() }, now: 1000 }
  const needs = createNeeds({
    jobs: () => box.jobs,
    sessions: () => box.sessions,
    projectOf: (cwd) => ({ path: cwd, name: cwd.split('/').at(-1)! }),
    send: (items) => void sent.push(items),
    log: (m) => void logs.push(m),
    now: () => box.now,
    schedule: (fn) => void ticks.push(fn),
    ...over
  })
  const tick = (): void => ticks.splice(0).forEach((fn) => fn())
  return { needs, sent, tick, box, logs }
}

describe('createNeeds', () => {
  it('lists a session that asks, with who asks, what for and since when', () => {
    const h = harness()
    h.box.sessions = [session('s1', { wait: { ask: 'permission', detail: 'npm test' } }), session('s2')]
    h.needs.attention('s1', 'waiting', false)
    expect(h.needs.list()).toEqual([
      { key: 'session:s1', kind: 'waiting', title: 'title s1', project: { path: '/p/shop', name: 'shop' }, open: { sessionId: 's1' }, agent: claude, ask: 'permission', detail: 'npm test', at: 1000 }
    ])
  })

  it('gives no time for a wait that began before this app heard of it', () => {
    const h = harness()
    h.box.sessions = [session('s1', { wait: { ask: 'question' } })]
    h.needs.attention('s1', 'waiting', true)
    expect(h.needs.list()[0]).not.toHaveProperty('at')
    // Said aloud a moment later by the session itself: it began then
    h.needs.attention('s1', 'waiting', false)
    expect(h.needs.list()[0].at).toBe(1000)
    // And the next wait is a new one
    h.needs.attention('s1', 'working', false)
    h.needs.attention('s1', 'waiting', true)
    expect(h.needs.list()[0]).not.toHaveProperty('at')
  })

  it('leaves a worker to its Job, and tells the Job what the worker asks', () => {
    let said: unknown
    const h = harness({ jobs: ({ waitOf }) => ((said = waitOf('s1')), { items: [jobLine('session:s1')], sessions: new Set(['s1']) }) })
    h.box.sessions = [session('s1', { wait: { ask: 'permission', detail: 'npm test' } })]
    h.needs.attention('s1', 'waiting', false)
    expect(h.needs.list().map((i) => i.key)).toEqual(['session:s1'])
    expect(h.needs.list()[0].open).toEqual({ runId: 'run_1' })
    expect(said).toEqual({ detail: 'npm test', at: 1000 })
  })

  it('lists a session at its limit, with the reset only where it was said', () => {
    const h = harness()
    h.box.sessions = [session('s1'), session('s2'), session('s3'), session('s4')]
    h.needs.rollState({ sessionId: 's1', state: 'waiting', nextRetryAt: '2027-01-02T12:40:00.000Z' })
    h.needs.rollState({ sessionId: 's2', state: 'waiting' })
    // Only when it is tried again: no account said when it resets
    h.needs.rollState({ sessionId: 's4', state: 'waiting', nextRetryAt: '2027-01-02T12:40:00.000Z', retryOnly: true })
    h.needs.rollState({ sessionId: 's3', state: 'waiting', nextRetryAt: '2027-01-02T12:40:00.000Z', manual: true })
    const at = Date.parse('2027-01-02T12:40:00.000Z')
    expect(h.needs.list().map((i) => [i.key, i.kind, i.resetsAt, i.manual])).toEqual([
      ['session:s1', 'limit', at, undefined],
      ['session:s2', 'limit', undefined, undefined],
      ['session:s3', 'limit', at, true],
      ['session:s4', 'limit', undefined, undefined]
    ])
  })

  it('drops the limit once the session goes on, moves to another account or ends', () => {
    const h = harness()
    h.box.sessions = [session('s1')]
    for (const state of ['none', 'switching', 'nudged', 'trust'] as const) {
      h.needs.rollState({ sessionId: 's1', state: 'waiting' })
      expect(h.needs.list()).toHaveLength(1)
      h.needs.rollState({ sessionId: 's1', state })
      expect(h.needs.list()).toEqual([])
    }
    h.needs.rollState({ sessionId: 's1', state: 'waiting' })
    h.box.sessions = [session('s9')] // The session another account took over has an id of its own
    expect(h.needs.list()).toEqual([])
    h.needs.forget('s1')
    h.box.sessions = [session('s1')]
    expect(h.needs.list()).toEqual([])
  })

  it('says nothing resumes by itself once a resume did not take, until the session works again', () => {
    const h = harness()
    h.box.sessions = [session('s1')]
    for (const goesOn of [() => h.needs.working('s1'), () => h.needs.attention('s1', 'working', false)]) {
      h.needs.rollState({ sessionId: 's1', state: 'waiting', nextRetryAt: '2027-01-02T12:40:00.000Z' })
      h.needs.rollState({ sessionId: 's1', state: 'nudged' })
      h.needs.rollState({ sessionId: 's1', state: 'stalled' })
      expect(h.needs.list()).toMatchObject([{ kind: 'limit', manual: true }])
      expect(h.needs.list()[0]).not.toHaveProperty('resetsAt')
      // An agent terminal's banner is taken down right after it (host/agentLimitResume.ts)
      h.needs.rollState({ sessionId: 's1', state: 'none' })
      expect(h.needs.list()).toHaveLength(1)
      goesOn()
      expect(h.needs.list()).toEqual([])
    }
    // A turn that still runs when its limit is told does not end a wait that is planned
    h.needs.rollState({ sessionId: 's1', state: 'waiting' })
    h.needs.working('s1')
    expect(h.needs.list()).toHaveLength(1)
  })

  it('asks where each session stands at its limit once the Host has given its sessions back', async () => {
    const h = harness()
    const asked: string[] = []
    const held: Record<string, RollStateEvent | null> = { s1: { sessionId: 's1', state: 'waiting', nextRetryAt: '2027-01-02T12:40:00.000Z' }, s2: null, s3: { sessionId: 's3', state: 'switching' } }
    h.box.sessions = [session('s1'), session('s2'), session('s3')]
    // Known from before the Host was lost, and over since
    h.needs.rollState({ sessionId: 's2', state: 'waiting' })
    await h.needs.takenBack((id) => (asked.push(id), Promise.resolve(held[id])))
    expect(asked).toEqual(['s1', 's2', 's3'])
    h.tick()
    expect(h.sent.at(-1)?.map((i) => i.key)).toEqual(['session:s1'])
    expect(h.needs.list().map((i) => [i.key, i.kind, i.resetsAt])).toEqual([['session:s1', 'limit', Date.parse('2027-01-02T12:40:00.000Z')]])
  })

  it('keeps what it heard of a limit while it asked, and what stopped for good', async () => {
    const h = harness()
    h.box.sessions = [session('s1'), session('s2'), session('s3')]
    h.needs.rollState({ sessionId: 's3', state: 'stalled' })
    await h.needs.takenBack((id) => {
      if (id === 's1') h.needs.rollState({ sessionId: 's1', state: 'waiting' })
      if (id === 's2') h.needs.rollState({ sessionId: 's2', state: 'none' })
      return Promise.resolve(id === 's2' ? { sessionId: 's2', state: 'waiting' as const } : null)
    })
    expect(h.needs.list().map((i) => i.key)).toEqual(['session:s1', 'session:s3'])
  })

  it('goes on to the next session where one could not be asked', async () => {
    const h = harness()
    h.box.sessions = [session('s1'), session('s2')]
    await h.needs.takenBack((id) => (id === 's1' ? Promise.reject(new Error('no')) : Promise.resolve({ sessionId: id, state: 'waiting' as const })))
    expect(h.needs.list().map((i) => i.key)).toEqual(['session:s2'])
  })

  // A Run that a session outside drives has not stopped because this app does not see that session yet
  it('takes no session for gone before the Host has given its sessions back', async () => {
    let live: (id: string) => boolean = () => false
    const h = harness({ jobs: ({ isLiveSession }) => ((live = isLiveSession), { items: [], sessions: new Set<string>() }) })
    h.box.sessions = [session('s1')]
    h.needs.list()
    expect(live('s_x')).toBe(true)
    await h.needs.takenBack(() => Promise.resolve(null))
    h.needs.pushed(acp({ id: 'acp_9', status: 'working', prompt: null }))
    h.needs.list()
    expect(['s1', 'acp_9', 's_x'].map((id) => live(id))).toEqual([true, true, false])
    h.needs.hostGone()
    h.needs.list()
    expect(live('s_x')).toBe(true)
  })

  it('is one line for a session at its limit that also waits, by what the person is asked', () => {
    const h = harness()
    h.needs.rollState({ sessionId: 's1', state: 'waiting' })
    h.box.sessions = [session('s1', { wait: { ask: 'input' } })]
    expect(h.needs.list().map((i) => i.kind)).toEqual(['limit'])
    h.box.sessions = [session('s1', { wait: { ask: 'permission' } })]
    expect(h.needs.list().map((i) => i.kind)).toEqual(['waiting'])
  })

  it('pushes once a tick and only what changed', () => {
    const h = harness()
    h.needs.changed()
    h.needs.changed()
    h.tick()
    expect(h.sent).toEqual([[]])
    h.needs.changed()
    h.tick()
    expect(h.sent).toHaveLength(1)
    h.box.sessions = [session('s1', { wait: { ask: 'permission' } })]
    h.needs.attention('s1', 'waiting', false)
    h.tick()
    expect(h.sent).toHaveLength(2)
    // What a window read is what it holds: the way back from there is a change
    h.box.sessions = []
    expect(h.needs.list()).toEqual([])
    h.box.sessions = [session('s1', { wait: { ask: 'permission' } })]
    h.needs.changed()
    h.tick()
    expect(h.sent).toHaveLength(3)
  })

  it('folds nothing for a session that only works', () => {
    const h = harness()
    h.needs.attention('s1', 'working', false)
    h.needs.attention('s1', 'idle', false)
    h.tick()
    expect(h.sent).toEqual([])
  })

  it('goes on after a fold that threw', () => {
    let boom = true
    const h = harness({ jobs: () => { if (boom) throw new Error('boom'); return { items: [], sessions: new Set() } } })
    h.needs.changed()
    h.tick()
    expect(h.logs.join()).toContain('boom')
    boom = false
    h.needs.changed()
    h.tick()
    expect(h.sent).toEqual([[]])
  })
})

describe("createNeeds: the Host's agent chat sessions", () => {
  it('lists one that asks leave, by the name a person gave it, and since when only where it was heard to begin', () => {
    const h = harness()
    h.needs.pushed(acp())
    expect(h.needs.list()).toEqual([
      { key: 'session:acp_1', kind: 'waiting', title: 'Cart', project: { path: '/p/shop', name: 'shop' }, open: { sessionId: 'acp_1' }, agent: { name: 'Copilot' }, ask: 'permission' }
    ])
    h.needs.pushed(acp({ status: 'working', prompt: null }))
    expect(h.needs.list()).toEqual([])
    h.needs.pushed(acp())
    h.box.now = 2000
    h.needs.pushed(acp({ customTitle: 'My cart' })) // A rename, told as the status it is in again
    expect(h.needs.list()).toMatchObject([{ title: 'My cart', at: 1000 }])
  })

  it('leaves out one that waits for its next turn, ended, or is a worker of a Job', () => {
    const h = harness()
    h.needs.pushed(acp({ status: 'idle', prompt: null }))
    h.needs.pushed(acp({ id: 'acp_2' }))
    h.needs.pushed(acp({ id: 'acp_2', status: 'ended', prompt: null }))
    h.needs.pushed(acp({ id: 'acp_3' }))
    h.box.jobs.sessions.add('acp_3')
    expect(h.needs.list()).toEqual([])
  })

  it('pushes nothing for one that only works, and nothing it cannot read', () => {
    const h = harness()
    h.needs.pushed(acp({ status: 'working', prompt: null }))
    h.needs.pushed({ t: 'pty-exit', id: 'x' } as unknown as HostMessage)
    h.needs.pushed(acp({ id: 7 }))
    h.needs.pushed(acp({ id: 'acp_2', cwd: undefined }))
    h.tick()
    expect(h.sent).toEqual([])
  })

  it('drops them when the Host goes, until it says where they stand again', () => {
    const h = harness()
    h.needs.pushed(acp())
    h.tick()
    h.needs.hostGone()
    h.tick()
    expect(h.sent.at(-1)).toEqual([])
    h.needs.pushed(acp())
    h.tick()
    expect(h.sent.at(-1)).toHaveLength(1)
  })
})

describe('promptDetailOf', () => {
  it('is the question, or the command or file leave is asked for', () => {
    const q = { questions: [{ question: 'Which order?', header: 'Order', options: [{ label: 'a', description: '' }, { label: 'b', description: '' }], multiSelect: false }] }
    expect(promptDetailOf('AskUserQuestion', q)).toBe('Which order?')
    expect(promptDetailOf('Bash', { command: 'npm test\nnpm run lint', description: 'x' })).toBe('npm test')
    expect(promptDetailOf('Edit', { file_path: '/a/b.ts', old_string: 'x' })).toBe('/a/b.ts')
    expect(promptDetailOf('mcp__x__y', {})).toBeUndefined()
    expect(promptDetailOf('AskUserQuestion', null)).toBeUndefined()
  })
})

// A list that is not told of a change shows what was answered long ago: each place it must hear from, as ipc.ts has it
describe('the wiring', () => {
  const ipc = readFileSync('src/main/ipc.ts', 'utf8')
  const index = readFileSync('src/main/index.ts', 'utf8')
  const bodyOf = (src: string, from: string, lines: number): string => {
    const at = src.indexOf(from)
    expect(at, from).toBeGreaterThan(-1)
    return src.slice(at).split('\n').slice(0, lines).join('\n')
  }
  it('hears of the Jobs, the verdicts, the prompts, the Host and the limits', () => {
    expect(bodyOf(ipc, 'const pushOrchState = ', 4)).toContain('needs.changed()')
    expect(ipc).toContain('attention.subscribe((id, value, quiet) => needs.attention(id, value, quiet))')
    expect(bodyOf(ipc, 'sessionAttention.pushed(m)', 4)).toContain('needs.pushed(m)')
    expect(bodyOf(ipc, 'routeByStatus(s)\n', 2)).toContain('if (!s.connected) needs.hostGone()')
    expect(ipc).toContain('forgetAttentionOnExit(needs, e.sessionId, e.exitCode)')
    expect(ipc).toContain('hostWiring?.onNeeds?.(needs)')
    // The next card of a chat that has two moves no status
    expect(bodyOf(ipc, "send('chat:event', { sessionId, event })", 4)).toContain("if (event.type === 'request') needs.changed()")
    // What the Host held while this app was away, and the same Host answering again
    expect(bodyOf(ipc, 'const takeSessionsBack = ', 14)).toContain('needs.takenBack((id) => rollStateNow(id, true))')
    // Another Host in its place, which has no sessions to give back
    expect(bodyOf(ipc, "void offlineRolls.attached('a different Host answered')", 2)).toContain('needs.takenBack(')
    expect(ipc).toContain("ipcMain.handle('rolling.state', (_e, sessionId: string) => rollStateNow(sessionId).catch(() => null))")
    expect(index).toContain("if (channel === 'session:rollState') needsRef?.rollState(payload as RollStateEvent)")
  })
})
