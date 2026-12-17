// Plugin results in tabs: the sidebar holds the environment, the history and the collections, and a request opens in a
// tab of its own. lib/tabs.js says where the page is, which request a tab is of, and what the tab keeps.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { tabs, request } = loadUi(['lib/request.js', 'lib/tabs.js']) as {
  tabs: {
    placeOf(ctx: unknown): { view: string; what: Record<string, unknown> | null }
    keyOf(what: Record<string, unknown>): string
    titleOf(draft: { method: string; url: string }): string
    kept(what: Record<string, unknown>, draft: Record<string, unknown>, changed: boolean): Record<string, unknown>
  }
  request: { emptyDraft(): Record<string, unknown> }
}
const tab = (data: unknown): unknown => ({ view: 'tab', tab: { key: 'k', data } })

describe('where the HTTP client’s page is drawn', () => {
  it('reads the sidebar, a request’s tab, and the whole panel', () => {
    expect(tabs.placeOf({ view: 'sidebar' })).toEqual({ view: 'side', what: null })
    for (const what of [{ kind: 'new', id: 'a' }, { kind: 'history', id: 'a' }, { kind: 'saved', collection: 'c', request: 'r' }]) expect(tabs.placeOf(tab(what))).toEqual({ view: 'tab', what })
    // The panel's own tab, an older Astera, and data that names no request
    for (const ctx of [null, {}, { view: 'tab' }, tab(null), tab({ kind: 'new' }), tab({ kind: 'saved', collection: 'c' }), tab({ kind: 'toString', id: 'a' })]) expect(tabs.placeOf(ctx), JSON.stringify(ctx)).toEqual({ view: 'both', what: null })
  })

  it('opens the same request under the same key', () => {
    const keys = [{ kind: 'new', id: 'a' }, { kind: 'history', id: 'a' }, { kind: 'saved', collection: 'c', request: 'a' }, { kind: 'saved', collection: 'd', request: 'a' }].map(tabs.keyOf)
    expect(new Set(keys).size).toBe(4)
    expect(tabs.keyOf({ kind: 'history', id: 'a', draft: {} })).toBe(keys[1])
  })

  it('names a tab by its method and path', () => {
    const name = (url: string): string => tabs.titleOf({ method: 'GET', url })
    expect(name('https://api.example.com/api/orders?status=paid#top')).toBe('GET /api/orders')
    expect(name('{{base_url}}/api/orders')).toBe('GET /api/orders')
    expect(name('https://api.example.com')).toBe('GET api.example.com')
    expect(name('localhost:3000/health')).toBe('GET /health')
    expect(name('{{base_url}}')).toBe('GET {{base_url}}')
    expect(name('  ')).toBe('')
  })

  it('keeps a request with its tab, without its body when it is too long', () => {
    const what = { kind: 'history', id: 'a' }
    const draft = { ...request.emptyDraft(), method: 'POST', url: 'https://a.example/x', bodyKind: 'text', body: 'hello' }
    expect(tabs.kept({ ...what, draft: { url: 'before' }, bodyDropped: true }, draft, true)).toEqual({ ...what, draft })
    const long = { ...draft, body: '"'.repeat(9000) }
    expect(tabs.kept(what, long, true)).toEqual({ ...what, draft: { ...draft, body: '' }, bodyDropped: true })
    // As the history has it: read from there again, with its body
    expect(tabs.kept(what, long, false)).toEqual(what)
    expect(tabs.kept(what, { ...draft, body: '', url: 'x'.repeat(16000) }, true)).toEqual(what)
  })
})
