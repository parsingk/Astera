import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { blameRows, commitDate } from '../../lib/gitPanelModel'
import { BlameHead, BlameLines, gitBlameTitle } from './GitBlameTab'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const A = 'a1b2c3d4'.repeat(5)
const B = 'f0e1d2c3'.repeat(5)
const commits = { [A]: { author: 'Kim', time: 1796784530, summary: 'first change' }, [B]: { author: 'Lee', time: 1796789969, summary: 'second change' } }
const lines = blameRows([
  { hash: A, text: 'one' },
  { hash: A, text: 'two' },
  { hash: null, text: 'mine' },
  { hash: B, text: '  <b>x</b>' }
])
const noop = (): void => {}
const src = readFileSync(path.join(__dirname, 'GitBlameTab.tsx'), 'utf8')

describe('gitBlameTitle', () => {
  it('names the file, with Blame and what it blames beside it, so two blames of one file tell apart', () => {
    expect(gitBlameTitle({ root: '/r', rev: 'working', path: 'src/a/b.tsx' }, (k) => k)).toEqual({ name: 'b.tsx', side: 'git.blame.tab · git.blame.sideWorking' })
    expect(gitBlameTitle({ root: '/r', rev: 'abcdef0123456789', path: 'b.tsx' }, (k) => k)).toEqual({ name: 'b.tsx', side: 'git.blame.tab · abcdef0' })
  })
})

describe('BlameLines', () => {
  const html = renderToStaticMarkup(React.createElement(BlameLines, { rows: lines, commits, selected: B, start: 0, end: lines.length, onPick: noop }))
  const rows = html.split('<div class="git-blame-row').slice(1)

  it('writes commit, author and date once per run of lines from one commit', () => {
    expect(rows).toHaveLength(4)
    expect(rows[0]).toContain(A.slice(0, 7))
    expect(rows[0]).toContain('Kim')
    expect(rows[0]).toContain(commitDate(commits[A].time, Date.now()))
    // Every row keeps the commit in its gutter title; only a run's first row writes it out
    expect(rows[1]).not.toContain('git-blame-hash')
    expect(rows[1]).not.toContain('git-blame-author')
  })

  it('says 커밋 안 됨 for a line not committed yet', () => {
    expect(rows[2]).toContain('git.blame.uncommitted')
  })

  it('numbers the lines from 1, keeps their text as written, and marks the selected commit lines', () => {
    expect(rows.map((r) => /class="git-blame-num">(\d+)</.exec(r)?.[1])).toEqual(['1', '2', '3', '4'])
    expect(rows[3]).toContain('  &lt;b&gt;x&lt;/b&gt;')
    expect(rows[3].startsWith(' first on"') || rows[3].startsWith(' on first"')).toBe(true)
    expect(rows[0].startsWith(' first"')).toBe(true)
  })

  it('puts the commit summary in the gutter title', () => {
    expect(rows[0]).toMatch(/title="[^"]*first change/)
  })
})

describe('BlameHead', () => {
  it('shows the folder and name, what it blames, how many commits, and 파일 기록', () => {
    const work = renderToStaticMarkup(React.createElement(BlameHead, { target: { root: '/r', rev: 'working', path: 'src/a/b.tsx' }, commits: 2, onHistory: noop }))
    expect(work).toContain('src/a/')
    expect(work).toContain('b.tsx')
    expect(work).toContain('git.blame.atWorking')
    expect(work).toContain('git.blame.commits')
    expect(work).toMatch(/<button[^>]*>git\.blame\.history<\/button>/)
    const at = renderToStaticMarkup(React.createElement(BlameHead, { target: { root: '/r', rev: A, path: 'b.tsx' }, commits: 1, onHistory: noop }))
    expect(at).toContain('git.blame.atCommit')
  })
})

describe('GitBlameTab', () => {
  it('says what it is doing, and why it shows no lines', () => {
    for (const k of ['git.blame.reading', 'git.blame.failed', 'git.blame.tooBig', 'git.blame.binary', 'git.blame.ignoreRevs']) expect(src).toContain(`'${k}'`)
  })

  it('a line click picks its commit, or the uncommitted changes for a line not committed', () => {
    expect(src).toMatch(/onPick=\{\(hash\) => \{\s*setSelected\(hash\)\s*if \(hash === null\) onWorking\(\)\s*else onCommit\(hash\)/)
  })

  it('reads a work tree blame again while shown, keeping the scroll, and only the newest read lands', () => {
    expect(src).toContain("window.api.on('gitPanel:changed', soon)")
    // Only the blamed file's own changes: a build writing elsewhere in the repository starts no blame
    expect(src).toMatch(/onFileChanges\(\(b\) => \{\s*if \(batchHasFile\(target\.root, target\.path, b\)\) soon\(\)/)
    expect(src).toMatch(/if \(visible && !wasVisible\.current && live\) void load\(\)/)
    expect(src).toMatch(/if \(n !== asked\.current\) return/)
    // The scroll as it is when the new blame lands, not as it was when the read started
    expect(src).toMatch(/if \(n !== asked\.current\) return\s*const top = bodyRef\.current\?\.scrollTop \?\? 0/)
  })

  it('never runs two blames at once: a change during a read reads once more after it', () => {
    expect(src).toMatch(/if \(running\.current\) \{\s*stale\.current = true\s*return\s*\}/)
    expect(src).toMatch(/\} while \(stale\.current\)/)
    expect(src).toMatch(/finally \{\s*running\.current = false/)
  })

  it('draws only the rows in view', () => {
    expect(src).toMatch(/visibleRange\(scrollTop, viewH, rows\.length, 20, BLAME_ROW_H\)/)
  })

  it('has its styles', () => {
    const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
    for (const c of ['.git-blame-body {', '.git-blame-row {', '.git-blame-row.on {', '.git-blame-row.first {', '.git-blame-gutter {', '.git-blame-num {', '.git-blame-text {'])
      expect(css, c).toContain(c)
  })
})
