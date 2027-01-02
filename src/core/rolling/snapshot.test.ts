import { describe, it, expect } from 'vitest'
import { parseRollSnapshot, snapshotKey, ROLL_SNAPSHOT_VERSION, MAX_SNAPSHOT_PROMPT_CHARS, type RollSnapshot } from './snapshot'

const good = (): RollSnapshot => ({
  v: ROLL_SNAPSHOT_VERSION,
  provider: 'claude',
  accountIds: ['a1', 'a2'],
  currentIndex: 1,
  streak: 1,
  recovery: [{ at: 1000, weekly: false, since: 10 }, null],
  blocks: { a1: { at: 1000, weekly: false, since: 10 } },
  wait: null,
  inPlaceUsed: false,
  rolledAt: 500,
  awaitingPrompt: true,
  claude: { sessionId: 'cs', transcriptPath: 'x.jsonl', tailOffset: 42, tailSince: 400 },
  writtenAt: 600
})

describe('parseRollSnapshot (S6 R4)', () => {
  it('accepts a v1 snapshot, through a JSON round trip', () => {
    expect(parseRollSnapshot(JSON.parse(JSON.stringify(good())))).toEqual(good())
  })
  it.each([
    ['another version', { v: 2 }],
    ['an unknown provider', { provider: 'gemini' }],
    ['an index outside the chain', { currentIndex: 2 }],
    ['a recovery of another length', { recovery: [null] }],
    ['a non-string account', { accountIds: ['a1', 7] }],
    ['a wait without a time', { wait: { target: 0, weekly: false } }],
    ['a negative offset', { claude: { sessionId: null, transcriptPath: null, tailOffset: -1, tailSince: null } }]
  ])('refuses %s', (_why, patch) => {
    expect(parseRollSnapshot({ ...good(), ...patch })).toBeNull()
  })
  it('accepts a codex snapshot with a full last state, and refuses one whose state is half there', () => {
    const state = {
      primary: { usedPercent: 100, resetsAt: 2000 },
      secondary: null,
      reachedType: null,
      error: { message: 'limit', at: 1500 },
      priorReset: null,
      at: 1600
    }
    const codex = (s: unknown): unknown => ({
      ...good(),
      provider: 'codex',
      claude: undefined,
      codex: { sessionId: 't', rolloutPath: 'r.jsonl', tailOffset: 7, state: s }
    })
    expect(parseRollSnapshot(JSON.parse(JSON.stringify(codex(state))))).not.toBeNull()
    expect(parseRollSnapshot(codex({ primary: null }))).toBeNull()
    expect(parseRollSnapshot(codex({ ...state, primary: { usedPercent: '100', resetsAt: null } }))).toBeNull()
  })
  it.each([
    ['a claude snapshot carrying a codex block', { codex: { sessionId: null, rolloutPath: null, tailOffset: null, state: null } }],
    ['a claude snapshot without its claude block', { claude: undefined }],
    ['a codex snapshot without its codex block', { provider: 'codex', claude: undefined }],
    ['a codex snapshot carrying a claude block', { provider: 'codex', codex: { sessionId: null, rolloutPath: null, tailOffset: null, state: null } }]
  ])('refuses %s (review M1)', (_why, patch) => {
    expect(parseRollSnapshot({ ...good(), ...patch })).toBeNull()
  })
  it('answers a fresh object of the known fields only, sharing nothing with its input (review M1)', () => {
    const input = { ...good(), extra: 'x', claude: { ...good().claude!, junk: 1 } } as Record<string, unknown>
    const out = parseRollSnapshot(input)
    expect(out).toEqual(good())
    expect(out).not.toHaveProperty('extra')
    expect(out!.claude).not.toHaveProperty('junk')
    ;(input.accountIds as string[]).push('a9')
    ;(input.recovery as ({ at: number } | null)[])[0]!.at = 1
    ;(input.blocks as Record<string, { at: number }>).a1.at = 1
    expect(out).toEqual(good())
  })
  it('refuses a wait more than 8 days past writtenAt — setTimeout would overflow (review M2)', () => {
    const day = 24 * 60 * 60_000
    const at = (retryAt: number): unknown => ({ ...good(), wait: { retryAt, target: 0, weekly: true } })
    expect(parseRollSnapshot(at(600 + 8 * day))).not.toBeNull()
    expect(parseRollSnapshot(at(600 + 8 * day + 1))).toBeNull()
  })
  it('keeps that a wait has no known reset, and refuses one that says it in another way', () => {
    const wait = { retryAt: 700, target: 0, weekly: false, retryOnly: true as const }
    expect(parseRollSnapshot({ ...good(), wait })?.wait).toEqual(wait)
    expect(parseRollSnapshot({ ...good(), wait: { ...wait, retryOnly: 'yes' } })).toBeNull()
  })
  it('refuses what is not an object at all', () => {
    for (const v of [null, undefined, 'x', 3, []]) expect(parseRollSnapshot(v)).toBeNull()
  })
  it('snapshotKey ignores writtenAt and nothing else', () => {
    expect(snapshotKey({ ...good(), writtenAt: 1 })).toBe(snapshotKey({ ...good(), writtenAt: 2 }))
    expect(snapshotKey({ ...good(), streak: 2 })).not.toBe(snapshotKey(good()))
  })
})

describe('the codex block’s locateSince (S6 Task 12, carry C-b)', () => {
  const codexSnap = (extra: Record<string, unknown>): Record<string, unknown> => {
    const { claude: _c, ...rest } = good()
    return { ...rest, provider: 'codex', codex: { sessionId: null, rolloutPath: null, tailOffset: null, state: null, ...extra } }
  }
  it('is optional: absent stays absent, and a time at or before writtenAt is kept', () => {
    expect(parseRollSnapshot(codexSnap({}))?.codex).not.toHaveProperty('locateSince')
    expect(parseRollSnapshot(codexSnap({ locateSince: 590 }))?.codex?.locateSince).toBe(590)
    expect(parseRollSnapshot(codexSnap({ locateSince: 600 }))?.codex?.locateSince).toBe(600)
    expect(parseRollSnapshot(codexSnap({ locateSince: null }))?.codex?.locateSince).toBeNull()
  })
  it.each([
    ['after writtenAt', 601],
    ['not finite', Number.NaN],
    ['not a number', '590']
  ])('refuses one %s', (_why, locateSince) => {
    expect(parseRollSnapshot(codexSnap({ locateSince }))).toBeNull()
  })
})

describe('the claude block’s promptKind (S6 Task 12, carry C-c)', () => {
  const withKind = (promptKind: unknown): unknown => ({ ...good(), claude: { ...good().claude, promptKind } })
  it('is optional, and keeps either kind', () => {
    expect(parseRollSnapshot(good())?.claude).not.toHaveProperty('promptKind')
    expect(parseRollSnapshot(withKind('briefing'))?.claude?.promptKind).toBe('briefing')
    expect(parseRollSnapshot(withKind('handover'))?.claude?.promptKind).toBe('handover')
  })
  it('keeps a stored briefing text up to 16 KB, and refuses a longer one or a non-string (fix round 1)', () => {
    const withPrompt = (prompt: unknown): unknown => ({ ...good(), claude: { ...good().claude, promptKind: 'briefing', prompt } })
    expect(parseRollSnapshot(good())?.claude).not.toHaveProperty('prompt')
    expect(parseRollSnapshot(withPrompt('Read D:/x/briefing.md'))?.claude?.prompt).toBe('Read D:/x/briefing.md')
    expect(parseRollSnapshot(withPrompt('x'.repeat(MAX_SNAPSHOT_PROMPT_CHARS)))?.claude?.prompt).toHaveLength(MAX_SNAPSHOT_PROMPT_CHARS)
    expect(parseRollSnapshot(withPrompt('x'.repeat(MAX_SNAPSHOT_PROMPT_CHARS + 1)))).toBeNull()
    expect(parseRollSnapshot(withPrompt(7))).toBeNull()
    expect(parseRollSnapshot(withPrompt(null))).toBeNull()
  })
  it('refuses any other kind', () => {
    expect(parseRollSnapshot(withKind('update'))).toBeNull()
    expect(parseRollSnapshot(withKind(null))).toBeNull()
  })
})
