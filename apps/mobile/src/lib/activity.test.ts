import { describe, expect, it } from 'vitest'
import type { ActivityRow, ComputerView, View } from '../../../../packages/mobile-client/src'
import { sayIn, type Language } from '../words'
import { activityDays, activityLine, badge, noticeAt, openOf } from './activity'

const NOW = new Date(2026, 11, 31, 14, 9).getTime()
const at = (h: number, m: number, day = 31): string => new Date(2026, 11, day, h, m).toISOString()
const job = (title: string, over: object = {}) => ({ job: { id: 'j', title, projectId: 'p', createdAt: at(1, 0), outcome: 'running', done: 0, total: 1, questionsOpen: 0, scheduled: false, ...over } as never })
const session = (title: string, over: object = {}) => ({ session: { id: 's', title, alive: true, state: 'waiting', ...over } as never })
const row = (what: ActivityRow['what'], iso: string, of: object, stands: ActivityRow['stands'] = 'open'): ActivityRow => ({ id: 'e', at: iso, what, stands, ...of })
const line = (r: ActivityRow, language: Language = 'ko') => {
  const { title, mark, said, when } = activityLine(r, NOW, language, sayIn(language))
  return [title, mark, said, when]
}

describe('a line of what happened', () => {
  it('is said as the lists say it', () => {
    expect([
      line(row('asks', at(14, 7), job('결제 모듈 DB 이전', { needs: 'permission', ask: 'npm run migrate' }))),
      line(row('asks', at(14, 0), job('상품 소개 영상', { needs: 'answer', ask: '배경 음악을 무엇으로 할까요?', choices: 3 }))),
      line(row('replied', at(13, 31), session('로그 정리'))),
      line(row('done', at(13, 52, 30), job('검색 속도 개선', { outcome: 'completed', checks: { passed: 9, total: 9 } }))),
      line(row('failed', at(11, 8), job('이미지 용량 줄이기', { outcome: 'failed', checks: { passed: 5, total: 7 } }))),
      line(row('asks', at(10, 32), job('문서 링크 수정'), 'over')),
      line(row('asks', at(19, 40, 30), job('로그인 오류 수정'), 'answered')),
      line(row('limit', at(18, 22, 30), session('상품 후기 요약'), 'over')),
      line(row('switched', at(17, 3, 30), session('주문 API 정리')))
    ]).toEqual([
      ['결제 모듈 DB 이전', 'ask', '권한을 요청했습니다', '2분'],
      ['상품 소개 영상', 'ask', '배경 음악을 무엇으로 할까요?', '9분'],
      ['로그 정리', 'none', '답이 왔습니다', '38분'],
      ['검색 속도 개선', 'done', '끝났습니다. 검사 9개 통과', '오후 1:52'],
      ['이미지 용량 줄이기', 'fail', '검사 2개가 실패했습니다', '오전 11:08'],
      ['문서 링크 수정', 'none', '답하지 않아 만료된 요청입니다', '오전 10:32'],
      ['로그인 오류 수정', 'none', '답한 요청입니다', '오후 7:40'],
      ['상품 후기 요약', 'run', '한도가 풀려 다시 시작했습니다', '오후 6:22'],
      ['주문 API 정리', 'run', '다른 계정으로 이어서 진행합니다', '오후 5:03']
    ])
  })
  it('of a session says what it asks, and never the command', () => {
    expect(['permission', 'answer', 'input'].map((needs) => line(row('asks', at(14, 8), session('s', { needs })))[2])).toEqual(['권한을 요청했습니다', '질문에 답해야 합니다', '입력을 기다리는 중'])
    expect(JSON.stringify(activityLine(row('asks', at(14, 8), job('a', { needs: 'permission', ask: 'rm -rf x' })), NOW, 'ko', sayIn('ko')))).not.toContain('rm -rf')
  })
  it('says of its checks what is known, and nothing of those of a later run', () => {
    const done = (over: object, stands?: ActivityRow['stands']) => line(row('done', at(14, 8), job('a', { outcome: 'completed', ...over }), stands))[2]
    expect([done({}), done({ checks: { passed: 0, total: 0 } }), done({ checks: { passed: 1, total: 3 } }), done({ checks: { passed: 3, total: 3 } }, 'over')]).toEqual(['끝났습니다', '끝났습니다', '끝났습니다. 검사 3개 중 1개 통과', '끝났습니다'])
    const failed = (over: object, stands?: ActivityRow['stands'], language?: Language) => line(row('failed', at(14, 8), job('a', { outcome: 'failed', ...over }), stands), language)[2]
    expect([failed({}), failed({ checks: { passed: 2, total: 2 } }), failed({ checks: { passed: 1, total: 2 } }, 'over')]).toEqual(['실패했습니다', '실패했습니다', '실패했습니다'])
    expect([failed({ checks: { passed: 1, total: 2 } }, 'open', 'en'), failed({ checks: { passed: 0, total: 2 } }, 'open', 'en')]).toEqual(['1 check failed', '2 checks failed'])
  })
  it('of a limit that holds says until when', () => {
    expect(line(row('limit', at(14, 8), session('a', { limit: { resetsAt: at(18, 0) } })))).toEqual(['a', 'pause', '사용 한도에 도달함, 오후 6:00에 초기화', '1분'])
    expect(line(row('limit', at(14, 8), job('a', { limit: {} })))[2]).toBe('사용 한도에 도달함')
  })
  it('has a name where the Job has none, and no time where it has none', () => {
    expect(line(row('done', 'never', job('')))).toEqual(['이름 없음', 'done', '끝났습니다', ''])
  })
})

describe('the days of it', () => {
  it('are today, yesterday, then the date', () => {
    const t = sayIn('ko')
    const rows = [at(14, 8), at(0, 0), at(23, 59, 30), at(9, 0, 29), at(8, 0, 29), new Date(2025, 10, 3, 9).toISOString(), 'never'].map((iso, i) => ({ ...row('done', iso, job('a')), id: String(i) }))
    expect(activityDays(rows, NOW, 'ko', t).map((d) => [d.title, d.data.map((r) => r.id)])).toEqual([['오늘', ['0', '1']], ['어제', ['2']], ['12월 29일', ['3', '4']], ['2025년 11월 3일', ['5']], ['', ['6']]])
    expect(activityDays([{ ...rows[0], at: at(3, 0, 32) }], NOW, 'en', sayIn('en')).map((d) => d.title)).toEqual(['Today'])
    expect(activityDays([], NOW, 'ko', t)).toEqual([])
  })
})

describe('a press on one', () => {
  const pc = (over: Partial<ComputerView> = {}): ComputerView => ({ runtimeId: 'a', state: { at: 'live', ready: true }, may: () => null, sessions: { value: [{ id: 's', kind: 'chat' }] }, projects: { value: [{ id: 'p', name: 'shop' }] }, ...over }) as never
  const t = sayIn('ko')
  const JOB = { to: { pathname: '/job/[computer]/[id]', params: { computer: 'a', id: 'j' } } }
  const TALK = { to: { pathname: '/talk/[computer]/[id]', params: { computer: 'a', id: 's' } } }
  const asks = (over: object, stands?: ActivityRow['stands']) => row('asks', at(14, 8), job('결제', { agent: 'claude', needs: 'answer', asks: { question: 'q' }, ...over }), stands)
  it('that is open opens its sheet where this phone may answer, and the Job or conversation where not', () => {
    expect(openOf(asks({}), pc(), t)).toEqual({ ask: { asks: { question: 'q' }, needs: 'answer', name: '결제', agent: { name: 'claude', mark: undefined }, place: 'shop', job: 'j' } })
    expect(openOf(asks({ asks: { session: 's' } }), pc(), t)).toMatchObject({ ask: { asks: { session: 's' } } })
    expect(openOf(asks({}), pc({ may: () => ({ say: 'not-allowed' }) }), t)).toEqual(JOB)
    expect(openOf(asks({}), pc({ state: { at: 'connecting' } }), t)).toEqual(JOB)
    expect(openOf(asks({ asks: undefined }), pc(), t)).toEqual(JOB)
    expect(openOf(row('asks', at(14, 8), session('a', { needs: 'permission' })), pc(), t)).toEqual(TALK)
  })
  it('that is over goes to what it was of', () => {
    expect((['answered', 'over'] as const).map((s) => openOf(asks({}, s), pc(), t))).toEqual([JOB, JOB])
    expect(openOf(row('done', at(1, 0), job('a')), pc(), t)).toEqual(JOB)
    expect(openOf(row('replied', at(1, 0), session('a')), pc(), t)).toEqual(TALK)
  })
  it('on an old notice says what is there now', () => {
    const rows = [asks({}, 'answered'), { ...asks({}, 'over'), id: 'o' }, { ...asks({}), id: 'n' }, { ...row('done', at(1, 0), job('a')), id: 'd' }]
    const said = (id: string) => noticeAt(rows, id)?.said
    expect([said('e'), said('o'), said('n'), said('d')]).toEqual(['ask.taken', 'ask.over', undefined, undefined])
    expect([noticeAt(rows, 'gone'), noticeAt(null, 'e')]).toEqual([null, null])
  })
  it('on a notice whose Job has a later one goes by that', () => {
    const later = { ...row('done', at(14, 8), job('a')), id: 'later' }
    expect(noticeAt([later], 'e', 'job:j')).toEqual({ row: later })
    expect(noticeAt([later], 'e', 'job:other')).toBeNull()
  })
})

it('the badge counts what waits', () => {
  const view = (value: ActivityRow[] | null): Pick<ComputerView, 'activity'> => ({ activity: { value } as View<ActivityRow[]> })
  const asks = (stands: ActivityRow['stands']) => row('asks', at(1, 0), job('a'), stands)
  expect([badge(view([asks('open'), asks('open'), asks('answered'), asks('over'), row('done', at(1, 0), job('a')), row('limit', at(1, 0), session('s'))])), badge(view(null)), badge(undefined)]).toEqual([2, 0, 0])
})
