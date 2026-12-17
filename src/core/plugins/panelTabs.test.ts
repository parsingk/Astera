import { describe, it, expect } from 'vitest'
import { PANEL_TAB_LIMITS, readPanelOpen, readPanelPlace, readPanelUpdate } from './panelTabs'

// What a panel may ask of its own tabs (panels.open, panels.update), and where the window says a panel is drawn
describe('readPanelOpen', () => {
  it('reads a tab for one thing: its key, its name, what is dimmed after it, and its data as JSON text', () => {
    expect(readPanelOpen({ key: 'table:p1/shop.orders', title: ' orders ', hint: 'shop', data: { table: 'orders' } })).toEqual({
      key: 'table:p1/shop.orders',
      title: 'orders',
      hint: 'shop',
      data: '{"table":"orders"}'
    })
    expect(readPanelOpen({ key: 'q1', title: 'Query 1' })).toEqual({ key: 'q1', title: 'Query 1' })
  })

  it('reads no key as the panel’s own tab, which takes no name and no data', () => {
    expect(readPanelOpen({})).toEqual({})
    for (const extra of [{ title: 'x' }, { hint: 'x' }, { data: 1 }]) expect(() => readPanelOpen(extra), JSON.stringify(extra)).toThrow(/^BAD_VALUE: /)
  })

  it('reads a file’s handle, whose tab is named by the file unless a title says otherwise, and takes no key with it', () => {
    expect(readPanelOpen({ file: 'h1' })).toEqual({ file: 'h1' })
    expect(readPanelOpen({ file: 'h1', title: 'Flow', hint: 'docs' })).toEqual({ file: 'h1', title: 'Flow', hint: 'docs' })
    expect(() => readPanelOpen({ file: 'h1', key: 'a', title: 'x' })).toThrow(/^BAD_VALUE: /)
    expect(() => readPanelOpen({ file: 7 })).toThrow(/^BAD_VALUE: /)
  })

  it('refuses a key that is not text of 1 to 128 characters on one line, and a key with no title', () => {
    const newline = String.fromCharCode(10)
    for (const key of [7, '', 'x'.repeat(PANEL_TAB_LIMITS.keyMax + 1), `a${newline}b`, String.fromCharCode(0xd800)]) expect(() => readPanelOpen({ key, title: 'x' }), String(key)).toThrow(/^BAD_VALUE: /)
    expect(() => readPanelOpen({ key: 'a' })).toThrow('BAD_VALUE: a tab opened under a key needs a title')
    expect(() => readPanelOpen({ key: 'a', title: '  ' })).toThrow(/^BAD_VALUE: /)
  })

  // A title is often a name from outside (a table's, a container's): it is made one line and cut, never refused for that
  it('writes a title and a hint on one line, without invisible characters, cut to what a tab shows', () => {
    const zeroWidth = String.fromCharCode(0x200b)
    const rtl = String.fromCharCode(0x202e)
    const o = readPanelOpen({ key: 'a', title: `or${zeroWidth}ders${String.fromCharCode(10)}x${rtl}`, hint: 'h'.repeat(500) })
    expect(o.title).toBe('orders x')
    expect(o.hint).toHaveLength(PANEL_TAB_LIMITS.hintMax)
    expect(readPanelOpen({ key: 'a', title: 't'.repeat(500) }).title).toBe(`${'t'.repeat(PANEL_TAB_LIMITS.titleMax - 1)}…`)
  })

  it('refuses data past 16 KiB', () => {
    expect(() => readPanelOpen({ key: 'a', title: 'x', data: 'y'.repeat(PANEL_TAB_LIMITS.dataMax) })).toThrow(/^TOO_LARGE: /)
  })
})

describe('readPanelUpdate', () => {
  it('reads only what changed; an empty hint takes it away', () => {
    expect(readPanelUpdate({ title: 'GET /users' })).toEqual({ title: 'GET /users' })
    expect(readPanelUpdate({ hint: '', data: null })).toEqual({ hint: '', data: 'null' })
    expect(readPanelUpdate({})).toEqual({})
    expect(() => readPanelUpdate({ title: '' })).toThrow(/^BAD_VALUE: /)
  })
})

describe('readPanelPlace', () => {
  it('reads where the window draws a panel, a tab of its own without one', () => {
    expect(readPanelPlace(undefined)).toEqual({ view: 'tab' })
    expect(readPanelPlace({ view: 'sidebar', key: 'a' })).toEqual({ view: 'sidebar' })
    expect(readPanelPlace({ view: 'tab', key: 'a', data: '{"x":1}' })).toEqual({ view: 'tab', key: 'a', data: '{"x":1}' })
    expect(readPanelPlace({ view: 'tab', key: 'file:ab', file: '/p/a.mmd' })).toEqual({ view: 'tab', key: 'file:ab', file: '/p/a.mmd' })
    expect(readPanelPlace({ view: 'tab', key: 'a', data: '1', asked: '{"x":1}' })).toEqual({ view: 'tab', key: 'a', data: '1', asked: '{"x":1}' })
  })

  it('drops data that is not JSON, and data or a file with no key', () => {
    expect(readPanelPlace({ view: 'tab', key: 'a', data: '{', asked: '{' })).toEqual({ view: 'tab', key: 'a' })
    expect(readPanelPlace({ view: 'tab', data: '1', file: '/p/a.mmd' })).toEqual({ view: 'tab' })
    expect(readPanelPlace({ view: 'elsewhere', key: 3 })).toEqual({ view: 'tab' })
  })
})
