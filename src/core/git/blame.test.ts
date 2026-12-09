import { describe, it, expect } from 'vitest'
import { blameArgs, parseBlame } from './blame'

const TAB = String.fromCharCode(9)
const CR = String.fromCharCode(13)
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const Z = '0'.repeat(40)
const S = 'c'.repeat(64)
const meta = (author: string, time: number, summary: string): string[] => [
  `author ${author}`,
  'author-mail <x@y>',
  `author-time ${time}`,
  'author-tz +0900',
  'committer someone else',
  'committer-time 1',
  `summary ${summary}`,
  'filename a.ts'
]

describe('parseBlame', () => {
  const out = [
    `${A} 1 1 2`,
    ...meta('Kim', 100, 'first'),
    `${TAB}line one`,
    `${A} 2 2`,
    `${TAB}`,
    `${B} 3 3 1`,
    ...meta('Lee', 200, 'second'),
    'previous ' + A + ' a.ts',
    `${TAB}${TAB}indented${CR}`,
    `${Z} 4 4 1`,
    ...meta('Not Committed Yet', 300, 'Version of a.ts from a.ts'),
    `${TAB}not yet`,
    `${A} 5 5 1`,
    `${TAB}again`,
    `${S} 6 6 1`,
    ...meta('Park', 400, 'sha256'),
    `${TAB}last`,
    ''
  ].join('\n')
  const r = parseBlame(out)

  it('keeps every line with its commit, the uncommitted ones as null', () => {
    expect(r.lines).toEqual([
      { hash: A, text: 'line one' },
      { hash: A, text: '' },
      { hash: B, text: `${TAB}indented` },
      { hash: null, text: 'not yet' },
      { hash: A, text: 'again' },
      { hash: S, text: 'last' }
    ])
  })

  it('takes each commit author, time and summary the first time it shows, and none for uncommitted lines', () => {
    expect(r.commits).toEqual({
      [A]: { author: 'Kim', time: 100, summary: 'first' },
      [B]: { author: 'Lee', time: 200, summary: 'second' },
      [S]: { author: 'Park', time: 400, summary: 'sha256' }
    })
  })

  it('reads nothing from empty output', () => {
    expect(parseBlame('')).toEqual({ lines: [], commits: {} })
  })
})

describe('blameArgs', () => {
  it('blames the work tree with no revision, and a commit with its hash, the path after --', () => {
    expect(blameArgs('working', 'src/a b.ts')).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', 'blame', '--porcelain', '--', 'src/a b.ts'])
    expect(blameArgs(A, '-n1')).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', 'blame', '--porcelain', A, '--', '-n1'])
  })
})
