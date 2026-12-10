import { describe, expect, it } from 'vitest'
import { PatchSplitError, buildPartialPatch, hunkChangeLines, patchLineKinds, patchable } from './partialPatch'

// Captured from git 2.45 (`git -c core.quotepath=false diff --no-color --src-prefix=a/ --dst-prefix=b/ -U3`), 2026-12-09.
const HEAD_TWO = 'diff --git a/two.txt b/two.txt\nindex c4352f8..92038ec 100644\n--- a/two.txt\n+++ b/two.txt\n'
const TWO_HUNK =
  HEAD_TWO +
  '@@ -1,6 +1,8 @@\n line 1\n line 2\n line 3\n+new A\n+new B\n line 4\n line 5\n line 6\n' +
  '@@ -12,7 +14,8 @@ line 11\n line 12\n line 13\n line 14\n-line 15\n+changed 15\n+extra\n line 16\n line 17\n line 18\n'
const HEAD_A = 'diff --git a/a.txt b/a.txt\nindex d68dd40..22700bb 100644\n--- a/a.txt\n+++ b/a.txt\n'
/** -U1: rows 5 ` c`, 6 `+X`, 7 `+Y`, 8 ` d`. */
const TWO_ADDS = HEAD_A + '@@ -3,2 +3,4 @@ b\n c\n+X\n+Y\n d\n'
/** Rows 5 ` a`, 6 `-b`, 7 `+B`, 8 ` c`, 9 ` d`. */
const MIXED = HEAD_A + '@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n d\n'
const DASHES = 'diff --git a/m.txt b/m.txt\nindex c188188..0d06102 100644\n--- a/m.txt\n+++ b/m.txt\n@@ -1,4 +1,2 @@\n x\n--- y\n---- z\n w\n'
const HEAD_N = 'diff --git a/n.txt b/n.txt\nindex 54d55bf..2090089 100644\n--- a/n.txt\n+++ b/n.txt\n'
/** Rows 5 ` one`, 6 ` two`, 7 `-three`, 8 `\`, 9 `+THREE`, 10 `\`. */
const NO_NEWLINE = HEAD_N + '@@ -1,3 +1,3 @@\n one\n two\n-three\n\\ No newline at end of file\n+THREE\n\\ No newline at end of file\n'
/** Rows 7 `-three`, 8 `\`, 9 `+three`, 10 `+four`, 11 `\`. */
const NO_NEWLINE_APPEND =
  HEAD_N + '@@ -1,3 +1,4 @@\n one\n two\n-three\n\\ No newline at end of file\n+three\n+four\n\\ No newline at end of file\n'
const HEAD_C = 'diff --git a/c.txt b/c.txt\nindex b5eff57..b614e59 100644\n--- a/c.txt\n+++ b/c.txt\n'
/** Rows 5 ` a\r`, 6 `-b\r`, 7 `+B\r`, 8 ` c\r`, 9 `+d\r`. */
const CRLF = HEAD_C + '@@ -1,3 +1,4 @@\n a\r\n-b\r\n+B\r\n c\r\n+d\r\n'
const ADDED = 'diff --git a/new.txt b/new.txt\nnew file mode 100644\nindex 0000000..2fe4df4\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+n1\n+n2\n'
const DELETED = 'diff --git a/del.txt b/del.txt\ndeleted file mode 100644\nindex 286c5f5..0000000\n--- a/del.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n'
const RENAMED = 'diff --git a/old.txt b/renamed.txt\nsimilarity index 100%\nrename from old.txt\nrename to renamed.txt\n'
const MODE = 'diff --git a/mode.sh b/mode.sh\nold mode 100644\nnew mode 100755\n'
const BINARY = 'diff --git a/bin.dat b/bin.dat\nindex 8352675..797c34e 100644\nBinary files a/bin.dat and b/bin.dat differ\n'
/** A name with spaces: git ends the ---/+++ lines with a tab. */
const SPACED =
  "diff --git a/한글 파일 'q'.txt b/한글 파일 'q'.txt\nindex ce15069..9805c4f 100644\n--- a/한글 파일 'q'.txt\t\n+++ b/한글 파일 'q'.txt\t\n" +
  '@@ -1,2 +1,2 @@\n q1\n-q2\n+Q2\n'
/** The same with a double quote in the name, which git C-quotes (a name Windows cannot hold, so written by hand). */
const QUOTED =
  'diff --git "a/한글 파일 \\"q\\".txt" "b/한글 파일 \\"q\\".txt"\nindex ce15069..9805c4f 100644\n--- "a/한글 파일 \\"q\\".txt"\n+++ "b/한글 파일 \\"q\\".txt"\n' +
  '@@ -1,2 +1,2 @@\n q1\n-q2\n+Q2\n'

const set = (...n: number[]): Set<number> => new Set(n)

// That these kinds number rows exactly as lib/diffLines does is pinned in renderer/src/lib/diffLines.test.ts (the node
// tsconfig cannot reach renderer files).
describe('patchLineKinds', () => {
  it('reads hunk lines by the header counts', () => {
    expect(patchLineKinds(DASHES)).toEqual(['meta', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'del', 'ctx'])
    expect(patchLineKinds(NO_NEWLINE).slice(7)).toEqual(['del', 'meta', 'add', 'meta'])
  })
})

describe('a hunk header whose function text holds a line separator', () => {
  // git copies the function line into the header as it is; U+2028 and a lone CR end JavaScript's `.`
  const header = '@@ -1 +1 @@ f' + String.fromCharCode(0x2028) + 'g' + String.fromCharCode(13) + 'h'
  const diff = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', header, '-a', '+b', ''].join(String.fromCharCode(10))

  it('is a hunk, as lib/diffLines draws it', () => {
    expect(patchLineKinds(diff)).toEqual(['meta', 'meta', 'meta', 'hunk', 'del', 'add'])
  })

  it('keeps its lines and its header text in the patch', () => {
    expect(buildPartialPatch(diff, new Set([4, 5]), false)).toBe(diff)
  })
})

describe('patchable', () => {
  it('is true for a plain modification only', () => {
    expect(patchable(TWO_HUNK)).toBe(true)
    expect(patchable(CRLF)).toBe(true)
    for (const d of [ADDED, DELETED, RENAMED, MODE, BINARY, '@@ -0,0 +1,2 @@\n+a\n+b\n', '']) expect(patchable(d)).toBe(false)
  })
})

describe('hunkChangeLines', () => {
  it('gives only the add and del lines of the hunk', () => {
    expect(hunkChangeLines(TWO_HUNK, 13)).toEqual([17, 18, 19])
    expect(hunkChangeLines(TWO_HUNK, 4)).toEqual([8, 9])
    expect(hunkChangeLines(NO_NEWLINE, 4)).toEqual([7, 9])
  })
})

describe('buildPartialPatch', () => {
  it('stages one added line of two', () => {
    expect(buildPartialPatch(TWO_ADDS, set(6), false)).toBe(HEAD_A + '@@ -3,2 +3,3 @@ b\n c\n+X\n d\n')
  })

  it('turns an unpicked removed line into context when staging', () => {
    expect(buildPartialPatch(MIXED, set(7), false)).toBe(HEAD_A + '@@ -1,4 +1,5 @@\n a\n b\n+B\n c\n d\n')
  })

  it('reverse keeps unpicked added lines as context and drops unpicked removed lines', () => {
    expect(buildPartialPatch(MIXED, set(6), true)).toBe(HEAD_A + '@@ -1,5 +1,4 @@\n a\n-b\n B\n c\n d\n')
    expect(buildPartialPatch(TWO_ADDS, set(6), true)).toBe(HEAD_A + '@@ -3,3 +3,4 @@ b\n c\n+X\n Y\n d\n')
  })

  it("leaves out hunks with nothing picked and shifts the next hunk's start", () => {
    expect(buildPartialPatch(TWO_HUNK, set(17, 18, 19), false)).toBe(
      HEAD_TWO + '@@ -12,7 +12,8 @@ line 11\n line 12\n line 13\n line 14\n-line 15\n+changed 15\n+extra\n line 16\n line 17\n line 18\n',
    )
    expect(buildPartialPatch(TWO_HUNK, set(8, 9, 18), false)).toBe(
      HEAD_TWO +
        '@@ -1,6 +1,8 @@\n line 1\n line 2\n line 3\n+new A\n+new B\n line 4\n line 5\n line 6\n' +
        '@@ -12,7 +14,8 @@ line 11\n line 12\n line 13\n line 14\n line 15\n+changed 15\n line 16\n line 17\n line 18\n',
    )
    // Reverse keeps the new starts and moves the old ones: the first hunk unstaged whole puts back two fewer lines.
    expect(buildPartialPatch(TWO_HUNK, set(8, 9, 17), true)).toBe(
      HEAD_TWO +
        '@@ -1,6 +1,8 @@\n line 1\n line 2\n line 3\n+new A\n+new B\n line 4\n line 5\n line 6\n' +
        '@@ -12,9 +14,8 @@ line 11\n line 12\n line 13\n line 14\n-line 15\n changed 15\n extra\n line 16\n line 17\n line 18\n',
    )
  })

  it('keeps CR at line ends', () => {
    expect(buildPartialPatch(CRLF, set(9), false)).toBe(HEAD_C + '@@ -1,3 +1,4 @@\n a\r\n b\r\n c\r\n+d\r\n')
  })

  it('keeps the no-newline line with its line', () => {
    expect(buildPartialPatch(NO_NEWLINE, set(7, 9), false)).toBe(NO_NEWLINE)
    expect(buildPartialPatch(NO_NEWLINE, set(7), false)).toBe(HEAD_N + '@@ -1,3 +1,2 @@\n one\n two\n-three\n\\ No newline at end of file\n')
  })

  it('throws PatchSplitError when the no-newline line would sit before another kept line', () => {
    expect(() => buildPartialPatch(NO_NEWLINE_APPEND, set(9, 10), false)).toThrow(PatchSplitError)
    expect(() => buildPartialPatch(NO_NEWLINE, set(7), true)).toThrow(PatchSplitError)
  })

  it('returns null when nothing picked changes anything', () => {
    expect(buildPartialPatch(TWO_HUNK, set(), false)).toBeNull()
    expect(buildPartialPatch(TWO_HUNK, set(0, 4, 5, 13), true)).toBeNull()
  })

  it('keeps a quoted path header as git printed it', () => {
    expect(buildPartialPatch(QUOTED, set(6, 7), false)).toBe(QUOTED)
    expect(buildPartialPatch(SPACED, set(7), false)).toBe(SPACED.replace('@@ -1,2 +1,2 @@\n q1\n-q2\n+Q2\n', '@@ -1,2 +1,3 @@\n q1\n q2\n+Q2\n'))
  })
})
