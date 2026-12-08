import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GitCommitDetail } from '../../../../core/git/panelTypes'
import { CommitDetails } from './CommitDetails'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const detail = (over: Partial<GitCommitDetail> = {}): GitCommitDetail => ({
  hash: 'abcdef0123456789abcdef0123456789abcdef01',
  parents: ['1111111122222222333333334444444455555555', '6666666677777777888888889999999900000000'],
  author: 'parsingk',
  email: 'p@x',
  time: 1_700_000_000,
  message: 'feat: a thing\n\nThe body.',
  files: [
    { id: '1', path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 },
    { id: '2', path: 'b.md', status: 'added', additions: 9, deletions: 0 }
  ],
  total: 2,
  ...over
})
const render = (d: GitCommitDetail): string =>
  renderToStaticMarkup(React.createElement(CommitDetails, { detail: d, onSelectParent: noop, onOpenFile: noop, onCopy: noop }))

describe('CommitDetails', () => {
  it('draws each parent as a button that selects it', () => {
    const html = render(detail())
    expect(html).toMatch(/<button[^>]*>11111111<\/button>/)
    expect(html).toMatch(/<button[^>]*>66666666<\/button>/)
  })

  it('lists the files with the hint under them', () => {
    const html = render(detail())
    expect(html).toContain('git.details.hint')
    expect(html).toContain('a.ts')
    expect(html).toContain('src/')
    expect(html).toContain('+3')
  })

  it('says how many more files a cut list leaves out', () => {
    expect(render(detail({ total: 2502 }))).toContain('git.details.more{&quot;count&quot;:2500}')
    expect(render(detail({ total: 3 }))).toContain('git.details.moreOne')
    expect(render(detail())).not.toContain('git.details.more')
  })
})
