// A diff as the computer sends it: git's own, read by the code that reads it there.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readChanges, readFileDiff } from '../../../../src/core/git/changes'
import { removeFixture } from '../../../../src/core/testFixtures'
import { gitSync, makeRepo } from '../../../../src/core/worktrees/testRepo'
import { diffRows, type DiffRow } from './diff'

const numbered = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i + 1}`)
const FILES: Record<string, [was: string | null, now: string]> = {
  'moved.txt': [null, ''],
  'two.txt': [`${numbered(30).join('\n')}\n`, `${numbered(30).with(1, 'line two').with(27, 'line twenty-eight').join('\n')}\n`],
  'ends.txt': ['one\ntwo', 'one\nthree'],
  'grew.txt': ['one', 'one\n'],
  'crlf.txt': ['one\r\ntwo\r\nthree\r\n', 'one\r\n2\r\nthree\r\n'],
  'endings.txt': ['one\ntwo\n', 'one\r\ntwo\n'],
  'dashes.sql': ['-- old remark\nselect 1\n', '++ b/new.sql\nselect 1\n'],
  '빈칸 있는 이름.txt': ['가\n', '나\n'],
  'empty.txt': [null, ''],
  'odd.txt': ['a\n', 'a\u202eb\u0007c\td\n']
}

let repo: string
let base: string
const patches = new Map<string, string>()
beforeAll(async () => {
  repo = await makeRepo('astera-diff-')
  gitSync(repo, ['config', 'core.autocrlf', 'false'])
  const write = async (at: 0 | 1): Promise<void> => {
    for (const [name, versions] of Object.entries(FILES)) if (name !== 'moved.txt' && versions[at] !== null) await fs.writeFile(path.join(repo, name), versions[at])
  }
  await write(0)
  await fs.writeFile(path.join(repo, 'was here.txt'), `${numbered(12).join('\n')}\n`)
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-m', 'before'])
  base = gitSync(repo, ['rev-parse', 'HEAD'])
  await write(1)
  gitSync(repo, ['mv', 'was here.txt', 'moved.txt'])
  await fs.writeFile(path.join(repo, 'moved.txt'), `${numbered(12).with(5, 'line six').join('\n')}\n`)
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-m', 'after'])
  const head = gitSync(repo, ['rev-parse', 'HEAD'])
  for (const f of (await readChanges(repo, base, head)) ?? []) patches.set(f.path, (await readFileDiff(repo, base, head, f))!.diff)
}, 60_000)
afterAll(() => removeFixture(repo))

/** A row in short: its sign, the numbers it has and its text. */
const short = (r: DiffRow): string =>
  r.kind === 'hunk' ? `@ ${r.at} ${r.text}`.trim() : r.kind === 'note' ? r.note : `${{ add: '+', del: '-', same: ' ' }[r.kind]}${r.was ?? ''}:${r.now ?? ''} ${r.text}`
const read = (name: string): string[] => {
  const patch = patches.get(name)
  if (patch === undefined) throw new Error(`git saw no ${name}`)
  return diffRows(patch).map(short)
}

describe('a diff of git', () => {
  it('of a file that was renamed too, is its edit alone', () => {
    expect(patches.get('moved.txt')).toContain('rename from was here.txt')
    expect(read('moved.txt')).toEqual(['@ 3 line 2', ' 3:3 line 3', ' 4:4 line 4', ' 5:5 line 5', '-6: line 6', '+:6 line six', ' 7:7 line 7', ' 8:8 line 8', ' 9:9 line 9'])
  })
  it('of two places, counts on from each', () => {
    const rows = read('two.txt')
    expect(rows.filter((r) => r.startsWith('@'))).toEqual(['@ 1', '@ 25 line 24'])
    expect(rows).toEqual(expect.arrayContaining(['-2: line 2', '+:2 line two', '-28: line 28', '+:28 line twenty-eight', ' 30:30 line 30']))
  })
  it('says on which side the last line does not end', () => {
    expect(read('ends.txt')).toEqual(['@ 1', ' 1:1 one', '-2: two', 'no-newline', '+:2 three', 'no-newline'])
    expect(read('grew.txt')).toEqual(['@ 1', '-1: one', 'no-newline', '+:1 one'])
  })
  it('shows how a line ends only where that is what changed', () => {
    expect(read('crlf.txt')).toEqual(['@ 1', ' 1:1 one', '-2: two', '+:2 2', ' 3:3 three'])
    expect(read('endings.txt')).toEqual(['@ 1', '-1: one', '+:1 one\\u000d', ' 2:2 two'])
  })
  it('takes no line of a hunk for a header', () => {
    expect(read('dashes.sql')).toEqual(['@ 1', '-1: -- old remark', '+:1 ++ b/new.sql', ' 2:2 select 1'])
  })
  it('of a file by any name, and of one with nothing in it', () => {
    expect(read('빈칸 있는 이름.txt')).toEqual(['@ 1', '-1: 가', '+:1 나'])
    expect(read('empty.txt')).toEqual([])
  })
  it('writes a character that turns text around, or is none to see', () => {
    expect(read('odd.txt').at(-1)).toBe('+:1 a\\u202eb\\u0007c\td')
  })
})

describe('a diff', () => {
  const long = (n: number): string => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,${n} +1,${n} @@\n${Array.from({ length: n }, (_, i) => ` line ${i}`).join('\n')}\n`

  it('of 30,000 lines is read at once', () => {
    const patch = long(30_000)
    const from = performance.now()
    const rows = diffRows(patch)
    expect(performance.now() - from).toBeLessThan(300)
    expect(rows).toHaveLength(30_001)
  })
  it('that was cut in its middle keeps every whole line, and nothing of the last', () => {
    const patch = long(100)
    const at = patch.indexOf(' line 50')
    expect(diffRows(patch.slice(0, at)).at(-1)).toEqual({ kind: 'same', was: 50, now: 50, text: 'line 49' })
    expect(diffRows(patch.slice(0, at + 4)).at(-1)).toEqual({ kind: 'same', was: 50, now: 50, text: 'line 49' })
  })
  it('shows the start of a line nobody wrote by hand', () => {
    const [, row] = diffRows(`@@ -0,0 +1 @@\n+${'x'.repeat(1_000_000)}\n`)
    expect(row).toMatchObject({ kind: 'add', now: 1 })
    expect('text' in row && row.text).toBe(`${'x'.repeat(2_000)}…`)
  })
  it('keeps a hunk whatever character the line git found it in holds', () => {
    for (const odd of ['\r', String.fromCharCode(0x2028)]) {
      const rows = diffRows(['@@ -3 +3 @@ function a() {' + odd, '-old', '+new', ''].join('\n'))
      expect(rows.map((r) => r.kind)).toEqual(['hunk', 'del', 'add'])
    }
  })
  it('that is none, is no rows', () => {
    for (const p of ['', 'nothing of git', 'diff --git a/x b/x\nBinary files a/x and b/x differ\n']) expect(diffRows(p)).toEqual([])
  })
})
