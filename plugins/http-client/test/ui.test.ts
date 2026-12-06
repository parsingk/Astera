// The Host code loads the panel's own DOM-free scripts (HTTP Client agent tools design §2), so composing, masking and the
// storage keys an agent's request uses are the panel's, not a copy that can drift.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { loadUi, UI_SCRIPTS } = await import('../lib/ui.mjs')

const page = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'index.html'), 'utf8')

describe('the panel scripts the Host code runs', () => {
  it('loads the panel\u2019s request, mask and store scripts', () => {
    const ui = loadUi()
    expect(typeof ui.request.compose).toBe('function')
    expect(typeof ui.mask.maskText).toBe('function')
    expect(ui.store.projectKey('C:\\A')).toBe(ui.store.projectKey('c:\\a'))
    expect(ui.store.keys(ui.store.projectKey('/w')).environments).toBe(`e:${ui.store.projectKey('/w')}`)
    expect(loadUi()).toBe(ui)
  })

  it('loads the files the page loads', () => {
    expect(UI_SCRIPTS).toEqual(['lib/request.js', 'lib/mask.js', 'lib/store.js'])
    for (const file of UI_SCRIPTS) expect(page).toContain(`<script src="${file}" defer></script>`)
  })
})
