// What a Codex terminal is doing (Mobile M3b design §4.1). The rollout lines and the terminal's own records here are
// Codex 0.172.0's, taken from real sessions against a model of our own, with the ids shortened.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CUT_AFTER_MS, codexMarkOf, codexTurnOf, createCodexTurns, type CodexMark, type CodexSaid } from './codexTurn'

const line = (at: string, type: string, payload: Record<string, unknown>): string => JSON.stringify({ timestamp: `2026-12-30T${at}Z`, type, payload })
const event = (at: string, type: string, more: Record<string, unknown> = {}): string => line(at, 'event_msg', { type, ...more })
const at = (s: string): number => Date.parse(`2026-12-30T${s}Z`)

const started = (t: string, turn = 'turn-1'): string => event(t, 'task_started', { turn_id: turn, started_at: 1798616500, model_context_window: 258400 })
const said = (t: string, item: string, turn = 'turn-1'): string => event(t, 'item_completed', { turn_id: turn, item: { type: item } })
const complete = (t: string, turn = 'turn-1', more: Record<string, unknown> = {}): string =>
  event(t, 'task_complete', { turn_id: turn, last_agent_message: 'reply 1', completed_at: 1798616502, ...more })
const context = (t: string, mode: 'default' | 'plan', turn = 'turn-1'): string => line(t, 'turn_context', { turn_id: turn, collaboration_mode: { mode } })

describe('codexMarkOf', () => {
  it('a turn that started and has not ended', () => {
    expect(codexMarkOf([started('07:41:40.182'), context('07:41:40.720', 'default'), said('07:41:40.740', 'UserMessage')])).toEqual({ kind: 'started', at: at('07:41:40.182') })
  })

  it('a turn that ended, whatever was written after it', () => {
    const lines = [started('07:41:40.182'), said('07:41:42.275', 'AgentMessage'), complete('07:41:42.768'), event('07:42:03.118', 'thread_settings_applied')]
    expect(codexMarkOf(lines)).toEqual({ kind: 'ended', at: at('07:41:42.768') })
  })

  it('a turn a person stopped has ended', () => {
    const lines = [started('07:41:55.212'), event('07:42:00.330', 'turn_aborted', { turn_id: 'turn-1', reason: 'interrupted' })]
    expect(codexMarkOf(lines)).toEqual({ kind: 'ended', at: at('07:42:00.330') })
  })

  it('a turn that ended with a plan', () => {
    const lines = [started('07:42:04.646'), context('07:42:04.675', 'plan'), said('07:42:06.210', 'Plan'), complete('07:42:06.712', 'turn-1', { last_agent_message: null })]
    expect(codexMarkOf(lines)).toEqual({ kind: 'plan', at: at('07:42:06.712') })
  })

  it('a turn in Plan mode that ended with words and no plan opens no menu', () => {
    const lines = [started('07:42:04.646'), context('07:42:04.675', 'plan'), said('07:42:06.210', 'AgentMessage'), complete('07:42:06.712')]
    expect(codexMarkOf(lines)?.kind).toBe('ended')
  })

  it("the plan of a turn before is not this turn's", () => {
    const lines = [
      started('07:42:04.646'), context('07:42:04.675', 'plan'), said('07:42:06.210', 'Plan'), complete('07:42:06.712'),
      started('07:42:10.170', 'turn-2'), context('07:42:10.199', 'default', 'turn-2'), said('07:42:11.745', 'AgentMessage', 'turn-2'), complete('07:42:12.200', 'turn-2')
    ]
    expect(codexMarkOf(lines)?.kind).toBe('ended')
  })

  it('a turn that failed', () => {
    const lines = [started('07:42:42.676'), complete('07:42:42.727', 'turn-1', { last_agent_message: null, error: { message: 'cyber policy', codex_error_info: 'cyber_policy' } })]
    expect(codexMarkOf(lines)).toEqual({ kind: 'failed', at: at('07:42:42.727') })
  })

  it('an older rollout, whose turn starts with the message', () => {
    expect(codexMarkOf([event('07:00:00.000', 'user_message', { message: 'hi' })])?.kind).toBe('started')
  })

  it('no turn yet, and a line cut in half', () => {
    expect(codexMarkOf([])).toBeNull()
    expect(codexMarkOf(['{"timestamp":"2026-12', line('07:00:00.000', 'session_meta', {})])).toBeNull()
  })
})

const NOW = at('08:00:00.000')
const mark = (kind: CodexMark['kind'], ago = 60_000): CodexMark => ({ kind, at: NOW - ago })
const says = (state: CodexSaid['state'], prompt: CodexSaid['prompt'] = null, ago = 60_000): CodexSaid => ({ state, prompt, at: NOW - ago })
const turn = (a: Partial<Parameters<typeof codexTurnOf>[0]>): ReturnType<typeof codexTurnOf> =>
  codexTurnOf({ mark: null, said: null, screen: null, lastInputAt: null, openedAt: null, now: NOW, ...a })

describe('codexTurnOf', () => {
  it('nothing written and nothing said: unknown', () => {
    expect(turn({})).toEqual({ state: 'unknown', prompt: null })
    expect(turn({ said: says('idle') })).toEqual({ state: 'unknown', prompt: null })
  })

  it('the terminal says it works', () => {
    expect(turn({ said: says('working') })).toEqual({ state: 'working', prompt: null })
    // A follow-up already sent, before the rollout has its turn
    expect(turn({ said: says('working', null, 10), mark: mark('ended') })).toEqual({ state: 'working', prompt: null })
  })

  it('the terminal says it asks, whatever a person has typed at the menu', () => {
    expect(turn({ said: says('blocked', 'permission'), mark: mark('started') })).toEqual({ state: 'waiting', prompt: 'permission' })
    expect(turn({ said: says('blocked', 'question'), mark: mark('started'), lastInputAt: NOW - 10 })).toEqual({ state: 'waiting', prompt: 'question' })
  })

  it('a Codex that says nothing of itself: its turn from the rollout, and the question on its screen', () => {
    expect(turn({ mark: mark('started') })).toEqual({ state: 'working', prompt: null })
    expect(turn({ mark: mark('started'), screen: 'permission' })).toEqual({ state: 'waiting', prompt: 'permission' })
    // Typing into a running turn starts nothing
    expect(turn({ mark: mark('started'), lastInputAt: NOW - 10 })).toEqual({ state: 'working', prompt: null })
  })

  it('a turn that ended waits for the next message, and says no more once something was typed', () => {
    for (const s of [null, says('done'), says('idle')]) {
      expect(turn({ mark: mark('ended'), said: s })).toEqual({ state: 'waiting', prompt: null })
      expect(turn({ mark: mark('ended'), said: s, lastInputAt: NOW - 90_000 })).toEqual({ state: 'waiting', prompt: null })
      expect(turn({ mark: mark('ended'), said: s, lastInputAt: NOW - 10 })).toEqual({ state: 'unknown', prompt: null })
    }
  })

  // A person who moved the cursor in the menu and walked away typed into the session, and the menu is still there
  it('a menu on the screen after the turn ended is a question, whatever was typed since', () => {
    expect(turn({ mark: mark('plan'), said: says('idle'), screen: 'permission', lastInputAt: NOW - 10 })).toEqual({ state: 'waiting', prompt: 'question' })
    expect(turn({ mark: mark('failed'), said: says('error'), screen: 'permission' })).toEqual({ state: 'waiting', prompt: 'question' })
  })

  it('a turn that ended with a plan asks whether to build it, until something was typed', () => {
    expect(turn({ mark: mark('plan'), said: says('done') })).toEqual({ state: 'waiting', prompt: 'question' })
    expect(turn({ mark: mark('plan'), said: says('idle'), lastInputAt: NOW - 10 })).toEqual({ state: 'unknown', prompt: null })
  })

  it('a session opened again stands at a question of its own before any turn: the folder, a sign-in', () => {
    expect(turn({ mark: mark('ended'), said: says('idle'), screen: 'question' })).toEqual({ state: 'waiting', prompt: 'question' })
    // What the terminal says comes before a screen read up to a second ago
    expect(turn({ mark: mark('started'), said: says('working'), screen: 'permission' })).toEqual({ state: 'working', prompt: null })
  })

  it('a turn that failed may have a menu up: unknown', () => {
    expect(turn({ mark: mark('failed'), said: says('error') })).toEqual({ state: 'unknown', prompt: null })
  })

  it('a turn with no end, in a terminal that rests: cut before, once the end had time to be written', () => {
    expect(turn({ mark: mark('started'), said: says('idle', null, CUT_AFTER_MS) })).toEqual({ state: 'waiting', prompt: null })
    expect(turn({ mark: mark('started'), said: says('idle', null, CUT_AFTER_MS), lastInputAt: NOW - 10 })).toEqual({ state: 'unknown', prompt: null })
    expect(turn({ mark: mark('started'), said: says('done', null, CUT_AFTER_MS - 1) })).toEqual({ state: 'working', prompt: null })
  })

  // Codex before 0.163, opened again: nothing it says would ever end the turn its last process was cut in
  it('a turn that started before the terminal was opened is not one it works on', () => {
    expect(turn({ mark: mark('started'), openedAt: NOW - 30_000 })).toEqual({ state: 'unknown', prompt: null })
    expect(turn({ mark: mark('started'), openedAt: NOW - 90_000 })).toEqual({ state: 'working', prompt: null })
  })
})

describe('createCodexTurns', () => {
  let dir: string
  let file: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-codex-turn-'))
    file = path.join(dir, 'rollout.jsonl')
  })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))
  const ended = [started('07:41:40.182'), complete('07:41:42.768')]
  const osc = (body: string): string => `\x1b]7501;state=${body}\x1b\\`

  it("hears the terminal's own records, cut anywhere, and forgets them with it", async () => {
    await fs.writeFile(file, `${ended.join('\n')}\n`)
    const t = createCodexTurns({ rolloutOf: () => file })
    t.heard('p1', `text${osc('working:app=codex')}`)
    expect((await t.turnOf('p1', null)).state).toBe('working')
    const blocked = osc('blocked:app=codex:kind=permission')
    t.heard('p1', blocked.slice(0, 20))
    t.heard('p1', blocked.slice(20))
    expect(await t.turnOf('p1', null)).toEqual({ state: 'waiting', prompt: 'permission', at: null })
    expect((await t.turnOf('p2', null)).state).toBe('waiting')
    t.heard('p1', osc('clear'))
    expect(await t.turnOf('p1', null)).toEqual({ state: 'waiting', prompt: null, at: at('07:41:42.768') })
    t.heard('p1', osc('working:app=codex'))
    t.forget('p1')
    expect((await t.turnOf('p1', null)).state).toBe('waiting')
  })

  it('knows since when it could ask, and when it was answered since', () => {
    let now = 100
    const t = createCodexTurns({ rolloutOf: () => null, now: () => now })
    const say = (body: string, at: number): void => ((now = at), t.heard('p1', osc(body)))
    const blocked = 'blocked:app=codex:kind=permission'
    // Heard for the first time while it asks, as after the Host started again
    say(blocked, 100)
    expect(t.asking('p1')).toBeNull()
    say('working:app=codex', 200)
    expect(t.asking('p1')).toBeNull()
    say(blocked, 300)
    say(blocked, 400)
    expect(t.asking('p1')).toEqual({ since: 200, ended: [] })
    say('working:app=codex', 500)
    expect(t.asking('p1')).toBeNull()
    say('working:app=codex', 550)
    say(blocked, 600)
    expect(t.asking('p1')).toEqual({ since: 200, ended: [500] })
    // At rest there is nothing left that it asked
    say('idle:app=codex', 700)
    say(blocked, 800)
    expect(t.asking('p1')).toEqual({ since: 700, ended: [] })
    t.forget('p1')
    expect(t.asking('p1')).toBeNull()
  })

  describe('tells each move of the terminal', () => {
    const rig = (read: () => string[] | null): { say(body: string): void; moves: unknown[]; pass(): Promise<void>; later(ms: number): void } => {
      let now = 1000
      let wake: (() => void)[] = []
      const moves: unknown[] = []
      const t = createCodexTurns({ rolloutOf: () => file, readTail: async () => read(), now: () => now, wait: (_ms, then) => void wake.push(then), onMove: (id, m) => void moves.push([id, m]) })
      return {
        say: (body) => t.heard('p1', osc(`${body}:app=codex`)),
        moves,
        later: (ms) => void (now += ms),
        pass: async () => {
          const due = wake
          wake = []
          for (const w of due) w()
          await new Promise((r) => setTimeout(r, 20))
        }
      }
    }
    it('to work, to asking, and to rest once its rollout has the end of the turn', async () => {
      await fs.writeFile(file, 'a')
      let lines = [started('07:41:40.182')]
      const r = rig(() => lines)
      r.say('idle')
      r.say('working')
      r.say('blocked:kind=permission')
      r.say('working')
      r.say('done')
      await r.pass()
      const before = [{ to: 'works' }, { to: 'asks', prompt: 'permission' }, { to: 'works' }].map((m) => ['p1', m])
      expect(r.moves).toEqual(before)
      lines = ended
      await fs.writeFile(file, 'ab')
      await r.pass()
      expect(r.moves).toEqual([...before, ['p1', { to: 'rests' }]])
    })
    it('to a question where the turn ended with a plan, whose menu it says nothing of', async () => {
      await fs.writeFile(file, 'a')
      const r = rig(() => [started('07:42:04.646'), context('07:42:04.675', 'plan'), said('07:42:06.210', 'Plan'), complete('07:42:06.712')])
      r.say('done')
      await r.pass()
      expect(r.moves).toEqual([['p1', { to: 'asks', prompt: 'question' }]])
    })
    it('to rest in two seconds where the rollout never has an end, and to nothing where it went on meanwhile', async () => {
      await fs.writeFile(file, 'a')
      const r = rig(() => [started('07:41:40.182')])
      r.say('done')
      await r.pass()
      r.say('working')
      await r.pass()
      expect(r.moves).toEqual([['p1', { to: 'works' }]])
      r.say('done')
      await r.pass()
      r.later(CUT_AFTER_MS)
      await r.pass()
      expect(r.moves.at(-1)).toEqual(['p1', { to: 'rests' }])
    })
    it('to a failure, by its own word or by its rollout’s', async () => {
      await fs.writeFile(file, 'a')
      const r = rig(() => [started('07:41:40.182'), complete('07:41:42.768', 'turn-1', { error: { message: 'x' } })])
      r.say('error')
      r.say('done')
      await r.pass()
      expect(r.moves).toEqual([['p1', { to: 'fails' }], ['p1', { to: 'fails' }]])
    })
  })

  it('a sign-in is a question to the person', async () => {
    const t = createCodexTurns({ rolloutOf: () => null })
    t.heard('p1', osc('blocked:app=codex:kind=auth'))
    expect((await t.turnOf('p1', null)).prompt).toBe('question')
  })

  it('reads a rollout again only once it changed, and not at all while the terminal says it works', async () => {
    let reads = 0
    let lines = ended
    const t = createCodexTurns({ rolloutOf: () => file, readTail: async () => (reads++, lines) })
    expect((await t.turnOf('p1', null)).state).toBe('unknown')
    expect(reads).toBe(0)
    await fs.writeFile(file, 'a')
    await t.turnOf('p1', null)
    await t.turnOf('p1', null)
    expect(reads).toBe(1)
    lines = [...ended, started('07:50:00.000', 'turn-2')]
    await fs.writeFile(file, 'ab')
    expect((await t.turnOf('p1', null)).state).toBe('working')
    expect(reads).toBe(2)
    t.heard('p1', osc('working:app=codex'))
    await fs.writeFile(file, 'abc')
    await t.turnOf('p1', null)
    expect(reads).toBe(2)
  })

  it('a rollout that could not be read is read again', async () => {
    await fs.writeFile(file, 'a')
    let answer: string[] | null = null
    const t = createCodexTurns({ rolloutOf: () => file, readTail: async () => answer })
    expect((await t.turnOf('p1', null)).state).toBe('unknown')
    answer = ended
    expect((await t.turnOf('p1', null)).state).toBe('waiting')
  })
})
