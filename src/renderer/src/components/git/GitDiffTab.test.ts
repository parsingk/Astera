import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { GitDiffTab, gitDiffTitle, nextHunkTop } from './GitDiffTab'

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
      React.createElement(GitDiffTab, { target: { root: '/repo', side: 'working', path: 'src/app/a.ts' }, visible: true })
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
  it('splits the path in its heading as the file rows do', () => {
    expect(src).toMatch(/const \{ name, dir \} = splitPath\(target\.path\)/)
  })
  it('says a folder holds another repository instead of saying it has no changes', () => {
    expect(src).toMatch(/reply\.folder \? t\('git\.diff\.folder'\)/)
  })
})
