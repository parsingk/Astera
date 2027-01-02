import { describe, expect, it } from 'vitest'
import type { CheckRow, FilesRead, Finding, TaskResult, TaskRow } from '../../../../packages/mobile-client/src'
import { CATALOGS, sayIn } from '../words'
import { checkSaid, commitSaid, commitsOf, failuresOf, filesSaid, findingsOf, headline, isEarly, locationOf, opens, restOf, reviewLine, severityOf, shownOf, underHeadline } from './result'

const ko = sayIn('ko')
const check = (id: string, status: CheckRow['status'], over: Partial<CheckRow> = {}): CheckRow => ({ id, name: id, status, failures: [], more: 0, output: false, ...over })
const result = (over: Partial<TaskResult> = {}): TaskResult => ({
  runId: 'run_1', title: '오류 형식 정하기', status: 'completed', revision: 1, checks: [check('test', 'passed'), check('types', 'passed')], review: null, findings: [], report: null,
  commit: { changed: false }, next: { ask: true, recheck: true }, ...over
})
const failed = check('test', 'failed', { tests: { passed: 5, failed: 2, skipped: 0 }, failures: [{ name: 'a' }, { name: 'b' }] })
const said = (r: TaskResult): string => {
  const { mark, key, params } = headline(r)
  return `${mark}: ${ko(key, params)}`
}

describe('what a result says first', () => {
  it.each([
    ['all passed', {}, 'done: 모두 통과했습니다'],
    ['only a review, which approved', { checks: [], review: { verdict: 'approved', blocking: 0 } }, 'done: 모두 통과했습니다'],
    ['tests that failed', { status: 'failed', checks: [failed, check('types', 'not-run')] }, 'fail: 테스트 2개가 실패했습니다'],
    ['a check that failed with no report of its tests', { status: 'failed', checks: [check('types', 'failed')] }, 'fail: 검사를 통과하지 못했습니다'],
    ['a check that failed though none of its tests did', { status: 'failed', checks: [check('test', 'failed', { tests: { passed: 9, failed: 0, skipped: 0 } })] }, 'fail: 검사를 통과하지 못했습니다'],
    ['a check that was not done in time', { status: 'failed', checks: [check('types', 'timed-out')] }, 'fail: 검사 시간이 초과되었습니다'],
    ['a check that could not be made', { status: 'failed', checks: [check('types', 'error')] }, 'fail: 검사를 실행하지 못했습니다'],
    ['code that changed since', { commit: { checked: 'a', now: 'b', changed: true } }, 'ask: 다시 검사해야 합니다'],
    ['code that changed since a check failed', { status: 'failed', checks: [failed], commit: { checked: 'a', now: 'b', changed: true } }, 'ask: 다시 검사해야 합니다'],
    ['checks that run again', { recheck: { at: '2026-12-30T05:41:00Z' }, commit: { changed: true } }, 'run: 다시 검사하고 있습니다'],
    ['turned down by a review', { status: 'failed', review: { verdict: 'changes-requested', blocking: 1 } }, 'fail: 검토를 통과하지 못했습니다'],
    ['nothing was checked', { checks: [] }, 'none: 검사하지 않은 작업입니다'],
    ['nothing was told by a review', { checks: [], review: { verdict: 'unknown', blocking: 0 } }, 'none: 검토 결과를 알 수 없습니다'],
    ['checks that passed, and a review that told nothing', { review: { verdict: 'unknown', blocking: 0 } }, 'none: 검토 결과를 알 수 없습니다'],
    ['a check a person let go, and a review that told nothing', { checks: [check('test', 'failed', { skipped: true })], review: { verdict: 'unknown', blocking: 0 } }, 'none: 건너뛴 검사가 있습니다'],
    ['checks that never ran', { checks: [check('test', 'not-run')] }, 'none: 검사하지 않은 작업입니다'],
    ['a check a person let go', { checks: [check('test', 'failed', { skipped: true }), check('types', 'passed')] }, 'none: 건너뛴 검사가 있습니다'],
    ['work that failed with nothing to check', { status: 'failed', checks: [] }, 'fail: 작업을 끝내지 못했습니다'],
    ['work that failed though its checks passed', { status: 'failed' }, 'fail: 작업을 끝내지 못했습니다'],
    ['a state nobody here knows', { status: 'unknown' }, 'none: 상태를 알 수 없음']
  ] as const)('%s', (_, over, want) => expect(said(result(over as Partial<TaskResult>))).toBe(want))

  it.each([
    ['dispatched', 'run: 작업하고 있습니다'],
    ['validating', 'run: 검사하고 있습니다'],
    ['reviewing', 'run: 다른 에이전트가 검토하고 있습니다'],
    ['blocked', 'ask: 응답을 기다리고 있습니다'],
    ['ready', 'pause: 아직 시작하지 않았습니다'],
    ['pending', 'pause: 아직 시작하지 않았습니다']
  ] as const)('work under way is not said by the last round: %s', (status, want) => {
    expect(said(result({ status, checks: [failed] }))).toBe(want)
    expect(said(result({ status, commit: { changed: true } }))).toBe(want)
  })

  it('is what Astera saw, whatever the agent reports', () => {
    const checks = [failed]
    expect(headline(result({ status: 'failed', checks, report: 'All tests pass.' }))).toEqual(headline(result({ status: 'failed', checks })))
    expect(said(result({ checks: [], report: 'All 40 tests pass.' }))).toBe('none: 검사하지 않은 작업입니다')
  })

  it('counts one test as one', () => {
    const one = { ...failed, tests: { passed: 5, failed: 1, skipped: 0 } }
    const { key, params } = headline(result({ status: 'failed', checks: [one] }))
    expect(sayIn('en')(key, params)).toBe('1 test failed')
    expect(ko(key, params)).toBe('테스트 1개가 실패했습니다')
  })
})

describe('what a result says under that', () => {
  const NOW = new Date(2026, 11, 30, 14, 50).getTime()
  const at = (h: number, m: number): string => new Date(2026, 11, 30, h, m).toISOString()
  const said = (over: Partial<TaskResult>): string => underHeadline(result({ agent: 'codex', startedAt: at(14, 0), ...over }), NOW, 'ko', ko)
  it('says who worked on it and for how long', () => {
    expect(said({ endedAt: at(14, 31) })).toBe('Codex, 31분')
    expect(said({ endedAt: at(14, 31), agent: undefined })).toBe('31분')
    expect(said({})).toBe('Codex')
    expect(said({ status: 'dispatched' })).toBe('Codex, 50분')
    expect(said({ status: 'ready', startedAt: undefined })).toBe('Codex')
  })
  it('says why it has to be checked again, and since when it is', () => {
    expect(said({ endedAt: at(14, 31), commit: { changed: true } })).toBe('검사한 뒤 코드가 바뀌었습니다')
    expect(said({ endedAt: at(14, 31), commit: { changed: true }, recheck: { at: at(14, 41) } })).toBe('오후 2:41에 시작')
  })
})

describe('a Task that opens', () => {
  const task = (over: Partial<TaskRow>): TaskRow => ({ id: 't', title: 't', status: 'completed', working: false, added: false, ...over })
  it.each([
    ['completed', true],
    ['failed', true],
    ['pending', false],
    ['ready', false],
    ['dispatched', false],
    ['validating', false],
    ['reviewing', false],
    ['blocked', false],
    ['unknown', false]
  ] as const)('%s: %s', (status, want) => {
    expect(opens(task({ status }), false)).toBe(want)
    // One that was sent back has what it came to before
    expect(opens(task({ status, checks: { passed: 1, total: 2 } }), false)).toBe(true)
    expect(opens(task({ status, checks: { passed: 1, total: 2 } }), true)).toBe(false)
  })
  it('is not the one Astera added for GitHub, which has no result', () => expect(opens(task({ added: true }), false)).toBe(false))
})

describe('the checks of a result', () => {
  it('lists the tests that failed apart from the other checks, which stay', () => {
    const r = result({ status: 'failed', checks: [check('types', 'passed'), { ...failed, more: 3, output: true }, check('lint', 'not-run')] })
    expect(failuresOf(r)).toEqual({ check: r.checks[1], tests: true })
    expect(restOf(r).map((c) => c.id)).toEqual(['types', 'lint'])
  })

  it('lists what a check found that has no tests as what it found', () => {
    const r = result({ status: 'failed', checks: [check('lint', 'failed', { failures: [{ name: 'unused', file: 'a.ts', line: 3 }] })] })
    expect(failuresOf(r)?.tests).toBe(false)
  })

  it('has one that failed with nothing to list first among all', () => {
    const r = result({ status: 'failed', checks: [check('test', 'passed'), check('types', 'failed'), check('lint', 'not-run')] })
    expect(failuresOf(r)).toBeNull()
    expect(restOf(r).map((c) => c.id)).toEqual(['types', 'test', 'lint'])
  })

  it('lists nothing as failed that a person let go, that is out of date or that runs again', () => {
    const checks = [failed]
    for (const over of [{ checks: [{ ...failed, skipped: true as const }] }, { checks, commit: { changed: true } }, { checks, recheck: { at: '' } }, { checks, status: 'dispatched' as const }]) {
      expect(failuresOf(result(over))).toBeNull()
      expect(restOf(result(over))).toHaveLength(1)
    }
  })

  it.each([
    [check('a', 'passed'), 'good: 통과'],
    [check('a', 'passed', { tests: { passed: 8, failed: 0, skipped: 1 } }), 'good: 8개 통과'],
    [check('a', 'passed', { tests: { passed: 0, failed: 0, skipped: 0 } }), 'good: 통과'],
    [check('a', 'failed'), 'bad: 실패'],
    [failed, 'bad: 2개 실패'],
    [check('a', 'timed-out'), 'bad: 시간 초과'],
    [check('a', 'error'), 'bad: 실행하지 못함'],
    [check('a', 'not-run'), 'dim: 실행 안 함'],
    [check('a', 'failed', { skipped: true }), 'dim: 건너뜀']
  ] as const)('says each: %#', (c, want) => {
    const { ink, said } = checkSaid(c as CheckRow, ko)
    expect(`${ink}: ${said}`).toBe(want)
  })
})

describe('the commit of a result', () => {
  it.each([
    [{ checked: '4f2a9c1d', now: '4f2a9c1d', changed: false }, ['현재 커밋 ', '4f2a9c1', ' 기준']],
    // It was merged and its folder is gone
    [{ checked: '4f2a9c1d', changed: false }, ['검사한 커밋 ', '4f2a9c1', '']],
    // Not the same, and nobody can say that it is because somebody changed it
    [{ checked: '4f2a9c1d', now: '9b1c7de0', changed: false }, ['검사한 커밋 ', '4f2a9c1', '']],
    [{ now: '9b1c7de0', changed: false }, null],
    [{ changed: false }, null]
  ] as const)('%j', (commit, want) => expect(commitSaid(commit, ko)).toEqual(want))
})

describe('what a review said, over its findings', () => {
  it.each([
    ['approved', 'done: 검토를 통과했습니다'],
    ['changes-requested', 'fail: 검토를 통과하지 못했습니다'],
    ['unknown', 'none: 검토 결과를 알 수 없습니다']
  ] as const)('%s', (verdict, want) => {
    const { mark, key } = reviewLine({ verdict, blocking: 0 })
    expect(`${mark}: ${ko(key)}`).toBe(want)
  })
})

describe('the commits of a result whose code changed since', () => {
  it('are the one its checks ran on and the one it is at', () => {
    expect(commitsOf({ checked: '7d10b3e4', now: 'c58e2f41', changed: true })).toEqual([['result.commit.then', '7d10b3e4'], ['result.commit.now', 'c58e2f41']])
  })
  it('is the first alone where only edits nobody committed came since, or it is not known where it is', () => {
    for (const now of ['7d10b3e4', undefined]) expect(commitsOf({ checked: '7d10b3e4', now, changed: true })).toEqual([['result.commit.then', '7d10b3e4']])
  })
})

describe('the changed files of a result', () => {
  const read = (over: Partial<FilesRead> = {}): FilesRead => ({ files: [{ id: '1', path: 'a', status: 'modified', added: 80, removed: 25, binary: false }, { id: '2', path: 'b.png', status: 'added', binary: true }], total: 2, ...over })
  it('counts them and their lines', () => expect(filesSaid(read(), result(), ko)).toEqual({ title: '변경된 파일 2개', lines: { added: 80, removed: 25 }, opens: true }))
  it('counts no lines where the list was cut', () => expect(filesSaid(read({ total: 2_100 }), result(), ko)).toEqual({ title: '변경된 파일 2100개', opens: true }))
  it.each([
    [{ files: [], total: 0 }, {}, { title: '변경된 파일 없음', opens: false }],
    [{ files: [], total: 0, none: 'not-recorded' }, {}, { title: '변경된 파일', sub: '변경 기록이 없습니다', opens: false }],
    [{ files: [], total: 0, none: 'git-failed' }, {}, { title: '변경된 파일', sub: 'PC에서 변경 내용을 읽지 못했습니다', opens: false }],
    [{ files: [], total: 0, none: 'not-recorded' }, { computer: 'build-box', status: 'dispatched' }, { title: '변경된 파일', sub: 'build-box에서 작업이 끝나면 볼 수 있습니다', opens: false }],
    [{ files: [], total: 0, none: 'not-recorded' }, { computer: 'build-box' }, { title: '변경된 파일', sub: '변경 기록이 없습니다', opens: false }]
  ] as const)('%#', (f, over, want) => expect(filesSaid(read(f as Partial<FilesRead>), result(over as Partial<TaskResult>), ko)).toEqual(want))
})

describe('the files of work that goes on', () => {
  const none = { files: [], total: 0, none: 'not-recorded' } as const
  it('are not missing yet: the computer writes down where an attempt began once it has', () => {
    expect(isEarly(none, result({ status: 'dispatched' }))).toBe(true)
    expect(isEarly(none, result())).toBe(false)
    expect(isEarly({ ...none, none: 'git-failed' }, result({ status: 'dispatched' }))).toBe(false)
    expect(isEarly({ files: [], total: 0 }, result({ status: 'dispatched' }))).toBe(false)
    // Those of another computer come when it is over, which is said
    expect(isEarly(none, result({ status: 'dispatched', computer: 'build-box' }))).toBe(false)
  })
})

describe('the findings of a review', () => {
  const finding = (id: string, over: Partial<Finding> = {}): Finding => ({ id, title: id, text: id, blocking: false, severity: 'medium', ...over })
  it('has those that block first, the gravest on top', () => {
    const all = [finding('a', { severity: 'low' }), finding('b', { blocking: true, severity: 'high' }), finding('c', { severity: 'info' }), finding('d', { blocking: true, severity: 'critical' }), finding('e')]
    const { must, other } = findingsOf(all)
    expect([must.map((f) => f.id), other.map((f) => f.id)]).toEqual([['d', 'b'], ['e', 'a', 'c']])
  })
  it('names how grave each is', () => {
    expect((['critical', 'high', 'medium', 'low', 'info'] as const).map((s) => { const { ink, key } = severityOf[s]; return `${ink}: ${CATALOGS.ko[key]}` })).toEqual(['bad: 심각', 'bad: 높음', 'warn: 보통', 'dim: 낮음', 'dim: 참고'])
  })
  it('leads to its file where that was changed', () => {
    const files = [{ id: 'f1', path: 'src/coupon/use.ts', status: 'modified', binary: false }] as const
    expect(locationOf(finding('a', { file: 'src/coupon/use.ts', line: 58 }), files)).toEqual({ said: 'src/coupon/use.ts:58', file: 'f1' })
    expect(locationOf(finding('a', { file: './src\\coupon\\use.ts' }), files)).toEqual({ said: 'src/coupon/use.ts', file: 'f1' })
    expect(locationOf(finding('a', { file: 'src/other.ts', line: 3 }), files)).toEqual({ said: 'src/other.ts:3' })
    expect(locationOf(finding('a'), files)).toBeNull()
  })
})

describe('what is read again while a Task is worked on', () => {
  const read = { value: 1 }
  const missed = { problem: { say: 'not-reached' } }
  it('stays as it was where a later reading failed, since another comes', () => {
    expect(shownOf(missed, read, false)).toBe(read)
    expect(shownOf(missed, null, false)).toBe(missed)
    expect(shownOf(null, read, false)).toBe(read)
    expect(shownOf({ value: 2 }, read, false)).toEqual({ value: 2 })
  })
  it('says so of a Task that is over, and reads nothing yet where nothing was read', () => {
    expect(shownOf(missed, read, true)).toBe(missed)
    expect(shownOf(null, null, true)).toBeNull()
  })
})
