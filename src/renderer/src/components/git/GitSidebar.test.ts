import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { GitSidebar } from './GitSidebar'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const html = renderToStaticMarkup(
  React.createElement(GitSidebar, {
    statusTotal: 3,
    refs: {
      branches: [
        { name: 'main', current: true, upstream: 'origin/main', ahead: 2, behind: 0, tip: 'a'.repeat(40), merged: true },
        { name: 'feat/x', current: false, upstream: null, ahead: null, behind: null, tip: 'b'.repeat(40), merged: false }
      ],
      remotes: [{ name: 'origin', url: null, branches: [{ name: 'main', tip: 'c'.repeat(40) }] }, { name: 'mirror', url: null, branches: [] }],
      tags: [{ name: 'v1.0', tip: 'd'.repeat(40) }],
      stashes: [
        { ref: 'stash@{0}', hash: 'c'.repeat(40), message: 'WIP on main: experiment' },
        { ref: 'stash@{1}', hash: 'e'.repeat(40), message: 'On main: older' }
      ]
    },
    view: 'stash',
    selectedStash: 'e'.repeat(40),
    onStash: noop,
    onFileStatus: noop,
    onHistory: noop,
    onTip: noop,
    onActivate: noop,
    onMenu: noop,
    onAddRemote: noop,
    submodules: [],
    onOpenSubmodule: noop
  })
)

describe('GitSidebar', () => {
  it('lists its sections in Sourcetree\'s order', () => {
    const keys = ['git.sidebar.workspace', 'git.sidebar.branches', 'git.sidebar.tags', 'git.sidebar.remotes', 'git.sidebar.stashes']
    const at = keys.map((k) => html.indexOf(k))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('marks the current branch and how far it is ahead', () => {
    expect(html).toContain('● main')
    expect(html).toContain('↑2')
    expect(html).toContain('feat/x')
  })

  it('folds the tags and counts them, and lists the stash', () => {
    // One tag reads in the singular ("1 tag", not "1 tags")
    expect(html).toContain('git.sidebar.tagCountOne')
    expect(html).toContain('WIP on main: experiment')
  })

  it('lists each stash as a button and marks the selected one', () => {
    const rows = html.match(/<button[^>]*title="stash@\{\d\}: [^"]*"[^>]*>/g) ?? []
    expect(rows).toHaveLength(2)
    expect(rows[0]).not.toContain('git-side-item on')
    expect(rows[1]).toContain('class="git-side-item on"')
    // With a stash chosen, neither workspace entry reads as chosen
    expect(html).not.toMatch(/class="git-side-item on"[^>]*>git\.sidebar\.(fileStatus|history)/)
  })

  it('has no search entry in G1', () => {
    expect(html).not.toContain('git.sidebar.search')
  })

  it('lists a configured remote that has no fetched branch', () => {
    expect(html).toContain('mirror')
  })

  it('checks out on a double click and opens a menu on a right click, on branches, tags and remote branches', () => {
    const src = readFileSync(path.join(__dirname, 'GitSidebar.tsx'), 'utf8')
    expect(src).toMatch(/onDoubleClick=\{\(\) => onActivate\(\{ kind: 'branch', row: b \}\)\}/)
    expect(src).toMatch(/onDoubleClick=\{\(\) => onActivate\(\{ kind: 'remoteBranch', remote: r\.name, name: b\.name \}\)\}/)
    for (const item of ["\\{ kind: 'branch', row: b \\}", "\\{ kind: 'tag', name: tag\\.name \\}", "\\{ kind: 'remoteBranch', remote: r\\.name, name: b\\.name \\}"]) {
      expect(src).toMatch(new RegExp(`onContextMenu=\\{\\(e\\) => menu\\(e, ${item}\\)\\}`))
    }
  })

  it('adds a remote from a + on the 원격 heading and opens a menu on a remote row', () => {
    const src = readFileSync(path.join(__dirname, 'GitSidebar.tsx'), 'utf8')
    expect(html).toContain('aria-label="git.remote.add"')
    expect(src).toMatch(/onClick=\{onAddRemote\}/)
    expect(src).toMatch(/onContextMenu=\{\(e\) => menu\(e, \{ kind: 'remote', name: r\.name \}\)\}/)
  })

  it('draws no 서브모듈 heading when the repository has none', () => {
    expect(html).not.toContain('git.sidebar.submodules')
  })

  it('lists each submodule with a chip for its state, a menu on right click and opens one with a checkout on double click', () => {
    const C = 'c'.repeat(40)
    const withSubs = renderToStaticMarkup(
      React.createElement(GitSidebar, {
        statusTotal: 0,
        refs: { branches: [], remotes: [], tags: [], stashes: [] },
        view: 'history',
        selectedStash: null,
        onStash: noop,
        onFileStatus: noop,
        onHistory: noop,
        onTip: noop,
        onActivate: noop,
        onMenu: noop,
        onAddRemote: noop,
        submodules: [
          { path: 'packages/sdk', commit: C, state: 'uninitialized' },
          { path: 'vendor/icons', commit: C, state: 'changed' },
          { path: 'a (b)', commit: C, state: 'conflict' },
          { path: 'docs/site', commit: C, state: 'ok' }
        ],
        onOpenSubmodule: noop
      })
    )
    expect(withSubs).toContain('git.sidebar.submodules')
    for (const p of ['packages/sdk', 'vendor/icons', 'a (b)', 'docs/site']) expect(withSubs).toContain(p)
    expect(withSubs).toContain('git-side-chip uninitialized">git.submodule.state.uninitialized')
    expect(withSubs).toContain('git-side-chip changed">git.submodule.state.changed')
    expect(withSubs).toContain('git-side-chip conflict">git.submodule.state.conflict')
    expect(withSubs).not.toContain('git.submodule.state.ok')
    const src = readFileSync(path.join(__dirname, 'GitSidebar.tsx'), 'utf8')
    expect(src).toMatch(/onContextMenu=\{\(e\) => menu\(e, \{ kind: 'submodule', sub: s \}\)\}/)
    expect(src).toMatch(/onDoubleClick=\{\(\) => \{\s*if \(s\.state !== 'uninitialized'\) onOpenSubmodule\(s\)\s*\}\}/)
  })
})
