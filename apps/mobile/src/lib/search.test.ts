import { describe, expect, it } from 'vitest'
import type { JobRow, SessionRow } from '../../../../packages/mobile-client/src'
import { found, projectsOf, type Searched } from './search'

const job = (title: string, over: Partial<JobRow> = {}): JobRow => ({ id: title, title, createdAt: '2026-12-30T00:00:00Z', outcome: 'running', done: 0, total: 1, questionsOpen: 0, scheduled: false, projectId: 'p1', ...over })
const session = (title: string | null, over: Partial<SessionRow> = {}): SessionRow => ({ id: String(title), kind: 'chat', title, alive: true, state: 'waiting', projectId: 'p1', ...over })
const pc: Searched = {
  runtimeId: 'a',
  jobs: [job('주문 API 정리'), job('옛 api 제거', { outcome: 'failed', projectId: 'p2' }), job('검색 속도 개선', { outcome: 'completed' }), job('DB 이전', { needs: 'answer' })],
  sessions: [session('취소 API에 적용'), session(null, { last: 'API 문서를 고쳤습니다' })],
  projects: [{ id: 'p1', name: 'shop-api' }, { id: 'p2', name: 'web' }]
}
const mac: Searched = { runtimeId: 'b', jobs: [job('API gateway', { projectId: 'p1' })], sessions: [], projects: [{ id: 'p1', name: 'shop-api' }] }
const NOW = Date.parse('2026-12-30T05:00:00Z')
const none = { state: null, project: null }
const titles = (r: ReturnType<typeof found>) => [r.jobs.map((h) => h.row.title), r.sessions.map((h) => h.row.title)]

describe('what is found', () => {
  it('is what has the words in its name, or in what was last said there, in any case, of every computer', () => {
    expect(titles(found('api', none, [pc, mac], NOW))).toEqual([['주문 API 정리', '옛 api 제거', 'API gateway'], ['취소 API에 적용', null]])
    expect(found('api', none, [pc, mac], NOW).jobs.map((h) => h.computer)).toEqual(['a', 'a', 'b'])
    expect(titles(found('  주문   정리 ', none, [pc], NOW))).toEqual([['주문 API 정리'], []])
  })
  it('is the same word however its letters were put together', () => expect(titles(found('주문'.normalize('NFD'), none, [pc], NOW))[0]).toEqual(['주문 API 정리']))
  it('is nothing for first consonants', () => expect(titles(found('ㅈㅁ', none, [pc], NOW))).toEqual([[], []]))
  it('is nothing where nothing was asked for', () => expect(titles(found('  ', none, [pc], NOW))).toEqual([[], []]))
  it('is by state, which is a Job’s alone, with or without words', () => {
    expect(titles(found('', { ...none, state: 'failed' }, [pc], NOW))).toEqual([['옛 api 제거'], []])
    expect(titles(found('api', { ...none, state: 'running' }, [pc], NOW))).toEqual([['주문 API 정리'], []])
    expect(titles(found('', { ...none, state: 'waiting' }, [pc], NOW))).toEqual([['DB 이전'], []])
    expect(titles(found('', { ...none, state: 'done' }, [pc], NOW))).toEqual([['검색 속도 개선'], []])
  })
  it('is by project, one name being one project on every computer', () => {
    expect(titles(found('', { ...none, project: 'shop-api' }, [pc, mac], NOW))).toEqual([['DB 이전', '주문 API 정리', '검색 속도 개선', 'API gateway'], ['취소 API에 적용', null]])
    expect(projectsOf([pc, mac])).toEqual(['shop-api', 'web'])
  })
})
