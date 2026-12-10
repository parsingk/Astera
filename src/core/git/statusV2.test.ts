import { describe, it, expect } from 'vitest'
import { parseStatusV2 } from './statusV2'

const NUL = String.fromCharCode(0)
const z = (...fields: string[]): string => fields.map((f) => f + NUL).join('')

describe('parseStatusV2', () => {
  it('reads branch, upstream and ahead/behind from the headers', () => {
    const out = parseStatusV2(z('# branch.oid abc123', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1'))
    expect(out).toEqual({ branch: 'main', head: 'abc123', upstream: 'origin/main', ahead: 2, behind: 1, entries: [], total: 0 })
  })

  it('reads an unborn branch and a detached HEAD', () => {
    const unborn = parseStatusV2(z('# branch.oid (initial)', '# branch.head main'))
    expect(unborn.head).toBeNull()
    expect(unborn.branch).toBe('main')
    expect(unborn.ahead).toBeNull()
    expect(unborn.behind).toBeNull()
    expect(unborn.upstream).toBeNull()
    const detached = parseStatusV2(z('# branch.oid abc123', '# branch.head (detached)'))
    expect(detached.branch).toBeNull()
    expect(detached.head).toBe('abc123')
  })

  it('keeps the index and work-tree columns apart', () => {
    const out = parseStatusV2(z(
      '1 MM N... 100644 100644 100644 h1 h2 src/a.ts',
      '1 A. N... 000000 100644 100644 h0 h2 src/b.ts',
      '1 .D N... 100644 100644 000000 h1 h1 src/c.ts',
      '1 .T N... 100644 100644 120000 h1 h1 src/d.ts',
    ))
    expect(out.entries).toEqual([
      { path: 'src/a.ts', index: 'modified', worktree: 'modified' },
      { path: 'src/b.ts', index: 'added', worktree: null },
      { path: 'src/c.ts', index: null, worktree: 'deleted' },
      { path: 'src/d.ts', index: null, worktree: 'typechange' },
    ])
    expect(out.total).toBe(4)
  })

  it('keeps spaces inside a path', () => {
    const out = parseStatusV2(z('1 .M N... 100644 100644 100644 h1 h1 my dir/a b.ts'))
    expect(out.entries[0].path).toBe('my dir/a b.ts')
  })

  it('reads a rename with its old path from the next field', () => {
    const out = parseStatusV2(z('2 R. N... 100644 100644 100644 h1 h2 R100 new name.txt', 'old name.txt', '1 .M N... 100644 100644 100644 h1 h1 after.txt'))
    expect(out.entries).toEqual([
      { path: 'new name.txt', oldPath: 'old name.txt', index: 'renamed', worktree: null },
      { path: 'after.txt', index: null, worktree: 'modified' },
    ])
  })

  it('reads a copy the same way', () => {
    const out = parseStatusV2(z('2 C. N... 100644 100644 100644 h1 h2 C75 copy.txt', 'orig.txt'))
    expect(out.entries).toEqual([{ path: 'copy.txt', oldPath: 'orig.txt', index: 'copied', worktree: null }])
  })

  it('reads untracked and conflicted entries', () => {
    const out = parseStatusV2(z(
      '? 한글 파일 "q".txt',
      'u UU N... 100644 100644 100644 100644 h1 h2 h3 both.txt',
      '! ignored.log',
    ))
    expect(out.entries).toEqual([
      { path: '한글 파일 "q".txt', index: null, worktree: 'untracked' },
      { path: 'both.txt', index: 'conflicted', worktree: 'conflicted' },
    ])
  })

  it('cuts the list and keeps the total', () => {
    const out = parseStatusV2(z('? a', '? b', '? c'), 2)
    expect(out.entries).toHaveLength(2)
    expect(out.total).toBe(3)
  })

  it('reads nothing from empty output', () => {
    expect(parseStatusV2('')).toEqual({ branch: null, head: null, upstream: null, ahead: null, behind: null, entries: [], total: 0 })
  })
})
