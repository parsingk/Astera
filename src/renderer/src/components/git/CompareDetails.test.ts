import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { GitCompare } from '../../../../core/git/panelTypes'
import { CompareDetails } from './CompareDetails'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const compare = (over: Partial<GitCompare> = {}): GitCompare => ({
  from: '9a17b3e0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  to: 'd296a113bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  files: [
    { id: '1', path: 'src/a.ts', status: 'modified', additions: 5, deletions: 2 },
    { id: '2', path: 'b.md', status: 'added', additions: 3, deletions: 0 }
  ],
  total: 2,
  ...over
})
const render = (c: GitCompare): string => renderToStaticMarkup(React.createElement(CompareDetails, { compare: c, onSelect: noop, onOpenFile: noop }))

describe('CompareDetails', () => {
  it('names the two commits, older to newer, each a button that selects it', () => {
    const html = render(compare())
    expect(html).toContain('git.compare.title')
    expect(html).toMatch(/<button[^>]*>9a17b3e0<\/button>/)
    expect(html).toMatch(/<button[^>]*>d296a113<\/button>/)
    expect(html.indexOf('9a17b3e0')).toBeLessThan(html.indexOf('d296a113'))
  })

  it('sums the files and lines and lists the files with the hint under them', () => {
    const html = render(compare())
    expect(html).toContain('git.compare.summary{&quot;count&quot;:2}')
    expect(html).toContain('+8')
    expect(html).toContain('−2')
    expect(html).toContain('a.ts')
    expect(html).toContain('b.md')
    expect(html.indexOf('git.compare.hint')).toBeGreaterThan(html.indexOf('b.md'))
  })

  it('says how many files a cut list leaves out', () => {
    expect(render(compare({ total: 3 }))).toContain('git.details.moreOne')
    expect(render(compare())).not.toContain('git.details.more')
  })

  it('passes a right click on a file to the file menu', () => {
    const src = readFileSync(path.join(__dirname, 'CompareDetails.tsx'), 'utf8')
    expect(src).toMatch(/onMenu=\{onFileMenu \? \(x, y\) => onFileMenu\(f, x, y\) : undefined\}/)
  })

  it('names Cmd beside Ctrl in its hint, as a Mac takes a Ctrl click for the context menu', async () => {
    const { CATALOGS, LANGS } = await import('../../../../core/i18n')
    for (const lang of LANGS) expect(CATALOGS[lang].messages['git.compare.hint'], lang).toContain('Cmd')
  })
})
