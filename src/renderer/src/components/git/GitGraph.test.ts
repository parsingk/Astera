import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { layoutGraph } from '../../../../core/git/graph'
import type { GitCommitRow } from '../../../../core/git/panelTypes'
import { GitGraph } from './GitGraph'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const commits = (n: number): GitCommitRow[] =>
  Array.from({ length: n }, (_, i) => ({ hash: `h${i}`.padEnd(40, '0'), parents: i + 1 < n ? [`h${i + 1}`.padEnd(40, '0')] : [], author: 'parsingk', email: 'p@x', time: 1_700_000_000 - i * 60, subject: `subject ${i}`, refs: [] }))

const render = (rows: GitCommitRow[], statusTotal: number): string =>
  renderToStaticMarkup(
    React.createElement(GitGraph, {
      rows,
      graph: layoutGraph(rows).rows,
      head: rows[0]?.hash ?? null,
      statusTotal,
      selected: null,
      onSelect: noop,
      loading: false,
      more: false,
      onNearEnd: noop,
      reveal: null,
      shown: true,
      scope: 'all',
      onScope: noop
    })
  )

describe('GitGraph', () => {
  it('leads with the uncommitted row when the work tree has changes', () => {
    const html = render(commits(3), 3)
    const at = html.indexOf('git.graph.uncommitted{&quot;count&quot;:3}')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(html.indexOf('subject 0'))
    expect(render(commits(3), 0)).not.toContain('git.graph.uncommitted')
  })

  it('draws ref chips by kind', () => {
    const rows = commits(2)
    rows[0].refs = [
      { kind: 'branch', name: 'main', current: true },
      { kind: 'remote', name: 'origin/main' },
      { kind: 'tag', name: 'v1.0' }
    ]
    const html = render(rows, 0)
    expect(html).toContain('git-chip branch')
    expect(html).toContain('git-chip remote')
    expect(html).toContain('git-chip tag')
    expect(html).toContain('● main')
  })

  it('puts only the rows in view in the markup', () => {
    const html = render(commits(5000), 0)
    expect(html).toContain('subject 0')
    expect(html).not.toContain('subject 400')
    expect((html.match(/class="git-row/g) ?? []).length).toBeLessThan(60)
  })

  it('heads the table with its columns and the scope', () => {
    const html = render(commits(1), 0)
    for (const key of ['git.graph.col.graph', 'git.graph.col.description', 'git.graph.col.date', 'git.graph.col.author', 'git.graph.col.commit', 'git.graph.scope.all']) expect(html).toContain(key)
  })

  // The screen check found the date, author and commit headings sitting left of their cells: the scope took room at
  // the row's end that the rows do not have. Inside the description heading it takes room only from that column.
  it('keeps the scope inside the description heading, so the other headings sit over their cells', () => {
    const html = render(commits(1), 0)
    const head = html.slice(html.indexOf('git-graph-head'), html.indexOf('git-graph-body'))
    const desc = head.slice(head.indexOf('git-cell-desc'), head.indexOf('git-cell-date'))
    expect(desc).toContain('git.graph.col.description')
    expect(desc).toContain('git.graph.scope.all')
  })
})

describe('GitGraph scroll', () => {
  const src = readFileSync(path.join(__dirname, 'GitGraph.tsx'), 'utf8')
  it('puts the list back where it was when shown again (a body moved out and back loses its scroll)', () => {
    expect(src).toMatch(/if \(shown && body\) body\.scrollTop = lastTop\.current/)
  })
})
