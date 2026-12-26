import { describe, expect, it } from 'vitest'
import { parseLogList, parseLogPage } from './types'

const entry = { name: 'host', group: 'astera', label: null, size: 10, at: '2026-12-26T05:00:00.000Z' }
const page = { name: 'host', text: 'a\n', start: '1.a:0', end: '1.a:2', atStart: true, atEnd: true }

describe('parseLogList', () => {
  it('rebuilds a list from the fields it knows, and leaves out an entry of a group a later remote added', () => {
    expect(parseLogList({ logs: [{ ...entry, extra: 1 }, { ...entry, name: 'x', group: 'later' }], total: 10, more: 1 })).toEqual({ logs: [entry], total: 10 })
  })
  it('answers null for anything else', () => {
    for (const v of [null, 'x', {}, { logs: {}, total: 1 }, { logs: [{ ...entry, size: '10' }], total: 1 }, { logs: [], total: -1 }]) expect(parseLogList(v)).toBeNull()
  })
})
describe('parseLogPage', () => {
  it('rebuilds a page', () => {
    expect(parseLogPage(page)).toEqual(page)
    expect(parseLogPage({ ...page, tail: 'x', reset: true, unchecked: ['plugins'], z: 1 })).toEqual({ ...page, tail: 'x', reset: true, unchecked: ['plugins'] })
  })
  it('answers null for anything else', () => {
    for (const v of [null, [], { ...page, text: 1 }, { ...page, start: undefined }, { ...page, atEnd: 'yes' }, { ...page, unchecked: [1] }]) expect(parseLogPage(v)).toBeNull()
  })
})
