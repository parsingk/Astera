import { describe, it, expect } from 'vitest'
import type { TestCase, TestRunResult } from './model'
import { testFailureRows, underRunFolder } from './problems'

const result = (o: Partial<TestRunResult> = {}): TestRunResult => ({
  schemaVersion: 1,
  projectPath: '/srv/web',
  cwd: '/srv/web',
  configId: 'user:t',
  configName: 'test',
  format: 'junit-xml',
  runId: 'r1',
  startedAt: '2026-12-23T08:00:00.000Z',
  endedAt: '2026-12-23T08:01:00.000Z',
  outcome: 'failed',
  cases: [],
  counts: { passed: 0, failed: 0, skipped: 0, errored: 0 },
  ...o
})
const failed = (o: Partial<TestCase> = {}): TestCase => ({ id: 'c1', suite: ['a'], name: 'case', status: 'failed', ...o })
const passed = (): TestCase => ({ id: 'p1', suite: [], name: 'ok', status: 'passed' })
const skipped = (): TestCase => ({ id: 's1', suite: [], name: 'later', status: 'skipped' })

describe('testFailureRows', () => {
  it('names a failed case under a server cwd with forward slashes', () => {
    const r = result({ cases: [failed({ file: 'src/a.test.ts', failure: { message: 'boom\nmore', file: 'src/a.test.ts', line: 3 } })] })
    expect(testFailureRows([r])).toEqual([
      {
        d: expect.objectContaining({
          id: 'test:user:t:c1',
          source: { kind: 'test', id: 'user:t', label: 'test' },
          path: '/srv/web/src/a.test.ts',
          line: 3,
          severity: 'error',
          message: 'a > case: boom',
          producedAt: '2026-12-23T08:01:00.000Z'
        }),
        abs: '/srv/web/src/a.test.ts'
      }
    ])
  })

  it('joins under a Windows cwd with backslashes', () => {
    expect(testFailureRows([result({ cwd: 'C:\\w\\web\\', cases: [failed({ file: 'src/a.test.ts' })] })])[0].abs).toBe('C:\\w\\web\\src\\a.test.ts')
  })

  it('names no file and no line for a case whose report named no file', () => {
    const [row] = testFailureRows([result({ cases: [failed({ status: 'errored', failure: { message: '' } })] })])
    expect(row).toEqual({ d: expect.objectContaining({ message: 'a > case' }) })
    expect(row.d).not.toHaveProperty('path')
    expect(row.d).not.toHaveProperty('line')
  })

  it('makes no row from a stale, stopped or unread result, nor from a passed or skipped case', () => {
    const cases = [failed()]
    expect(
      testFailureRows([
        result({ stale: true, outcome: 'unknown', cases }),
        result({ outcome: 'stopped', cases }),
        result({ outcome: 'unknown', cases }),
        result({ cases: [passed(), skipped()] })
      ])
    ).toEqual([])
  })
})

// Final review (server tests), Minor 8: the separator was guessed from a backslash anywhere in the folder, so a Linux
// folder whose name holds one (legal there) got Windows separators; an absolute POSIX folder starts with a slash
describe('underRunFolder', () => {
  it('joins with the separator of the folder\'s own system, a POSIX folder holding a backslash included', () => {
    expect(underRunFolder('/home/u/a\\b', 'src/x.test.ts')).toBe('/home/u/a\\b/src/x.test.ts')
    expect(underRunFolder('/srv/web/', 'src/x.test.ts')).toBe('/srv/web/src/x.test.ts')
    expect(underRunFolder('C:\\repo\\web', 'src/x.test.ts')).toBe('C:\\repo\\web\\src\\x.test.ts')
    expect(underRunFolder('\\\\host\\share\\web\\', 'x.py')).toBe('\\\\host\\share\\web\\x.py')
  })
})
