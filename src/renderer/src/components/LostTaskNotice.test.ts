import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { JobTask } from '../../../core/types'
import { LostTaskNotice, TaskComputerChips } from './LostTaskNotice'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))
const NOW = Date.parse('2026-12-28T05:10:00.000Z')
const task = (computer?: JobTask['computer']): JobTask => ({ id: 't1', title: 'Parser', status: 'dispatched', deps: [], openGates: 0, ...(computer ? { computer } : {}) }) as unknown as JobTask
const lost = { name: 'mac-mini', runtimeId: 'rt', lost: { at: '2026-12-28T05:06:00.000Z' }, movable: true as const }
const draw = (props: Partial<React.ComponentProps<typeof LostTaskNotice>>): string =>
  renderToStaticMarkup(React.createElement(LostTaskNotice, { task: task(lost), nowMs: NOW, ...props } as React.ComponentProps<typeof LostTaskNotice>)).replace(/&quot;/g, '"')

describe('LostTaskNotice', () => {
  it('says what became of the Task, when its computer was last heard of, and offers another one', () => {
    const html = draw({ onMove: () => {} })
    expect(html).toContain('role="status"')
    expect(html).toContain('jobs.remote.notice.lost{"name":"mac-mini"}')
    expect(html).toContain('jobs.remote.notice.lastSeen')
    expect(html).toMatch(/<button[^>]*>jobs\.remote\.move<\/button>/)
  })
  it('has no button where the Task cannot be moved, and a disabled one with why where it may not', () => {
    expect(draw({})).not.toContain('<button')
    expect(draw({ onMove: () => {}, disabledReason: 'read only' })).toMatch(/<button disabled="" title="read only"/)
  })
  it('is the way to another computer alone for a Task that stopped where it was', () => {
    const html = draw({ task: task({ movable: true }), onMove: () => {} })
    expect(html).toMatch(/^<button class="detail-move">jobs\.remote\.move<\/button>$/)
    expect(draw({ task: task({ movable: true }) })).toBe('')
  })
  it('is nothing for a Task whose computer answers, or of this one', () => {
    expect(draw({ task: task({ name: 'mac-mini', runtimeId: 'rt' }) })).toBe('')
    expect(draw({ task: task({}) })).toBe('')
    expect(draw({ task: task() })).toBe('')
  })
})

describe('TaskComputerChips', () => {
  const chips = (t: JobTask): string => renderToStaticMarkup(React.createElement(TaskComputerChips, { task: t }))
  it('names the computer and the agent there', () => {
    const html = chips(task({ name: 'mac-mini', runtimeId: 'rt', provider: 'claude', accounts: ['Home'] }))
    expect(html).toContain('>mac-mini</span>')
    expect(html).toContain('>Claude · Home</span>')
  })
  it('names this computer of a Job with others, and nothing of a Job without', () => {
    expect(chips(task({}))).toContain('>jobs.runtime.local</span>')
    expect(chips(task())).toBe('')
  })
})
