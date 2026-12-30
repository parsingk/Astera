import { describe, expect, it } from 'vitest'
import type { Card, ChangeEnd, Facts, LinkState, Part, SessionRow, Talk, Turn, View } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { activity, asked, leftOf, lowOf, sameRow, showOf, talkRows, toolSaid, toolsSaid, workingSince } from './talk'

const t = sayIn('ko')
type Tool = Extract<Part, { kind: 'tool' }>
const tool = (name: string, target = '', over: Partial<Tool> = {}): Tool => ({ kind: 'tool', id: `${name} ${target}`, name, target, outcome: { ok: true, detail: '' }, ...over })
const text = (s: string): Part => ({ kind: 'text', text: s })
const turn = (id: string, role: Turn['role'], ...parts: Part[]): Turn => ({ id, role, parts })
const facts = (over: Partial<Facts> = {}): Facts => ({ alive: true, status: 'idle', prompt: null, model: null, requests: [], ...over })
const talk = (turns: Turn[], over: Partial<Talk> = {}): Talk => ({ turns, more: false, available: true, facts: facts(), ...over })

describe('talkRows', () => {
  it('puts the tools an agent used one after another in one row, and its words between them in their own', () => {
    const rows = talkRows([turn('1', 'user', text('고쳐 줘')), turn('2', 'assistant', tool('Read', 'a'), tool('Edit', 'a'), text('고쳤습니다'), tool('Bash', 'npm test'), { kind: 'failure', message: 'overloaded' })])
    expect(rows.map((r) => [r.kind, r.kind === 'tools' ? r.tools.length : r.text])).toEqual([['me', '고쳐 줘'], ['tools', 2], ['said', '고쳤습니다'], ['tools', 1], ['failure', 'overloaded']])
    expect(new Set(rows.map((r) => r.key)).size).toBe(5)
  })
  it('keeps the tools of two turns apart, and leaves out what says nothing', () => {
    expect(talkRows([turn('1', 'assistant', tool('Read', 'a')), turn('2', 'assistant', text(' \n'), tool('Read', 'b'))]).map((r) => r.kind)).toEqual(['tools', 'tools'])
  })
  it('gives a row the same key while the turn it is in grows', () => {
    const before = talkRows([turn('1', 'assistant', text('가'), tool('Read', 'a'))])
    const after = talkRows([turn('1', 'assistant', text('가나'), tool('Read', 'a'), tool('Read', 'b'), text('다'))])
    expect(after.slice(0, 2).map((r) => r.key)).toEqual(before.map((r) => r.key))
  })
})

describe('sameRow', () => {
  it('knows a row that was read again from one that went on', () => {
    const of = (...parts: Part[]) => talkRows([turn('1', 'assistant', ...parts)])[0]
    expect(sameRow(of(text('가')), of(text('가')))).toBe(true)
    expect(sameRow(of(text('가')), of(text('가나')))).toBe(false)
    expect(sameRow(of(tool('Read', 'a')), of(tool('Read', 'a')))).toBe(true)
    expect(sameRow(of(tool('Read', 'a')), of(tool('Read', 'a'), tool('Read', 'b')))).toBe(false)
    expect(sameRow(of(tool('Bash', 'x', { outcome: null })), of(tool('Bash', 'x', { outcome: { ok: false, detail: '' } })))).toBe(false)
    expect(sameRow(of(text('가')), of({ kind: 'failure', message: '가' }))).toBe(false)
  })
})

describe('activity', () => {
  it('says the last three things an agent did, the newest first, and those alike as one', () => {
    const turns = [turn('1', 'user', text('가')), turn('2', 'assistant', tool('Grep', 'x'), tool('Read', 'a'), tool('Read', 'b'), text('나'), tool('Bash', 'npm test'), tool('Edit', 'src/a.ts'))]
    expect(activity(turns, t).map((x) => x.text)).toEqual(['a.ts 고침', 'npm test', '파일 2개를 읽음'])
    expect(activity([turns[0]], t)).toEqual([])
  })
})

describe('toolsSaid', () => {
  it('says one tool by what it did to what', () => {
    expect(toolsSaid([tool('Bash', 'npm test\nnpm run build')], t)).toEqual({ icon: 'term', text: 'npm test npm run build', code: true, failed: 0 })
    expect(toolsSaid([tool('Edit', 'D:\\shop\\src/orders/cancel.ts')], t)).toMatchObject({ icon: 'edit', text: 'cancel.ts 고침', code: false })
    expect(toolsSaid([tool('Read', 'src/a.ts')], t).text).toBe('a.ts 읽음')
    expect(toolsSaid([tool('Grep', 'ERR_/x')], t).text).toBe('ERR_/x 찾음')
    expect(toolsSaid([tool('mcp__jira__search', 'KEY-1')], t).text).toBe('mcp__jira__search KEY-1')
    expect(toolsSaid([tool('think')], t).text).toBe('도구 1개를 사용함')
  })
  it('counts several by what they did, in the order they began, a file once', () => {
    expect(toolsSaid([tool('Read', 'a'), tool('Edit', 'a'), tool('Read', 'b'), tool('Read', 'a')], t).text).toBe('파일 2개를 읽고 파일 1개를 고침')
    expect(toolsSaid([tool('Bash', 'x'), tool('Bash', 'x'), tool('Task', '1'), tool('Skill', '2')], t).text).toBe('명령 2개를 실행하고 도구 2개를 사용함')
    const both = [tool('Read', 'a'), tool('Edit', 'a')]
    expect((['en', 'ja', 'es'] as const).map((l) => toolsSaid(both, sayIn(l)).text)).toEqual(['Read 1 file, edited 1 file', 'ファイル1件を読み取り、ファイル1件を編集', 'Leyó 1 archivo, editó 1 archivo'])
    expect((['en', 'ja', 'es'] as const).map((l) => toolsSaid([tool('Read', 'src/a.ts')], sayIn(l)).text)).toEqual(['Read a.ts', 'a.ts を読み取り', 'Leyó a.ts'])
  })
  it('says how many did not work', () => {
    const failed = { outcome: { ok: false, detail: 'exit 1' } }
    expect(toolsSaid([tool('Bash', 'x', failed), tool('Read', 'a')], t).failed).toBe(1)
    // One without an end did not fail, and is not said to run: some agents never say
    expect(toolsSaid([tool('Bash', 'x', { outcome: null })], t).failed).toBe(0)
  })
})

describe('toolSaid', () => {
  it('says each of them whole', () => {
    expect(toolSaid(tool('Edit', 'src/a.ts', { outcome: { ok: true, detail: '+3 -1' } }), t)).toEqual({ what: '고침', target: 'src/a.ts', detail: '+3 -1', failed: false })
    expect(toolSaid(tool('Bash', 'x', { outcome: { ok: false, detail: '' } }), t)).toEqual({ what: '실행', target: 'x', detail: '실패', failed: true })
    expect(toolSaid(tool('Bash', 'x', { outcome: { ok: false, detail: 'exit 1' } }), t).detail).toBe('실패, exit 1')
    expect(toolSaid(tool('SendUserFile', '', { files: ['C:\\out/a.png', '/b.mp4'] }), t)).toMatchObject({ what: 'SendUserFile', target: 'a.png, b.mp4' })
  })
})

describe('asked', () => {
  const approval: Card = { id: '1', kind: 'approval', about: { tool: 'Bash', lines: ['npm run migrate', 7, '개발용 DB'] }, decisions: ['accept'] }
  it('says the first thing that waits for the person', () => {
    expect(asked(facts({ prompt: 'permission', requests: [approval] }), t)).toEqual({ title: '권한을 요청했습니다', code: 'npm run migrate\n개발용 DB', questions: [] })
    const form = { questions: [{ question: '어느 것부터 할까요?', options: [{ label: '조회' }, { label: '취소' }, 3] }, { nothing: 1 }] }
    expect(asked(facts({ prompt: 'question', requests: [{ id: '2', kind: 'question', form }] }), t)).toEqual({ title: '질문에 답해야 합니다', questions: [{ text: '어느 것부터 할까요?', choices: ['조회', '취소'] }] })
  })
  it('says that it waits where only its screen knows for what', () => {
    expect(asked(facts({ prompt: 'permission' }), t)).toEqual({ title: '권한을 요청했습니다', questions: [] })
    expect(asked(facts({ prompt: 'unknown' }), t)).toBeNull()
    expect(asked(facts(), t)).toBeNull()
    expect(asked(facts({ alive: false, prompt: 'question' }), t)).toBeNull()
    expect(asked(null, t)).toBeNull()
  })
})

describe('workingSince', () => {
  it('is when the person last wrote, while it works', () => {
    const turns = [{ ...turn('1', 'user', text('가')), timestamp: 'a' }, { ...turn('2', 'user', text('나')), timestamp: 'b' }, turn('3', 'assistant', text('다'))]
    expect(workingSince(talk(turns, { facts: facts({ status: 'working' }) }))).toEqual({ since: 'b' })
    expect(workingSince(talk([], { facts: facts({ status: 'working' }) }))).toEqual({})
    expect(workingSince(talk(turns))).toBeNull()
    expect(workingSince(talk(turns, { facts: facts({ alive: false, status: 'working' }) }))).toBeNull()
  })
})

describe('showOf', () => {
  const live = { at: 'live', ready: true } as LinkState
  const lost = { at: 'waiting', why: 'lost', until: 0 } as LinkState
  const row: SessionRow = { id: 's', kind: 'terminal', title: 'x', alive: true, state: 'waiting' }
  const view = (value: Talk | null, over: Partial<View<Talk>> = {}): View<Talk> => ({ value, readAt: 1, kept: false, problem: null, ...over })
  const some = talk([turn('1', 'user', text('가'))])
  const of = (o: Partial<Parameters<typeof showOf>[0]>): string => showOf({ state: live, namesOnly: false, row, view: view(some), ...o })
  it('shows what was said, also while the computer is gone', () => {
    expect(of({})).toBe('talk')
    expect(of({ state: lost })).toBe('talk')
    expect(of({ view: null })).toBe('reading')
    expect(of({ view: view(null, { readAt: null }) })).toBe('reading')
  })
  it('shows none of it once this phone may not see it', () => {
    expect(of({ state: { at: 'ended', why: 'not-paired' } as LinkState })).toBe('revoked')
    expect(of({ namesOnly: true })).toBe('names')
    expect(of({ view: view(null, { problem: { say: 'names-only' } as never }) })).toBe('names')
    expect(of({ view: view(null, { problem: { say: 'gone' } as never }) })).toBe('gone')
    expect(of({ view: view(null, { problem: { say: 'not-allowed' } as never }) })).toBe('gone')
  })
  it('says why there is nothing to show', () => {
    expect(of({ view: view(talk([])) })).toBe('nothing')
    expect(of({ view: view(talk([], { available: false })) })).toBe('nothing')
    // An agent of a kind this Astera does not know keeps its conversation where nobody said
    expect(of({ row: { ...row, agent: '사내 에이전트' }, view: view(talk([], { available: false })) })).toBe('closed')
    expect(of({ row: { ...row, agent: 'Goose', mark: 'goose' }, view: view(talk([], { available: false })) })).toBe('nothing')
  })
})

describe('lowOf: what is below a conversation', () => {
  const may = (...no: string[]) => ({ may: (cmd: string) => (no.includes(cmd) ? ({ say: 'not-allowed' } as const) : null) })
  const chat = { id: 's', kind: 'chat', title: 't', alive: true, state: 'waiting', provider: 'claude' } as SessionRow
  const term: SessionRow = { ...chat, kind: 'terminal' }
  const card: Card = { id: 'q', kind: 'approval', about: { lines: ['npm test'] }, decisions: ['accept'] }
  const low = (row: SessionRow, f: Partial<Facts> | null, computer = may()) => lowOf({ computer, row, facts: f && facts(f) }, t)

  it('takes a message to a chat, also while it works, and lets that be stopped', () => {
    expect(low(chat, {})).toEqual({ at: 'composer', stop: false, now: true })
    expect(low(chat, { status: 'working' })).toEqual({ at: 'composer', stop: true, now: true })
    expect(low(chat, { status: 'working' }, may('sessions-cancel'))).toEqual({ at: 'composer', stop: false, now: true })
    // Whoever holds it takes it back in a moment
    expect(low(chat, { status: 'unknown', prompt: 'unknown' })).toMatchObject({ at: 'composer', now: true })
  })
  it('takes one at a time where the agent does', () => {
    expect(low({ ...chat, agent: 'Goose' }, { status: 'working' })).toEqual({ at: 'composer', stop: true, now: false })
    expect(low({ ...chat, agent: 'Goose' }, {})).toMatchObject({ now: true })
  })
  it('takes a message to a terminal only while that waits for one', () => {
    expect(low(term, { status: 'waiting' })).toEqual({ at: 'composer', stop: false, now: true })
    expect(low(term, { status: 'working' })).toEqual({ at: 'cannot', why: 'working', stop: false })
    expect(low(term, { status: 'unknown', prompt: 'unknown' })).toEqual({ at: 'cannot', why: 'not-now', stop: false })
  })
  it('asks what is asked before anything else, and says where only the computer can answer', () => {
    const asks = { status: 'waiting', prompt: 'permission', requests: [card] } as const
    expect(low(chat, { ...asks, requests: [card] }, may('sessions-send'))).toMatchObject({ at: 'card', ask: { kind: 'approval', session: 's', request: 'q', lines: [{ text: 'npm test' }] } })
    // This phone may look alone, or this app cannot read what is asked
    expect(low(chat, { ...asks, requests: [card] }, may('sessions-answer'))).toMatchObject({ at: 'asks', asked: { code: 'npm test', off: true } })
    expect(low(chat, { ...asks, requests: [{ ...card, decisions: ['sign'] }] })).toEqual({ at: 'asks', asked: { title: '권한을 요청했습니다', code: 'npm test', questions: [] } })
    expect(low(term, { status: 'waiting', prompt: 'permission' })).toEqual({ at: 'cannot', why: 'menu', stop: false })
    expect(low(term, { status: 'waiting', prompt: 'question' })).toEqual({ at: 'cannot', why: 'menu', stop: false })
    expect(low(term, { status: 'waiting', prompt: 'permission', asking: { tool: 'Bash', command: 'rm -r logs', about: '오래된 로그' } })).toEqual({ at: 'asks', asked: { title: '명령을 실행해도 될까요?', code: 'rm -r logs', about: '오래된 로그', questions: [] } })
    // What would turn the words after it around is told, on the way to a card and beside one
    const turned = { tool: 'Bash', command: 'rm \u202esgol', about: 'x\u2066' }
    expect(low(term, { status: 'waiting', prompt: 'permission', asking: turned })).toMatchObject({ asked: { code: 'rm \\u202esgol', about: 'x\\u2066' } })
    expect(low(chat, { ...asks, requests: [{ ...card, about: { ...card.about, lines: ['a\u202eb'] } }] }, may('sessions-answer'))).toMatchObject({ asked: { code: 'a\\u202eb' } })
  })
  it('says that this phone may not reply, where it could be replied to, and still lets it stop', () => {
    expect(low(chat, {}, may('sessions-send'))).toEqual({ at: 'cannot', why: 'no-reply', stop: false })
    expect(low(chat, { status: 'working' }, may('sessions-send'))).toEqual({ at: 'cannot', why: 'no-reply', stop: true })
    expect(low(term, { status: 'waiting' }, may('sessions-send'))).toEqual({ at: 'cannot', why: 'no-reply', stop: false })
    expect(low(term, { status: 'working' }, may('sessions-send'))).toMatchObject({ why: 'working' })
  })
  it('says that it is over, or stopped by a usage limit', () => {
    expect(low(chat, { alive: false })).toEqual({ at: 'cannot', why: 'ended', stop: false })
    expect(low({ ...chat, alive: false }, null)).toEqual({ at: 'cannot', why: 'ended', stop: false })
    expect(low({ ...chat, limit: {} }, {})).toEqual({ at: 'cannot', why: 'limit', stop: false })
  })
  it('is nothing before anything is known', () => {
    expect(low(chat, null)).toBeNull()
    expect(lowOf({ computer: may(), row: undefined, facts: facts() }, t)).toBeNull()
  })
})

describe('leftOf: the words in the input on the computer', () => {
  const end: ChangeEnd = { at: 'refused', said: { say: 'left-in-input', reason: 'prompt' }, body: {} }
  const left = { key: 'k', change: 'c', text: 'go', at: 1, after: null, end, endedAt: 10_000 }
  const composer = { at: 'composer', stop: false, now: true } as const
  it('are told of until the session takes a message again, by a look later than that', () => {
    expect(leftOf([left], { at: 'cannot', why: 'menu', stop: false }, 50_000)).toEqual({ left, over: false })
    expect(leftOf([left], composer, 10_500)).toEqual({ left, over: false })
    expect(leftOf([left], composer, 13_000)).toEqual({ left, over: true })
    expect(leftOf([left], { at: 'cannot', why: 'working', stop: false }, 13_000)).toEqual({ left, over: true })
    expect(leftOf([{ ...left, end: { at: 'lost' } }], composer, 13_000)).toBeNull()
  })
})
