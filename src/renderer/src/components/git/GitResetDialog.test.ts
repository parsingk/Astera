import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitResetDialog } = await import('./GitResetDialog')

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
})
