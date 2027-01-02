// The completion check plugin contract (plugin Phase 5 C3-C5, C10): the id a Task's check list names a plugin by, the
// input Astera asks with, the checks and cuts of an answer, and the text a repair request and a status message carry.
import { describe, it, expect } from 'vitest'
import type { OrchState } from './state'
import type { Task } from './types'
import {
  checkAnswerOf,
  checkInputOf,
  diagnosticLine,
  pluginCheckText,
  pluginIdOfCheck,
  skippedResult,
  skipReasonOf,
  CHECK_DIAGNOSTICS_MAX,
  CHECK_SUMMARY_MAX,
  judgeRevision,
  parseCheckIds,
  revisionMatches,
  spokenLimit,
  SKIPPED_PREFIX,
  type CheckDiagnostic,
  type CompletionCheckInput,
  type PluginCheckAnswer
} from './pluginChecks'
import type { CompletionCheckDiagnostic, CompletionCheckInput as SdkInput, CompletionCheckResult } from '../../../packages/plugin-sdk/src/index'

// Plugin Phase 5 C1: what the plugin SDK types a check to be asked and to answer is what the Host sends and takes
describe('the plugin SDK’s completion-check types', () => {
  it('are the shapes the Host sends and keeps', () => {
    // Each takes the other, and they name the same fields: an optional field on one side alone fails too
    type Keys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : false) : false
    type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? Keys<A, B> : false) : false
    // What a test failed with is of Astera's own reading of a report, not a plugin's to give
    const same: [Same<SdkInput, CompletionCheckInput>, Same<CompletionCheckDiagnostic, Omit<CheckDiagnostic, 'detail'>>, Same<CompletionCheckResult['status'], PluginCheckAnswer['status']>] = [true, true, true]
    expect(same).toEqual([true, true, true])
    // 5b final review M11: and the objects inside the input, field for field
    const nested: [Same<SdkInput['workspace'], CompletionCheckInput['workspace']>, Same<SdkInput['task'], CompletionCheckInput['task']>, Same<NonNullable<SdkInput['previous']>, NonNullable<CompletionCheckInput['previous']>>] = [true, true, true]
    expect(nested).toEqual([true, true, true])
    // A result the SDK types is one the Host keeps as it is
    const answer: CompletionCheckResult = {
      status: 'failed',
      summary: '1 leftover',
      diagnostics: [{ file: 'src/a.js', line: 2, message: 'adds console.log', severity: 'warning' }],
      externalUrl: 'https://ci.example/1'
    }
    expect(checkAnswerOf(answer)).toEqual(answer)
  })
})

describe('a plugin check id', () => {
  it('is plugin:<id>', () => {
    expect(pluginIdOfCheck('plugin:astera-debug')).toBe('astera-debug')
    expect(pluginIdOfCheck('npm-test')).toBeNull()
    expect(pluginIdOfCheck('plugin:')).toBeNull()
  })
})

// Universal agents Task 20 (fix round 1): tasks add and tasks delegate read `--validate` with this one parser
describe('a --validate list', () => {
  it('is the comma separated check ids, trimmed, in order', () => {
    expect(parseCheckIds('unit, plugin:lint ,e2e')).toEqual({ ok: true, ids: ['unit', 'plugin:lint', 'e2e'] })
    expect(parseCheckIds('unit')).toEqual({ ok: true, ids: ['unit'] })
  })
  it('refuses no value, an empty entry and github:ci, which the GitHub lifecycle adds itself', () => {
    for (const raw of [undefined, true, '', '   ', 3]) expect(parseCheckIds(raw), String(raw)).toEqual({ ok: false, error: expect.stringMatching(/^--validate needs a value: /) })
    for (const raw of ['unit,', ',unit', 'unit,,lint', 'unit, ,lint']) expect(parseCheckIds(raw), raw).toEqual({ ok: false, error: '--validate must not contain an empty entry' })
    for (const raw of ['github:ci', 'unit,github:ci']) expect(parseCheckIds(raw), raw).toEqual({ ok: false, error: "github:ci is the GitHub lifecycle's own check; Astera adds it" })
  })
})

describe('a plugin’s answer (C5)', () => {
  it('keeps a well-formed answer', () => {
    const answer = {
      status: 'failed',
      summary: '2 leftovers',
      diagnostics: [{ file: 'a.js', line: 3, message: 'adds console.log', severity: 'error' }],
      externalUrl: 'https://ci.example/1'
    }
    expect(checkAnswerOf(answer)).toEqual(answer)
  })

  it('says the status word for an absent or blank summary', () => {
    expect(checkAnswerOf({ status: 'passed' })).toEqual({ status: 'passed', summary: 'passed' })
    expect(checkAnswerOf({ status: 'failed', summary: '  ' })).toEqual({ status: 'failed', summary: 'failed' })
  })

  it('cuts the summary, the message and the file, and drops what is not a line, a severity or a link', () => {
    const r = checkAnswerOf({
      status: 'failed',
      summary: 'x'.repeat(5000),
      externalUrl: 'javascript:alert(1)',
      diagnostics: [
        { message: 'm'.repeat(5000), file: 'f'.repeat(900), line: 0, severity: 'fatal' },
        { message: 'b', line: '12' },
        { message: 'c', line: 1.5 },
        { message: 'd', file: 7, line: 4 }
      ]
    })
    expect(r.status).toBe('failed')
    expect(r.summary.length).toBeLessThanOrEqual(1000)
    expect(r.externalUrl).toBeUndefined()
    expect(r.diagnostics![0].message.length).toBeLessThanOrEqual(1000)
    expect(r.diagnostics![0].file!.length).toBeLessThanOrEqual(500)
    expect(r.diagnostics![0]).not.toHaveProperty('line')
    expect(r.diagnostics![0]).not.toHaveProperty('severity')
    expect(r.diagnostics!.slice(1)).toEqual([{ message: 'b' }, { message: 'c' }, { message: 'd', line: 4 }])
  })

  it('drops a link longer than 2,048 characters rather than cutting it', () => {
    expect(checkAnswerOf({ status: 'passed', externalUrl: `https://x.example/${'a'.repeat(2100)}` })).not.toHaveProperty('externalUrl')
    expect(checkAnswerOf({ status: 'passed', externalUrl: 'http://x.example/r' }).externalUrl).toBe('http://x.example/r')
  })

  // 5d (performance review H1): 20 findings are kept, the count says how many there were, and the summary is the plugin's
  it('keeps the first 20 diagnostics and counts them all', () => {
    const r = checkAnswerOf({ status: 'failed', summary: 'many', diagnostics: Array.from({ length: 150 }, (_, i) => ({ message: `m${i}` })) })
    expect(CHECK_DIAGNOSTICS_MAX).toBe(20)
    expect(r.diagnostics).toHaveLength(20)
    expect(r.diagnostics?.[19].message).toBe('m19')
    expect(r.diagnosticsTotal).toBe(150)
    expect(r.summary).toBe('many')
    const few = checkAnswerOf({ status: 'failed', summary: 'few', diagnostics: Array.from({ length: 20 }, () => ({ message: 'm' })) })
    expect(few.diagnostics).toHaveLength(20)
    expect(few).not.toHaveProperty('diagnosticsTotal')
  })

  // 5d: a plugin with thousands of findings sends 20 and says how many, rather than sending them all to be cut
  it('takes the count a plugin gives when it is more than it sent, and ignores one that is not a count', () => {
    const twenty = Array.from({ length: 20 }, () => ({ message: 'm' }))
    expect(checkAnswerOf({ status: 'failed', diagnostics: twenty, diagnosticsTotal: 10_000 }).diagnosticsTotal).toBe(10_000)
    expect(checkAnswerOf({ status: 'failed', diagnostics: twenty, diagnosticsTotal: 5 })).not.toHaveProperty('diagnosticsTotal')
    expect(checkAnswerOf({ status: 'failed', diagnostics: twenty, diagnosticsTotal: 30.5 })).not.toHaveProperty('diagnosticsTotal')
    expect(checkAnswerOf({ status: 'failed', diagnostics: twenty, diagnosticsTotal: '30' })).not.toHaveProperty('diagnosticsTotal')
    expect(checkAnswerOf({ status: 'failed', summary: 'none listed', diagnosticsTotal: 4 }).diagnosticsTotal).toBe(4)
  })

  it('leaves out an empty list of diagnostics', () => {
    expect(checkAnswerOf({ status: 'passed', diagnostics: [] })).toEqual({ status: 'passed', summary: 'passed' })
  })

  it('turns an answer of the wrong shape into error, saying why', () => {
    const wrong: unknown[] = [
      null,
      'passed',
      [],
      { status: 'ok' },
      { status: 'failed', summary: 3 },
      { status: 'failed', diagnostics: {} },
      { status: 'failed', diagnostics: [{ file: 'a' }] },
      { status: 'failed', diagnostics: [{ message: '  ' }] },
      { status: 'failed', diagnostics: ['x'] }
    ]
    for (const raw of wrong) {
      const r = checkAnswerOf(raw)
      expect(r.status).toBe('error')
      expect(r.summary).toMatch(/^the plugin answered with something that is not a check result: /)
    }
  })
})

describe('the text a repair request and a status message carry (C10)', () => {
  it('is the summary, the first 20 findings as file:line message, and the link', () => {
    const text = pluginCheckText({
      configId: 'plugin:d',
      name: 'Debug leftovers',
      status: 'failed',
      summary: '22 leftovers',
      externalUrl: 'https://x.example/r',
      diagnostics: Array.from({ length: 22 }, (_, i) => ({ file: 'src/a.js', line: i + 1, message: 'adds console.log' }))
    })!
    const lines = text.split('\n')
    expect(lines[0]).toBe('22 leftovers')
    expect(lines[1]).toBe('src/a.js:1 adds console.log')
    expect(lines[20]).toBe('src/a.js:20 adds console.log')
    expect(lines[21]).toBe('… 2 more finding(s)')
    expect(lines.at(-1)).toBe('Details: https://x.example/r')
  })

  // 5d: the Host keeps 20; the count says how many more the plugin found
  it('counts the findings the Host did not keep', () => {
    const text = pluginCheckText({
      configId: 'plugin:d',
      name: 'Debug leftovers',
      status: 'failed',
      summary: '150 leftovers',
      diagnostics: Array.from({ length: 20 }, (_, i) => ({ file: 'src/a.js', line: i + 1, message: 'adds console.log' })),
      diagnosticsTotal: 150
    })!
    expect(text.split('\n').at(-1)).toBe('… 130 more finding(s)')
  })

  it('is the summary alone when there is nothing else', () => {
    expect(pluginCheckText({ configId: 'plugin:d', name: 'D', status: 'error', summary: 'service down' })).toBe('service down')
  })

  it('is null for a command check', () => {
    expect(pluginCheckText({ configId: 'npm-test', name: 'Tests', status: 'failed', exitCode: 1, outputTail: 'boom' })).toBeNull()
  })

  it('names a file without a line, a finding without a file, and a warning', () => {
    expect(diagnosticLine({ file: 'a.js', message: 'm' })).toBe('a.js m')
    expect(diagnosticLine({ message: 'm' })).toBe('m')
    expect(diagnosticLine({ file: 'a.js', line: 2, message: 'm', severity: 'warning' })).toBe('a.js:2 warning: m')
  })
})

describe('the input (C3)', () => {
  const task = { id: 't1', runId: 'run1', title: 'Fix it' } as Task
  it('names the Job, the Run, the Task, the folder and the commits the Task worked between', () => {
    const s = {
      jobs: [{ id: 'job1', projectId: 'prj1', cwd: 'P' }],
      runs: [{ id: 'run1', jobId: 'job1', git: { base: 'r0' } }],
      tasks: [task],
      dispatches: [
        { id: 'd2', taskId: 't1', startedAt: '2026-10-14T02:00:00Z', cwd: 'W', repair: 'check-failure', git: { base: 'h1', head: 'h2' } },
        { id: 'd1', taskId: 't1', startedAt: '2026-10-14T01:00:00Z', cwd: 'W', git: { base: 'b1', head: 'h1' } },
        { id: 'r1', taskId: 't1', startedAt: '2026-10-14T03:00:00Z', cwd: 'W', review: true, git: { base: 'z', head: 'z' } },
        { id: 'o1', taskId: 'other', startedAt: '2026-10-14T00:00:00Z', cwd: 'W', git: { base: 'o', head: 'o' } }
      ]
    } as unknown as OrchState
    expect(checkInputOf(s, task, 'W')).toEqual({
      projectId: 'prj1',
      jobId: 'job1',
      runId: 'run1',
      taskId: 't1',
      task: { title: 'Fix it' },
      workspace: { root: 'W', base: 'b1', head: 'h2' }
    })
  })

  it('falls back to the Run’s base, and leaves out what it does not know', () => {
    const s = { jobs: [{ id: 'job1', cwd: 'P' }], runs: [{ id: 'run1', jobId: 'job1', git: { base: 'r0' } }], tasks: [task], dispatches: [] } as unknown as OrchState
    const input = checkInputOf(s, task, 'P')
    expect(input.workspace).toEqual({ root: 'P', base: 'r0' })
    expect(input).not.toHaveProperty('projectId')
  })
})

// Plugin Phase 5c: a screen says "skipped" in its own words, then the reason the record keeps
describe('a skipped check’s reason', () => {
  it('skipReasonOf gives the reason a skipped check could not be made, without the record’s English words', () => {
    const skipped = skippedResult({ configId: 'plugin:d', name: 'D', status: 'error', summary: 'astera-d is stopped' })
    expect(skipped.summary).toBe(`${SKIPPED_PREFIX}astera-d is stopped`)
    expect(skipReasonOf(skipped.summary)).toBe('astera-d is stopped')
    expect(skipReasonOf('a summary of its own')).toBe('a summary of its own')
    expect(skipReasonOf(undefined)).toBeUndefined()
  })
})

// PE-B part 2: a check that reads a result computed elsewhere says it is not ready, that it cannot tell, and which
// commit its answer is about; a result for another commit, or for a folder holding uncommitted work, never passes
describe('pending, unknown and revision (PE-B part 2)', () => {
  const WRONG = 'the plugin answered with something that is not a check result: '

  it('takes pending with its hint and state, and unknown', () => {
    expect(checkAnswerOf({ status: 'pending', retryAfterSeconds: 30, state: 's' })).toEqual({ status: 'pending', summary: 'pending', retryAfterSeconds: 30, state: 's' })
    expect(checkAnswerOf({ status: 'unknown' })).toEqual({ status: 'unknown', summary: 'unknown' })
    expect(checkAnswerOf({ status: 'great' }).summary).toBe(`${WRONG}status must be passed, failed, error, pending or unknown`)
  })

  it('keeps a hint within 5 to 120 seconds, ignores one that is no number, and reads it for pending only', () => {
    const hint = (v: unknown) => checkAnswerOf({ status: 'pending', retryAfterSeconds: v }).retryAfterSeconds
    expect([1, 0, -3, 500, 7.5, 120, 5].map(hint)).toEqual([5, 5, 5, 120, 7.5, 120, 5])
    for (const v of [NaN, Infinity, '30', null]) {
      expect(hint(v), String(v)).toBeUndefined()
      expect(checkAnswerOf({ status: 'pending', retryAfterSeconds: v }).status).toBe('pending')
    }
    expect(checkAnswerOf({ status: 'passed', retryAfterSeconds: 30, state: 's' })).toEqual({ status: 'passed', summary: 'passed' })
  })

  it('keeps a revision as given when it is 7 to 64 hex digits, and refuses any other', () => {
    expect(checkAnswerOf({ status: 'passed', revision: 'ABC1234' })).toEqual({ status: 'passed', summary: 'passed', revision: 'ABC1234' })
    expect(checkAnswerOf({ status: 'passed', revision: 'a'.repeat(64) }).revision).toBe('a'.repeat(64))
    for (const v of ['abc12', 'g'.repeat(10), 'a'.repeat(65), 123, ''])
      expect(checkAnswerOf({ status: 'passed', revision: v }), String(v)).toEqual({ status: 'error', summary: `${WRONG}revision must be a commit: 7 to 64 hex digits` })
  })

  it('keeps a state of up to 2,000 characters whole, and refuses a longer one or one that is not text', () => {
    expect(checkAnswerOf({ status: 'pending', state: 'x'.repeat(2000) }).state).toHaveLength(2000)
    for (const v of ['x'.repeat(2001), {}])
      expect(checkAnswerOf({ status: 'pending', state: v }).summary).toBe(`${WRONG}state must be text of at most 2,000 characters`)
  })

  // The app reads again what the Host already read (main/host/pluginChecksRoute.ts)
  it('reads its own answer back unchanged', () => {
    for (const raw of [{ status: 'pending', retryAfterSeconds: 1, state: 's' }, { status: 'unknown', revision: 'ABC1234', summary: 'x' }]) {
      const once = checkAnswerOf(raw)
      expect(checkAnswerOf(once)).toEqual(once)
    }
  })

  it('says a limit in minutes when it is whole minutes, else in seconds', () => {
    expect([30 * 60_000, 90_000, 1200].map(spokenLimit)).toEqual(['30 minutes', '90 s', '1.2 s'])
  })

  describe('judgeRevision', () => {
    const H = 'def5678' + '0'.repeat(33)
    const R = 'abc1234' + '0'.repeat(33)
    const clean = { head: H, clean: true }

    it('leaves an answer naming no revision as it is, whatever the folder', () => {
      for (const folder of [clean, { head: null, clean: null }, { head: H, clean: false }]) expect(judgeRevision({ status: 'passed', summary: 'ok' }, folder)).toEqual({ status: 'passed', summary: 'ok' })
    })

    it('leaves a pass for the folder’s clean commit, named whole, as a prefix or in capitals', () => {
      for (const revision of [H, 'def5678', 'DEF5678', H.toUpperCase()]) expect(judgeRevision({ status: 'passed', summary: 'ok', revision }, clean)).toEqual({ status: 'passed', summary: 'ok', revision })
    })

    it('makes a pass or a failure for another commit unknown, keeping its link and none of its findings', () => {
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: R }, clean)).toEqual({
        status: 'unknown',
        summary: "the result is for abc1234, and this Task's work is at def5678 (the plugin said: passed)",
        revision: R,
        revisionNotHead: true
      })
      const failed = judgeRevision(
        { status: 'failed', summary: '3 issues', revision: R, diagnostics: [{ message: 'm' }], diagnosticsTotal: 3, externalUrl: 'https://sonar.example/1' },
        clean
      )
      expect(failed).toEqual({ status: 'unknown', summary: "the result is for abc1234, and this Task's work is at def5678 (the plugin said: 3 issues)", revision: R, revisionNotHead: true, externalUrl: 'https://sonar.example/1' })
    })

    it('marks not-HEAD only for another commit, not for a folder it could not read or one with changes in no commit', () => {
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: H }, { head: H, clean: false })).not.toHaveProperty('revisionNotHead')
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: R }, { head: null, clean: null })).not.toHaveProperty('revisionNotHead')
    })

    it('makes a pass for the folder’s commit unknown while the folder holds changes in no commit', () => {
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: H }, { head: H, clean: false }).summary).toBe(
        'the folder holds changes that are in no commit, so a result for def5678 does not cover them (the plugin said: passed)'
      )
    })

    it('makes a revision unknown when the folder’s commit or its changes could not be read', () => {
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: R }, { head: null, clean: null })).toMatchObject({
        status: 'unknown',
        summary: "Astera could not read the folder's commit to compare abc1234 with (the plugin said: passed)"
      })
      expect(judgeRevision({ status: 'passed', summary: 'passed', revision: H }, { head: H, clean: null })).toMatchObject({
        status: 'unknown',
        summary: 'Astera could not read whether the folder holds changes in no commit, so a result for def5678 cannot be trusted (the plugin said: passed)'
      })
    })

    it('never judges pending, error or unknown', () => {
      for (const status of ['pending', 'error', 'unknown'] as const) expect(judgeRevision({ status, summary: 's', revision: R }, clean)).toEqual({ status, summary: 's', revision: R })
    })

    it('keeps its words within the summary limit', () => {
      expect(judgeRevision({ status: 'passed', summary: 'x'.repeat(CHECK_SUMMARY_MAX), revision: R }, clean).summary.length).toBeLessThanOrEqual(CHECK_SUMMARY_MAX)
    })
  })
})

// PE-B part 2 final review m11: one rule for whether a revision is a commit, shared by the Host and the judgement
describe('revisionMatches', () => {
  it('matches the commit whole or as a prefix of at least 7, in any case', () => {
    const H = 'def5678' + '0'.repeat(33)
    expect(revisionMatches('def5678', H)).toBe(true)
    expect(revisionMatches('DEF5678', H.toUpperCase())).toBe(true)
    expect(revisionMatches(H, H)).toBe(true)
    expect(revisionMatches('abc1234', H)).toBe(false)
    expect(revisionMatches('def5678', null)).toBe(false)
  })
})
