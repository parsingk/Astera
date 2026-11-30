import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { PaletteHints } from './PaletteHints'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

// The box opened on files (from Ctrl+P, or the title bar's box) offers its other two lists with their keys: the palette's
// own key is otherwise shown nowhere but Settings, since the action list leaves out the action that opened it.
const render = (props: { actionsChord?: string; textChord?: string }): string =>
  renderToStaticMarkup(React.createElement(PaletteHints, { ...props, onPick: () => {} }))

describe('PaletteHints', () => {
  it('offers the actions after > and the text in files after %, each with its key', () => {
    const html = render({ actionsChord: 'Ctrl+Shift+P', textChord: 'Ctrl+Shift+F' })
    expect(html).toMatch(/<button type="button" class="palette-hint"><span class="palette-hint-prefix">&gt;<\/span>palette\.title<kbd class="palette-chord">Ctrl\+Shift\+P<\/kbd><\/button>/)
    expect(html).toMatch(/<button type="button" class="palette-hint"><span class="palette-hint-prefix">%<\/span>shortcut\.search\.text<kbd class="palette-chord">Ctrl\+Shift\+F<\/kbd><\/button>/)
  })

  it('names no key an action does not have', () => {
    const html = render({})
    expect(html).not.toContain('<kbd')
    expect(html).toContain('palette.title')
    expect(html).toContain('shortcut.search.text')
  })
})

describe('CommandPalette shows the hints', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'CommandPalette.tsx'), 'utf8')

  // Only while the box is empty on files: once something is typed, or on another list, the rows are what matters. The hint
  // pressed is gone with the empty box, and the focus with it when the hint held it (reached by Tab, or a click the
  // screen check's helper focused): the box takes it back, so typing goes on in the list it switched to
  it('while the box is empty on files, and a hint switches the box to its list with the focus in the box', () => {
    expect(src).toMatch(/\{mode === 'files' && query === '' && \(\s*<PaletteHints/)
    expect(src).toMatch(/onPick=\{\(prefix\) => \{\s*setQuery\(prefix\)\s*setSelected\(0\)\s*pendingEnter\.current = false\s*(\/\/[^\n]*\s*)?inputRef\.current\?\.focus\(\)\s*\}\}/)
  })
})
