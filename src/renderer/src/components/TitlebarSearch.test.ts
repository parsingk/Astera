import { describe, it, expect } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { CATALOGS } from '../../../core/i18n'
import { TitlebarSearch, titlebarSearchTarget } from './TitlebarSearch'

// The palette opened only from its keys, and nothing on screen said there was one: Windows and Linux have no menu bar
// (main/index.ts), so a person who never pressed Ctrl+P never learned it existed, nor the actions reached only from it
// (the layout presets, sending a selection). The title bar's middle now holds a box that says what it finds and with
// which key, the rail's way of teaching a key where it is clicked (App.tsx, the explorer button).
const render = (props: { label: string; chord?: string }): string =>
  renderToStaticMarkup(React.createElement(TitlebarSearch, { ...props, onOpen: () => {} }))

describe('TitlebarSearch', () => {
  it('says what it finds and the key that opens the same box, also to a screen reader and on hover', () => {
    const html = render({ label: 'Search files and commands', chord: 'Ctrl+P' })
    expect(html).toContain('type="button"')
    expect(html).toContain('<span class="tb-search-label">Search files and commands</span>')
    expect(html).toContain('<kbd class="tb-search-chord">Ctrl+P</kbd>')
    expect(html).toContain('aria-label="Search files and commands (Ctrl+P)"')
    expect(html).toContain('title="Search files and commands (Ctrl+P)"')
  })

  // A key the person took away in Settings, Shortcuts: the box still opens the palette, and names no key it does not have
  it('names no key when the action has none', () => {
    const html = render({ label: 'Search commands' })
    expect(html).not.toContain('<kbd')
    expect(html).toContain('aria-label="Search commands"')
    expect(html).toContain('title="Search commands"')
  })

  // The title bar maximizes on a double-click through a React handler, and drags the window wherever app-region is drag
  it('keeps a double-click from maximizing the window, and a press from dragging it', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'TitlebarSearch.tsx'), 'utf8')
    expect(src).toContain('onDoubleClick={(e) => e.stopPropagation()}')
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles.css'), 'utf8')
    expect(css).toMatch(/\.tb-search \{[^}]*-webkit-app-region: no-drag;/)
  })

  // The palette gives focus back on closing to where it was as it opened (App.tsx openPalette). A click focused the
  // button first, so Escape left the person on the title bar instead of the terminal or editor they were in, where the
  // key would have left them (screen check). A press keeps the focus where it is; Tab and Enter still reach the button.
  it('leaves the focus where it was when clicked, so the palette gives it back there', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'TitlebarSearch.tsx'), 'utf8')
    expect(src).toContain('onMouseDown={(e) => e.preventDefault()}')
  })
})

describe('titlebarSearchTarget', () => {
  // With a project the box opens where Ctrl+P does, on its files; without one that list could only say to open a
  // project, so it opens on the actions instead and says so
  it('opens on files with a project, and on actions without one', () => {
    expect(titlebarSearchTarget(true)).toEqual({ action: 'file.quickOpen', labelKey: 'titlebar.search.files' })
    expect(titlebarSearchTarget(false)).toEqual({ action: 'palette.open', labelKey: 'titlebar.search.actions' })
  })

  it('has its wording in every language', () => {
    for (const [lang, { messages }] of Object.entries(CATALOGS)) {
      const c = messages as Record<string, string | undefined>
      expect(c['titlebar.search.files'], lang).toBeTruthy()
      expect(c['titlebar.search.actions'], lang).toBeTruthy()
    }
  })
})
