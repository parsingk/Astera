import { describe, it, expect } from 'vitest'
import { LOG_FORMAT, logArgs, parseLog, parseDecorations, parseCommitDetail, EMPTY_TREE } from './log'

const NUL = String.fromCharCode(0)
const US = String.fromCharCode(31)
const rec = (...f: string[]): string => f.join(US)
const hash = (n: number): string => n.toString(16).padStart(40, '0')

describe('parseLog', () => {
  it('parses records split by NUL with fields split by US', () => {
    const out = parseLog(
      [
        rec(hash(2), hash(1), 'Ann', 'ann@x', '1700000100', 'second, with | bar', 'HEAD -> refs/heads/main'),
        rec(hash(1), '', 'Bo', 'bo@x', '1700000000', 'root', ''),
      ].join(NUL) + NUL,
    )
    expect(out.more).toBe(false)
    expect(out.rows).toEqual([
      { hash: hash(2), parents: [hash(1)], author: 'Ann', email: 'ann@x', time: 1700000100, subject: 'second, with | bar', refs: [{ kind: 'head', name: 'HEAD' }, { kind: 'branch', name: 'main', current: true }] },
      { hash: hash(1), parents: [], author: 'Bo', email: 'bo@x', time: 1700000000, subject: 'root', refs: [] },
    ])
  })

  it('splits a merge commit parents on spaces', () => {
    const out = parseLog(rec(hash(9), `${hash(1)} ${hash(2)} ${hash(3)}`, 'A', 'a@x', '1', 'octopus', ''))
    expect(out.rows[0].parents).toEqual([hash(1), hash(2), hash(3)])
  })

  it('marks more when the page has one row past the page size', () => {
    const make = (n: number): string => Array.from({ length: n }, (_, i) => rec(hash(i + 1), '', 'A', 'a@x', '1', 's', '')).join(NUL) + NUL
    const full = parseLog(make(501), 500)
    expect(full.rows).toHaveLength(500)
    expect(full.more).toBe(true)
    const last = parseLog(make(500), 500)
    expect(last.rows).toHaveLength(500)
    expect(last.more).toBe(false)
  })

  it('reads nothing from empty output', () => {
    expect(parseLog('')).toEqual({ rows: [], more: false })
  })
})

describe('parseDecorations', () => {
  it('reads full ref names', () => {
    expect(parseDecorations('HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1.5.8, refs/remotes/origin/HEAD')).toEqual([
      { kind: 'head', name: 'HEAD' },
      { kind: 'branch', name: 'main', current: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1.5.8' },
    ])
  })

  it('reads a detached HEAD alone', () => {
    expect(parseDecorations('HEAD')).toEqual([{ kind: 'head', name: 'HEAD' }])
  })

  it('keeps a slash inside a branch name and drops refs it does not draw', () => {
    expect(parseDecorations('refs/heads/feat/x, refs/stash, refs/notes/commits')).toEqual([{ kind: 'branch', name: 'feat/x' }])
  })

  it('reads nothing from an empty decoration', () => {
    expect(parseDecorations('')).toEqual([])
  })
})

describe('logArgs', () => {
  it('pins the flags', () => {
    expect(logArgs({ skip: 1000, scope: 'current' })).toEqual([
      '-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false', 'log', '--no-color', '--topo-order', '--decorate=full', '-z',
      `--format=${LOG_FORMAT}`, '--skip=1000', '-n', '501', 'HEAD', '--',
    ])
  })

  it('reads up to count rows in one call, never less than a page nor more than the cap', () => {
    const n = (count?: number): string => { const a = logArgs({ skip: 0, scope: 'current', count }); return a[a.indexOf('-n') + 1] }
    expect(n()).toBe('501')
    expect(n(1)).toBe('501')
    expect(n(2000)).toBe('2001')
    expect(n(5000)).toBe('5001')
    expect(n(9000)).toBe('5001')
  })

  it('reads every branch, remote and tag for all branches', () => {
    expect(logArgs({ skip: 0, scope: 'all' }).slice(-6)).toEqual(['501', '--branches', '--remotes', '--tags', 'HEAD', '--'])
  })
})

describe('parseCommitDetail', () => {
  it('keeps the whole message', () => {
    const body = 'Subject line\n\nFirst paragraph.\n\n\nAfter two blank lines.\n'
    const out = parseCommitDetail(rec(hash(5), `${hash(3)} ${hash(4)}`, 'Ann', 'ann@x', '1700000000', body) + NUL)
    expect(out).toEqual({
      hash: hash(5), parents: [hash(3), hash(4)], author: 'Ann', email: 'ann@x', time: 1700000000,
      message: 'Subject line\n\nFirst paragraph.\n\n\nAfter two blank lines.',
    })
  })

  it('answers null for output it cannot read', () => {
    expect(parseCommitDetail('')).toBeNull()
  })
})

describe('EMPTY_TREE', () => {
  it('names git empty tree for both object formats', () => {
    expect(EMPTY_TREE.sha1).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904')
    expect(EMPTY_TREE.sha256).toBe('6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321')
  })
})
