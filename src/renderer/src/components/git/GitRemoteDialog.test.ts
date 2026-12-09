// The Git panel's new remote (git panel design §10, board G5e 1): a name git takes and a URL, from the + on the 원격
// heading.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitRemoteDialog, remoteAddOff } = await import('./GitRemoteDialog')

const SRC = readFileSync(fileURLToPath(new URL('./GitRemoteDialog.tsx', import.meta.url)), 'utf8')

describe('GitRemoteDialog', () => {
  const html = renderToStaticMarkup(React.createElement(GitRemoteDialog, { taken: ['origin'], onSubmit: () => {}, onCancel: () => {} }))

  it('asks for a name and a URL, says what a fetch then shows, and starts with 추가 off', () => {
    expect(html).toContain('git.remote.addTitle')
    expect(html).toContain('git.remote.name')
    expect(html).toContain('git.remote.url')
    expect(html).toContain('git.remote.addHint')
    expect(html.slice(html.lastIndexOf('<button'))).toContain('disabled')
  })

  it('keeps 추가 off until both are filled, the name is one git takes and not taken, and the URL is one main takes', () => {
    expect(remoteAddOff('', 'https://x/y.git', [])).toBe('empty')
    expect(remoteAddOff('up', '  ', [])).toBe('empty')
    expect(remoteAddOff('a..b', 'https://x/y.git', [])).toBe('badName')
    expect(remoteAddOff('-x', 'https://x/y.git', [])).toBe('badName')
    expect(remoteAddOff('origin', 'https://x/y.git', ['origin'])).toBe('taken')
    expect(remoteAddOff('up', '-u', [])).toBe('badUrl')
    expect(remoteAddOff('up', 'https://x/y.git\nz', [])).toBe('badUrl')
    expect(remoteAddOff('up', 'x'.repeat(2049), [])).toBe('badUrl')
    expect(remoteAddOff('upstream', 'https://github.com/example/astera.git', ['origin'])).toBeNull()
  })

  it('keeps Tab inside, closes on Escape and gives the focus back, as the app dialogs do', () => {
    expect(SRC).toMatch(/useDialogFocus\(box, true, \{/)
    expect(SRC).toMatch(/<div ref=\{box\} className="modal [^"]*" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
  })

  it('closes on Escape typed in either field, as the tag name does', () => {
    expect(SRC).toMatch(/if \(e\.key === 'Escape'\) \{\s*e\.preventDefault\(\)\s*onCancel\(\)/)
    expect(SRC.match(/onKeyDown=\{keys\}/g)).toHaveLength(2)
  })

  it('sends the URL trimmed', () => {
    expect(SRC).toMatch(/onSubmit\(\{ name, url: url\.trim\(\) \}\)/)
  })

  it('draws the URL in the app monospace font, and the ja remove question ends as every ja title does', async () => {
    const css = readFileSync(fileURLToPath(new URL('../../styles.css', import.meta.url)), 'utf8')
    expect(css).toContain('.git-remote-url { font-family: var(--mono); }')
    const { ja } = await import('../../../../core/i18n/messages/ja')
    expect(ja['git.remote.removeTitle']?.endsWith('？')).toBe(true)
  })
})
