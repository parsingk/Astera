import { describe, it, expect } from 'vitest'
import { diffLines } from './diffLines'
import { gitSideBySideRows } from './gitSideBySide'

const EMPTY = { no: 0, text: '', kind: 'empty' }

describe('gitSideBySideRows', () => {
  it('pairs a removed run with the added run that follows', () => {
    expect(gitSideBySideRows(diffLines('@@ -1,2 +1,1 @@\n-one\n-two\n+uno\n'))).toEqual([
      { hunk: '@@ -1,2 +1,1 @@', row: 0 },
      { left: { no: 1, text: '-one', kind: 'del' }, right: { no: 1, text: '+uno', kind: 'add' } },
      { left: { no: 2, text: '-two', kind: 'del' }, right: EMPTY },
    ])
  })

  it('puts a context line on both sides', () => {
    const out = gitSideBySideRows(diffLines('@@ -1,1 +1,2 @@\n same\n+a\n'))
    expect(out.slice(1)).toEqual([
      { left: { no: 1, text: ' same', kind: 'ctx' }, right: { no: 1, text: ' same', kind: 'ctx' } },
      { left: EMPTY, right: { no: 2, text: '+a', kind: 'add' } },
    ])
  })

  it('drops the file header lines', () => {
    const out = gitSideBySideRows(diffLines('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n'))
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ hunk: '@@ -1 +1 @@', row: 4 })
  })

  it('never pairs a removed line with an added line of the next hunk', () => {
    expect(gitSideBySideRows(diffLines('@@ -1 +0,0 @@\n-a\n@@ -5,0 +5 @@\n+b\n'))).toEqual([
      { hunk: '@@ -1 +0,0 @@', row: 0 },
      { left: { no: 1, text: '-a', kind: 'del' }, right: EMPTY },
      { hunk: '@@ -5,0 +5 @@', row: 2 },
      { left: EMPTY, right: { no: 5, text: '+b', kind: 'add' } },
    ])
  })

  it('hunk rows carry the unified row index of their header, so a hunk button acts on the same rows', () => {
    const rows = diffLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-c\n+d\n')
    expect(gitSideBySideRows(rows).filter((r) => 'hunk' in r)).toEqual([
      { hunk: '@@ -1 +1 @@', row: 3 },
      { hunk: '@@ -9 +9 @@', row: 6 },
    ])
  })
})
