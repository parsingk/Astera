import { describe, it, expect } from 'vitest'
import { sendPending, unsettledSends, dropPending, isAwaitingReply, isToolRunning, isWorkingNow, leavesNoUserTurn, echoSend, openEchoes } from './pendingSends'
import { CODEX_CHAT_COMMANDS } from '../chat/codexAdapter'
import type { ConvTurn } from './convTypes'

const said = (id: string, role: 'user' | 'assistant', text: string): ConvTurn =>
  ({ id, role, parts: [{ kind: 'text', text }] }) as ConvTurn

const MAX = 60_000

describe('sendPending / unsettledSends', () => {
  it('shows a message the transcript has not caught up with yet', () => {
    const p = sendPending([], [], '안녕', 'p1', 1000)
    expect(unsettledSends(p, [], 1100, MAX)).toHaveLength(1)
  })

  it('lets it go the moment the transcript carries it', () => {
    const p = sendPending([], [], '안녕', 'p1', 1000)
    expect(unsettledSends(p, [said('t1', 'user', '안녕')], 1100, MAX)).toEqual([])
  })

  // The reason a match alone is not enough: an identical message further up the conversation would
  // settle this one on the spot, and the bubble would blink out and back when the real turn landed.
  it('is not settled by the same words said earlier', () => {
    const before = [said('t1', 'user', '안녕'), said('t2', 'assistant', '네')]
    const p = sendPending([], before, '안녕', 'p1', 1000)
    expect(unsettledSends(p, before, 1100, MAX)).toHaveLength(1)
    expect(unsettledSends(p, [...before, said('t3', 'user', '안녕')], 1200, MAX)).toEqual([])
  })

  it('settles two identical messages one at a time', () => {
    let p = sendPending([], [], '또', 'p1', 1000)
    p = sendPending(p, [], '또', 'p2', 1100)
    expect(unsettledSends(p, [said('t1', 'user', '또')], 1200, MAX).map((x) => x.id)).toEqual(['p2'])
    expect(unsettledSends(p, [said('t1', 'user', '또'), said('t2', 'user', '또')], 1300, MAX)).toEqual([])
  })

  // A message a dialog swallowed is never written down, and a bubble that stayed forever would be a
  // worse lie than the delay this exists to cover.
  it('gives up on one the CLI never recorded', () => {
    const p = sendPending([], [], '삼켜짐', 'p1', 1000)
    expect(unsettledSends(p, [], 1000 + MAX + 1, MAX)).toEqual([])
  })

  it('keeps them in the order they were sent', () => {
    let p = sendPending([], [], 'A', 'p1', 1000)
    p = sendPending(p, [], 'B', 'p2', 1100)
    expect(unsettledSends(p, [], 1200, MAX).map((x) => x.text)).toEqual(['A', 'B'])
  })
})

describe('dropPending', () => {
  // A chat session's send can be refused outright — a turn already running, the process gone — and
  // the refusal comes back after the copy is already on screen. The copy claims the message was
  // sent, so it goes in the same breath as the toast that says it was not. Waiting for the sweep to
  // age it out would leave that claim standing for a minute.
  it('takes back the copy of a send that was refused', () => {
    const p = sendPending([], [], '보냄', 'p1', 1000)
    expect(dropPending(p, 'p1')).toEqual([])
  })

  it('leaves the others alone', () => {
    let p = sendPending([], [], '하나', 'p1', 1000)
    p = sendPending(p, [], '둘', 'p2', 1100)
    expect(dropPending(p, 'p2').map((x) => x.id)).toEqual(['p1'])
  })

  // Same reference back when there is nothing to take out, so a refusal for a copy the sweep already
  // aged out costs nothing downstream — the bailout the other reducers here make.
  it('gives the same list back when the id is not there', () => {
    const p = sendPending([], [], '하나', 'p1', 1000)
    expect(dropPending(p, 'p9')).toBe(p)
  })
})

describe('isWorkingNow', () => {
  // What this is for: the person has to be able to tell that the CLI is doing something, at every
  // moment it is. The case that reported it was answering a question — picking a choice and sending
  // it left the mark off, because the transcript's last turn is the assistant's, not theirs, and
  // isAwaitingReply below reads that shape. Nothing on screen moved while the CLI worked on the
  // answer they had just given.
  it('is true while the CLI says it is working, whatever the transcript looks like', () => {
    expect(isWorkingNow(0, true)).toBe(true)
  })

  // The copy of a send the transcript has not caught up with: the CLI may not have started yet, and
  // the moment between pressing Enter and it starting is exactly the one that reads as a dead app.
  it('is true from the moment something is sent', () => {
    expect(isWorkingNow(1, false)).toBe(true)
  })

  it('is false when nothing is outstanding and the CLI is idle', () => {
    expect(isWorkingNow(0, false)).toBe(false)
  })
})

describe('isAwaitingReply', () => {
  it('is true while something sent has not been written down yet', () => {
    expect(isAwaitingReply([], 1, false)).toBe(true)
  })

  it('is true while the last turn is the person’s own and the CLI is still at it', () => {
    expect(isAwaitingReply([said('t1', 'user', '안녕')], 0, true)).toBe(true)
  })

  // The case that reported this: `/model`, `/effort` and `/clear` are answered on the CLI's own screen
  // and leave a user turn with nothing after it for good. The transcript's shape says "unanswered"
  // forever; the CLI, sitting idle at its prompt, says otherwise, and it is the one that knows.
  it('is false once the CLI is no longer working, whatever the transcript looks like', () => {
    expect(isAwaitingReply([said('t1', 'user', '/model default')], 0, false)).toBe(false)
    expect(isAwaitingReply([said('t1', 'user', '안녕')], 0, false)).toBe(false)
  })

  // Once the answer starts being written, the answer itself is the sign that something is happening.
  it('is false once an answer follows it', () => {
    expect(
      isAwaitingReply([said('t1', 'user', '안녕'), said('t2', 'assistant', '네')], 0, true)
    ).toBe(false)
  })

  it('is false for a conversation that has not started', () => {
    expect(isAwaitingReply([], 0, true)).toBe(false)
  })
})

describe('trailing whitespace and turn-less commands', () => {
  it('settles `/compact ` (picked from the list) against a `/compact` turn', () => {
    const p = sendPending([], [], '/compact ', 'p1', 1000)
    expect(unsettledSends(p, [], 1100, MAX)).toHaveLength(1)
    expect(unsettledSends(p, [said('t1', 'user', '/compact')], 1200, MAX)).toEqual([])
  })

  it('still counts an identical earlier turn as seen, ignoring trailing space', () => {
    const before = [said('t1', 'user', '/compact')]
    const p = sendPending([], before, '/compact ', 'p1', 1000)
    expect(unsettledSends(p, before, 1100, MAX)).toHaveLength(1)
  })

  it('knows the Codex built-ins that write no user turn, and only them', () => {
    expect(leavesNoUserTurn('codex', '/compact ')).toBe(true)
    expect(leavesNoUserTurn('codex', '/review')).toBe(true)
    expect(leavesNoUserTurn('codex', '/review the diff')).toBe(false)
    expect(leavesNoUserTurn('claude', '/compact')).toBe(false)
    expect(leavesNoUserTurn(null, '/compact')).toBe(false)
  })

  it('keeps its list in step with the adapter', () => {
    for (const row of CODEX_CHAT_COMMANDS) expect(leavesNoUserTurn('codex', `/${row.name}`)).toBe(true)
    expect(CODEX_CHAT_COMMANDS).toHaveLength(2)
  })
})

// An agent chat's or a Runtime's chat's copy of a send (2026-12-17): the Host writes the person's turn itself, redacted,
// cut and with a line for each attached file, so the words cannot settle the copy. Its place can: a user turn after the
// last one held when it was sent.
describe('echoSend / openEchoes', () => {
  const held = [said('u1', 'user', '안녕'), said('a1', 'assistant', '네')]

  it('keeps the copy until a user turn comes after what was held, whatever that turn says', () => {
    const e = echoSend([], held, '토큰은 ghp_x 야', 'e1', 1000)
    expect(openEchoes(e, held, 1100, MAX)).toHaveLength(1)
    expect(openEchoes(e, [...held, said('u2', 'user', '토큰은 [가림] 야\n[그림: a.png]')], 1200, MAX)).toHaveLength(0)
  })

  it('is not settled by the agent’s own turns, nor by earlier pages read in above', () => {
    const e = echoSend([], held, '안녕', 'e1', 1000)
    expect(openEchoes(e, [...held, said('a2', 'assistant', '…')], 1100, MAX)).toHaveLength(1)
    expect(openEchoes(e, [said('u0', 'user', '안녕'), ...held], 1100, MAX)).toHaveLength(1)
  })

  it('settles two sends in a row one at a time', () => {
    const one = echoSend([], held, '하나', 'e1', 1000)
    const two = echoSend(one, held, '둘', 'e2', 1001)
    const first = [...held, said('u2', 'user', '하나')]
    expect(openEchoes(two, first, 1100, MAX).map((x) => x.id)).toEqual(['e2'])
    expect(openEchoes(openEchoes(two, first, 1100, MAX), [...first, said('u3', 'user', '둘')], 1200, MAX)).toHaveLength(0)
  })

  it('works in an empty chat and gives up on one that is never written', () => {
    const e = echoSend([], [], '첫 말', 'e1', 1000)
    expect(openEchoes(e, [], 1100, MAX)).toHaveLength(1)
    expect(openEchoes(e, [said('u1', 'user', '첫 말')], 1100, MAX)).toHaveLength(0)
    expect(openEchoes(e, [], 1000 + MAX, MAX)).toHaveLength(0)
  })
})

// What the mark at the end of the output calls the wait.
describe('isToolRunning', () => {
  const tool = (outcome: unknown): ConvTurn => ({ id: 't', role: 'assistant', parts: [{ kind: 'text', text: '볼게요' }, { kind: 'tool', id: 'c', name: 'Bash', target: 'npm test', outcome }] }) as ConvTurn

  it('is true while a tool of the last turn has no result yet', () => {
    expect(isToolRunning([said('u', 'user', '돌려 줘'), tool(null)])).toBe(true)
    expect(isToolRunning([said('u', 'user', '돌려 줘'), tool({ ok: true, detail: '' })])).toBe(false)
  })

  it('is false for a tool left without a result in an earlier turn, and for no turns', () => {
    expect(isToolRunning([tool(null), said('u', 'user', '다음')])).toBe(false)
    expect(isToolRunning([])).toBe(false)
  })
})
