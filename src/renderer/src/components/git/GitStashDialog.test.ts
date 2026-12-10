import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitStashDialog } = await import('./GitStashDialog')

const render = (onlyUntracked: boolean, agents: { id: string; name: string; working: boolean }[] = []): string =>
  renderToStaticMarkup(React.createElement(GitStashDialog, { onlyUntracked, agents, onSubmit: () => {}, onCancel: () => {} }))
/** The confirm button: the last button, the primary one. */
const confirmButton = (html: string): string => html.slice(html.lastIndexOf('<button'))

describe('GitStashDialog', () => {
  it('starts with an empty message and both boxes off', () => {
    const html = render(false)
    expect(html).toContain('git.stash.title')
    expect(html).toContain('git.stash.body')
    expect(html).toMatch(/<input[^>]*maxLength="1000"[^>]*value=""|<input[^>]*value=""[^>]*maxLength="1000"/)
    expect(html).not.toMatch(/type="checkbox"[^>]*checked/)
    expect(html).toContain('git.stash.keepIndex')
    expect(html).toContain('git.stash.untracked')
    expect(confirmButton(html)).toContain('git.confirm.stash')
    expect(confirmButton(html)).not.toContain('disabled')
    expect(html).not.toContain('git.stash.onlyUntracked')
  })

  it('turns Stash off and says why when only untracked files changed', () => {
    const html = render(true)
    expect(confirmButton(html)).toContain('disabled')
    expect(html).toContain('git.stash.onlyUntracked')
  })

  it('shows the agent lines and the stash question with sessions in the folder', () => {
    expect(render(false)).not.toContain('git.agent.askStash')
    const html = render(false, [{ id: 's1', name: 'wide', working: true }])
    expect(html).toContain('git.agent.inQuestion{&quot;name&quot;:&quot;wide&quot;}')
    expect(html).toContain('git.agent.askStash')
  })
})

describe('the stash dialog stylesheet', () => {
  it('keeps the dialog check boxes at their own width, as in the pull and push dialogs', () => {
    const css = readFileSync(path.resolve(__dirname, '../../styles.css'), 'utf8')
    expect(css).toContain('.modal.git-stash-dialog label.check-small')
  })
})
