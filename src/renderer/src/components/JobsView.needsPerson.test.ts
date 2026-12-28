// R3 gap 1 (2026-12-22 design): a Task whose worker waits on a person says so on its Jobs row, its Run's footer and its
// Run detail node, and is listed first even past the row limit
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { JobRow, JobTask } from '../../../core/types'
import { nodeMetaOf } from '../../../core/orchestration/nodeMeta'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) }) }))

const { JobsView, runRows } = await import('./JobsView')
const { TaskGlyph } = await import('./JobIcons')
const { nodeMetaText } = await import('./checkText')

const running = (id: string, over: Partial<JobTask> = {}): JobTask =>
  ({ id, title: `task ${id}`, status: 'dispatched', openGates: 0, provider: 'claude', startedAt: '2026-12-22T00:00:00.000Z', sessionId: `s_${id}`, ...over }) as JobTask
const row = (tasks: JobTask[]): JobRow =>
  ({ id: 'job_1', objective: 'o', outcome: 'running', done: 0, total: tasks.length, eventCount: 1, sharesProjectFolder: false, tasks }) as JobRow
const render = (runs: JobRow[]): string =>
  renderToStaticMarkup(
    React.createElement(JobsView, {
      snapshot: { runs, projectFolderBusy: false },
      hostGate: null,
      stall: null,
      hasProject: true,
      canOpenSession: () => true,
      onOpenSession: () => {},
      onOpenRun: () => {},
      onNewRun: () => {},
      onPauseRun: () => {},
      onResumeRun: () => {},
      onDeleteRun: () => {},
      onRestartCoordinator: () => {}
    })
  )

describe('a worker waiting on a person', () => {
  it('puts waiting Tasks first, past the row limit', () => {
    const tasks = [running('a'), running('b'), running('c'), running('d', { needsPerson: { kind: 'question' } })]
    expect(runRows(tasks, 3).map((t) => t.id)).toEqual(['d', 'a', 'b'])
  })

  it('draws the waiting label and glyph on the row', () => {
    const html = render([row([running('a', { needsPerson: { kind: 'question' } })])])
    expect(html).toContain('jobs.needsPerson.question')
    expect(html).toMatch(/jobs-task jobs-task--dispatched[^"]*"/)
    expect(html).toContain('<title>jobs.needsPerson.question</title>')
  })

  it('counts waiting Tasks in the run footer', () => {
    const html = render([row([running('a', { needsPerson: { kind: 'input' } }), running('b', { needsPerson: { kind: 'permission' } }), running('c')])])
    expect(html).toContain('jobs.needsPerson.count{&quot;n&quot;:2}')
  })

  it('says the wait on the Run detail node, with the glyph the node draws', () => {
    const task = running('a', { needsPerson: { kind: 'permission' } })
    expect(nodeMetaText(nodeMetaOf(task), ((k: string) => k) as never)).toBe('jobs.needsPerson.permission')
    const glyph = renderToStaticMarkup(React.createElement(TaskGlyph, { task }))
    expect(glyph).toContain('<title>jobs.needsPerson.permission</title>')
    expect(glyph).not.toContain('job-arc')
  })
})
