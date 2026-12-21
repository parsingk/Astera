// Remote workspace screens design §2.7: a server change's diff in a tab, drawn as the local diff view draws one.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ServerDiffTab } from './ServerDiffTab'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const target = { runtimeId: 'rt', projectId: 'p1', fileId: 'f1' }

describe('ServerDiffTab', () => {
  it('draws the diff the Runtime gave, with a binary file said in words', () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerDiffTab, {
        target,
        source: null,
        visible: true,
        initial: { ok: true, value: { file: { id: 'f1', path: 'a.bin', status: 'modified', binary: true }, diff: '', truncated: false } }
      })
    )
    expect(html).toContain('diff-view')
    expect(html).toContain('jobs.changes.binaryDiff')
  })
  it('draws the rows of a text diff', () => {
    const diff = '@@ -1 +1 @@\n-old\n+new\n'
    const html = renderToStaticMarkup(
      React.createElement(ServerDiffTab, { target, source: null, visible: true, initial: { ok: true, value: { file: { id: 'f1', path: 'a.ts', status: 'modified' }, diff, truncated: false } } })
    )
    expect(html).toContain('diff-add')
    expect(html).toContain('new')
  })
  it("a gone Runtime's diff tab says so and asks nothing", () => {
    const diff = vi.fn()
    const source = { diff } as never
    const html = renderToStaticMarkup(React.createElement(ServerDiffTab, { target, source, visible: true, gone: true }))
    expect(html).toContain('workspace.server.file.gone')
    expect(html).not.toContain('files.editor.loading')
    expect(diff).not.toHaveBeenCalled()
  })
})
