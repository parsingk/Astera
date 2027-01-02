import { describe, expect, it } from 'vitest'
import type { TaskNext as CoreNext } from '../../../src/core/orchestration/taskNext'
import { diffRead, filesRead, outputRead, taskResult, type TaskNext } from './result'

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
// The computer's reasons are named here again, since this package may not import them; none may be missing
const same: { ask: Same<TaskNext['ask'], CoreNext['ask'] | 'unknown'>; recheck: Same<TaskNext['recheck'], CoreNext['recheck'] | 'unknown'> } = { ask: true, recheck: true }

const answer = (task: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  jobId: 'job_1', runId: 'run_1', taskId: 'task_1', revision: 1, status: 'failed', taskStatus: 'failed', report: { text: 'All tests pass.', untrusted: true },
  observed: { changedPaths: [], checks: [], checkedCommit: 'aaa', currentCommit: 'bbb', changedSinceChecks: true },
  limitations: ['words in English'], refs: {}, project: 'p1', next: { ask: true, recheck: 'folder-gone' },
  task: { id: 'task_1', title: 'Smaller pictures', status: 'failed', agent: 'codex', startedAt: '1', endedAt: '2', ...task }, ...over
})

describe('what a Task came to', () => {
  it('is its row, its checks, its commit and what may be done next', () => {
    expect(same).toEqual({ ask: true, recheck: true })
    const checks = [
      { configId: 'c1', name: 'Tests', status: 'failed', exitCode: 1, tests: { passed: 3, failed: 2, skipped: 1 }, outputTailLength: 80, diagnosticsTotal: 5,
        diagnostics: [{ file: 'a.test.ts', line: 42, message: 'keeps a picture', detail: 'expected 1 to be 2' }, { message: 'another' }] },
      { configId: 'c2', name: 'Types', status: 'not-run' },
      { configId: 'c3', name: 'Lint', status: 'not-run', skipped: true },
      { configId: 'plugin:x', name: 'Scan', status: 'error', unknown: true, summary: 'nobody knows' }
    ]
    expect(taskResult(answer({ checks }))).toEqual({
      runId: 'run_1', projectId: 'p1', title: 'Smaller pictures', status: 'failed', revision: 1, agent: 'codex', startedAt: '1', endedAt: '2',
      checks: [
        { id: 'c1', name: 'Tests', status: 'failed', exitCode: 1, tests: { passed: 3, failed: 2, skipped: 1 }, output: true, more: 3,
          failures: [{ file: 'a.test.ts', line: 42, name: 'keeps a picture', detail: 'expected 1 to be 2' }, { name: 'another' }] },
        { id: 'c2', name: 'Types', status: 'not-run', output: false, more: 0, failures: [] },
        { id: 'c3', name: 'Lint', status: 'not-run', skipped: true, output: false, more: 0, failures: [] },
        { id: 'plugin:x', name: 'Scan', status: 'error', summary: 'nobody knows', output: false, more: 0, failures: [] }
      ],
      review: null, findings: [], report: 'All tests pass.', commit: { checked: 'aaa', now: 'bbb', changed: true }, next: { ask: true, recheck: 'folder-gone' }
    })
  })
  it('names its reviewer as the row does, and by the result’s own word where another computer had it reviewed', () => {
    const review = { reviewer: 'acc_1', verdict: 'changes-requested', blocking: 1, revision: 1, sameAgent: false }
    const issue = { id: 'i1', severity: 'high', blocking: true, title: 'Used twice', description: 'Two at once.', file: 'use.ts', line: 58 }
    const of = (task: Record<string, unknown>, over: Record<string, unknown> = {}) => taskResult(answer({ reviewIssues: [issue], ...task }, { observed: { review }, ...over }))
    expect(of({ reviewedBy: { agent: 'Copilot', mark: 'copilot' } })).toMatchObject({
      review: { agent: 'Copilot', mark: 'copilot', verdict: 'changes-requested', blocking: 1 },
      findings: [{ id: 'i1', title: 'Used twice', text: 'Two at once.', blocking: true, severity: 'high', file: 'use.ts', line: 58 }]
    })
    expect(of({}, { computer: 'build-box', observed: { review: { ...review, reviewer: 'codex' } } })).toMatchObject({ computer: 'build-box', review: { agent: 'codex' } })
    // An account's id is no name
    expect(of({})?.review).toEqual({ verdict: 'changes-requested', blocking: 1 })
    expect(of({}, { observed: { review: { ...review, verdict: 'something new' } } })?.review?.verdict).toBe('unknown')
  })
  it('says that it is checked again, or could not be', () => {
    expect(taskResult(answer({ recheck: { at: '3' } }))).toMatchObject({ recheck: { at: '3' } })
    expect(taskResult(answer({ recheckFailed: 'its folder is gone' }))).toMatchObject({ recheckFailed: 'its folder is gone' })
  })
  it('offers nothing where it does not know the reason, or was given none', () => {
    expect(taskResult(answer({}, { next: { ask: 'a new reason', recheck: 7 } }))?.next).toEqual({ ask: 'unknown', recheck: 'unknown' })
    expect(taskResult(answer({}, { next: undefined }))?.next).toEqual({ ask: 'unknown', recheck: 'unknown' })
  })
  it('leaves out what it cannot read, and is null without a Task', () => {
    const odd = taskResult(answer({ status: 'asleep', checks: [7, { name: 'no id' }, { configId: 'c', name: 'C', status: 'odd', diagnostics: [{ line: 1 }, 'x'], tests: { passed: 'x' } }], reviewIssues: 'x' }, { report: null, observed: 'x' }))
    expect(odd).toMatchObject({ status: 'unknown', checks: [{ id: 'c', status: 'error', failures: [], more: 0 }], findings: [], report: null, commit: { changed: false }, review: null })
    expect(odd?.checks).toHaveLength(1)
    expect(odd?.checks[0]).not.toHaveProperty('tests')
    for (const b of [null, [], 'x', {}, answer({}, { task: null }), answer({ title: 4 }), answer({}, { runId: 4 })]) expect(taskResult(b)).toBeNull()
  })
})

describe('changed files, a diff and an output', () => {
  const file = { id: 'f1', path: 'a b.ts', status: 'modified', additions: 2, deletions: 1 }
  it('are the files git saw, or why there are none', () => {
    const files = [file, { id: 'f2', path: 'new.png', oldPath: 'old.png', status: 'renamed', binary: true }, { id: 'f3', path: 'x', status: 'typechange' }, { path: 'no id' }]
    expect(filesRead({ runId: 'r', reported: ['said.ts'], git: { files, live: false, total: 250 } })).toEqual({
      files: [
        { id: 'f1', path: 'a b.ts', status: 'modified', added: 2, removed: 1, binary: false },
        { id: 'f2', path: 'new.png', from: 'old.png', status: 'renamed', binary: true },
        { id: 'f3', path: 'x', status: 'modified', binary: false }
      ],
      total: 250
    })
    expect(filesRead({ runId: 'r', reported: ['said.ts'], git: null, unavailable: 'not-recorded' })).toEqual({ files: [], total: 0, none: 'not-recorded' })
    expect(filesRead({ runId: 'r', git: null, unavailable: 'a new reason' })).toEqual({ files: [], total: 0, none: 'git-failed' })
    for (const b of [null, [], { git: 'x' }, { git: { files: 'x' } }]) expect(filesRead(b)).toBeNull()
  })
  it('are the patch of one file, and whether it was cut', () => {
    expect(diffRead({ file, diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: true, range: {} })).toEqual({ file: { id: 'f1', path: 'a b.ts', status: 'modified', added: 2, removed: 1, binary: false }, patch: '@@ -1 +1 @@\n-a\n+b\n', cut: true })
    expect(diffRead({ file, diff: '' })).toMatchObject({ patch: '', cut: false })
    for (const b of [null, { file }, { diff: 'x' }, { file: { id: 'f' }, diff: 'x' }]) expect(diffRead(b)).toBeNull()
  })
  it('are the words a check printed', () => {
    expect(outputRead({ check: 'c1', total: 3, offset: 0, text: 'bad' })).toBe('bad')
    for (const b of [null, 'bad', { text: 4 }]) expect(outputRead(b)).toBeNull()
  })
})
