import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { GitStatusEntry, GitStatusSummary } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitResetDialog, hardResetQuestion } = await import('./GitResetDialog')

const render = (agentLines?: string): string =>
  renderToStaticMarkup(React.createElement(GitResetDialog, { target: 'main', commit: { hash: 'abcdef12', subject: 'fix it' }, agentLines, onSubmit: () => {}, onCancel: () => {} }))

describe('GitResetDialog', () => {
  it('offers soft, mixed and hard with mixed checked', () => {
    const html = render()
    expect(html).toContain('git.reset.body{&quot;target&quot;:&quot;main&quot;,&quot;commit&quot;:&quot;abcdef12 fix it&quot;}')
    const radios = html.match(/<input type="radio"[^>]*\/>git\.reset\.\w+/g) ?? []
    expect(radios.map((r) => r.slice(r.lastIndexOf('git.reset.')))).toEqual(['git.reset.soft', 'git.reset.mixed', 'git.reset.hard'])
    expect(radios.filter((r) => r.includes('checked=""')).map((r) => r.slice(r.lastIndexOf('git.reset.')))).toEqual(['git.reset.mixed'])
    expect(html).toContain('git.confirm.reset')
  })

  it('closes on Escape through useDialogFocus', () => {
    const SRC = readFileSync(fileURLToPath(new URL('./GitResetDialog.tsx', import.meta.url)), 'utf8')
    expect(SRC).toMatch(/useDialogFocus\(box, true, \{[^}]*onClose: onCancel/)
    expect(SRC).toMatch(/<div ref=\{box\} className="modal [^"]*" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
  })

  it('shows the agent lines when there are some', () => {
    expect(render('세션 wide 가 이 폴더에서 열려 있습니다')).toContain('세션 wide 가 이 폴더에서 열려 있습니다')
    expect(render()).not.toContain('git-reset-agents')
  })

  it('shows two agent sessions of the same name as two lines', () => {
    const html = render('세션 a 가 이 폴더에서 열려 있습니다\n세션 a 가 이 폴더에서 열려 있습니다')
    expect(html.split('세션 a 가').length - 1).toBe(2)
  })
})

describe('hardResetQuestion', () => {
  const t = (key: string, p?: Record<string, unknown>): string => (p ? key + JSON.stringify(p) : key)
  const entry = (path: string, worktree: GitStatusEntry['worktree'], index: GitStatusEntry['index'] = null): GitStatusEntry => ({ path, index, worktree })
  const status = (entries: GitStatusEntry[], total = entries.length): GitStatusSummary =>
    ({ branch: 'main', head: 'a'.repeat(40), upstream: null, ahead: null, behind: null, entries, total })

  it('asks nothing when the reset loses nothing', () => {
    expect(hardResetQuestion(status([entry('new.txt', 'untracked')]), { commits: 0, untracked: [] }, 'main', t)).toBeNull()
  })

  it('lists the changed files, and the untracked files the target holds, which the reset writes over', () => {
    const q = hardResetQuestion(status([entry('a.txt', 'modified'), entry('x.txt', 'untracked')]), { commits: 0, untracked: ['x.txt'] }, 'main', t)
    expect(q?.title).toBe('git.reset.hardTitle')
    expect(q?.code).toBe('a.txt\nx.txt')
    expect(q?.body).toContain('git.reset.hardFiles')
    expect(q?.body).toContain('git.reset.hardUntracked')
  })

  it('asks about untracked files written over even with nothing else changed or leaving', () => {
    const q = hardResetQuestion(status([entry('x.txt', 'untracked')]), { commits: 0, untracked: ['x.txt'] }, 'main', t)
    expect(q?.title).toBe('git.reset.hardTitle')
    expect(q?.code).toBe('x.txt')
  })

  it('says how many files the cut list leaves out', () => {
    const q = hardResetQuestion(status([entry('a.txt', 'modified')], 2001), { commits: 0, untracked: [] }, 'main', t)
    expect(q?.code).toBe('a.txt\ngit.details.more{"count":2000}')
    const cutUntracked = hardResetQuestion(status([entry('n.txt', 'untracked')], 3), { commits: 0, untracked: [] }, 'main', t)
    expect(cutUntracked?.title).toBe('git.reset.hardTitle')
  })

  it('names the commits leaving the branch, with the plain title when no file changes', () => {
    const q = hardResetQuestion(status([]), { commits: 1, untracked: [] }, 'main', t)
    expect(q?.title).toBe('git.reset.title')
    expect(q?.body).toBe('git.reset.hardCommits{"count":1,"target":"main"}')
    expect(q?.code).toBeUndefined()
  })
})
