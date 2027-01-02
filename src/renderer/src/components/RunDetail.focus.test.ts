// IDE-04: the list of what needs the person opens a Job's detail by keys alone, so the detail keeps the keyboard as every
// other dialog does (lib/dialogFocus.ts). Before, the focus was on nothing and only the pointer could close it.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const focus = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('../lib/dialogFocus', () => ({ useDialogFocus: (...a: unknown[]) => void focus.calls.push(a) }))
vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }))
const { RunDetail } = await import('./RunDetail')

describe('RunDetail: the keyboard', () => {
  it('has the focus from its close button on, and closes on Escape', () => {
    const onClose = vi.fn()
    renderToStaticMarkup(
      React.createElement(RunDetail, {
        run: { id: 'run_1', objective: 'o', outcome: 'running', done: 0, total: 0, eventCount: 0, sharesProjectFolder: false, tasks: [] } as never,
        projectPath: 'D:/p', runId: 'run_1', reviewOn: false, detail: null, door: { readOnlyReason: null } as never,
        canOpenSession: () => false, onOpenSession: () => {}, onOpenMedia: () => {}, onOpenTaskMedia: () => {}, onShowOlderJournal: () => {}, onClose
      })
    )
    const [, open, o] = focus.calls[0] as [unknown, boolean, { first: (d: { querySelector: (s: string) => unknown }) => unknown; onClose: () => void }]
    expect(open).toBe(true)
    expect(o.first({ querySelector: (s) => s })).toBe('.detail-x')
    o.onClose()
    expect(onClose).toHaveBeenCalledOnce()
  })
})
