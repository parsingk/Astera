import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Computer } from '../../../core/orchestration/computers'
import type { ComputerRow } from '../lib/jobComputers'
import { elements } from '../lib/testHooks'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key) })
}))
const { ComputersField } = await import('./ComputersField')

const row = (name: string, offers: Partial<Computer> | null, chosen = false): ComputerRow => ({
  runtimeId: `rt_${name}`, name, chosen, offers: offers && ({ runtimeId: `rt_${name}`, name, accounts: [], checks: [], ...offers } as Computer)
})
const ROWS = [
  row('build-box', { state: 'ready', project: { id: 'p', name: 'promo', path: '~/work/promo' } }),
  row('render-01', { state: 'no-repo' }),
  row('lab', { state: 'offline' }),
  row('slow', null)
]
const field = (rows: ComputerRow[], picked: string[], onPick = (_ids: string[]): void => {}) => ComputersField({ computers: { here: true, rows }, picked, onPick })
const lines = (rows: ComputerRow[], picked = ['here']): string[] =>
  [...renderToStaticMarkup(field(rows, picked)).replace(/&quot;/g, '"').matchAll(/<label class="job-computer">.*?<\/label>/g)].map((m) => m[0])

describe('ComputersField', () => {
  it('says where each computer has the repository, or what it is short of, and lets only a ready one be ticked', () => {
    const [here, box, none, off, slow] = lines(ROWS)
    expect(here).toContain('checked=""')
    expect(here).toContain('jobs.runtime.local')
    expect(box).toContain('~/work/promo')
    expect(box).not.toContain('disabled')
    expect(none).toContain('disabled=""')
    expect(none).toContain('jobs.remote.why.project')
    expect(off).toContain('disabled=""')
    expect(off).toContain('jobs.computers.offline')
    expect(off).toContain('status-dot off')
    // Asked, and not answered yet
    expect(slow).toContain('disabled=""')
    expect(slow).toContain('loading-spinner')
    expect(slow).toContain('jobs.computers.reading')
  })

  it('lets one the Job has be left out though it does not answer', () => {
    const [, lost, asked] = lines([row('mac', { state: 'offline' }, true), row('slow', null, true)], ['here', 'rt_mac'])
    expect(lost).toContain('checked=""')
    expect(lost).not.toContain('disabled')
    expect(asked).not.toContain('disabled')
  })

  it('asks for one when none is ticked', () => {
    const html = (picked: string[]) => renderToStaticMarkup(field(ROWS, picked))
    expect(html([])).toContain('jobs.computers.none')
    expect(html(['here'])).not.toContain('jobs.computers.none')
  })

  it('hands on what is ticked', () => {
    const onPick = vi.fn()
    const boxes = elements(field(ROWS, ['here'], onPick)).filter((el) => typeof el.type === 'function')
    ;(boxes[1].props.onChange as (on: boolean) => void)(true)
    ;(boxes[0].props.onChange as (on: boolean) => void)(false)
    expect(onPick.mock.calls).toEqual([[['here', 'rt_build-box']], [[]]])
  })
})
