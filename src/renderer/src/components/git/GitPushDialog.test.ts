import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { GitBranchRow, GitSidebarRefs } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
vi.mock('../../lib/confirm', () => ({ confirmModal: vi.fn(async () => true) }))
const { GitPushDialog } = await import('./GitPushDialog')

const row = (over: Partial<GitBranchRow>): GitBranchRow => ({ name: 'main', current: true, upstream: null, ahead: null, behind: null, tip: 'c1', merged: true, ...over })
const REFS: GitSidebarRefs = {
  branches: [row({ name: 'main', upstream: 'origin/trunk' }), row({ name: 'feat', current: false }), row({ name: '기능/한글', current: false, upstream: 'mirror/x' })],
  remotes: [
    { name: 'origin', url: null, branches: [{ name: 'trunk', tip: 'c1' }] },
    { name: 'mirror', url: null, branches: [{ name: 'x', tip: 'c1' }] },
  ],
  tags: [],
  stashes: [],
}
const render = (branches: string[]): string =>
  renderToStaticMarkup(React.createElement(GitPushDialog, { refs: REFS, initial: { remote: 'origin', branches }, agents: [], onSubmit: () => {}, onCancel: () => {} }))
const confirmButton = (html: string): string => html.slice(html.lastIndexOf('<button'))
const NBSP = String.fromCharCode(160)

describe('GitPushDialog', () => {
  it('lists every local branch with where it lands on the remote', () => {
    const html = render(['main']).split(NBSP).join(' ')
    expect(html).toContain('main → origin/trunk')
    expect(html).toContain('feat → origin/feat')
    expect(html).toContain('기능/한글 → origin/기능/한글')
  })

  it('starts with the initial branches checked and the others not', () => {
    const html = render(['feat'])
    const box = (name: string): string => {
      const at = html.indexOf(`data-branch="${name}"`)
      return html.slice(html.lastIndexOf('<label', at), html.indexOf('</label>', at))
    }
    expect(box('feat')).toContain('checked=""')
    expect(box('main')).not.toContain('checked=""')
  })

  it('keeps the confirm off with nothing checked', () => {
    expect(confirmButton(render([]))).toContain('disabled')
    expect(confirmButton(render(['main']))).not.toContain('disabled')
  })
})

describe('GitPushDialog force question', () => {
  const SOURCE = readFileSync(fileURLToPath(new URL('./GitPushDialog.tsx', import.meta.url)), 'utf8')
  it('names the tags as well as the branches it overwrites', () => {
    expect(SOURCE).toMatch(/\.\.\.\(tags \? \[t\('git\.push\.tags'\)\] : \[\]\)/)
  })
})

describe('GitPushDialog keyboard', () => {
  const SRC = readFileSync(fileURLToPath(new URL('./GitPushDialog.tsx', import.meta.url)), 'utf8')
  it('keeps Tab inside, closes on Escape and gives the focus back, as the app dialogs do', () => {
    expect(SRC).toMatch(/useDialogFocus\(box, true, \{/)
    expect(SRC).toMatch(/<div ref=\{box\} className="modal [^"]*" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
  })
})
