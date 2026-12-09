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

const render = (rows: GitCommitRow[], statusTotal: number, selected: import('../../lib/gitPanelModel').GitSelection | null = null): string =>
  renderToStaticMarkup(
    React.createElement(GitGraph, {
      rows,
      graph: layoutGraph(rows).rows,
      head: rows[0]?.hash ?? null,
      statusTotal,
      selected,
      onSelect: noop,
      loading: false,
      more: false,
      onNearEnd: noop,
      reveal: null,
      shown: true,
      scope: 'all',
      onScope: noop,
      onRowMenu: noop
    })
  )

describe('GitGraph', () => {
  it('marks no row for a stash selection', () => {
    const rows = commits(3)
    expect(render(rows, 1, { kind: 'commit', hash: rows[1].hash })).toContain('aria-selected="true"')
    expect(render(rows, 1, { kind: 'stash', ref: 'stash@{0}', hash: rows[1].hash })).not.toContain('aria-selected="true"')
  })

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

  // The final review: past about 16 lanes the 220px column clipped the graph. As in Sourcetree, the person drags the
  // graph heading's edge wider.
  it('puts a handle on the graph heading that widens the column', () => {
    const html = render(commits(1), 0)
    const head = html.slice(html.indexOf('git-graph-head'), html.indexOf('git-cell-desc'))
    expect(head).toContain('role="separator"')
    expect(head).toContain('aria-label="git.resizeGraph"')
    expect(head).toContain('aria-valuemax="640"')
  })
})

// The screen check: dragged to 380px in a 714px table, the graph took the description's room down to a sliver. The
// description keeps 160px; the graph column gives way first.
describe('GitGraph column room', () => {
  const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
  it('keeps the description at 160px and lets the graph column give way down to 56px', () => {
    expect(css).toMatch(/\.git-cell-graph \{ flex: 0 1 auto; min-width: 56px;/)
    expect(css).toMatch(/\.git-cell-desc \{ flex: 1 1 0; min-width: 160px;/)
  })
})

describe('GitGraph scroll', () => {
  const src = readFileSync(path.join(__dirname, 'GitGraph.tsx'), 'utf8')
  it('puts the list back where it was when shown again (a body moved out and back loses its scroll)', () => {
    expect(src).toMatch(/if \(shown && body\) body\.scrollTop = lastTop\.current/)
  })

  it('opens a row menu on a commit row and not on the uncommitted row', () => {
    const src = readFileSync(path.join(__dirname, 'GitGraph.tsx'), 'utf8')
    const NL = String.fromCharCode(10)
    const line = (needle: string): string => {
      const at = src.indexOf(needle)
      return src.slice(at, src.indexOf(NL, at))
    }
    expect(line('<div key="working"')).not.toContain('onContextMenu')
    expect(line('<div key={r.hash}')).toMatch(/onContextMenu=\{\(e\) => \{[^}]*onRowMenu\(r\.hash, e\.clientX, e\.clientY, before\)/)
  })
})

const renderWith = (rows: GitCommitRow[], extra: Record<string, unknown>, statusTotal = 0, selected: import('../../lib/gitPanelModel').GitSelection | null = null): string =>
  renderToStaticMarkup(
    React.createElement(GitGraph, {
      rows,
      graph: layoutGraph(rows).rows,
      head: rows[0]?.hash ?? null,
      statusTotal,
      selected,
      onSelect: noop,
      loading: false,
      more: false,
      onNearEnd: noop,
      reveal: null,
      shown: true,
      scope: 'all',
      onScope: noop,
      onRowMenu: noop,
      ...extra
    })
  )

describe('GitGraph search, file history and compare', () => {
  it('draws plain rows with no uncommitted row', () => {
    expect(renderWith(commits(3), { plain: true }, 3)).not.toContain('git.graph.uncommitted')
  })

  it('marks the matched text in the subject, the author and the hash, case ignored', () => {
    const rows = commits(3)
    rows[1].subject = 'Add the Catalog search'
    const html = renderWith(rows, { plain: true, highlight: 'catalog' })
    expect(html).toContain('Add the <mark class="git-hit">Catalog</mark> search')
    expect(renderWith(rows, { plain: true, highlight: 'SING' })).toContain('par<mark class="git-hit">sing</mark>k')
    expect(renderWith(rows, { plain: true, highlight: 'H1' })).toContain('<mark class="git-hit">h1</mark>000000')
    // A hash is matched from its start only, as the search finds it
    expect(renderWith(rows, { plain: true, highlight: '000' })).not.toContain('<mark class="git-hit">000</mark>')
  })

  it('puts a note chip on a row, after its ref chips', () => {
    const rows = commits(2)
    const html = renderWith(rows, { plain: true, notes: { [rows[1].hash]: 'git.history.renamed' } })
    expect(html).toContain('<span class="git-chip note"')
    expect(html.indexOf('git.history.renamed')).toBeLessThan(html.indexOf('subject 1'))
  })

  it('shows a bar above the headings', () => {
    const html = renderWith(commits(1), { bar: React.createElement('span', { className: 'probe-bar' }, 'BAR') })
    expect(html.indexOf('probe-bar')).toBeGreaterThan(-1)
    expect(html.indexOf('probe-bar')).toBeLessThan(html.indexOf('git.graph.col.graph'))
  })

  it('marks both rows of a compare', () => {
    const rows = commits(3)
    const html = renderWith(rows, {}, 0, { kind: 'compare', from: rows[2].hash, to: rows[0].hash })
    expect(html.split('aria-selected="true"').length - 1).toBe(2)
  })

  it('compares on a Ctrl or Cmd click, and passes the commit selected before a right click to the row menu', () => {
    const src = readFileSync(path.join(__dirname, 'GitGraph.tsx'), 'utf8')
    expect(src).toMatch(/clickSelection\(selected, rows\[index - offset\]\.hash, rows, mod\)/)
    expect(src).toMatch(/onClick=\{\(e\) => selectAt\(i, e\.ctrlKey \|\| e\.metaKey\)\}/)
    expect(src).toMatch(/const before = selected\?\.kind === 'commit' && selected\.hash !== r\.hash \? selected\.hash : null/)
  })

  it('styles a match, a note chip and the bar', () => {
    const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
    expect(css).toMatch(/\.git-hit \{[^}]*background/)
    expect(css).toMatch(/\.git-chip\.note \{/)
  })

  it('scrolls to a reveal once: one that comes back after a list closes is not shown again', () => {
    const src = readFileSync(path.join(__dirname, 'GitGraph.tsx'), 'utf8')
    expect(src).toMatch(/if \(!reveal \|\| reveal\.n === revealed\.current\) return\s*revealed\.current = reveal\.n\s*show\(offset \+ reveal\.index, 'center'\)/)
  })
})
