// The Mermaid editor's page (PE-01 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script
// or handler, no address outside itself, no HTML from text. The SVG Mermaid draws goes in parsed and cleaned, never as
// markup. What only a browser can show (Mermaid's rendering, the clipboard) is checked in the app (README).
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/doc.js', 'lib/preview.js', 'lib/svg.js', 'lib/session.js', 'lib/draft.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('the Mermaid editor’s page', () => {
  it('loads Mermaid, then the modules, then the panel, in order and deferred', () => {
    const page = read('index.html')
    const tags = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(tags.map((t) => /\bsrc="([^"]+)"/.exec(t[1])?.[1])).toEqual(['vendor/mermaid.min.js', ...LIBS, 'panel.js'])
    for (const t of tags) {
      expect(t[1]).toMatch(/\bdefer\b/)
      expect(t[1]).not.toMatch(/\btype=/)
      expect(t[2].trim()).toBe('')
    }
  })

  it('names only files it carries', () => {
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named.filter((n) => !n.startsWith('vendor/'))) expect(existsSync(path.join(ui, file)), file).toBe(true)
    // vendor/ is what the build writes (scripts/build.mjs), ignored by git
    expect(named.filter((n) => n.startsWith('vendor/'))).toEqual(['vendor/mermaid.min.js'])
  })

  it('keeps to what a plugin page may do', () => {
    const page = read('index.html')
    expect(page).not.toMatch(/\son[a-z]+=/i)
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file), file).not.toMatch(/https?:\/\//)
    for (const file of scripts()) {
      const code = read(file)
      expect(code, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/)
    }
    const panel = read('panel.js')
    expect(panel).toContain('DOMParser')
    expect(panel).toContain('cleanSvg')
    expect(panel).toContain('importNode')
  })

  it('draws dark', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
  })

  it('its modules load together and each names itself', () => {
    const editor = loadUi(LIBS)
    expect(Object.keys(editor).sort()).toEqual(['doc', 'draft', 'preview', 'session', 'svg', 'text'])
  })

  it('asks Astera for the language and listens for opened files', () => {
    const panel = read('panel.js')
    expect(panel).toContain('window.astera.context()')
    expect(panel).toContain('window.astera.files.onOpen(')
  })
})
