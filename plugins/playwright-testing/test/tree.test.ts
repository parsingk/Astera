// The panel's test tree (PE-06): files, then describe groups, then tests, each with its status from the shown run; a
// group's status is the worst of its tests'; the search and the status filter keep a group when one of its tests
// matches; a row's ▶ runs that file, group or test. Built from Playwright 1.65.2's own list and report (the fixtures).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const { readList, readResults } = await import('../lib/report.mjs')
const { tree } = loadUi(['lib/tree.js'])

const fixture = (name: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8')
const list = () => {
  const r = readList(fixture('list.json'))
  if (!r.ok) throw new Error('malformed')
  return r.tests
}
const results = () => {
  const r = readResults(fixture('report.json'), 'C:\\work\\shop')
  if (!r.ok) throw new Error('malformed')
  return r.results
}
/** A tree as lines: kind, title, status, and a node's children indented. */
const shape = (nodes: any[], depth = 0): string[] =>
  nodes.flatMap((n) => [`${'  '.repeat(depth)}${n.kind} ${n.title} ${n.status}`, ...shape(n.children ?? [], depth + 1)])

describe('the test tree', () => {
  it('puts tests under their file and describe groups, in the list’s order, with the run’s status', () => {
    expect(shape(tree.build(list(), results()))).toEqual([
      'file basic.spec.ts failed',
      '  test passes passed',
      '  test flaky flaky',
      '  test 한글 이름 & <xml> passed',
      '  group group failed',
      '    test fails failed',
      '    test times out timedOut',
      '    test skipped skipped'
    ])
  })

  it('shows tests with no run as not run, a skipped one as skipped, and their group as not run', () => {
    expect(shape(tree.build(list(), null))).toEqual([
      'file basic.spec.ts none',
      '  test passes none',
      '  test flaky none',
      '  test 한글 이름 & <xml> none',
      '  group group none',
      '    test fails none',
      '    test times out none',
      '    test skipped skipped'
    ])
  })

  it('sorts files by path and nests groups in groups', () => {
    const base = list()[0]
    const tests = [
      { ...base, key: 'z|p', file: 'z.spec.ts', titles: ['last'], groupLines: [] },
      { ...base, key: 'a1|p', file: 'a/b.spec.ts', titles: ['outer', 'inner', 'deep'], groupLines: [2, 4], line: 5 },
      { ...base, key: 'a2|p', file: 'a/b.spec.ts', titles: ['outer', 'beside'], groupLines: [2], line: 9 }
    ]
    expect(shape(tree.build(tests, null))).toEqual([
      'file a/b.spec.ts none',
      '  group outer none',
      '    group inner none',
      '      test deep none',
      '    test beside none',
      'file z.spec.ts none',
      '  test last none'
    ])
  })

  it('takes a group’s worst status: failed, timed out, interrupted, flaky, passed, not run, skipped', () => {
    expect(tree.worst(['passed', 'skipped', 'none'])).toBe('passed')
    expect(tree.worst(['passed', 'flaky'])).toBe('flaky')
    expect(tree.worst(['flaky', 'interrupted'])).toBe('interrupted')
    expect(tree.worst(['interrupted', 'timedOut'])).toBe('timedOut')
    expect(tree.worst(['timedOut', 'failed', 'passed'])).toBe('failed')
    expect(tree.worst(['skipped', 'none'])).toBe('none')
    expect(tree.worst(['skipped', 'skipped'])).toBe('skipped')
    expect(tree.worst([])).toBe('none')
  })

  it('filters by text and status, keeping the group of a matching test and dropping an empty file', () => {
    const nodes = tree.build(list(), results())
    expect(shape(tree.filter(nodes, { text: 'TIMES', status: 'all' }))).toEqual(['file basic.spec.ts failed', '  group group failed', '    test times out timedOut'])
    expect(shape(tree.filter(nodes, { text: '', status: 'failed' }))).toEqual(['file basic.spec.ts failed', '  group group failed', '    test fails failed', '    test times out timedOut'])
    expect(shape(tree.filter(nodes, { text: '', status: 'flaky' }))).toEqual(['file basic.spec.ts failed', '  test flaky flaky'])
    expect(shape(tree.filter(nodes, { text: 'group › skip', status: 'all' }))).toEqual(['file basic.spec.ts failed', '  group group failed', '    test skipped skipped'])
    expect(shape(tree.filter(nodes, { text: 'basic.spec', status: 'passed' }))).toEqual(['file basic.spec.ts failed', '  test passes passed', '  test 한글 이름 & <xml> passed'])
    expect(tree.filter(nodes, { text: 'nothing like it', status: 'all' })).toEqual([])
  })

  it('counts the run’s outcomes', () => {
    expect(tree.counts(results())).toEqual({ passed: 2, failed: 1, timedOut: 1, skipped: 1, flaky: 1, interrupted: 0 })
    expect(tree.counts(null)).toEqual({ passed: 0, failed: 0, timedOut: 0, skipped: 0, flaky: 0, interrupted: 0 })
  })

  it('runs a file, a group or a test as the Host code’s target, a test in its own project when there are two', () => {
    const one = tree.build(list(), null)
    expect(tree.runTarget(one[0])).toEqual({ scope: 'target', file: 'basic.spec.ts' })
    expect(tree.runTarget(one[0].children[3])).toEqual({ scope: 'target', file: 'basic.spec.ts', line: 10 })
    expect(tree.runTarget(one[0].children[3].children[0])).toEqual({ scope: 'target', file: 'basic.spec.ts', line: 11 })
    const r = readList(fixture('list-two-projects.json'))
    if (!r.ok) throw new Error('malformed')
    const two = tree.build(r.tests, null)
    expect(shape(two)).toEqual(['file basic.spec.ts none', '  test passes none', '  test passes none', '  group group none', '    test fails none', '    test fails none'])
    expect(two[0].children[1].project).toBe('mobile')
    expect(tree.runTarget(two[0].children[1])).toEqual({ scope: 'target', file: 'basic.spec.ts', line: 5, project: 'mobile' })
  })

  it('finds a test node by its key', () => {
    const nodes = tree.build(list(), results())
    const key = list()[3].key
    expect(tree.find(nodes, key)).toMatchObject({ kind: 'test', title: 'fails', status: 'failed' })
    expect(tree.find(nodes, 'nope')).toBeNull()
  })

  // The final review: a test of a local project was asked about another project's outside address
  it('asks about the outside addresses a run reaches: one project’s for a test of it, every project’s otherwise', () => {
    const projects = [
      { name: 'local', baseURL: 'http://127.0.0.1:4791', local: true },
      { name: 'staging', baseURL: 'https://staging.example.invalid', local: false },
      { name: 'prod', baseURL: 'https://shop.example.invalid', local: false },
      { name: 'none' }
    ]
    expect(tree.awayAddresses(projects, { scope: 'all' }).map((p: any) => p.name)).toEqual(['staging', 'prod'])
    expect(tree.awayAddresses(projects, { scope: 'target', file: 'a.spec.ts', line: 3, project: 'local' })).toEqual([])
    expect(tree.awayAddresses(projects, { scope: 'target', file: 'a.spec.ts', line: 3, project: 'prod' }).map((p: any) => p.name)).toEqual(['prod'])
    expect(tree.awayAddresses(projects, { scope: 'target', file: 'a.spec.ts' }).map((p: any) => p.name)).toEqual(['staging', 'prod'])
    expect(tree.awayAddresses(null, { scope: 'all' })).toEqual([])
  })

  it('says a duration the way the app does', () => {
    expect(tree.duration(300)).toBe('0.3 s')
    expect(tree.duration(1500)).toBe('1.5 s')
    expect(tree.duration(9999)).toBe('10 s')
    expect(tree.duration(12_400)).toBe('12 s')
    expect(tree.duration(64_000)).toBe('1 m 4 s')
    expect(tree.duration(3_600_000)).toBe('60 m 0 s')
  })
})
