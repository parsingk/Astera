// An ACP session's permission requests through Astera's approval cards (S5 Task 8): the option mapping, yolo and manual,
// the person's and the CLI's answers, the unattended deny and a cancel. Fake timers; the gate's callbacks are recorded.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { allowOnlyOf, createAcpPermissionGate, decisionsOf, optionFor } from './acpPermissions'
import { UNATTENDED_DENY_MESSAGE, UNATTENDED_DENY_MS } from './chatPolicy'
import type { AcpPermissionAsk, AcpPermissionOutcome } from '../core/acp/connection'
import type { EnvelopeDraft } from '../core/acpSessions/envelope'

const ALLOW_ONCE = { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' }
const ALLOW_ALWAYS = { optionId: 'always-1', kind: 'allow_always', name: 'Always allow' }
const REJECT_ONCE = { optionId: 'reject-1', kind: 'reject_once', name: 'Reject' }
const REJECT_ALWAYS = { optionId: 'never-1', kind: 'reject_always', name: 'Never' }
const ALL = [ALLOW_ONCE, ALLOW_ALWAYS, REJECT_ONCE, REJECT_ALWAYS]
const NOW = new Date('2026-12-10T00:00:00.000Z')

const askOf = (options: AcpPermissionAsk['options'], over: Partial<AcpPermissionAsk> = {}): AcpPermissionAsk => ({
  requestKey: '7',
  toolCall: { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit' },
  options,
  ...over
})
const manual = { mode: 'manual', unattended: 'hold' } as const
const yolo = { mode: 'yolo', unattended: 'hold' } as const
const unattended = { mode: 'manual', unattended: 'deny-after-60s' } as const

afterEach(() => vi.useRealTimers())

function rig(o: { attached?: boolean } = {}) {
  vi.useFakeTimers({ now: NOW })
  const journal: Array<{ sid: string; d: EnvelopeDraft }> = []
  const signals: Array<[string, boolean]> = []
  const logs: string[] = []
  const app = { attached: o.attached ?? false, listeners: new Set<() => void>() }
  const gate = createAcpPermissionGate({
    journal: (sid, d) => journal.push({ sid, d }),
    appAttached: () => app.attached,
    onAppChange: (cb) => {
      app.listeners.add(cb)
      return () => app.listeners.delete(cb)
    },
    signal: (sid, waiting) => signals.push([sid, waiting]),
    log: (m) => logs.push(m)
  })
  const payloads = <T = Record<string, unknown>>(kind: string, sid = 's1'): T[] => journal.filter((j) => j.sid === sid && j.d.kind === kind).map((j) => j.d.payload as T)
  return {
    gate,
    journal,
    signals,
    logs,
    payloads,
    attach(v: boolean) {
      app.attached = v
      for (const cb of [...app.listeners]) cb()
    }
  }
}

/** The ask's promise and what it settled to so far (undefined while open). */
function track(p: Promise<AcpPermissionOutcome>): { out: () => AcpPermissionOutcome | undefined } {
  let out: AcpPermissionOutcome | undefined
  void p.then((o) => (out = o))
  return { out: () => out }
}

describe('the option mapping', () => {
  it('maps offered options to decisions and back', () => {
    // UA-13: only what the agent offered is shown, in a fixed order, and each decision answers the option it stands for
    expect(decisionsOf([REJECT_ALWAYS, ALLOW_ALWAYS, REJECT_ONCE, ALLOW_ONCE])).toEqual(['accept', 'acceptForSession', 'decline'])
    expect(decisionsOf([REJECT_ALWAYS])).toEqual(['decline'])
    expect(decisionsOf([ALLOW_ALWAYS])).toEqual(['acceptForSession'])
    expect(decisionsOf([{ optionId: 'x', kind: 'something_new' }])).toEqual([])
    expect(decisionsOf([])).toEqual([])

    expect(optionFor('accept', ALL)).toBe('allow-1')
    expect(optionFor('acceptForSession', ALL)).toBe('always-1')
    expect(optionFor('decline', [REJECT_ALWAYS, REJECT_ONCE])).toBe('reject-1')
    expect(optionFor('decline', [ALLOW_ONCE, REJECT_ALWAYS])).toBe('never-1')
    expect(optionFor('accept', [ALLOW_ALWAYS, REJECT_ONCE])).toBeNull()
    expect(optionFor('decline', [ALLOW_ONCE])).toBeNull()

    expect(allowOnlyOf([ALLOW_ALWAYS, ALLOW_ONCE])).toBe('allow-1')
    expect(allowOnlyOf([REJECT_ONCE, ALLOW_ALWAYS])).toBe('always-1')
    expect(allowOnlyOf([REJECT_ONCE, REJECT_ALWAYS])).toBeNull()
  })
})

describe('createAcpPermissionGate', () => {
  it('yolo answers the allow option at once and opens no card', async () => {
    // UA-15
    const r = rig()
    expect(await r.gate.ask('s1', askOf([REJECT_ONCE, ALLOW_ALWAYS, ALLOW_ONCE]), yolo)).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.gate.prompts()).toEqual([])
    expect(r.signals).toEqual([])
    expect(r.journal.map((j) => j.d.kind)).toEqual(['permission.requested', 'permission.resolved'])
    const [requested] = r.payloads<{ requestId: string; expiresAt?: string }>('permission.requested')
    expect(requested.requestId).toMatch(/^perm_[0-9a-f]{8}$/)
    expect(requested.expiresAt).toBeUndefined()
    expect(r.payloads('permission.resolved')).toEqual([{ requestId: requested.requestId, outcome: 'selected', optionId: 'allow-1', by: 'policy' }])
    // Only allow_always offered: that one
    expect(await r.gate.ask('s1', askOf([ALLOW_ALWAYS, REJECT_ONCE], { requestKey: '8' }), yolo)).toEqual({ outcome: 'selected', optionId: 'always-1' })
  })

  it('yolo with only reject options opens a card instead of rejecting', async () => {
    const r = rig()
    const p = track(r.gate.ask('s1', askOf([REJECT_ONCE, REJECT_ALWAYS]), yolo))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(p.out()).toBeUndefined()
    const [card] = r.gate.open('s1')
    expect(card).toMatchObject({ kind: 'approval', decisions: ['decline'] })
    expect(r.signals).toEqual([['s1', true]])
    expect(r.payloads('permission.resolved')).toEqual([])
  })

  // Release step 5, Task 7a (controller ruling): a session's own tick answers allow_once alone. An allow_always could make
  // the agent write a lasting rule into its own config, so a request offering only that opens a card for the person
  it("a session's own bypass answers allow_once at once and opens a card when only allow_always is offered", async () => {
    const r = rig()
    const once = { ...yolo, onceOnly: true } as const
    expect(await r.gate.ask('s1', askOf([REJECT_ONCE, ALLOW_ALWAYS, ALLOW_ONCE]), once)).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.payloads('permission.resolved')).toEqual([expect.objectContaining({ outcome: 'selected', optionId: 'allow-1', by: 'policy' })])
    expect(r.signals).toEqual([])

    const p = track(r.gate.ask('s1', askOf([ALLOW_ALWAYS, REJECT_ONCE], { requestKey: '8' }), once))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(p.out()).toBeUndefined()
    const [card] = r.gate.open('s1')
    expect(card).toMatchObject({ kind: 'approval', decisions: ['acceptForSession', 'decline'] })
    expect(r.signals).toEqual([['s1', true]])
    expect(r.payloads('permission.resolved')).toHaveLength(1)
    // The person decides it
    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'acceptForSession' }, 'person')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'always-1' })
    expect(r.payloads('permission.resolved')[1]).toMatchObject({ optionId: 'always-1', by: 'person' })
  })

  it('manual opens a card, a person allows once, the agent gets allow_once', async () => {
    // UA-13; every agent-supplied text on the card is redacted
    const r = rig()
    const secret = 'curl -H "Authorization: Bearer sk-live-abc123" https://example.test'
    const p = track(r.gate.ask('s1', askOf(ALL, { toolCall: { toolCallId: 't1', title: secret, kind: 'execute apiKey=sk-kind-999' } }), manual))
    const [card] = r.gate.open('s1')
    expect(card.id).toMatch(/^perm_[0-9a-f]{8}$/)
    expect(card).toMatchObject({ kind: 'approval', decisions: ['accept', 'acceptForSession', 'decline'] })
    const about = (card as { about: { tool: string; lines: string[] } }).about
    expect(about.lines).toHaveLength(1)
    expect(about.lines[0]).toContain('curl')
    expect(JSON.stringify(about)).not.toContain('sk-live-abc123')
    expect(JSON.stringify(about)).not.toContain('sk-kind-999')
    expect(JSON.stringify(r.journal)).not.toContain('sk-live-abc123')
    expect(r.gate.prompts()).toEqual([{ sessionId: 's1', id: card.id, kind: 'approval', tool: about.tool, summary: `${about.tool}: ${about.lines[0]}` }])
    expect(r.gate.prompts('s2')).toEqual([])
    expect(r.signals).toEqual([['s1', true]])
    expect(p.out()).toBeUndefined()

    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.signals).toEqual([
      ['s1', true],
      ['s1', false]
    ])
    expect(r.payloads('permission.resolved')).toEqual([{ requestId: card.id, outcome: 'selected', optionId: 'allow-1', by: 'person' }])

    // A card with no title or kind says so plainly
    void r.gate.ask('s1', askOf([ALLOW_ONCE], { requestKey: '9', toolCall: {} }), manual)
    expect(r.gate.open('s1')[0]).toMatchObject({ about: { tool: 'tool', lines: [] } })
  })

  // Copilot names the file only there: its title is "Create file", or "Access paths outside trusted directories" (1.0.128)
  it('a card names the files the request is about, unless its title does', () => {
    const r = rig()
    const linesOf = (toolCall: AcpPermissionAsk['toolCall'], requestKey: string): string[] => {
      void r.gate.ask('s1', askOf([ALLOW_ONCE], { requestKey, toolCall }), manual)
      return (r.gate.open('s1').pop() as { about: { lines: string[] } }).about.lines
    }
    expect(linesOf({ title: 'Create file', kind: 'edit', paths: ['D:\\p\\hello.txt'] }, '1')).toEqual(['Create file', 'D:\\p\\hello.txt'])
    expect(linesOf({ title: 'Edit D:\\p\\a.txt', kind: 'edit', paths: ['D:\\p\\a.txt'] }, '2')).toEqual(['Edit D:\\p\\a.txt'])
    expect(linesOf({ kind: 'read', paths: ['/a', '/a', '/b'] }, '3')).toEqual(['/a', '/b'])
    // More than the card can hold is counted, never left out unsaid
    expect(linesOf({ title: 'Move', paths: Array.from({ length: 12 }, (_, i) => `/f${i}`) }, '4')).toEqual(['Move', ...Array.from({ length: 10 }, (_, i) => `/f${i}`), '+2'])
  })

  it('a deny answers reject_once and the turn goes on', async () => {
    // UA-13: reject_once over reject_always
    const r = rig()
    const p = track(r.gate.ask('s1', askOf([REJECT_ALWAYS, ALLOW_ONCE, REJECT_ONCE]), manual))
    const [card] = r.gate.open('s1')
    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'decline' }, 'person')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'reject-1' })
    expect(r.payloads('permission.resolved')).toEqual([{ requestId: card.id, outcome: 'selected', optionId: 'reject-1', by: 'person' }])
    // Only reject_always offered: that one
    const q = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ALWAYS], { requestKey: '8' }), manual))
    r.gate.answer('s1', r.gate.open('s1')[0].id, { kind: 'approval', decision: 'decline' }, 'cli')
    await vi.advanceTimersByTimeAsync(0)
    expect(q.out()).toEqual({ outcome: 'selected', optionId: 'never-1' })
  })

  it('an answer for a closed, a duplicate or another session request is not-open', async () => {
    // UA-14
    const r = rig()
    const p = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE]), manual))
    void r.gate.ask('s2', askOf([ALLOW_ONCE, REJECT_ONCE]), manual)
    const [card] = r.gate.open('s1')
    const [other] = r.gate.open('s2')
    const allow = { kind: 'approval', decision: 'accept' } as const

    expect(r.gate.answer('s2', card.id, allow, 'person')).toEqual({ answered: false, reason: 'not-open' })
    expect(r.gate.answer('s3', card.id, allow, 'person')).toEqual({ answered: false, reason: 'not-open' })
    expect(r.gate.answer('s1', other.id, allow, 'person')).toEqual({ answered: false, reason: 'not-open' })
    expect(r.gate.answer('s1', 'perm_00000000', allow, 'person')).toEqual({ answered: false, reason: 'not-open' })
    // A decision the agent did not offer, or a question's answer, is refused with what to do instead
    const notOffered = r.gate.answer('s1', card.id, { kind: 'approval', decision: 'acceptForSession' }, 'person')
    expect(notOffered).toMatchObject({ answered: false, reason: 'not-open' })
    expect((notOffered as { detail?: string }).detail).toBeTruthy()
    const asQuestion = r.gate.answer('s1', card.id, { kind: 'question', answers: [] }, 'person')
    expect(asQuestion).toMatchObject({ answered: false, reason: 'not-open' })
    expect((asQuestion as { detail?: string }).detail).toBeTruthy()
    expect(p.out()).toBeUndefined()

    expect(r.gate.answer('s1', card.id, allow, 'person')).toEqual({ answered: true })
    // The same answer again: the card is closed
    expect(r.gate.answer('s1', card.id, allow, 'cli')).toEqual({ answered: false, reason: 'not-open' })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(r.payloads('permission.resolved')).toHaveLength(1)
    expect(r.gate.open('s2')).toHaveLength(1)
  })

  it('a second request with the same JSON-RPC id while one is open is answered cancelled, and so is the first', async () => {
    // UA-12 (fix round 1 ruling): the wire cannot tell the two answers apart, so neither request is left waiting on a card
    const r = rig()
    const first = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '42' }), unattended))
    const [card] = r.gate.open('s1')
    // The same id in another session is another request
    void r.gate.ask('s2', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '42' }), manual)
    expect(await r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '42' }), yolo)).toEqual({ outcome: 'cancelled' })
    await vi.advanceTimersByTimeAsync(0)
    expect(first.out()).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.gate.open('s2')).toHaveLength(1)
    expect(r.signals.filter(([sid]) => sid === 's1')).toEqual([
      ['s1', true],
      ['s1', false]
    ])
    const resolved = r.payloads<{ requestId: string; outcome: string; by: string }>('permission.resolved')
    expect(resolved).toHaveLength(2)
    expect(resolved[0]).toEqual({ requestId: card.id, outcome: 'cancelled', by: 'policy' })
    expect(resolved[1]).toMatchObject({ outcome: 'cancelled', by: 'policy' })
    expect(resolved[1].requestId).not.toBe(card.id)
    // Nothing is left for a person, the CLI or the unattended deny to answer
    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: false, reason: 'not-open' })
    await vi.advanceTimersByTimeAsync(2 * UNATTENDED_DENY_MS)
    expect(r.payloads('permission.resolved')).toHaveLength(2)
    // Once closed, the id may come again
    void r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '42' }), manual)
    expect(r.gate.open('s1')).toHaveLength(1)
  })

  it('deny-after-60s with no app attached denies at 60,000 ms with the unattended message', async () => {
    // UA-15
    const r = rig()
    const p = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ALWAYS, REJECT_ONCE]), unattended))
    const [card] = r.gate.open('s1')
    expect(r.payloads<{ expiresAt?: string }>('permission.requested')[0].expiresAt).toBe(new Date(NOW.getTime() + UNATTENDED_DENY_MS).toISOString())
    await vi.advanceTimersByTimeAsync(59_999)
    expect(p.out()).toBeUndefined()
    expect(r.gate.open('s1')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'reject-1' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.signals).toEqual([
      ['s1', true],
      ['s1', false]
    ])
    expect(r.payloads('permission.resolved')).toEqual([
      { requestId: card.id, outcome: 'selected', optionId: 'reject-1', by: 'unattended', message: UNATTENDED_DENY_MESSAGE }
    ])
    // A later answer to it is not-open
    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: false, reason: 'not-open' })

    // No reject offered: answered cancelled
    const q = track(r.gate.ask('s1', askOf([ALLOW_ONCE, ALLOW_ALWAYS], { requestKey: '8' }), unattended))
    await vi.advanceTimersByTimeAsync(UNATTENDED_DENY_MS)
    expect(q.out()).toEqual({ outcome: 'cancelled' })
    expect(r.payloads<{ outcome: string; by: string }>('permission.resolved')[1]).toMatchObject({ outcome: 'cancelled', by: 'unattended' })
    // Only reject_always offered: cancelled too, never a refusal for the rest of the session nobody chose (fix round 1)
    const z = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ALWAYS], { requestKey: '9' }), unattended))
    await vi.advanceTimersByTimeAsync(UNATTENDED_DENY_MS)
    expect(z.out()).toEqual({ outcome: 'cancelled' })
    expect(r.payloads<{ outcome: string; by: string; optionId?: string }>('permission.resolved')[2]).toEqual(
      expect.objectContaining({ outcome: 'cancelled', by: 'unattended', message: UNATTENDED_DENY_MESSAGE })
    )
  })

  it('an app attaching before 60 s stops the deny; hold never denies', async () => {
    // UA-15: an app attaching or leaving reviews every open request; expiresAt only where a deny is armed at the ask
    const r = rig()
    const p = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE]), unattended))
    await vi.advanceTimersByTimeAsync(30_000)
    r.attach(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(p.out()).toBeUndefined()
    // Asked with the app there: no expiry
    void r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '8' }), unattended)
    expect(r.payloads<{ expiresAt?: string }>('permission.requested')[1].expiresAt).toBeUndefined()
    // The app leaves: 60 s from then
    r.attach(false)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(p.out()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'reject-1' })
    expect(r.gate.open('s1')).toEqual([])

    // hold: never, and no expiry
    const h = track(r.gate.ask('s2', askOf([ALLOW_ONCE, REJECT_ONCE]), manual))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(h.out()).toBeUndefined()
    expect(r.payloads<{ expiresAt?: string }>('permission.requested', 's2')[0].expiresAt).toBeUndefined()
  })

  it('the CLI allow answers allow_once and is refused when only allow_always is offered', async () => {
    // Ruling: the CLI cannot see "always"
    const r = rig()
    const p = track(r.gate.ask('s1', askOf(ALL), manual))
    const [card] = r.gate.open('s1')
    const always = r.gate.answer('s1', card.id, { kind: 'approval', decision: 'acceptForSession' }, 'cli')
    expect(always).toMatchObject({ answered: false, reason: 'not-open' })
    expect(r.gate.answer('s1', card.id, { kind: 'approval', decision: 'accept' }, 'cli')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(r.payloads<{ by: string }>('permission.resolved')[0].by).toBe('cli')

    const q = track(r.gate.ask('s1', askOf([ALLOW_ALWAYS, REJECT_ONCE], { requestKey: '8' }), manual))
    const [only] = r.gate.open('s1')
    const refused = r.gate.answer('s1', only.id, { kind: 'approval', decision: 'accept' }, 'cli')
    expect(refused).toMatchObject({ answered: false, reason: 'not-open' })
    expect((refused as { detail?: string }).detail).toMatch(/always/)
    expect(r.gate.open('s1')).toHaveLength(1)
    // The person, in the app, may allow it for the session
    expect(r.gate.answer('s1', only.id, { kind: 'approval', decision: 'acceptForSession' }, 'person')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(q.out()).toEqual({ outcome: 'selected', optionId: 'always-1' })
  })

  it('a cancel closes the cards and a later answer to them is not-open', async () => {
    // UA-19: the gate closes and journals; the connection answers the agent
    const r = rig()
    const a = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE]), unattended))
    const b = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '8' }), unattended))
    void r.gate.ask('s2', askOf([ALLOW_ONCE, REJECT_ONCE]), manual)
    const ids = r.gate.open('s1').map((c) => c.id)
    expect(ids).toHaveLength(2)
    expect(r.signals).toEqual([
      ['s1', true],
      ['s2', true]
    ])

    r.gate.closeAll('s1', 'cancel')
    await vi.advanceTimersByTimeAsync(0)
    expect(a.out()).toEqual({ outcome: 'cancelled' })
    expect(b.out()).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.gate.open('s2')).toHaveLength(1)
    expect(r.signals.at(-1)).toEqual(['s1', false])
    expect(r.signals.filter(([sid, w]) => sid === 's1' && !w)).toHaveLength(1)
    expect(r.payloads('permission.resolved')).toEqual(ids.map((requestId) => ({ requestId, outcome: 'cancelled', by: 'cancel' })))
    for (const id of ids) expect(r.gate.answer('s1', id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: false, reason: 'not-open' })
    // The unattended deny armed for them never fires
    await vi.advanceTimersByTimeAsync(2 * UNATTENDED_DENY_MS)
    expect(r.payloads('permission.resolved')).toHaveLength(2)
    // Nothing open: closing again says nothing
    r.gate.closeAll('s1', 'cancel')
    expect(r.signals.filter(([sid, w]) => sid === 's1' && !w)).toHaveLength(1)
  })

  it('a request refused outside a turn or during a cancel opens no card and is journaled', async () => {
    // Carried from Task 7: a request no card can wait for is answered safely, never approved
    const r = rig()
    expect(r.gate.refuse('s1', askOf([ALLOW_ONCE, REJECT_ALWAYS, REJECT_ONCE]), 'no-turn')).toEqual({ outcome: 'selected', optionId: 'reject-1' })
    // reject_always is never chosen for a refusal: it would refuse the agent for the rest of the session
    expect(r.gate.refuse('s1', askOf([ALLOW_ONCE, REJECT_ALWAYS], { requestKey: '8' }), 'no-turn')).toEqual({ outcome: 'cancelled' })
    expect(r.gate.refuse('s1', askOf([ALLOW_ONCE, REJECT_ONCE], { requestKey: '9' }), 'cancel')).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.signals).toEqual([])
    expect(r.payloads<{ outcome: string; by: string; optionId?: string }>('permission.resolved').map((p) => [p.outcome, p.optionId, p.by])).toEqual([
      ['selected', 'reject-1', 'policy'],
      ['cancelled', undefined, 'policy'],
      ['cancelled', undefined, 'cancel']
    ])
    expect(r.payloads('permission.requested')).toHaveLength(3)
  })

  it('a request with no option the gate knows is answered cancelled, never shown without a choice', async () => {
    const r = rig()
    expect(await r.gate.ask('s1', askOf([{ optionId: 'x', kind: 'something_new' }]), manual)).toEqual({ outcome: 'cancelled' })
    expect(await r.gate.ask('s1', askOf([], { requestKey: '8' }), yolo)).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.signals).toEqual([])
  })

  it('forget and dispose settle every open ask cancelled, quietly', async () => {
    const r = rig()
    const a = track(r.gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE]), unattended))
    const b = track(r.gate.ask('s2', askOf([ALLOW_ONCE, REJECT_ONCE]), manual))
    const before = r.journal.length
    r.gate.forget('s1')
    await vi.advanceTimersByTimeAsync(0)
    expect(a.out()).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s1')).toEqual([])
    expect(r.gate.open('s2')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2 * UNATTENDED_DENY_MS)
    r.gate.dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.out()).toEqual({ outcome: 'cancelled' })
    expect(r.journal).toHaveLength(before)
    // Once disposed, nothing opens
    expect(await r.gate.ask('s3', askOf([ALLOW_ONCE, REJECT_ONCE]), manual)).toEqual({ outcome: 'cancelled' })
    expect(r.gate.open('s3')).toEqual([])
  })

  it('a callback that throws never reaches the agent: the ask still opens and answers', async () => {
    vi.useFakeTimers({ now: NOW })
    const logs: string[] = []
    const gate = createAcpPermissionGate({
      journal: () => {
        throw new Error('disk full')
      },
      appAttached: () => {
        throw new Error('no app state')
      },
      onAppChange: () => () => {},
      signal: () => {
        throw new Error('signal broke')
      },
      log: (m) => logs.push(m)
    })
    const p = track(gate.ask('s1', askOf([ALLOW_ONCE, REJECT_ONCE]), unattended))
    const [card] = gate.open('s1')
    expect(gate.answer('s1', card.id, { kind: 'approval', decision: 'accept' }, 'person')).toEqual({ answered: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.out()).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(logs.some((m) => m.includes('disk full'))).toBe(true)
    expect(logs.some((m) => m.includes('signal broke'))).toBe(true)
  })
})
