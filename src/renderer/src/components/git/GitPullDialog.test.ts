import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { GitPullRequest, GitSidebarRefs } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitPullDialog } = await import('./GitPullDialog')

const REMOTES: GitSidebarRefs['remotes'] = [
  { name: 'origin', url: null, branches: [{ name: 'main', tip: 'c1' }, { name: 'trunk', tip: 'c2' }] },
  { name: 'mirror', url: null, branches: [] },
]
const render = (initial: GitPullRequest, agents: { id: string; name: string; working: boolean }[] = []): string =>
  renderToStaticMarkup(React.createElement(GitPullDialog, { remotes: REMOTES, initial, agents, onSubmit: () => {}, onCancel: () => {} }))
/** The confirm button: the last button, the primary one. */
const confirmButton = (html: string): string => html.slice(html.lastIndexOf('<button'))

describe('GitPullDialog', () => {
  it('starts on the initial remote, branch and mode', () => {
    const html = render({ remote: 'origin', branch: 'trunk', rebase: true })
    expect(html).toContain('>origin<')
    expect(html).toContain('>trunk<')
    expect(html).toMatch(/<input type="radio"[^>]*checked=""[^>]*\/>git\.pull\.rebase/)
    expect(html).not.toMatch(/<input type="radio"[^>]*checked=""[^>]*\/>git\.pull\.merge/)
    expect(confirmButton(html)).not.toContain('disabled')
  })

  it('names the agent sessions and asks about Pull only when there are agents', () => {
    expect(render({ remote: 'origin', branch: 'main', rebase: false })).not.toContain('git.agent.askPull')
    const html = render({ remote: 'origin', branch: 'main', rebase: false }, [{ id: 's1', name: 'wide', working: true }])
    expect(html).toContain('git.agent.inQuestion{&quot;name&quot;:&quot;wide&quot;}')
    expect(html).toContain('git.agent.askPull')
  })

  it('keeps the confirm off with no branch, and says the remote has none to pull', () => {
    const html = render({ remote: 'mirror', branch: '', rebase: false })
    expect(confirmButton(html)).toContain('disabled')
    expect(html).toContain('git.pull.noBranch')
    expect(confirmButton(render({ remote: 'origin', branch: '', rebase: false }))).toContain('disabled')
  })
})

describe('GitPullDialog keyboard', () => {
  const SRC = readFileSync(fileURLToPath(new URL('./GitPullDialog.tsx', import.meta.url)), 'utf8')
  it('keeps Tab inside, closes on Escape and gives the focus back, as the app dialogs do', () => {
    expect(SRC).toMatch(/useDialogFocus\(box, true, \{/)
    expect(SRC).toMatch(/<div ref=\{box\} className="modal [^"]*" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
  })
})
