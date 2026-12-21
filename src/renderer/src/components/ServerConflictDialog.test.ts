// Remote workspace screens design §2.5: a save that met a newer revision asks which text wins, and never picks alone.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { ServerConflictDialog } from './ServerConflictDialog'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

describe('ServerConflictDialog', () => {
  it('names the file and offers reload, overwrite and cancel in that order', () => {
    const html = renderToStaticMarkup(React.createElement(ServerConflictDialog, { name: 'a.ts', onChoose: () => {} }))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('workspace.server.conflict.title')
    expect(html).toContain('a.ts')
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])
    expect(buttons).toEqual(['workspace.server.conflict.reload', 'workspace.server.conflict.overwrite', 'workspace.server.conflict.cancel'])
  })
  it("keeps the keyboard as the app's dialogs do: Cancel takes the focus, Escape cancels, and the editor gets it back on close", () => {
    const src = readFileSync(new URL('./ServerConflictDialog.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/useDialogFocus\(box, true, \{ first: \(\) => cancelRef\.current, onClose: \(\) => onChooseRef\.current\('cancel'\) \}\)/)
    expect(src).toContain('ref={cancelRef}')
  })
})
