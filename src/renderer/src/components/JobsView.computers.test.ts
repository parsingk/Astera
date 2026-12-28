// Several-remotes design §17: the Jobs list says which computer each Task runs on and how it is there, for a Job that has
// others, and marks the Jobs another computer handed over.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { JobComputer, JobRow, JobTask, OrchSnapshot } from '../../../core/types'
import { JobsView } from './JobsView'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))

const task = (over: Partial<JobTask>): JobTask =>
  ({ id: 't1', title: 'Parser', status: 'dispatched', deps: [], openGates: 0, provider: 'codex', startedAt: new Date(Date.now() - 6 * 60_000).toISOString(), ...over }) as unknown as JobTask
const box = (over: Partial<JobComputer> = {}): JobComputer => ({ name: 'build-box', runtimeId: 'rt', ...over })
const view = (tasks: JobTask[], over: Partial<JobRow> = {}, props: Partial<React.ComponentProps<typeof JobsView>> = {}): string => {
  const run = { id: 'run_1', objective: 'o', outcome: 'running', done: 0, total: 1, eventCount: 1, sharesProjectFolder: false, tasks, ...over } as JobRow
  return renderToStaticMarkup(
    React.createElement(JobsView, {
      snapshot: { runs: [run], projectFolderBusy: false } as OrchSnapshot,
      hostGate: null, stall: null, hasProject: true, canOpenSession: () => false,
      onOpenSession: () => {}, onOpenRun: () => {}, onNewRun: () => {}, onPauseRun: () => {}, onResumeRun: () => {}, onDeleteRun: () => {}, onRestartCoordinator: () => {},
      ...props
    })
  ).replace(/&quot;/g, '"')
}
const lineOf = (html: string): string => html.match(/<span class="jobs-task-meta[^"]*"[^>]*>(.*?)<\/span>/)?.[1] ?? ''

describe('JobsView: the computer of each Task', () => {
  it('stands before the rest of the line', () => {
    expect(lineOf(view([task({ computer: box() })]))).toMatch(/^build-box · codex · 6:0\d$/)
    expect(lineOf(view([task({ computer: {} })]))).toMatch(/^jobs\.runtime\.local · codex · 6:0\d$/)
    expect(lineOf(view([task({})]))).toMatch(/^codex · 6:0\d$/)
    expect(lineOf(view([task({ computer: box(), needsPerson: { kind: 'input' } })]))).toMatch(/^build-box · jobs\.needsPerson\.input · codex · 6:0\d$/)
  })

  it('says the step in place of the agent, and since when it does not answer', () => {
    expect(lineOf(view([task({ computer: box({ step: { at: 'sending' } }) })]))).toBe('build-box · jobs.remote.step.sending')
    const lost = view([task({ computer: box({ step: { at: 'reviewing' }, lost: { at: new Date(Date.now() - 4 * 60_000 - 5_000).toISOString() } }) })])
    expect(lineOf(lost)).toBe('build-box · jobs.remote.lost · settings.remote.now.span.min{"n":4}')
    expect(lost).toContain('jobs-task-meta is-lost')
    expect(lost).toContain('<title>jobs.remote.lost</title>')
  })

  it('stands before what a Task asks, also when it is asked from there', () => {
    const gate = { id: 'g', question: 'Disk?' }
    expect(view([task({ status: 'blocked', provider: undefined, startedAt: undefined, computer: {}, gate, openGates: 1 } as never)])).toContain('<span>jobs.runtime.local · Disk?</span>')
    const there = view([task({ computer: box(), gate, openGates: 1 } as never)])
    expect(there).toContain('<span>build-box · Disk?</span>')
    // Its Run waits for a person as one with a blocked Task does
    expect(there.split('jobs-bar')[0]).toContain('<title>jobs.state.blocked</title>')
  })

  it('opens the session there, of a worker on another computer', () => {
    const on = task({ computer: box({ sessionId: 'ses_9' }) })
    expect(view([on], {}, { onOpenRemote: () => {} })).toContain('jobs-jump')
    // What this window shows of another computer’s own Jobs names computers it is not paired with
    expect(view([on])).not.toContain('jobs-jump')
    expect(view([task({ computer: box() })], {}, { onOpenRemote: () => {} })).not.toContain('jobs-jump')
  })

  it('marks a Job another computer handed over, and one that waits for it', () => {
    expect(view([task({})], { placed: true })).toContain('jobs.placed')
    expect(view([task({})])).not.toContain('jobs.placed')
    expect(view([task({})], { placed: true }, { awayRuns: ['run_1'] })).toContain('jobs.held.why.away')
    expect(view([task({})], { id: 'job_1', foldedRunId: 'run_1' }, { awayRuns: ['run_1'] })).toContain('jobs.held.why.away')
    expect(view([task({})], {}, { awayRuns: ['run_2'] })).not.toContain('jobs.held.why.away')
  })
})
