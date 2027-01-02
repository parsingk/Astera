import { describe, it, expect } from 'vitest'
import { attachSessionAttentionPush } from './sessionAttentionPush'
import type { HostMessage } from '../core/host/protocol'
import type { SessionBlock } from '../core/orchestration/blockedScreen'
import type { SessionTurn } from '../core/orchestration/command'
import type { CodexMove } from '../core/sessions/codexTurn'

type Told = Extract<HostMessage, { t: 'session-attention' }>

/** The Host's two sources, as the test moves them, and every message that goes out. */
const rig = (live: string[] = ['s1']) => {
  let onMove: (id: string, m: CodexMove) => void = () => {}
  let onMark: (id: string, b: SessionBlock | null) => void = () => {}
  const marks = new Map<string, SessionBlock>()
  const turns = new Map<string, SessionTurn>()
  const sent: Told[] = []
  const logged: string[] = []
  let gate: Promise<void> = Promise.resolve()
  let broken = false
  const push = attachSessionAttentionPush({
    live: () => live,
    turnOf: async (id) => {
      await gate
      return turns.get(id) ?? { alive: true, state: 'unknown', prompt: null }
    },
    codex: { subscribe: (cb) => ((onMove = cb), () => {}) },
    blocked: { subscribe: (cb) => ((onMark = cb), () => {}), snapshot: () => marks },
    broadcast: (m) => {
      if (broken) throw new Error('no socket')
      sent.push(m as Told)
    },
    log: (m) => logged.push(m)
  })
  return {
    push,
    sent,
    logged,
    move: (id: string, m: CodexMove) => onMove(id, m),
    mark: async (id: string, reason: SessionBlock['reason'] | null) => {
      const b = reason === null ? null : { reason, since: '2027-01-02T00:00:00.000Z' }
      if (b) marks.set(id, b)
      else marks.delete(id)
      onMark(id, b)
      await new Promise((r) => setImmediate(r))
    },
    turn: (id: string, state: SessionTurn['state'], prompt: SessionTurn['prompt'] = null) => turns.set(id, { alive: true, state, prompt }),
    hold: () => {
      let open!: () => void
      gate = new Promise((r) => (open = () => r()))
      return open
    },
    breakSocket: () => (broken = true),
    settle: () => new Promise((r) => setImmediate(r))
  }
}
const msg = (state: Told['state'], prompt: Told['prompt'] = null, notify = false, id = 's1'): Told => ({ t: 'session-attention', id, state, prompt, notify, watched: false })
/** Read off a screen the Host goes on reading. */
const seen = (prompt: Told['prompt'], notify = false, id = 's1'): Told => ({ ...msg('waiting', prompt, notify, id), watched: true })

describe('the session attention push (IDE-04)', () => {
  it('a Codex terminal is told as it says itself, and its question as news', () => {
    const h = rig()
    h.move('s1', { to: 'works' })
    h.move('s1', { to: 'asks', prompt: 'permission' })
    h.move('s1', { to: 'works' })
    h.move('s1', { to: 'rests' })
    h.move('s1', { to: 'works' })
    h.move('s1', { to: 'fails' })
    expect(h.sent).toEqual([msg('working'), msg('waiting', 'permission', true), msg('working'), msg('idle'), msg('working'), msg('idle')])
  })

  it('the same word twice is told once', () => {
    const h = rig()
    h.move('s1', { to: 'works' })
    h.move('s1', { to: 'works' })
    expect(h.sent).toEqual([msg('working')])
  })

  // A screen no hook tells of: told as it stands, as today these notify nobody.
  it('a trust question, a sign-in and a consent are told quietly, and their end as answered', async () => {
    const h = rig()
    for (const reason of ['folder-trust', 'sign-in', 'consent'] as const) {
      await h.mark('s1', reason)
      await h.mark('s1', null)
    }
    expect(h.sent).toEqual([seen('question'), msg('answered'), seen('question'), msg('answered'), seen('question'), msg('answered')])
  })

  // Claude's hook tells it a few seconds later, and that one notifies.
  it("Claude's permission question is told quietly, and answered as it leaves the screen", async () => {
    const h = rig()
    h.turn('s1', 'working')
    await h.mark('s1', 'permission-question')
    h.turn('s1', 'unknown')
    await h.mark('s1', null)
    expect(h.sent).toEqual([seen('permission'), msg('answered')])
  })

  // An older Codex says nothing of itself: its screen is all there is, and its question is news.
  it('an approval read off the screen of a Codex that does not speak is told as news', async () => {
    const h = rig()
    h.turn('s1', 'waiting', 'permission')
    await h.mark('s1', 'approval')
    expect(h.sent).toEqual([seen('permission', true)])
  })

  it('an approval on the screen of a Codex that already said so adds nothing', async () => {
    const h = rig()
    h.move('s1', { to: 'asks', prompt: 'permission' })
    h.turn('s1', 'waiting', 'permission')
    await h.mark('s1', 'approval')
    expect(h.sent).toEqual([msg('waiting', 'permission', true)])
  })

  // The screen is read up to a second late: the approval it still shows was given, and Codex works.
  it('an approval read after Codex went on is not told', async () => {
    const h = rig()
    h.move('s1', { to: 'works' })
    h.turn('s1', 'working')
    await h.mark('s1', 'approval')
    expect(h.sent).toEqual([msg('working')])
  })

  // The first question's screen goes while the second, which no screen rule knows, is up.
  it('a screen that goes while the session still asks ends nothing, and leaves the question to the hooks', async () => {
    const h = rig()
    h.turn('s1', 'waiting', 'permission')
    await h.mark('s1', 'approval')
    h.turn('s1', 'waiting', 'question')
    await h.mark('s1', null)
    expect(h.sent).toEqual([seen('permission', true), msg('waiting', 'question')])
  })

  // An app said hello in the second before the screen was read.
  it('a question known from the turn is watched once it is read on the screen', async () => {
    const h = rig()
    h.turn('s1', 'waiting', 'permission')
    h.push.greeted(() => {})
    await h.settle()
    await h.mark('s1', 'permission-question')
    expect(h.sent).toEqual([seen('permission')])
  })

  // "Implement this plan?" closed with No: Codex says nothing, and the menu is gone.
  it('a plan menu closed without a turn is answered', async () => {
    const h = rig()
    h.move('s1', { to: 'asks', prompt: 'question' })
    h.turn('s1', 'waiting', 'question')
    await h.mark('s1', 'approval')
    h.turn('s1', 'unknown')
    await h.mark('s1', null)
    expect(h.sent).toEqual([msg('waiting', 'question', true), msg('answered')])
  })

  it('an app that says hello is told which sessions wait, quietly, and that the rest do not', async () => {
    const h = rig(['s1', 's2', 's3'])
    h.turn('s1', 'waiting', 'permission')
    // A turn that is over waits for no answer
    h.turn('s2', 'waiting', null)
    await h.mark('s3', 'folder-trust')
    const mine: HostMessage[] = []
    h.push.greeted((m) => mine.push(m))
    await h.settle()
    expect(mine).toEqual([msg('waiting', 'permission', false, 's1'), msg('answered', null, false, 's2'), seen('question', false, 's3')])
  })

  // The arrows in a question leave its turn unknown, as an answer on its way does: an app that lost the Host for a moment
  // keeps the question it holds.
  it('an app that says hello is told nothing of a session the Host cannot tell of', async () => {
    const h = rig(['s1'])
    h.turn('s1', 'waiting', 'question')
    const mine: HostMessage[] = []
    h.push.greeted((m) => mine.push(m))
    await h.settle()
    h.turn('s1', 'unknown')
    h.push.greeted((m) => mine.push(m))
    await h.settle()
    expect(mine).toEqual([msg('waiting', 'question')])
  })

  it('but of a question that left the screen while no app was there, it is', async () => {
    const h = rig(['s1'])
    await h.mark('s1', 'permission-question')
    await h.mark('s1', null)
    const mine: HostMessage[] = []
    h.push.greeted((m) => mine.push(m))
    await h.settle()
    expect(mine).toEqual([msg('answered')])
  })

  // The read for the hello began before Codex spoke: its word is the newer one.
  it('a move during the hello is not overtaken by what was read before it', async () => {
    const h = rig(['s1'])
    h.turn('s1', 'waiting', 'permission')
    const open = h.hold()
    const mine: HostMessage[] = []
    h.push.greeted((m) => mine.push(m))
    h.move('s1', { to: 'works' })
    open()
    await h.settle()
    expect(mine).toEqual([])
    expect(h.sent).toEqual([msg('working')])
  })

  it('a push that cannot go out costs the session nothing', () => {
    const h = rig()
    h.breakSocket()
    expect(() => h.move('s1', { to: 'works' })).not.toThrow()
    expect(h.logged).toHaveLength(1)
  })

  it('an ended session is forgotten, so one opened again under its id is told afresh', () => {
    const h = rig()
    h.move('s1', { to: 'works' })
    h.push.ended('s1')
    h.move('s1', { to: 'works' })
    expect(h.sent).toEqual([msg('working'), msg('working')])
  })
})
