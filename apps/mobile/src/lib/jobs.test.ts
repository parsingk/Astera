import { describe, expect, it } from 'vitest'
import type { ChangeEnd, JobDetail, JobRow, Said, TaskRow } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { actSaid, isMissing, jobAct, jobLine, jobSections, pauseSaid, taskLine } from './jobs'

const ko = sayIn('ko')
const NOW = new Date(2026, 11, 30, 14, 9).getTime()
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString()
const job = (id: string, over: Partial<JobRow> = {}): JobRow => ({ id, title: id, createdAt: ago(600), outcome: 'running', done: 0, total: 1, questionsOpen: 0, scheduled: false, ...over })
const ids = (jobs: JobRow[]): string[] => jobs.map((j) => j.id)

describe('the sections of the Jobs', () => {
  it('has what waits for a person first, the longest wait on top', () => {
    const s = jobSections([
      job('new', { needs: 'answer', askedAt: ago(2) }),
      job('old', { needs: 'permission', askedAt: ago(9) }),
      job('unsaid', { needs: 'input', startedAt: ago(5) }),
      job('counted', { questionsOpen: 1, startedAt: ago(1) }),
      job('works', { startedAt: ago(3) })
    ], NOW)
    expect(ids(s.waiting)).toEqual(['old', 'unsaid', 'new', 'counted'])
    expect(ids(s.running)).toEqual(['works'])
  })

  it('has what goes on by its newest start, a paused one and one in a state that is not known among them', () => {
    expect(ids(jobSections([job('a', { startedAt: ago(60) }), job('b', { startedAt: ago(5), outcome: 'paused' }), job('c', { startedAt: ago(30), outcome: 'unknown' })], NOW).running)).toEqual(['b', 'c', 'a'])
  })

  it('has what did not begin on its own', () => {
    expect(ids(jobSections([job('a', { outcome: 'pending', createdAt: ago(9) }), job('b', { outcome: 'pending', createdAt: ago(3), scheduled: true })], NOW).later)).toEqual(['b', 'a'])
  })

  it('has what is over by when it ended, today apart from before', () => {
    const s = jobSections([
      job('morning', { outcome: 'completed', endedAt: ago(300) }),
      job('noon', { outcome: 'failed', endedAt: ago(120) }),
      job('yesterday', { outcome: 'completed', endedAt: ago(15 * 60) }),
      job('unsaid', { outcome: 'completed', createdAt: ago(3 * 24 * 60) }),
      job('ahead', { outcome: 'completed', endedAt: ago(-30) })
    ], NOW)
    expect(ids(s.today)).toEqual(['ahead', 'noon', 'morning'])
    expect(ids(s.before)).toEqual(['yesterday', 'unsaid'])
  })

  it('does not take a Job that is over for one that waits', () => {
    expect(ids(jobSections([job('a', { outcome: 'failed', questionsOpen: 1, endedAt: ago(1) })], NOW).waiting)).toEqual([])
  })
})

describe('a Job that is in no list', () => {
  const read = { value: null, readAt: null, kept: false, problem: null }
  it('is on its way until the computer says that it has none', () => {
    expect(isMissing(null)).toBe(false)
    expect(isMissing(read)).toBe(false)
    expect(isMissing({ ...read, problem: { say: 'busy' } })).toBe(false)
    expect(isMissing({ ...read, problem: { say: 'gone' } })).toBe(true)
    expect(isMissing({ ...read, problem: { say: 'not-allowed' } })).toBe(true)
  })
})

describe('the line of a Job', () => {
  const line = (over: Partial<JobRow>) => jobLine(job('j', over), NOW, 'ko', ko)
  it('says what it waits for, in the words of the wait where they are there', () => {
    expect(line({ needs: 'permission', ask: 'npm run migrate', askedAt: ago(2) })).toMatchObject({ mark: 'ask', said: '권한을 요청했습니다', code: 'npm run migrate', when: '2분' })
    expect(line({ needs: 'answer', ask: '배경 음악을 무엇으로 할까요?', choices: 3 })).toMatchObject({ mark: 'ask', said: '배경 음악을 무엇으로 할까요?', more: '선택지 3개' })
    expect(line({ needs: 'answer' }).said).toBe('질문에 답해야 합니다')
    expect(line({ questionsOpen: 1 })).toMatchObject({ mark: 'ask', said: '질문에 답해야 합니다' })
    expect(line({ needs: 'input' }).said).toBe('입력을 기다리는 중')
  })
  it('says the Task it is at, or that it goes on', () => {
    expect(line({ now: '취소 API에 적용', startedAt: ago(34) })).toMatchObject({ mark: 'run', said: '취소 API에 적용', when: '34분' })
    expect(line({})).toMatchObject({ mark: 'run', said: '진행 중' })
  })
  it('says that a usage limit stops it, and until when while that is ahead', () => {
    const at = (h: number) => ({ resetsAt: new Date(2026, 11, 30, h, 0).toISOString() })
    expect(line({ now: '자막 만들기', limit: at(16), startedAt: ago(34) })).toMatchObject({ mark: 'pause', said: '사용 한도에 도달함, 오후 4:00에 초기화', when: '34분' })
    expect(line({ limit: at(9) }).said).toBe('사용 한도에 도달함')
    expect(line({ limit: {} }).said).toBe('사용 한도에 도달함')
    expect(line({ limit: {}, needs: 'answer' }).mark).toBe('ask')
  })
  it('says why it does not go on', () => {
    expect(line({ outcome: 'paused' })).toMatchObject({ mark: 'pause', said: '일시 중지됨' })
    expect(line({ outcome: 'pending' })).toMatchObject({ mark: 'pause', said: '시작 전', when: '' })
    expect(line({ outcome: 'pending', scheduled: true }).said).toBe('예약됨')
    expect(line({ outcome: 'unknown' })).toMatchObject({ mark: 'none', said: '상태를 알 수 없음' })
  })
  it('says how it ended, by its checks where it has some', () => {
    expect(line({ outcome: 'completed', checks: { passed: 9, total: 9 }, endedAt: new Date(2026, 11, 30, 13, 52).toISOString() })).toMatchObject({ mark: 'done', said: '검사 9개 통과', when: '오후 1:52' })
    expect(line({ outcome: 'completed' }).said).toBe('완료')
    expect(line({ outcome: 'failed', checks: { passed: 7, total: 9 } })).toMatchObject({ mark: 'fail', said: '검사 9개 중 7개 통과' })
    expect(line({ outcome: 'failed', checks: { passed: 9, total: 9 } }).said).toBe('실패')
    // What its checks said is of other code
    expect(line({ outcome: 'completed', checks: { passed: 9, total: 9 }, stale: true })).toMatchObject({ mark: 'done', said: '검사한 뒤 코드가 바뀜' })
    expect(line({ outcome: 'failed', stale: true }).said).toBe('실패')
  })
  it('has a title of one line, whatever is in it', () => {
    expect(jobLine(job('j', { title: '  \u202Eabc\u0000\tdef ' }), NOW, 'ko', ko).title).toBe('abc def')
    expect(jobLine(job('j', { title: ' ' }), NOW, 'ko', ko).title).toBe('이름 없음')
  })
})

describe('the line of a Task', () => {
  const task = (over: Partial<TaskRow>): TaskRow => ({ id: 't', title: 'Task', status: 'pending', working: false, added: false, ...over })
  const line = (over: Partial<TaskRow>) => taskLine(task(over), NOW, 'ko', ko)
  it('says who works on it and for how long', () => {
    expect(line({ status: 'dispatched', working: true, agent: 'codex', startedAt: ago(12) })).toMatchObject({ mark: 'run', said: 'Codex 작업 중, 12분' })
    expect(line({ status: 'reviewing', working: true, agent: 'Goose', startedAt: ago(12) }).said).toBe('Goose 검토 중, 12분')
    expect(line({ status: 'validating', startedAt: ago(3) }).said).toBe('검사 중, 3분')
  })
  it('says how it ended, how often it was begun and how long it took', () => {
    const over = { status: 'completed' as const, startedAt: ago(30), endedAt: ago(12) }
    expect(line({ ...over, attempts: 2, checks: { passed: 2, total: 2 } })).toMatchObject({ mark: 'done', said: '2번째 시도에 검사 통과, 18분' })
    expect(line({ ...over, checks: { passed: 2, total: 2 } }).said).toBe('검사 통과, 18분')
    expect(line({ ...over, checks: { passed: 2, total: 2 }, attempts: 2, stale: true })).toMatchObject({ mark: 'done', said: '검사한 뒤 코드가 바뀜' })
    expect(line(over).said).toBe('완료, 18분')
    expect(line({ ...over, status: 'failed', attempts: 3 })).toMatchObject({ mark: 'fail', said: '3번째 시도에 실패, 18분' })
    // Of a clock that is wrong
    expect(line({ status: 'completed', startedAt: ago(1), endedAt: ago(30) }).said).toBe('완료')
  })
  it('says what it waits for', () => {
    expect(line({})).toMatchObject({ mark: 'pause', said: '앞의 Task가 끝나면 시작' })
    expect(line({ status: 'ready' }).said).toBe('시작 전')
    expect(line({ status: 'dispatched', needs: 'permission', ask: 'npm test', working: true, agent: 'claude' })).toMatchObject({ mark: 'ask', said: '권한을 요청했습니다', code: 'npm test' })
    expect(line({ status: 'blocked' })).toMatchObject({ mark: 'ask', said: '질문에 답해야 합니다' })
    expect(line({ status: 'dispatched', working: true, agent: 'claude', limit: { resetsAt: new Date(2026, 11, 30, 16, 0).toISOString() } })).toMatchObject({ mark: 'pause', said: '사용 한도에 도달함, 오후 4:00에 초기화' })
    expect(line({ status: 'unknown' })).toMatchObject({ mark: 'none', said: '상태를 알 수 없음' })
  })
  it('is stopped where its Job is paused and nobody works on it any more: it begins again with the Job', () => {
    const paused = (over: Partial<TaskRow>) => taskLine(task(over), NOW, 'ko', ko, true)
    expect(paused({ status: 'dispatched', agent: 'codex', startedAt: ago(12) })).toMatchObject({ mark: 'pause', said: '다시 실행하면 처음부터 시작' })
    expect(paused({ status: 'dispatched', agent: 'codex', working: true, startedAt: ago(12) })).toMatchObject({ mark: 'run' })
    expect(paused({ status: 'pending' }).said).toBe('앞의 Task가 끝나면 시작')
    expect(paused({ status: 'completed' }).mark).toBe('done')
  })
  it('calls the one Astera added what it is for', () => expect(line({ added: true, title: 'x' }).title).toBe('GitHub'))
})

describe('what can be done with a Job', () => {
  const all = () => null
  it('is to pause its run while it goes on, and to go on with one that is paused', () => {
    expect(jobAct(job('a', { runId: 'r' }), all)).toBe('pause')
    expect(jobAct(job('a', { runId: 'r', needs: 'answer' }), all)).toBe('pause')
    expect(jobAct(job('a', { runId: 'r', outcome: 'paused' }), all)).toBe('resume')
  })
  it('is nothing for one that is over, never began or is in a state this app does not know', () => {
    for (const outcome of ['completed', 'failed', 'pending', 'unknown'] as const) expect(jobAct(job('a', { runId: 'r', outcome }), all), outcome).toBeNull()
    expect(jobAct(job('a'), all)).toBeNull()
  })
  it('is nothing where this phone may not', () => {
    const but = (no: string) => (cmd: string): Said | null => (cmd === no ? { say: 'not-allowed' } : null)
    expect(jobAct(job('a', { runId: 'r' }), but('runs-stop'))).toBeNull()
    expect(jobAct(job('a', { runId: 'r', outcome: 'paused' }), but('runs-stop'))).toBe('resume')
    expect(jobAct(job('a', { runId: 'r', outcome: 'paused' }), but('runs-resume'))).toBeNull()
  })
  it('names who stops with it, each once', () => {
    const with_ = (...agents: [string, boolean][]): JobDetail => ({ ...job('a'), about: '', tasks: agents.map(([agent, working], i) => ({ id: `t${i}`, title: 'T', status: 'dispatched', working, added: false, agent })) })
    expect(pauseSaid(with_(), ko)).toBe('다시 실행하면 이어서 진행합니다.')
    expect(pauseSaid(with_(['codex', true], ['claude', false]), ko)).toBe('작업 중인 Codex도 함께 멈춥니다. 다시 실행하면 멈춘 Task를 처음부터 시작합니다.')
    expect(pauseSaid(with_(['codex', true], ['claude', true], ['codex', true]), ko)).toContain('작업 중인 Codex, Claude도 함께')
    expect(pauseSaid({ ...with_(), tasks: null }, ko)).toBe('다시 실행하면 이어서 진행합니다.')
  })
  it('says what became of it where it did not come to pass', () => {
    const said = (e: ChangeEnd, act: 'pause' | 'resume' = 'pause') => actSaid(e, act, ko)
    const refused = (s: Said): ChangeEnd => ({ at: 'refused', said: s, body: {} })
    expect(said({ at: 'done', body: {} })).toBeNull()
    expect(said({ at: 'not-landed' })).toEqual({ title: '일시 중지하지 못했습니다', sub: '잠시 뒤에 다시 시도해 주세요.', good: false })
    expect(said(refused({ say: 'busy' }), 'resume')).toEqual({ title: '다시 실행하지 못했습니다', sub: '잠시 뒤에 다시 시도해 주세요.', good: false })
    expect(said(refused({ say: 'unknown' }))!.sub).toBe('PC에서 확인해 주세요.')
    expect(said(refused({ say: 'not-allowed' }))!.sub).toContain('설정 › 모바일')
    expect(said(refused({ say: 'gone' }))!.sub).toBe('이 Job을 찾을 수 없습니다')
    // Nobody can tell, and it may have come to pass
    expect(said({ at: 'lost' })).toEqual({ title: '전달됐는지 알 수 없습니다', sub: 'Job의 상태를 확인해 주세요.', good: false })
  })
})
