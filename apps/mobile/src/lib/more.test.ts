import { describe, expect, it, vi } from 'vitest'
import type { ChangeEnd, Said, TaskResult } from '../../../../packages/mobile-client/src'
import { ASK_WHYS, RECHECK_WHYS } from '../../../../packages/mobile-client/src/says'
import { REVISION_INSTRUCTION_MAX } from '../../../../src/core/orchestration/types'
import { sayIn } from '../words'
import { createDrafts } from './drafts'
import { canAsk, draftOf, footOf, MORE_MAX, moreSaid, sendBack, whyNot, type TaskAct } from './more'

const ko = sayIn('ko')
const result = (over: Partial<TaskResult> = {}): TaskResult => ({
  runId: 'run_1', title: 't', status: 'completed', revision: 1, checks: [{ id: 'test', name: 'test', status: 'passed', failures: [], more: 0, output: false }], review: null, findings: [], report: null,
  commit: { changed: false }, next: { ask: true, recheck: true }, ...over
})
const all = (): Said | null => null
const none = (...cmds: string[]) => (cmd: string): Said | null => (cmds.includes(cmd) ? { say: 'not-allowed' } : null)

describe('why finished work cannot be sent back', () => {
  const said = (ask: TaskResult['next']['ask'], may = all) => whyNot('ask', { ask, recheck: true }, may, ko)
  it('is one sentence, and none where it can', () => {
    expect(said(true)).toBeNull()
    expect(ASK_WHYS.map((w) => said(w)!.said)).toEqual([
      '이미 프로젝트에 합친 작업입니다', '이미 GitHub에 올린 작업입니다', '다음 Task가 이미 이 결과를 이어받았습니다', '작업 폴더가 없습니다', '이 Job을 맡은 세션이 꺼져 있습니다',
      '아직 끝나지 않은 작업입니다', '같은 폴더에서 다른 작업을 하고 있습니다', '취소한 작업입니다', '더 이상 이어서 요청할 수 없는 작업입니다'
    ])
    expect(said('unknown')).toEqual({ said: '지금은 이어서 요청할 수 없습니다', sub: 'PC에서 확인해 주세요.', anew: false })
  })
  it('offers to start anew where the work is out of reach, and this phone may start', () => {
    expect(ASK_WHYS.filter((w) => said(w)!.anew)).toEqual(['merged', 'github', 'folder-gone'])
    expect(ASK_WHYS.filter((w) => said(w, none('sessions-create'))!.anew)).toEqual([])
  })
  it('is what this phone was not given, unless the work is out of reach anyway', () => {
    expect(said(true, none('tasks-revise'))).toEqual({ said: '이 기기에서는 답장할 수 없습니다', sub: 'PC의 설정 › 모바일에서 켤 수 있습니다', anew: false })
    expect(said('merged', none('tasks-revise'))).toEqual({ said: '이미 프로젝트에 합친 작업입니다', anew: true })
  })
})

describe('why it cannot be checked again', () => {
  const said = (recheck: TaskResult['next']['recheck'], may = all) => whyNot('recheck', { ask: true, recheck }, may, ko)
  it('is one sentence, and none where it can', () => {
    expect(said(true)).toBeNull()
    expect(RECHECK_WHYS.map((w) => said(w)!.said)).toEqual([
      '아직 끝나지 않은 작업입니다', '같은 폴더에서 다른 작업을 하고 있습니다', '검사할 항목이 없습니다', '작업 폴더가 없습니다', '다른 컴퓨터에서 한 작업입니다', '이미 GitHub에 올린 작업입니다'
    ])
    expect(said(true, none('tasks-recheck'))).toEqual({ said: '이 기기에서는 다시 검사할 수 없습니다', sub: 'PC의 설정 › 모바일에서 켤 수 있습니다', anew: false })
  })
})

describe('the foot of a result', () => {
  const foot = (over: Partial<TaskResult>, may = all) => {
    const { acts, why } = footOf(result(over), may, ko)
    return [acts.map(({ act, main }) => `${act}${main ? ' first' : ''}`).join(', '), why?.said ?? null]
  }
  const failed: Partial<TaskResult> = { status: 'failed', checks: [{ id: 'test', name: 'test', status: 'failed', failures: [], more: 0, output: true }] }
  it.each<[string, Partial<TaskResult>, string, string | null]>([
    ['all passed: more can be asked for', {}, 'ask', null],
    ['a check failed', failed, 'ask first, recheck', null],
    ['turned down by a review, its checks as they were', { status: 'failed', review: { verdict: 'changes-requested', blocking: 1 } }, 'ask first', null],
    ['the code changed since', { commit: { changed: true } }, 'recheck first', null],
    ['the code changed since, and it has no checks to run', { commit: { changed: true }, next: { ask: true, recheck: 'no-checks' } }, 'ask first', null],
    ['merged', { next: { ask: 'merged', recheck: true } }, '', '이미 프로젝트에 합친 작업입니다'],
    ['merged with a check that failed', { ...failed, next: { ask: 'merged', recheck: true } }, 'recheck', '이미 프로젝트에 합친 작업입니다'],
    ['changed, and out of reach', { commit: { changed: true }, next: { ask: 'folder-gone', recheck: 'folder-gone' } }, '', '작업 폴더가 없습니다'],
    ['being checked again', { recheck: { at: '2026-12-30T05:41:00Z' } }, '', null],
    ['under way', { status: 'dispatched', next: { ask: 'not-over', recheck: 'not-over' } }, '', null]
  ])('%s', (_, over, acts, why) => expect(foot(over)).toEqual([acts, why]))
  it('has no button this phone was not given', () => {
    expect(foot(failed, none('tasks-recheck'))).toEqual(['ask first', null])
    expect(foot(failed, none('tasks-revise'))).toEqual(['recheck', '이 기기에서는 답장할 수 없습니다'])
    expect(foot({ commit: { changed: true } }, none('tasks-recheck'))).toEqual(['ask first', null])
    expect(foot({ commit: { changed: true } }, none('tasks-recheck', 'tasks-revise'))).toEqual(['', '이 기기에서는 다시 검사할 수 없습니다'])
  })
})

describe('asking for more', () => {
  const fake = (end: ChangeEnd) => {
    const run = vi.fn((_cmd: string, _args: Record<string, unknown>) => ({ id: 'c1', end: Promise.resolve(end) }))
    const drafts = createDrafts()
    drafts.set('pc', draftOf('t1'), ' 투명한 PNG는\r\n그대로 둬 줘\u0007 ')
    return { run, drafts, computer: { runtimeId: 'pc', run }, left: () => drafts.get('pc', draftOf('t1')) }
  }
  it('sends the words once, and lets the draft go when they arrived', async () => {
    const f = fake({ at: 'done', body: { taskId: 't1', revision: 2 } })
    f.drafts.set('pc', draftOf('t2'), 'another')
    expect((await sendBack(f.computer, 't1', f.left(), f.drafts)).at).toBe('done')
    expect(f.run.mock.calls).toEqual([['tasks-revise', { task: 't1', instruction: '투명한 PNG는\n그대로 둬 줘' }]])
    expect([f.left(), f.drafts.get('pc', draftOf('t2'))]).toEqual(['', 'another'])
  })
  it.each<ChangeEnd>([{ at: 'lost' }, { at: 'not-landed' }, { at: 'not-sent' }, { at: 'refused', said: { say: 'not-now', why: 'merged' }, body: {} }])('keeps them where they did not, or nobody can tell, and sends nothing again: $at', async (end) => {
    const f = fake(end)
    await sendBack(f.computer, 't1', f.left(), f.drafts)
    expect(f.run).toHaveBeenCalledTimes(1)
    expect(f.left()).not.toBe('')
  })
  it('needs words, no more of them than the computer takes, and a connection', () => {
    expect(MORE_MAX).toBe(REVISION_INSTRUCTION_MAX)
    expect([canAsk('x', true), canAsk('x'.repeat(MORE_MAX), true)]).toEqual([true, true])
    expect([canAsk(' \n\u0007', true), canAsk('x'.repeat(MORE_MAX + 1), true), canAsk('x', false)]).toEqual([false, false, false])
  })
})

describe('what became of it', () => {
  const said = (end: ChangeEnd, act: TaskAct = 'ask') => moreSaid(end, act, ko)
  const refused = (s: Said): ChangeEnd => ({ at: 'refused', said: s, body: {} })
  it('is not said where it came to pass', () => expect(said({ at: 'done', body: {} })).toBeNull())
  it('is the reason that came meanwhile, and the sheet has nothing more to do', () => {
    expect(said(refused({ say: 'not-now', why: 'merged' }))).toEqual({ title: '요청을 보내지 못했습니다', sub: '이미 프로젝트에 합친 작업입니다', good: false, over: true })
    expect(said(refused({ say: 'not-now', why: 'no-checks' }), 'recheck')).toEqual({ title: '다시 검사하지 못했습니다', sub: '검사할 항목이 없습니다', good: false, over: true })
    expect(said(refused({ say: 'gone' }))).toMatchObject({ sub: '이 Task를 찾을 수 없습니다', over: true })
  })
  it('is that nobody can tell, where the answer was lost', () => {
    expect(said({ at: 'lost' })).toEqual({ title: '전달됐는지 알 수 없습니다', sub: '작업이 이어지는지 확인해 주세요.\n쓴 글은 남아 있습니다.', good: false, over: true })
    expect(said({ at: 'lost' }, 'recheck')).toMatchObject({ sub: '검사를 시작했는지 확인해 주세요.' })
  })
  it('leaves the words to be sent again where nothing was done', () => {
    expect(said({ at: 'not-landed' })).toEqual({ title: '요청을 보내지 못했습니다', sub: '잠시 뒤에 다시 시도해 주세요.', good: false, over: false })
    expect(said(refused({ say: 'busy' }))).toMatchObject({ over: false })
    expect(said(refused({ say: 'not-allowed' }))).toMatchObject({ sub: 'PC의 설정 › 모바일에서 이 기기의 권한을 확인해 주세요', over: false })
  })
})
