import { describe, expect, it } from 'vitest'
import type { SessionRow } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { agentOf, sessionLine, sessionSections } from './sessions'

const NOW = Date.parse('2026-12-30T12:00:00.000Z')
const before = (min: number): string => new Date(NOW - min * 60_000).toISOString()
const row = (over: Partial<SessionRow> = {}): SessionRow => ({ id: 's', kind: 'chat', title: '취소 API에 적용', alive: true, state: 'waiting', ...over })
const ids = (rows: readonly SessionRow[]): string => rows.map((r) => r.id).join()
const line = (over: Partial<SessionRow> = {}) => sessionLine(row(over), NOW, 'ko', sayIn('ko'))

describe('sessionSections', () => {
  it('puts what waits for the person first, the longest first, then what works, then the rest by when it went on', () => {
    const s = sessionSections([
      row({ id: 'old', lastAt: before(500) }), row({ id: 'never' }), row({ id: 'new', lastAt: before(5) }), row({ id: 'over', alive: false, lastAt: before(50) }),
      row({ id: 'w1', state: 'working', lastAt: before(9) }), row({ id: 'w2', state: 'working', lastAt: before(1) }),
      row({ id: 'q1', needs: 'permission', askedAt: before(2) }), row({ id: 'q2', needs: 'answer', askedAt: before(9) }), row({ id: 'q3', needs: 'input' })
    ])
    expect([ids(s.waiting), ids(s.working), ids(s.recent)]).toEqual(['q2,q1,q3', 'w2,w1', 'new,over,old,never'])
  })
  it('counts one that a usage limit stops, or that ended, as neither waiting nor working', () => {
    const s = sessionSections([row({ id: 'limit', state: 'working', limit: {} }), row({ id: 'gone', alive: false, state: 'working', needs: 'permission' })])
    expect(ids(s.recent)).toBe('limit,gone')
  })
})

describe('sessionLine', () => {
  it('says what it asks, since when', () => {
    expect(line({ needs: 'permission', askedAt: before(2) })).toEqual({ title: '취소 API에 적용', mark: 'ask', said: '권한을 묻는 중', when: '2분' })
    expect(line({ needs: 'answer' })).toMatchObject({ mark: 'ask', said: '질문하는 중', when: '' })
    expect(line({ needs: 'input' }).said).toBe('입력을 기다리는 중')
  })
  it('says the last thing said in it, or what it is at where that is not known', () => {
    expect(line({ state: 'working', last: '테스트를\n돌립니다', lastAt: before(0) })).toMatchObject({ mark: 'run', said: '테스트를 돌립니다', when: '방금' })
    expect(line({ state: 'working' })).toMatchObject({ mark: 'run', said: '작업 중', when: '' })
    expect(line({ last: '어느 것부터 고칠까요?', lastAt: before(38) })).toMatchObject({ mark: 'none', said: '어느 것부터 고칠까요?', when: '38분' })
    expect(line({}).said).toBe('대기 중')
    expect(line({ alive: false }).said).toBe('종료됨')
    expect(line({ state: 'unknown' }).said).toBe('')
  })
  it('says a usage limit, and when it ends', () => {
    expect(line({ limit: {} })).toMatchObject({ mark: 'pause', said: '사용 한도에 도달함' })
    expect(line({ limit: { resetsAt: before(-60) }, last: 'x' }).said).toMatch(/^사용 한도에 도달함, .*초기화$/)
  })
  it('has a name even where nobody gave one, on one line', () => {
    expect(line({ title: null }).title).toBe('이름 없음')
    expect(line({ title: 'a\u202e\nb' }).title).toBe('a b')
  })
})

describe('agentOf', () => {
  it('is Claude, Codex, or the agent by its name and mark', () => {
    const of = (over: Partial<SessionRow>) => agentOf({ id: 's', kind: 'chat', title: null, alive: true, state: 'waiting', ...over })
    expect(of({ provider: 'codex' })).toEqual({ name: 'codex', mark: 'codex' })
    expect(of({ agent: '사내 에이전트' })).toEqual({ name: '사내 에이전트' })
    expect(of({ agent: 'Goose', mark: 'goose' })).toEqual({ name: 'Goose', mark: 'goose' })
    expect(of({})).toBeNull()
  })
})
