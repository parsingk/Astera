// Server language servers (design §5.5): a server project's Problems tab offers only "고치기" (an agent here cannot reach
// the server's files, and a server row is no Task's finding), says whose problems they are, and says why there are none
// when the server cannot answer
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { Diagnostic } from '../../../core/problems/diagnostic'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))
const { ProblemsPanel } = await import('./ProblemsPanel')
const ko = (key: string, params?: Record<string, string | number>): string => translate('ko', key as never, params)

const row: Diagnostic = {
  schemaVersion: 1,
  id: 'lsp:server:typescript:p1:src/a.ts:1:1::0',
  source: { kind: 'lsp', id: 'typescript', label: 'TypeScript' },
  severity: 'error',
  message: 'x is not defined',
  path: '/home/u/repo/src/a.ts',
  root: '/home/u/repo',
  line: 1,
  column: 1
}
const draw = (props: Partial<React.ComponentProps<typeof ProblemsPanel>>): string =>
  renderToStaticMarkup(React.createElement(ProblemsPanel, { projectRoot: '/home/u/repo', problems: [row], onOpen: () => {}, onRefresh: () => {}, ...props }))

describe('ProblemsPanel for a server project', () => {
  it('draws only the actions it is given', () => {
    const html = draw({ actions: { fix: () => {} } })
    expect(html).toContain(ko('problems.fix'))
    expect(html).not.toContain(ko('problems.send'))
    expect(html).not.toContain(ko('problems.dismiss'))
    expect(html).toContain('problem-choose')
    const all = draw({ actions: { send: () => {}, fix: () => {}, dismiss: () => {}, undismiss: () => {} } })
    expect(all).toContain(ko('problems.send'))
    expect(all).toContain(ko('problems.dismiss'))
  })

  it('names the server and project, and says it found nothing in the open files', () => {
    const html = draw({ server: { name: 'dev-box', project: 'repo', notice: null } })
    expect(html).toContain(ko('problems.server.scope', { server: 'dev-box', project: 'repo' }))
    expect(html).not.toContain(ko('problems.scope'))
    expect(draw({ problems: [], server: { name: 'dev-box', project: 'repo', notice: null } })).toContain(ko('problems.server.empty'))
  })

  // Server tests real check (design §5.11): the line named only the language servers while failed tests were listed
  it("says the server's last test results are listed too when its Runtime keeps them", () => {
    const html = draw({ languageServers: true, server: { name: 'dev-box', project: 'repo', notice: null, tests: true } })
    expect(html).toContain(ko('problems.server.scopeTests', { server: 'dev-box', project: 'repo' }))
    expect(html).not.toContain(ko('problems.server.scope', { server: 'dev-box', project: 'repo' }))
  })

  // Final review (server tests), Minor 5: with the switch off, a test row hides the notice and the line still said the
  // language servers found the rows
  it('names only the test results while the language servers are off', () => {
    const html = draw({ languageServers: false, server: { name: 'dev-box', project: 'repo', notice: null, tests: true } })
    expect(html).toContain(ko('problems.server.scopeTestsOnly', { server: 'dev-box', project: 'repo' }))
    expect(html).not.toContain(ko('problems.server.scopeTests', { server: 'dev-box', project: 'repo' }))
  })

  it("says this computer's rows come from Jobs and test results, and the language servers while their switch is on", () => {
    expect(draw({})).toContain(ko('problems.scope'))
    const lsp = draw({ languageServers: true })
    expect(lsp).toContain(ko('problems.scopeLsp'))
    expect(lsp).not.toContain(ko('problems.scope'))
  })

  it('shows the notice in place of the rows', () => {
    const html = draw({ server: { name: 'dev-box', project: 'repo', notice: ko('problems.server.update') } })
    expect(html).toContain(ko('problems.server.update'))
    expect(html).not.toContain('x is not defined')
  })
})
