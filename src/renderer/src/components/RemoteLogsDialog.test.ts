// The window of a remote's logs (remote logs and diagnosis design §5.4), drawn to a string: what it says is here, what it
// does is lib/remoteLogs.ts.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { LogEntry } from '../../../core/diagnostics/types'
import type { LogViewState } from '../lib/remoteLogs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

import { createFinder } from '../lib/remoteLogs'
import { RemoteLogsView, copyText, searchOf, stillPinned } from './RemoteLogsDialog'

const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const L = 'settings.remote.logs.'
const entry = (name: string, group: LogEntry['group'], label: string | null = null, size = 2048): LogEntry => ({ name, group, label, size, at: '2026-12-26T10:00:00.000Z' })
const VIEW: LogViewState = {
  name: 'host',
  phase: 'ready',
  blocks: [{ id: 1, lines: [{ time: '12-26 14:03:21', text: 'Host: <b>failed</b> twice, failed' }, { time: null, text: '    at leave' }] }],
  atStart: false,
  loading: false,
  error: null
}
type Props = Parameters<typeof RemoteLogsView>[0]
const draw = (over: Partial<Props> = {}): string =>
  renderToStaticMarkup(
    React.createElement(RemoteLogsView, {
      name: 'build-box',
      logs: [entry('host', 'astera'), entry('host-stderr', 'astera'), entry('plugin:notes', 'plugin', 'notes'), entry('lsp:typescript-0a1b2c3d', 'lsp', 'typescript · promo')],
      listError: null,
      now: NOW,
      view: VIEW,
      query: '',
      search: null,
      hit: 0,
      onPick: () => {},
      onQuery: () => {},
      onStep: () => {},
      onCopy: () => {},
      onOlder: () => {},
      onClose: () => {},
      ...over
    })
  )
const has = (html: string, key: string, p?: Record<string, unknown>): boolean => html.includes((p ? `${key}${JSON.stringify(p)}` : key).replace(/"/g, '&quot;'))

describe('RemoteLogsView', () => {
  it('names the remote, and lists the logs by group with their size and when they were last written', () => {
    const html = draw()
    expect(has(html, `${L}window`, { name: 'build-box' })).toBe(true)
    for (const key of ['group.astera', 'group.plugin', 'group.lsp', 'name.host', 'name.host-stderr']) expect(has(html, L + key), key).toBe(true)
    expect(html).toContain('typescript · promo')
    expect(html).toContain('2 KB · 2시간 전')
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    // A group with no log has no heading
    expect(has(draw({ logs: [entry('host', 'astera')] }), `${L}group.plugin`)).toBe(false)
  })
  it('a log this version has no name for is shown by its own', () => {
    expect(draw({ logs: [entry('host', 'astera'), entry('newer-log', 'astera')] })).toContain('newer-log')
  })
  it('draws the lines as text, with the time apart', () => {
    const html = draw()
    expect(html).toContain('12-26 14:03:21')
    expect(html).toContain('&lt;b&gt;failed&lt;/b&gt;')
    expect(html).not.toContain('<b>failed')
  })
  it('offers what is before only while there is more, and says it is reading', () => {
    expect(has(draw(), `${L}older`)).toBe(true)
    expect(has(draw({ view: { ...VIEW, atStart: true } }), `${L}older`)).toBe(false)
    const loading = draw({ view: { ...VIEW, loading: true } })
    expect(has(loading, `${L}older`)).toBe(false)
    expect(has(loading, `${L}reading`)).toBe(true)
    expect(has(draw({ view: { ...VIEW, phase: 'reading', blocks: [] } }), `${L}reading`)).toBe(true)
    expect(has(draw({ view: null }), `${L}reading`)).toBe(true)
  })
  it('says when nothing was written', () => {
    expect(has(draw({ view: { ...VIEW, blocks: [], atStart: true } }), `${L}empty`)).toBe(true)
    expect(has(draw({ logs: [], view: null }), `${L}empty`)).toBe(true)
  })
  it('counts what the search found, marks each and the one it is at', () => {
    const search = (query: string): Props['search'] => ({ ...createFinder()(VIEW.blocks, query), length: query.length })
    const html = draw({ query: 'failed', search: search('failed'), hit: 1 })
    expect(has(html, `${L}hits`, { n: 2, i: 2 })).toBe(true)
    expect(html.match(/<mark/g)).toHaveLength(2)
    expect(html.match(/<mark class="is-current"/g)).toHaveLength(1)
    expect(html).toContain('&lt;b&gt;<mark>failed</mark>&lt;/b&gt; twice, <mark class="is-current">failed</mark>')
    expect(has(draw({ query: 'nope', search: search('nope') }), `${L}noHits`)).toBe(true)
    // Not said while the rest of the log is still being read for it
    const reading = draw({ query: 'nope', search: 'reading' })
    expect(has(reading, `${L}noHits`)).toBe(false)
    expect(has(reading, `${L}reading`)).toBe(true)
    const many = draw({ query: 'e', search: { ...createFinder(1)(VIEW.blocks, 'e'), length: 1 }, hit: 0 })
    expect(has(many, `${L}hits`, { n: '1+', i: 1 })).toBe(true)
    const none = draw()
    expect(has(none, `${L}noHits`)).toBe(false)
    expect(none).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*aria-label="${L}next"|<button[^>]*aria-label="${L}next"[^>]*disabled=""`))
  })
  it('a read that failed keeps the lines and says why above them; a list that failed says it alone', () => {
    const html = draw({ view: { ...VIEW, error: { code: 'RUNTIME_OFFLINE', message: 'gone' } } })
    expect(has(html, 'settings.remote.failed', { code: 'RUNTIME_OFFLINE', message: 'gone' })).toBe(true)
    expect(html).toContain('at leave')
    const bare = draw({ logs: null, view: null, listError: { code: 'FAILED', message: 'x' } })
    expect(has(bare, 'settings.remote.failed', { code: 'FAILED', message: 'x' })).toBe(true)
    expect(has(bare, `${L}reading`)).toBe(false)
  })
  it('a line still being written is drawn last', () => {
    const html = draw({ view: { ...VIEW, tail: { time: '12-26 14:03:22', text: 'half a li' } } })
    expect(html.indexOf('half a li')).toBeGreaterThan(html.indexOf('at leave'))
    expect(html).toContain('12-26 14:03:22')
  })
  it('a log that started again has a mark between the old lines and the new', () => {
    const html = draw({ view: { ...VIEW, blocks: [...VIEW.blocks, { id: 2, gap: true, lines: [{ time: null, text: 'new' }] }] } })
    expect(html.match(/remote-log-gap/g)).toHaveLength(1)
    expect(html.indexOf('remote-log-gap')).toBeGreaterThan(html.indexOf('at leave'))
    expect(html.indexOf('remote-log-gap')).toBeLessThan(html.indexOf('new</span>'))
  })
  it('is a dialog with its name, whose close button says so', () => {
    const html = draw()
    expect(html).toMatch(/role="dialog"[^>]*aria-modal="true"|aria-modal="true"[^>]*role="dialog"/)
    expect(html).toContain('aria-label="common.close"')
  })
})

// Final review I5 and minor 22: a search says what it found only once it is over, and only of the words in the field
describe('searchOf', () => {
  const find = createFinder()
  const ask = (over: Partial<Parameters<typeof searchOf>[0]> = {}): ReturnType<typeof searchOf> => searchOf({ typed: 'failed', query: 'failed', view: { ...VIEW, atStart: true }, blocks: VIEW.blocks, find, ...over })
  it('is over the whole log, or as much of it as there is to be had', () => {
    expect(ask()).toMatchObject({ length: 6, more: false, hits: [{ at: 9 }, { at: 27 }] })
    expect(ask({ view: { ...VIEW, atStart: false, error: { code: 'X', message: 'x' } } })).toMatchObject({ length: 6 })
  })
  it('is still reading before that, and while the words are being typed', () => {
    expect(ask({ view: { ...VIEW, atStart: false } })).toBe('reading')
    expect(ask({ view: { ...VIEW, atStart: false, loading: true } })).toBe('reading')
    expect(ask({ view: { ...VIEW, phase: 'reading', blocks: [], atStart: false } })).toBe('reading')
    expect(ask({ typed: 'faile' })).toBe('reading')
    expect(ask({ view: null })).toBe('reading')
  })
  it('is none with nothing typed', () => {
    expect(ask({ typed: '' })).toBeNull()
  })
})

describe('copyText', () => {
  it('takes what is selected in the log, else everything read', () => {
    expect(copyText('some words', VIEW)).toBe('some words')
    expect(copyText('', VIEW)).toBe('12-26 14:03:21 Host: <b>failed</b> twice, failed\n    at leave\n')
  })
})

// Seen in the real check: a block drawn for the first time is taller than the place kept for it, so the view that had been
// set to the bottom was a line or two short of it, and took itself for one a person had scrolled up
describe('stillPinned', () => {
  const at = (top: number, all = 1_000): { top: number; height: number; all: number } => ({ top, height: 200, all })
  it('stays at the bottom while the log grows under it, and lets go as soon as somebody scrolls up', () => {
    expect(stillPinned(true, 800, at(800))).toBe(true)
    expect(stillPinned(true, 800, at(800, 1_060))).toBe(true)
    expect(stillPinned(true, 800, at(780))).toBe(false)
    expect(stillPinned(false, 700, at(760))).toBe(false)
    expect(stillPinned(false, 700, at(797))).toBe(true)
  })
})

describe('the styles', () => {
  it('leave the drawing of blocks out of view to the browser', () => {
    const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')
    expect(css).toMatch(/\.remote-log-block \{[^}]*content-visibility: auto/)
    // Final review, minor 20: a flex row's parts are copied as a line each
    expect(css).not.toMatch(/\.remote-log-line \{[^}]*display: (?:flex|grid)/)
  })
})
