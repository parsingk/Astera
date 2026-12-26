import { describe, expect, it } from 'vitest'
import { parseDiagnostics, parseLogList, parseLogPage } from './types'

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
describe('parseDiagnostics', () => {
  const answer = { name: 'astera-diagnostics-20261226-1403.zip', size: 3, sha256: 'a'.repeat(64), base64: 'YWJj', leftOut: ['x'] }
  it('rebuilds an answer', () => {
    expect(parseDiagnostics({ ...answer, z: 1 })).toEqual(answer)
  })
  it('takes no name but the one Astera gives, since it goes into a save dialog', () => {
    for (const name of ['../x.zip', 'C:\\x.zip', 'astera-diagnostics-20261226-1403.exe', 'a/astera-diagnostics-20261226-1403.zip', ''])
      expect(parseDiagnostics({ ...answer, name }), name).toBeNull()
  })
  it('answers null for anything else', () => {
    for (const v of [null, { ...answer, sha256: 'x' }, { ...answer, base64: 1 }, { ...answer, leftOut: [1] }, { ...answer, size: -1 }]) expect(parseDiagnostics(v)).toBeNull()
  })
})
