import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App.tsx cannot run without a full React + Electron harness, so its wiring is pinned by its text, as App.actions.test.ts
// does. The title bar's search box (components/TitlebarSearch.tsx) opens the palette the way its key would: through the
// action registry, and not while a dialog is open, when the key would not either.
const dir = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(dir, 'App.tsx'), 'utf8')
const css = readFileSync(path.join(dir, 'styles.css'), 'utf8')
const titlebarAt = src.indexOf('function Titlebar(')
const titlebar = src.slice(titlebarAt, src.indexOf('\nfunction ', titlebarAt + 1))

describe('the title bar search box', () => {
  it('sits in the middle of the title bar, between the brand and the run widget', () => {
    expect(src).toMatch(/searchSlot\?: React\.ReactNode/)
    expect(src).toMatch(/<\/div>\s*\{searchSlot\}\s*(\{\/\*[^*]*\*\/\}\s*)?<div className="tb-end">\s*\{needsSlot\}\s*\{runSlot\}/)
    expect(css).toMatch(/\.titlebar \{[^}]*display: grid;[^}]*grid-template-columns: 1fr minmax\(0, auto\) 1fr;/)
  })

  // A modal's backdrop covers the title bar, but the update gate starts below it (styles.css .update-gate) and a confirm
  // dialog is asked for, not drawn here: the box keeps to the key's rule, and under the gate it is not drawn at all
  it('opens the palette through the registry, as its key does, and not while a dialog or the update gate is up', () => {
    expect(src).toMatch(/const searchTarget = titlebarSearchTarget\(currentProject !== null \|\| workspaceServerRoot !== null\)/)
    expect(src).toMatch(/const searchLabel = workspaceServerRoot !== null \? `[^`]*` : t\(searchTarget\.labelKey\)/)
    expect(src).toMatch(/const openFromTitlebar = \(\): void => \{\s*if \(modalOpenRef\.current \|\| isConfirmOpen\(\)\) return\s*actionRegistry\.run\(searchTarget\.action\)\s*\}/)
    expect(src).toMatch(/searchSlot=\{\s*campaign\?\.mode === 'block' \? null : \(\s*<TitlebarSearch/)
    expect(src).toMatch(/<TitlebarSearch\s+label=\{searchLabel\}\s+chord=\{searchChord \? formatChord\(searchChord\) : undefined\}\s+onOpen=\{openFromTitlebar\}/)
    expect(src).toMatch(/const searchChord = bindingsRef\.current\[searchTarget\.action\]\?\.\[0\]/)
  })

  // The first-run screens draw the title bar with no palette behind it to open
  it('is not drawn on the first-run screens', () => {
    expect(src).toContain('<Titlebar isMax={isMax} update={update} runningCount={0} onInstall={() => void installUpdate()} />')
    expect(titlebar).toContain('{searchSlot}')
  })

  it('gives the open palette the keys of its other two lists', () => {
    expect(src).toMatch(/actionsChord=\{paletteChord\('palette\.open'\)\}\s+textChord=\{paletteChord\('search\.text'\)\}/)
  })
})
