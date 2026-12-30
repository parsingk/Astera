import { describe, expect, it, vi } from 'vitest'
import type { Card, ChangeEnd, Facts, QuestionRow, SessionRow } from '../../../../packages/mobile-client/src'
import type { ChatAnswer } from '../../../../src/core/chat/types'
import { CATALOGS, sayIn, type Language } from '../words'
import { answerOf, answerSaid, askOf, canAnswer, choiceOf, createAnswers, isOpen, isSeen, standOf, titleOf, type Answered, type Ask } from './ask'

const LANGUAGES = Object.keys(CATALOGS) as Language[]
const t = sayIn('ko')
const facts = (over: Partial<Facts> = {}): Facts => ({ alive: true, status: 'waiting', prompt: 'permission', model: null, requests: [], ...over })
const approval = (about: Record<string, unknown>, decisions = ['accept', 'decline']): Card => ({ id: 'r1', kind: 'approval', about, decisions })
const question = (questions: unknown): Card => ({ id: 'r2', kind: 'question', form: { questions } })
const MUSIC = { header: '음악', question: '배경 음악을 무엇으로 할까요?', options: [{ label: '피아노 (추천)', description: '잔잔한 곡' }, { label: '없이', description: null }], multiSelect: false }
const row = (over: Partial<QuestionRow> = {}): QuestionRow => ({ id: 'g1', runId: 'r', taskId: 't', question: '어느 쪽으로 할까요?', createdAt: 'x', ...over })
const ofCard = (card: Card): Ask | null => askOf({ session: 's' }, facts({ requests: [card] }), undefined)

describe('askOf', () => {
  it('is the first card of the session', () => {
    const ask = askOf({ session: 's' }, facts({ requests: [approval({ tool: 'Bash', lines: ['npm run migrate', '개발 DB만 바꿉니다'] }), question([MUSIC])] }), undefined)
    expect(ask).toEqual({ kind: 'approval', key: 's r1', session: 's', request: 'r1', tool: 'Bash', lines: [{ text: 'npm run migrate' }], about: '개발 DB만 바꿉니다', may: ['accept', 'decline'] })
  })
  // Codex counts its requests from 0 in each process
  it('is another one where the same number comes from another run of the session', () => {
    const of = (proc?: string) => askOf({ session: 's' }, facts({ ...(proc ? { proc } : {}), requests: [approval({ tool: 'Bash', lines: ['x'] })] }), undefined)!
    expect(new Set([of().key, of('p1').key, of('p2').key]).size).toBe(3)
    expect(answerOf(of('p1'), { decision: 'accept' })!.args).toEqual({ id: 's', request: 'r1', proc: 'p1', answer: { kind: 'approval', decision: 'accept' } })
    const none = { value: null, kept: false, readAt: null, problem: null }
    expect(isOpen(of('p1'), facts({ proc: 'p1', requests: [approval({ tool: 'Bash', lines: ['x'] })] }), none)).toBe(true)
    expect(isOpen(of('p1'), facts({ proc: 'p2', requests: [approval({ tool: 'Bash', lines: ['x'] })] }), none)).toBe(false)
  })
  it('names what is asked by the tool', () => {
    const title = (tool: string, l: Language = 'ko'): string => titleOf(ofCard(approval({ tool, lines: ['x'] }))!, sayIn(l))
    expect([title('Bash'), title('shell'), title('Edit'), title('read'), title('mcp__db__drop')]).toEqual(['명령을 실행해도 될까요?', '명령을 실행해도 될까요?', '파일을 바꿔도 될까요?', '파일을 읽어도 될까요?', 'mcp__db__drop 도구를 써도 될까요?'])
    for (const l of LANGUAGES) for (const tool of ['Bash', 'Edit', 'read', 'delete', 'move', 'fetch', 'other', 'x']) expect(title(tool, l)).not.toBe('')
  })
  it('marks the two sides of an edit', () => {
    expect(ofCard(approval({ tool: 'Edit', lines: ['src/a.ts', '- one', '+ two'] }))).toMatchObject({ lines: [{ text: 'src/a.ts' }, { text: '- one', tone: 'del' }, { text: '+ two', tone: 'add' }], about: '' })
  })
  it('offers to allow always only where the agent does, and never what this app does not know', () => {
    expect(ofCard(approval({ tool: 'Bash', lines: ['x'] }, ['accept', 'acceptForSession', 'decline', 'forever']))).toMatchObject({ may: ['accept', 'acceptForSession', 'decline'] })
    expect(ofCard(approval({ tool: 'Bash', lines: ['x'] }))).toMatchObject({ may: ['accept', 'decline'] })
  })
  it('is a question with its choices, and room for other words', () => {
    expect(ofCard(question([MUSIC, { question: '길이는?', options: [], multiSelect: true }]))).toEqual({
      kind: 'question', key: 's r2', to: { session: 's', request: 'r2' }, own: true,
      form: { questions: [MUSIC, { header: '', question: '길이는?', options: [], multiSelect: true }] }
    })
  })
  it('is nothing where a part of it cannot be read, for half of an answer is none', () => {
    for (const bad of [undefined, [], [MUSIC, { options: [] }], [{ ...MUSIC, options: [{ label: 7 }] }]]) expect(ofCard(question(bad))).toBeNull()
  })
  it('is a question of a Task, and one about a permission takes its choices alone', () => {
    const asks = { question: 'g1' }
    expect(askOf(asks, null, undefined)).toBeNull()
    expect(askOf(asks, null, row({ options: ['A', 'B'] }), 'answer')).toMatchObject({ key: 'g1', to: { question: 'g1' }, own: true, form: { questions: [{ question: '어느 쪽으로 할까요?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] } })
    const permission = askOf(asks, null, row({ question: 'npm test', options: ['Allow', 'Reject'] }), 'permission')!
    expect(permission).toMatchObject({ own: false, command: 'npm test' })
    expect(askOf(asks, null, row({ question: 'rm \u202esgol', options: ['Allow'] }), 'permission')).toMatchObject({ command: 'rm \\u202esgol' })
    // What it asks for is no question by itself
    expect(titleOf(permission, t)).toBe(t('job.asks.permission'))
    expect(titleOf(askOf(asks, null, row({ options: ['A'] }), 'answer')!, t)).toBe('어느 쪽으로 할까요?')
    // With no choices there are only words
    expect(askOf(asks, null, row(), 'permission')).toMatchObject({ own: true })
  })
  it('is nothing where this app knows no answer it takes', () => expect(ofCard(approval({ tool: 'Bash', lines: ['x'] }, ['sign']))).toBeNull())
  it('is nothing yet of a list that was kept without its words', () => expect(askOf({ question: 'g1' }, null, row({ question: '' }))).toBeNull())
})

describe('choiceOf', () => {
  it('takes the mark of the one an agent would choose out of its name', () => {
    expect(['Piano (Recommended)', '피아노（추천）', 'Plain', '(추천)'].map(choiceOf)).toEqual([{ name: 'Piano', best: true }, { name: '피아노', best: true }, { name: 'Plain', best: false }, { name: '(추천)', best: false }])
  })
})

describe('answerOf', () => {
  const none = { picks: [], other: '' }
  it('is what the computer takes for a permission', () => {
    const answer: ChatAnswer = { kind: 'approval', decision: 'acceptForSession' }
    expect(answerOf(ofCard(approval({ tool: 'Bash', lines: ['x'] }, ['accept', 'acceptForSession']))!, { decision: 'acceptForSession' })).toEqual({ cmd: 'sessions-answer', args: { id: 's', request: 'r1', answer } })
    expect(answerOf(ofCard(approval({ tool: 'Bash', lines: ['x'] }))!, { decision: 'acceptForSession' })).toBeNull()
  })
  it('is none before every part of a question has one', () => {
    const ask = ofCard(question([MUSIC, { ...MUSIC, multiSelect: true }]))!
    expect(answerOf(ask, { answers: [none, none] })).toBeNull()
    expect(answerOf(ask, { answers: [{ picks: [0], other: '' }, { picks: [], other: '  ' }] })).toBeNull()
    const answer: ChatAnswer = { kind: 'question', answers: [{ picks: [0], other: '' }, { picks: [1, 0], other: '둘 다' }] }
    expect(answerOf(ask, { answers: [{ picks: [0], other: '' }, { picks: [1, 0], other: '둘 다' }] })).toEqual({ cmd: 'sessions-answer', args: { id: 's', request: 'r2', answer } })
  })
  it('is the choice of a Task’s question as it was written, or the person’s words', () => {
    const ask = askOf({ question: 'g1' }, null, row({ options: ['A (Recommended)', 'B'] }), 'answer')!
    expect(answerOf(ask, { answers: [{ picks: [0], other: '' }] })).toEqual({ cmd: 'questions-answer', args: { id: 'g1', answer: 'A (Recommended)' } })
    expect(answerOf(ask, { answers: [{ picks: [], other: ' 둘 다 아닙니다 ' }] })).toEqual({ cmd: 'questions-answer', args: { id: 'g1', answer: '둘 다 아닙니다' } })
  })
})

describe('canAnswer', () => {
  const c = (over: { no?: string[]; kind?: 'chat' | 'terminal'; at?: string } = {}) =>
    ({
      state: { at: over.at ?? 'live' },
      may: (cmd: string) => (over.no?.includes(cmd) ? { say: 'not-allowed' } : null),
      sessions: { value: [{ id: 's', kind: over.kind ?? 'chat' } as SessionRow] }
    }) as unknown as Parameters<typeof canAnswer>[0]
  it('is so for a card or a question this phone was given, while there is a connection', () => {
    expect([canAnswer(c(), { session: 's' }), canAnswer(c(), { question: 'g' })]).toEqual([true, true])
    expect([canAnswer(c({ no: ['sessions-answer'] }), { session: 's' }), canAnswer(c({ no: ['questions-answer'] }), { question: 'g' })]).toEqual([false, false])
    expect(canAnswer(c({ at: 'connecting' }), { session: 's' })).toBe(false)
    // A menu of a terminal is answered at it
    expect(canAnswer(c({ kind: 'terminal' }), { session: 's' })).toBe(false)
    expect(canAnswer(c(), { session: 'another' })).toBe(false)
    expect(canAnswer(c(), undefined)).toBe(false)
  })
})

describe('an answer', () => {
  const made = () => {
    const asked: { args: Record<string, unknown>; end(e: ChangeEnd): Promise<void> }[] = []
    const all = createAnswers({
      run: (_c, _cmd, args) => {
        let give!: (e: ChangeEnd) => void
        const end = new Promise<ChangeEnd>((r) => (give = r))
        asked.push({ args, end: async (e) => { give(e); await Promise.resolve(); await Promise.resolve() } })
        return { id: `c${asked.length}`, end }
      }
    })
    return { asked, all }
  }
  const ask = ofCard(approval({ tool: 'Bash', lines: ['x'] }))!

  it('goes once, however often it is pressed, and once more only where the first may not have been taken', async () => {
    const { asked, all } = made()
    expect(all.give('pc', ask, { decision: 'accept' })).toBe(true)
    expect(all.give('pc', ask, { decision: 'decline' })).toBe(false)
    expect(all.of('pc', ask.key)).toMatchObject({ change: 'c1', did: 'accept', end: null })
    await asked[0].end({ at: 'not-landed' })
    expect(all.give('pc', ask, { decision: 'decline' })).toBe(true)
    await asked[1].end({ at: 'lost' })
    expect(all.give('pc', ask, { decision: 'decline' })).toBe(true)
    await asked[2].end({ at: 'done', body: {} })
    expect(all.give('pc', ask, { decision: 'decline' })).toBe(false)
    expect(all.of('pc', ask.key)).toMatchObject({ did: 'decline', end: { at: 'done' } })
    expect(all.of('mac', ask.key)).toBeNull()
  })
  it('that is not whole is not sent', () => {
    const { asked, all } = made()
    expect(all.give('pc', ofCard(question([MUSIC]))!, { answers: [{ picks: [], other: '' }] })).toBe(false)
    expect(asked).toEqual([])
  })
  it('tells whoever listens of its end, and goes with its computer', async () => {
    const { asked, all } = made()
    const heard = vi.fn()
    all.on(heard)
    const ended = vi.fn()
    all.onEnd(ended)
    all.give('pc', ask, { decision: 'accept' })
    await asked[0].end({ at: 'done', body: {} })
    expect(heard).toHaveBeenCalledTimes(2)
    expect(ended).toHaveBeenCalledWith('pc', expect.objectContaining({ key: ask.key, end: { at: 'done', body: {} } }))
    all.forget('pc')
    expect(all.of('pc', ask.key)).toBeNull()
  })
})

describe('answerSaid', () => {
  const refused = (say: string): ChangeEnd => ({ at: 'refused', said: { say }, body: {} }) as ChangeEnd
  const ENDS: [ChangeEnd, string][] = [
    [{ at: 'done', body: {} }, 'done'],
    [{ at: 'answered-before', answer: 'B' }, 'over'],
    [{ at: 'answered-before' }, 'over'],
    [refused('gone'), 'over'],
    [{ at: 'not-sent' }, 'no'],
    [{ at: 'not-landed' }, 'no'],
    [refused('busy'), 'no'],
    [refused('not-allowed'), 'no'],
    [refused('names-only'), 'no'],
    [refused('older-astera'), 'no'],
    [{ at: 'lost' }, 'lost'],
    [refused('unknown'), 'lost']
  ]
  it('says of every end what the person can know, in every language', () => {
    for (const [end, at] of ENDS)
      for (const l of LANGUAGES) {
        const said = answerSaid(end, 'accept', sayIn(l))
        expect([said.at, said.title !== '']).toEqual([at, true])
      }
  })
  it('says what was done by what was pressed', () => {
    expect((['accept', 'acceptForSession', 'decline', 'answer'] as const).map((did) => answerSaid({ at: 'done', body: {} }, did, t).title)).toEqual(['허용했습니다', '허용했습니다', '거절했습니다', '답변을 보냈습니다'])
  })
  it('says that somebody was first only where the computer told of their answer', () => {
    expect(answerSaid({ at: 'answered-before', answer: 'B' }, 'answer', t)).toEqual({ at: 'over', title: t('ask.taken'), sub: t('ask.taken.sub') })
    expect(answerSaid({ at: 'answered-before' }, 'accept', t)).toEqual({ at: 'over', title: t('ask.over'), sub: t('ask.over.mine') })
  })
})

describe('isOpen', () => {
  const ask = ofCard(approval({ tool: 'Bash', lines: ['x'] }))!
  const list = (value: QuestionRow[] | null, kept = false) => ({ value, kept, readAt: 1, problem: null })
  it('is so while the computer has it, and not known before it says', () => {
    expect(isOpen(ask, null, list([]))).toBeNull()
    expect(isOpen(ask, facts({ requests: [approval({ tool: 'Bash', lines: ['x'] })] }), list([]))).toBe(true)
    // Another came in its place
    expect(isOpen(ask, facts({ requests: [question([MUSIC])] }), list([]))).toBe(false)
    const own = askOf({ question: 'g1' }, null, row())!
    expect([isOpen(own, null, list(null)), isOpen(own, null, list([], true)), isOpen(own, null, list([row()])), isOpen(own, null, list([]))]).toEqual([null, null, true, false])
  })
})

describe('standOf', () => {
  const answered = (end: ChangeEnd | null): Answered => ({ key: 'k', change: 'c', did: 'accept', end })
  it('is open until it is over, whoever ended it', () => {
    expect(standOf(null, null, t)).toEqual({ at: 'open' })
    expect(standOf(true, null, t)).toEqual({ at: 'open' })
    expect(standOf(false, null, t)).toEqual({ at: 'over', said: { at: 'over', title: t('ask.over'), sub: t('ask.over.sub') } })
    // One’s own answer is what ends it: nothing else is said before that one is
    expect(standOf(false, answered(null), t)).toEqual({ at: 'sending' })
    expect(standOf(false, answered({ at: 'done', body: {} }), t)).toEqual({ at: 'done' })
  })
  it('can be answered again where the answer may not have been taken', () => {
    expect(standOf(true, answered({ at: 'not-landed' }), t)).toEqual({ at: 'open', said: { at: 'no', title: t('sent.no') } })
    expect(standOf(true, answered({ at: 'lost' }), t)).toMatchObject({ at: 'open', said: { at: 'lost' } })
    expect(standOf(true, answered({ at: 'answered-before', answer: 'B' }), t)).toMatchObject({ at: 'over', said: { title: t('ask.taken') } })
  })
  it('does not say that an answer had no effect where nobody can tell', () => {
    expect(standOf(false, answered({ at: 'not-sent' }), t)).toMatchObject({ said: { sub: t('ask.over.mine') } })
    expect(standOf(false, answered({ at: 'lost' }), t)).toEqual({ at: 'over', said: { at: 'over', title: t('ask.over') } })
  })
})

describe('isSeen', () => {
  it('is so once the end of it was on the screen', () => {
    expect(isSeen({ y: 0, shown: 200, whole: 180 })).toBe(true)
    expect(isSeen({ y: 0, shown: 200, whole: 500 })).toBe(false)
    expect(isSeen({ y: 299.4, shown: 200, whole: 500 })).toBe(true)
    // Before either was measured
    expect(isSeen({ y: 0, shown: 0, whole: 0 })).toBe(false)
  })
})
