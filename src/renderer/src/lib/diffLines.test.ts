// A unified diff split into the rows the diff view draws (remote runtime design Phase 10): headers, hunk lines, added,
// removed and context lines, each with the line numbers it has on its side.
import { describe, it, expect } from 'vitest'
import { diffLines } from './diffLines'
import { patchLineKinds } from '../../../core/git/partialPatch'

const DIFF = [
  'diff --git a/a.txt b/a.txt',
  'index 1111111..2222222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,3 +1,4 @@ intro',
  ' a',
  '-b',
  '+B',
  '+c2',
  ' c',
  '\\ No newline at end of file',
  ''
].join('\n')

describe('diffLines', () => {
  it('numbers each side through a hunk', () => {
    expect(diffLines(DIFF)).toEqual([
      { kind: 'meta', text: 'diff --git a/a.txt b/a.txt' },
      { kind: 'meta', text: 'index 1111111..2222222 100644' },
      { kind: 'meta', text: '--- a/a.txt' },
      { kind: 'meta', text: '+++ b/a.txt' },
      { kind: 'hunk', text: '@@ -1,3 +1,4 @@ intro' },
      { kind: 'ctx', text: ' a', oldNo: 1, newNo: 1 },
      { kind: 'del', text: '-b', oldNo: 2 },
      { kind: 'add', text: '+B', newNo: 2 },
      { kind: 'add', text: '+c2', newNo: 3 },
      { kind: 'ctx', text: ' c', oldNo: 3, newNo: 4 },
      { kind: 'meta', text: '\\ No newline at end of file' }
    ])
  })
  it('a line that looks like a header inside a hunk is still a hunk line', () => {
    const rows = diffLines(['@@ -1,2 +1,2 @@', '---x', '+++y', ''].join('\n'))
    expect(rows.slice(1)).toEqual([
      { kind: 'del', text: '---x', oldNo: 1 },
      { kind: 'add', text: '+++y', newNo: 1 }
    ])
  })
  it('a binary diff is one meta line', () => {
    expect(diffLines('Binary files a/x.bin and b/x.bin differ\n')).toEqual([{ kind: 'meta', text: 'Binary files a/x.bin and b/x.bin differ' }])
  })
})

// core/git/partialPatch builds the staging patch from the rows a person picked here, by index: both must number rows
// the same way (Git panel G2).
describe('patchLineKinds', () => {
  it('gives the kinds diffLines gives, row for row', () => {
    const head = 'diff --git a/n.txt b/n.txt\nindex 54d55bf..2090089 100644\n--- a/n.txt\n+++ b/n.txt\n'
    for (const d of [
      head + '@@ -1,6 +1,8 @@\n line 1\n line 2\n+new A\n line 3\n@@ -12,3 +14,4 @@ line 11\n line 12\n-line 13\n+changed\n+extra\n line 14\n',
      head + '@@ -1,3 +1,3 @@\n one\n two\n-three\n\ No newline at end of file\n+THREE\n\ No newline at end of file\n',
      head + '@@ -1,4 +1,2 @@\n x\n--- y\n---- z\n w\n',
      head + '@@ -1,3 +1,4 @@\n a\r\n-b\r\n+B\r\n c\r\n+d\r\n',
    ]) {
      expect(patchLineKinds(d)).toEqual(diffLines(d).map((r) => r.kind))
    }
  })
})
