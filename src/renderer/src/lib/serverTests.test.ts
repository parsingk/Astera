// A server project's test rows beside its language server rows (server runs design §5.11).
import { describe, it, expect } from 'vitest'
import type { Diagnostic } from '../../../core/problems/diagnostic'
import type { TestRunResult } from '../../../core/tests/model'
import { serverTestRows, withTestRows } from './serverTests'

const lsp: Diagnostic = { schemaVersion: 1, id: 'lsp:1', source: { kind: 'lsp', id: 'typescript', label: 'TypeScript' }, severity: 'error', message: 'x' }
const row: Diagnostic = { schemaVersion: 1, id: 'test:user:t:c1', source: { kind: 'test', id: 'user:t', label: 'test' }, severity: 'error', message: 'y' }

const result = (o: Partial<TestRunResult> = {}): TestRunResult => ({
  schemaVersion: 1,
  projectPath: '/srv/web',
  cwd: '/srv/web/app',
  configId: 'user:t',
  configName: 'test',
  format: 'junit-xml',
  runId: 'r1',
  startedAt: '2026-12-23T08:00:00.000Z',
  endedAt: '2026-12-23T08:01:00.000Z',
  outcome: 'failed',
  cases: [{ id: 'c1', file: 'src/a.test.ts', suite: ['a'], name: 'case', status: 'failed', failure: { message: 'boom', file: 'src/a.test.ts', line: 4 } }],
  counts: { passed: 0, failed: 1, skipped: 0, errored: 0 },
  ...o
})

describe('withTestRows', () => {
  it('keeps the language server rows as they are with no test rows', () => {
    expect(withTestRows(undefined, [])).toBeUndefined()
    expect(withTestRows(null, [])).toBeNull()
    expect(withTestRows([lsp], [])).toEqual([lsp])
  })
  it('shows the test rows when the language servers gave none or cannot be reached', () => {
    expect(withTestRows(null, [row])).toEqual([row])
    expect(withTestRows(undefined, [row])).toEqual([row])
  })
  it('lists both', () => {
    expect(withTestRows([lsp], [row])).toEqual([lsp, row])
  })
})

describe('serverTestRows', () => {
  it('makes a row per failure at the server file under its run folder', () => {
    expect(serverTestRows([result()])).toEqual([expect.objectContaining({ id: 'test:user:t:c1', path: '/srv/web/app/src/a.test.ts', line: 4 })])
  })
  it('makes none for no results, a stale one or a stopped one', () => {
    expect(serverTestRows(undefined)).toEqual([])
    expect(serverTestRows([result({ stale: true, outcome: 'unknown' }), result({ outcome: 'stopped' })])).toEqual([])
  })
})
