import { describe, expect, it, vi } from 'vitest'
import type { AgentRow, ChangeEnd, JobRow, UsageRow } from '../../../../packages/mobile-client/src'
import { sayIn } from '../words'
import { canStart, createStarts, draftsOf, startArgs, starters, startSaid, usedSaid, type Starter } from './start'

const ko = sayIn('ko')
const account = (id: string, name: string, session: number | null, weekly: number | null, provider: 'claude' | 'codex' = 'claude'): UsageRow => ({ id, name, provider, session, weekly })
const agent = (id: string, state = 'ready', mark?: string): AgentRow => ({ id, name: `My ${id}`, state, ...(mark ? { mark } : {}) })
const claude: Starter = { kind: 'account', id: 'acc_1', name: 'Claude 업무용', mark: 'claude', full: false }
const copilot: Starter = { kind: 'agent', id: 'ext_1', name: 'My Copilot', mark: 'copilot', full: false }

describe('who can be started', () => {
  it('is the accounts as the person called them, then the agents that are ready, and what is used up last', () => {
    const all = starters([account('a1', 'Claude 업무용', 100, 20), account('a2', 'Claude 예비', 36, 62), account('a3', 'Codex 개인', 10, 100, 'codex'), account('a4', 'Codex 회사', null, null, 'codex')], [agent('e1', 'ready', 'copilot'), agent('e2', 'sign-in'), agent('e3', 'untested')])
    expect(all.map((s) => [s.kind, s.name, s.mark, s.full])).toEqual([
      ['account', 'Claude 예비', 'claude', false],
      ['account', 'Codex 회사', 'codex', false],
      ['agent', 'My e1', 'copilot', false],
      ['account', 'Claude 업무용', 'claude', true],
      ['account', 'Codex 개인', 'codex', true]
    ])
  })
  it('says how much of an account is used by the window that is fuller, and nothing it does not know', () => {
    const said = (session: number | null, weekly: number | null) => usedSaid(starters([account('a', 'A', session, weekly)], [])[0], ko)
    expect(said(36, 62)).toBe('주간 62%')
    expect(said(62, 62)).toBe('5시간 62%')
    expect(said(36, null)).toBe('5시간 36%')
    expect(said(100, 3)).toBe('사용 한도에 도달함')
    expect(said(null, null)).toBeNull()
    expect(usedSaid(copilot, ko)).toBeNull()
  })
})

describe('the Jobs that were drafted', () => {
  it('are those that never began and wait for no time, the newest first', () => {
    const job = (id: string, over: Partial<JobRow>): JobRow => ({ id, title: id, createdAt: '2026-12-30T01:00:00Z', outcome: 'pending', done: 0, total: 1, questionsOpen: 0, scheduled: false, ...over })
    const jobs = [job('old', {}), job('runs', { outcome: 'running' }), job('daily', { scheduled: true }), job('new', { createdAt: '2026-12-30T02:00:00Z' }), job('over', { outcome: 'completed' })]
    expect(draftsOf(jobs).map((j) => j.id)).toEqual(['new', 'old'])
  })
})

describe('what a session is started with', () => {
  it('is an account or an agent, never both, in a project, with the words as they were written', () => {
    expect(startArgs({ text: ' 테스트를\r\n고쳐 줘\u0007 ', who: claude, project: 'p1' })).toEqual({ account: 'acc_1', project: 'p1', prompt: '테스트를\n고쳐 줘' })
    expect(startArgs({ text: '/review', who: copilot, project: 'p1' })).toEqual({ agent: 'ext_1', project: 'p1', prompt: '/review' })
  })
  it('names the model that was chosen, of an account', () => {
    expect(startArgs({ text: 'x', who: claude, project: 'p1', model: 'sonnet' })).toEqual({ account: 'acc_1', project: 'p1', prompt: 'x', model: 'sonnet' })
    expect(startArgs({ text: 'x', who: claude, project: 'p1', model: null })).toEqual({ account: 'acc_1', project: 'p1', prompt: 'x' })
    expect(startArgs({ text: 'x', who: copilot, project: 'p1', model: 'sonnet' })).toEqual({ agent: 'ext_1', project: 'p1', prompt: 'x' })
  })
  it('is not enough without words, somebody, a project or a connection', () => {
    const whole = { text: 'x', who: claude, project: 'p1', live: true }
    expect(canStart(whole)).toBe(true)
    for (const less of [{ text: ' \n' }, { text: '\u0007' }, { text: 'x'.repeat(100_001) }, { who: null }, { project: null }, { live: false }]) expect(canStart({ ...whole, ...less }), JSON.stringify(less).slice(0, 40)).toBe(false)
  })
})

describe('starting', () => {
  const fake = () => {
    const ends: ((e: ChangeEnd) => void)[] = []
    const run = vi.fn((_id: string, _cmd: string, _args: Record<string, unknown>) => ({ id: `chg_${ends.length + 1}`, end: new Promise<ChangeEnd>((r) => void ends.push(r)) }))
    const heard = vi.fn()
    const starts = createStarts({ run })
    starts.onEnd(heard)
    return { ends, run, heard, starts }
  }
  it('is one at a time on a computer, until its end is known', async () => {
    const { ends, run, heard, starts } = fake()
    expect(starts.session('pc', { text: 'go', who: claude, project: 'p1' })).toBe(true)
    expect(starts.of('pc')).toEqual({ change: 'chg_1', what: 'session' })
    expect(starts.session('pc', { text: 'go', who: claude, project: 'p1' })).toBe(false)
    expect(starts.job('pc', 'job_1')).toBe(false)
    expect(starts.job('laptop', 'job_1')).toBe(true)
    expect(run.mock.calls).toEqual([['pc', 'sessions-create', { account: 'acc_1', project: 'p1', prompt: 'go' }], ['laptop', 'jobs-run', { id: 'job_1' }]])
    ends[0]({ at: 'done', body: { id: 'chat_9', kind: 'chat' } })
    ends[1]({ at: 'done', body: { id: 'run_9', jobId: 'job_1' } })
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2))
    expect(heard.mock.calls).toEqual([
      ['pc', { change: 'chg_1', what: 'session' }, { at: 'done', body: expect.anything() }, { to: '/talk/[computer]/[id]', id: 'chat_9' }],
      ['laptop', { change: 'chg_2', what: 'job', job: 'job_1' }, { at: 'done', body: expect.anything() }, { to: '/job/[computer]/[id]', id: 'job_1' }]
    ])
    expect(starts.of('pc')).toBeNull()
  })
  it('goes nowhere where the answer names no session', async () => {
    const { ends, heard, starts } = fake()
    starts.session('pc', { text: 'go', who: claude, project: 'p1' })
    ends[0]({ at: 'done', body: { answer: 'large' } })
    await vi.waitFor(() => expect(heard).toHaveBeenCalled())
    expect(heard.mock.calls[0][3]).toBeNull()
  })
  it('is never begun again by itself where the answer was lost', async () => {
    const { ends, run, heard, starts } = fake()
    starts.session('pc', { text: 'go', who: claude, project: 'p1' })
    ends[0]({ at: 'lost' })
    await vi.waitFor(() => expect(heard).toHaveBeenCalled())
    expect(run).toHaveBeenCalledTimes(1)
    expect(starts.of('pc')).toBeNull()
  })
  it('is not begun on a computer that is gone, nor heard of once it is', async () => {
    const gone = createStarts({ run: () => null })
    expect(gone.job('pc', 'job_1')).toBe(false)
    expect(gone.of('pc')).toBeNull()
    const { ends, heard, starts } = fake()
    starts.job('pc', 'job_1')
    starts.forget('pc')
    ends[0]({ at: 'lost' })
    await new Promise((r) => setTimeout(r))
    expect(heard).not.toHaveBeenCalled()
  })
  it('says what became of it where nothing began, or nobody can tell', () => {
    const said = (e: ChangeEnd, what: 'session' | 'job' = 'session') => startSaid(e, what, ko)
    expect(said({ at: 'done', body: {} })).toBeNull()
    expect(said({ at: 'not-landed' })).toEqual({ title: '시작하지 못했습니다', sub: '잠시 뒤에 다시 시도해 주세요.', good: false })
    expect(said({ at: 'refused', said: { say: 'unknown' }, body: {} })!.sub).toBe('PC에서 확인해 주세요.')
    expect(said({ at: 'refused', said: { say: 'not-now', why: 'folder-gone' }, body: {} })!.sub).toBe('작업 폴더가 없습니다')
    // An account, a project or a Job that went meanwhile
    expect(said({ at: 'refused', said: { say: 'gone' }, body: {} })!.sub).toBe('PC에서 확인해 주세요.')
    expect(said({ at: 'refused', said: { say: 'gone' }, body: {} }, 'job')!.sub).toBe('이 Job을 찾을 수 없습니다')
    expect(said({ at: 'lost' })).toEqual({ title: '시작됐는지 알 수 없습니다', sub: '세션 목록을 확인해 주세요.', good: false })
    expect(said({ at: 'lost' }, 'job')!.sub).toBe('Job의 상태를 확인해 주세요.')
  })
})
