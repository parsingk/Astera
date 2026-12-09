import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GitDiffTab, diffButtons, gitDiffTitle, nextHunkTop } from './GitDiffTab'
import { discardFooter } from '../../lib/gitAgents'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const t = (key: string): string => key

describe('GitDiffTab', () => {
  it('renders the header with both views and the change buttons while it reads', () => {
    const html = renderToStaticMarkup(
      React.createElement(GitDiffTab, { target: { root: '/repo', side: 'working', path: 'src/app/a.ts' }, visible: true, agents: [] })
    )
    for (const key of ['git.diff.unified', 'git.diff.split', 'git.diff.prev', 'git.diff.next', 'git.diff.loading']) expect(html).toContain(key)
    expect(html).toContain('src/app/')
    expect(html).toContain('a.ts')
  })
})

describe('gitDiffTitle', () => {
  it('names the file and the side', () => {
    expect(gitDiffTitle({ root: '/r', side: { commit: 'abcdef0123456789' }, path: 'dir/a.ts' }, t)).toEqual({ name: 'a.ts', side: 'abcdef01' })
    expect(gitDiffTitle({ root: '/r', side: 'working', path: 'a.ts' }, t)).toEqual({ name: 'a.ts', side: 'git.diff.side.working' })
    expect(gitDiffTitle({ root: '/r', side: 'staged', path: 'x/y/b.ts' }, t)).toEqual({ name: 'b.ts', side: 'git.diff.side.staged' })
    expect(gitDiffTitle({ root: '/r', side: { commit: 'd296a1130000', base: '9a17b3e00000' }, path: 'a.ts' }, t)).toEqual({ name: 'a.ts', side: '9a17b3e..d296a11' })
  })
  it('names a folder git lists whole by its own name, as its row does (the screen showed nested/nested/)', () => {
    expect(gitDiffTitle({ root: '/r', side: 'working', path: 'libs/nested/' }, t).name).toBe('nested/')
  })
})

describe('nextHunkTop', () => {
  const tops = [0, 300, 900]
  it('finds the next change below the top and the previous one above it', () => {
    expect(nextHunkTop(tops, 0, 'next')).toBe(300)
    expect(nextHunkTop(tops, 300, 'next')).toBe(900)
    expect(nextHunkTop(tops, 900, 'next')).toBeNull()
    expect(nextHunkTop(tops, 900, 'prev')).toBe(300)
    expect(nextHunkTop(tops, 500, 'prev')).toBe(300)
    expect(nextHunkTop(tops, 0, 'prev')).toBeNull()
  })
})

describe('GitDiffTab reading', () => {
  const src = readFileSync(path.join(__dirname, 'GitDiffTab.tsx'), 'utf8')
  it('a working or staged tab reads again, debounced, on a repository or file change inside it, and only while shown', () => {
    expect(src).toMatch(/onFileChanges\(\(b\) => \{\s*if \(batchTouches\(target\.root, b\)\) soon\(\)/)
    expect(src).toMatch(/if \(!visibleRef\.current\) return/)
  })
  it('only the latest read lands', () => {
    expect(src).toMatch(/n !== asked\.current/)
  })
  it('keeps the scroll as it is when the new diff lands, not as it was when the read started', () => {
    expect(src).toMatch(/if \(n !== asked\.current\) return\s*(\/\/[^\n]*\n\s*)?const top = bodyRef\.current\?\.scrollTop \?\? 0/)
  })
  it('splits the path in its heading as the file rows do', () => {
    expect(src).toMatch(/const \{ name, dir \} = splitPath\(target\.path\)/)
  })
  it('says a folder holds another repository instead of saying it has no changes', () => {
    expect(src).toMatch(/reply\.folder \? t\('git\.diff\.folder'\)/)
  })
})

const PLAIN = 'diff --git a/a.txt b/a.txt\nindex 1111111..2222222 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,3 @@\n a\n+b\n c\n'
const reply = (diff: string, o: { binary?: boolean; truncated?: boolean } = {}) => ({ diff, binary: o.binary ?? false, truncated: o.truncated ?? false })
const NONE = { hunk: [], lines: false }

describe('diffButtons', () => {
  it('gives hunk staging and discarding on a working diff, unstaging on a staged one', () => {
    expect(diffButtons('working', reply(PLAIN))).toEqual({ hunk: ['stage', 'discard'], lines: true })
    expect(diffButtons('staged', reply(PLAIN))).toEqual({ hunk: ['unstage'], lines: true })
  })
  it('gives nothing on a commit, a binary or cut diff, an added file or an untracked file', () => {
    expect(diffButtons({ commit: 'abc1234' }, reply(PLAIN))).toEqual(NONE)
    expect(diffButtons('working', reply(PLAIN, { binary: true }))).toEqual(NONE)
    expect(diffButtons('working', reply(PLAIN, { truncated: true }))).toEqual(NONE)
    expect(diffButtons('staged', reply('diff --git a/n b/n\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+n\n'))).toEqual(NONE)
    expect(diffButtons('working', reply('@@ -0,0 +1,2 @@\n+a\n+b\n'))).toEqual(NONE)
    expect(diffButtons('working', null)).toEqual(NONE)
  })
})

describe('discardFooter', () => {
  const tr = (key: string, p?: Record<string, unknown>): string => (p ? `${key}${JSON.stringify(p)}` : key)
  it('names each agent session in the folder, one line each', () => {
    expect(discardFooter([{ id: 'a', name: 'wide', working: true }, { id: 'b', name: 'Codex', working: false }], tr)).toBe(
      'git.agent.inQuestion{"name":"wide"}\ngit.agent.inQuestion{"name":"Codex"}',
    )
    expect(discardFooter([], tr)).toBeUndefined()
  })
})

// Review Focus 1, the tab's half: main answers stale when the file changed under the person; the tab says to pick
// again, clears the picks and reads the diff again, and shows no error box
describe('GitDiffTab after a lines write', () => {
  const src = readFileSync(path.join(__dirname, 'GitDiffTab.tsx'), 'utf8')
  const run = src.slice(src.indexOf('const run = async'), src.indexOf('const write = async'))
  it('clears the picks and reads again before it looks at the answer', () => {
    expect(run.indexOf('setPick(emptyPick())')).toBeGreaterThan(-1)
    expect(run.indexOf('void load()')).toBeGreaterThan(-1)
    expect(run.indexOf('setPick(emptyPick())')).toBeLessThan(run.indexOf('if (answer.ok) return'))
    expect(run.indexOf('void load()')).toBeLessThan(run.indexOf('if (answer.ok) return'))
  })
  it('says stale in a toast, not in the error box', () => {
    expect(run).toMatch(/if \(answer\.reason === 'stale'\) toast\.info\(t\('git\.lines\.stale'\)\)\s*else setFailure/)
  })
})
