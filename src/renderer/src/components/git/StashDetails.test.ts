import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { GitStash, GitStashDetail } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { StashDetails } = await import('./StashDetails')

const STASH: GitStash = { ref: 'stash@{0}', hash: 'a'.repeat(40), message: 'On main: catalog' }
const file = (p: string, status: 'modified' | 'added'): GitStashDetail['files'][number] => ({ id: p, path: p, status, additions: 1, deletions: 0 })
const DETAIL: GitStashDetail = {
  hash: 'a'.repeat(40),
  base: 'b'.repeat(40),
  message: 'On main: catalog',
  author: 'parsingk',
  email: 'p@x',
  time: 1_700_000_000,
  files: [file('a.txt', 'modified')],
  total: 1,
  untracked: { commit: 'c'.repeat(40), files: [file('new.txt', 'added')], total: 1 },
}
const render = (detail: GitStashDetail, busy = false): string =>
  renderToStaticMarkup(React.createElement(StashDetails, { stash: STASH, detail, busy, onApply: () => {}, onDrop: () => {}, onSelectBase: () => {}, onOpenFile: () => {} }))

describe('StashDetails', () => {
  it('shows the ref, the message, the base and the files, the untracked ones apart', () => {
    const html = render(DETAIL)
    expect(html).toContain('stash@{0}')
    expect(html).toContain('parsingk')
    expect(html).toContain('On main: catalog')
    expect(html).toContain('git.stash.base')
    expect(html).toMatch(/<button[^>]*>bbbbbbbb<\/button>/)
    const tracked = html.indexOf('a.txt')
    const heading = html.indexOf('git.stash.untrackedFiles')
    const loose = html.indexOf('new.txt')
    expect(tracked).toBeGreaterThan(0)
    expect(heading).toBeGreaterThan(tracked)
    expect(loose).toBeGreaterThan(heading)
    expect(html.slice(heading)).toContain('>?</span><span class="git-file-name">new.txt')
    expect(html).toContain('git.details.hint')
  })

  it('leaves the untracked heading out when the stash took none', () => {
    expect(render({ ...DETAIL, untracked: null })).not.toContain('git.stash.untrackedFiles')
  })

  it('turns 적용 off while busy and keeps 삭제 on', () => {
    const idle = render(DETAIL)
    expect(idle).toMatch(/<button[^>]*>git\.menu\.applyStash<\/button>/)
    expect(idle).not.toMatch(/<button[^>]*disabled[^>]*>git\.menu\.applyStash/)
    const busy = render(DETAIL, true)
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*>git\.menu\.applyStash/)
    expect(busy).not.toMatch(/<button[^>]*disabled[^>]*>git\.menu\.dropStash/)
  })

  it('draws its actions in a row', () => {
    const css = readFileSync(path.resolve(__dirname, '../../styles.css'), 'utf8')
    expect(css).toMatch(/\.git-stash-actions \{\s*display: flex;/)
    expect(css).toMatch(/\.git-stash-ref \{[^}]*color: var\(--accent\)/)
    expect(css).toMatch(/\.git-files-sub \{\s*display: flex;/)
    const html = render(DETAIL)
    expect(html).toContain('class="git-stash-actions"')
    expect(html).toContain('class="git-stash-ref"')
    expect(html).toContain('class="git-files-sub"')
  })
})

describe('StashDetails file menu', () => {
  it('passes a right click on a file to the file menu with the commit it is in', () => {
    const src = readFileSync(path.resolve(__dirname, 'StashDetails.tsx'), 'utf8')
    expect(src).toMatch(/onMenu=\{onFileMenu \? \(x, y\) => onFileMenu\(f, commit, x, y\) : undefined\}/)
  })
})
