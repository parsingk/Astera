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
const LIBS = ['lib/text.js', 'lib/doc.js', 'lib/preview.js', 'lib/svg.js', 'lib/session.js', 'lib/draft.js', 'lib/listbox.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('the Mermaid editor’s page', () => {
  it('loads the modules, then the panel, in order and deferred', () => {
    const page = read('index.html')
    const tags = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(tags.map((t) => /\bsrc="([^"]+)"/.exec(t[1])?.[1])).toEqual([...LIBS, 'panel.js'])
    for (const t of tags) {
      expect(t[1]).toMatch(/\bdefer\b/)
      expect(t[1]).not.toMatch(/\btype=/)
      expect(t[2].trim()).toBe('')
    }
  })

  it('names only files it carries', () => {
    // An icon's <use href="#…"> names a symbol of the page itself
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
    // vendor/ is what the build writes (scripts/build.mjs), ignored by git
    expect(read('panel.js')).toContain("tag.src = 'vendor/mermaid.min.js'")
  })

  // The real app showed an empty sidebar for seconds the first time: one button waited for 5.5 MB of Mermaid
  it('reads Mermaid where a diagram is drawn, never for the sidebar’s one button', () => {
    const js = read('panel.js')
    expect(js).toMatch(/if \(place !== 'side'\) void library\(\)\.catch\(/)
    expect(js).toMatch(/await library\(\)\s*(?:if \(![^\n]*\n\s*)?const out = await mermaid\.render\(id, source\)/)
    expect(js).toContain("note(t('drawing'))")
    expect(js.match(/\bmermaid\.(?:initialize|render)\(/g)).toHaveLength(2)
  })

  it('keeps to what a plugin page may do', () => {
    const page = read('index.html')
    expect(page).not.toMatch(/\son[a-z]+=/i)
    // The SVG namespace an icon is made in is a name, not an address the page loads
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file).split("'http://www.w3.org/2000/svg'").join(''), file).not.toMatch(/https?:\/\//)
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
    expect(Object.keys(editor).sort()).toEqual(['doc', 'draft', 'listbox', 'preview', 'session', 'svg', 'text'])
  })

  it('asks Astera for the language and listens for opened files', () => {
    const panel = read('panel.js')
    expect(panel).toContain('window.astera.context()')
    expect(panel).toContain('window.astera.files.onOpen(')
  })
})

// The plugin panel theme design: the panel and its diagram follow the theme, and the diagram choice is the app's own list
describe('Mermaid Editor’s page in the app’s theme', () => {
  it('has no native select', () => {
    expect(read('index.html')).not.toMatch(/<select\b/)
    expect(read('panel.js')).not.toMatch(/createElement\('option'\)/)
    expect(read('panel.js')).toMatch(/listbox\.attach\(\$\('block'\), \$\('block-list'\)/)
  })

  it('initializes Mermaid from themeConfig and renders again on astera:themechange', () => {
    const js = read('panel.js')
    expect(js).not.toContain('mermaid.initialize({ ...preview.MERMAID_CONFIG })')
    expect(js).toContain('const themed = () => mermaid.initialize(preview.themeConfig(themeValue))')
    // When Mermaid arrives, and again for each theme picked after it
    expect(js).toMatch(/tag\.addEventListener\('load', \(\) => \{\s*read = true\s*themed\(\)/)
    expect(js).toMatch(/window\.addEventListener\('astera:themechange', \(\) => \{\s*if \(read\) themed\(\)\s*void render\(\)/)
  })

  // Mac check 2026-12-08: a second press while Astera's file window was open showed Astera's English sentence
  it('says a refusal for a question Astera already has open in the person’s words', () => {
    expect(read('panel.js')).toMatch(/BUSY: 'busy'/)
    const { text } = loadUi(['lib/text.js'])
    expect(text.translator('ko')('busy')).not.toBe(text.STRINGS.en.busy)
  })

  it('marks Save while the diagram has changes to save', () => {
    expect(read('index.html')).toContain('id="save-dot"')
    expect(read('panel.js')).toContain("$('save-dot').hidden = $('save').disabled")
  })

  it('draws on the theme’s background', () => {
    expect(read('panel.css')).toMatch(/body \{[^}]*background: var\(--astera-bg, #0a0a0a\);/)
  })

  it('draws only from --astera variables', () => {
    const css = read('panel.css').replace(/var\(--astera-[a-z-]+(?:,(?:[^()]|\([^()]*\))*)?\)/g, 'VAR')
    expect(css).not.toMatch(/\b(?:Canvas|CanvasText|GrayText|ButtonFace|ButtonText|Field|FieldText|Highlight)\b/)
    expect(css).not.toMatch(/rgba?\(/)
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff')).toEqual([])
    expect(css).not.toMatch(/var\(--(?!astera-)/)
  })
})

// Plugin results in tabs: the sidebar opens files, and each is edited in a tab of its own
describe('Mermaid Editor’s page in the sidebar and in a file’s tab', () => {
  it('opens a picked file in its own tab from the sidebar and from another file’s tab, and in place in the panel’s own', () => {
    const js = read('panel.js')
    expect(js).toMatch(/if \(place === 'own'\) \{\s*await openHandle\(file\)\s*return\s*\}/)
    expect(js).toContain('await bridge.panels.open({ file: file.handle })')
    expect(js).toContain("place = ctx.view === 'sidebar' ? 'side' : ctx.view === 'tab' && ctx.tab ? 'file' : 'own'")
  })

  it('is its Open button alone in the sidebar, and draws nothing before it knows where it is', () => {
    expect(read('index.html')).toContain('<body class="placing">')
    expect(read('panel.js')).toContain('document.body.className = `in-${place}`')
    expect(read('panel.css')).toMatch(/\.in-side \.bar > :not\(#open\),\s*\.in-side #source \{\s*display: none;/)
  })
})
