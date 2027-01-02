// Several-remotes design §17: a Run's detail says which computer each Task runs on and how it is there. Rendered on the
// server, so nothing is chosen: the notice of a lost Task has its own test (LostTaskNotice.test.ts).
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { JobComputer, JobEvent, JobRow, JobTask, RunDetail as RunDetailData } from '../../../core/types'
import { RunDetail, eventLabelOf, startedSummary } from './RunDetail'
import { computersText } from './computerText'

const t = ((key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)) as never
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))

const AT = '2026-12-28T05:00:00.000Z'
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString()
const box = (over: Partial<JobComputer> = {}): JobComputer => ({ name: 'build-box', runtimeId: 'rt', ...over })
const task = (id: string, over: Partial<JobTask>): JobTask => ({ id, title: id, status: 'dispatched', deps: [], openGates: 0, ...over }) as unknown as JobTask
const event = (over: Partial<JobEvent>): JobEvent => ({ at: AT, kind: 'dispatch-started', sourceId: 'd1', summary: '', ...over })

const draw = (tasks: JobTask[], events: JobEvent[] = [], props: Partial<React.ComponentProps<typeof RunDetail>> = {}): string => {
  const run = { id: 'run_1', objective: 'o', outcome: 'running', done: 0, total: tasks.length, eventCount: 1, sharesProjectFolder: false, computers: 3, tasks } as unknown as JobRow
  return renderToStaticMarkup(
    React.createElement(RunDetail, {
      run, projectPath: 'D:/p', runId: 'run_1', reviewOn: false,
      detail: { events, layers: [tasks.map((x) => x.id)], deps: {}, cyclic: [] } as unknown as RunDetailData,
      door: { readOnlyReason: null } as never,
      canOpenSession: () => false, onOpenSession: () => {}, onOpenMedia: () => {}, onOpenTaskMedia: () => {}, onShowOlderJournal: () => {}, onClose: () => {},
      ...props
    })
  ).replace(/&quot;/g, '"')
}
const metas = (html: string): string[] => [...html.matchAll(/<span class="detail-node-meta">(.*?)<\/span>/g)].map((m) => m[1])

describe('RunDetail: the computers of a Run', () => {
  it('has the computer first in each node, before what is done with it there', () => {
    const html = draw([
      task('a', { status: 'completed', computer: {} }),
      task('b', { provider: 'codex', computer: box() }),
      task('c', { computer: box({ step: { at: 'checking', done: 2, of: 3 } }) }),
      task('d', { computer: box({ name: 'mac-mini', lost: { at: ago(4) } }) }),
      task('e', { provider: 'claude' })
    ])
    expect(metas(html)).toEqual(['jobs.runtime.local', 'build-box · codex', 'build-box · jobs.remote.step.checking{"done":2,"of":3}', 'mac-mini · jobs.remote.lost', 'claude'])
    expect(html.match(/detail-node--dispatched is-lost/g)).toHaveLength(1)
  })

  it('says in the head how many computers there are and how long it is under way', () => {
    const html = draw([task('a', { computer: {} })], [event({ at: ago(12) }), event({ at: ago(3), sourceId: 'd2' })])
    expect(html).toContain('jobs.computers{"n":3} · settings.remote.now.span.min{"n":12}')
    expect(computersText({ computers: 2, outcome: 'completed' }, [event({ at: ago(12) })], Date.now(), t)).toBe('jobs.computers{"n":2}')
    expect(computersText({ computers: 2, outcome: 'running' }, null, Date.now(), t)).toBe('jobs.computers{"n":2}')
  })

  it('opens the session there, for this computer’s own Jobs, and the question asked from there', () => {
    const on = [task('a', { provider: 'claude', computer: box({ sessionId: 'ses_9' }), gate: { id: 'g', question: 'Disk?' } as never, openGates: 1 })]
    const html = draw(on, [], { onOpenRemote: () => {} })
    expect(html).toContain('detail-node-jump')
    expect(html).toContain('aria-label="jobs.node.answer"')
    expect(draw(on)).not.toContain('detail-node-jump')
  })

  it('has the button of its computers once one is paired, and not for a Job another computer made', () => {
    const one = [task('a', {})]
    const alone = { run: { id: 'run_1', jobId: 'job_1', objective: 'o', outcome: 'running', done: 0, total: 1, eventCount: 1, sharesProjectFolder: false, tasks: one } as unknown as JobRow }
    const button = />jobs\.computers\.title<\/button>/
    expect(draw(one, [], alone)).not.toMatch(button)
    expect(draw(one, [], { ...alone, paired: true })).toMatch(button)
    // It has others already: they may be taken away though nothing is paired any more
    expect(draw(one)).toMatch(button)
    expect(draw(one, [], { run: { ...alone.run, placed: true }, paired: true })).not.toMatch(button)
    expect(draw(one, [], { ...alone, paired: true, door: { readOnlyReason: null, runtimeId: 'rt' } as never })).not.toMatch(button)
  })

  it('has lines of its own for what happened with a computer', () => {
    expect(startedSummary(event({ computer: 'mac-mini', commits: 3 }), t)).toBe('mac-mini · jobs.event.commitsSent{"count":3}')
    expect(startedSummary(event({ computer: 'mac-mini' }), t)).toBe('mac-mini')
    expect(eventLabelOf(event({ kind: 'remote-fetched', commits: 2 }), t)).toBe('jobs.event.remoteFetched{"count":2}')
    expect(eventLabelOf(event({ kind: 'remote-moved', moved: { from: 'mac-mini' } }), t)).toBe('jobs.event.remoteMoved{"from":"mac-mini","to":"jobs.runtime.local"}')
    const html = draw([], [event({ kind: 'remote-lost', summary: 'mac-mini', computer: 'mac-mini' }), event({ kind: 'remote-back', summary: 'mac-mini' })])
    expect(html).toContain('<b class="is-lost">jobs.event.remoteLost</b>')
    expect(html).toContain('<b>jobs.event.remoteBack</b>')
    expect(html).toContain('<div class="detail-summary" title="mac-mini">mac-mini</div>')
  })
})
