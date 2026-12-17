// Playwright Testing's page (PE-06 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, and no way out but its own Host code: it asks Astera for no
// network, file or secret. Drawn from Astera's theme as the four restyled panels are, with no native select.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/tree.js', 'lib/listbox.js', 'lib/tabs.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('Playwright Testing’s page', () => {
  it('loads the modules, then the panel, in order and deferred', () => {
    const tags = [...read('index.html').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(tags.map((t) => /\bsrc="([^"]+)"/.exec(t[1])?.[1])).toEqual([...LIBS, 'panel.js'])
    for (const t of tags) {
      expect(t[1]).toMatch(/\bdefer\b/)
      expect(t[1]).not.toMatch(/\btype=/)
      expect(t[2].trim()).toBe('')
    }
  })

  it('names only files it carries', () => {
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
  })

  it('keeps to what a plugin page may do', () => {
    expect(read('index.html')).not.toMatch(/\son[a-z]+=/i)
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file).split("'http://www.w3.org/2000/svg'").join(''), file).not.toMatch(/https?:\/\//)
    for (const file of scripts()) expect(read(file), file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/)
  })

  it('talks to its Host code and nothing else', () => {
    expect(read('panel.js')).toContain('window.astera.host.send(')
    expect(read('panel.js')).toContain('bridge.host.onMessage(')
    for (const file of scripts()) {
      expect(read(file), file).not.toMatch(/(?:window\.astera|bridge)\.(?:net|files|secrets)\./)
      expect(read(file), file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)
    }
  })

  it('draws dark, on the theme’s background', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
    expect(read('panel.css')).toMatch(/body \{[^}]*background: var\(--astera-bg, #0a0a0a\);/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['listbox', 'tabs', 'text', 'tree'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })

  // Planning ruling 3: a test run is not tied to its view, so the page never cancels it when it goes
  it('leaves its runs running when the page goes, and finds them again through status', () => {
    expect(read('panel.js')).not.toMatch(/addEventListener\('pagehide'/)
    expect(read('panel.js')).not.toMatch(/type: 'renew'/)
    expect(read('panel.js')).toMatch(/st\.active !== null/)
    expect(read('panel.js')).toMatch(/type: 'output', runId/)
  })

  // The real run: the sidebar started a run and the panel's tab, open beside it, never showed it
  it('follows a run another view of the panel started, once its posts arrive', () => {
    expect(read('panel.js')).toMatch(/if \(!runs\.has\(m\.runId\) && folder !== null && folder\.ok\) void reloadRuns\(\)/)
  })

  // The final review: a run after the config changed lists again first
  it('lists again when the config changed since the list, then goes on with the run once', () => {
    expect(read('panel.js')).toMatch(/if \(a\.problem === 'stale-list' && !relisted && \(await list\(\)\)\) await askAndRun\(scope, true\)/)
  })

  // The final review: a double click on Run all sent two run messages
  it('sends one run message for a double click', () => {
    expect(read('panel.js')).toMatch(/if \(active !== null \|\| runAsked \|\| !folder \|\| !folder\.ok\) return\s*runAsked = true/)
  })

  // The real run: Playwright's counter passes its total while it retries (7 / 6 on screen)
  it('never says more tests are done than there are', () => {
    expect(read('panel.js')).toMatch(/done: Math\.min\(p\.done, p\.total\)/)
  })

  // The design: once per folder, before the first list or run, kept in the panel's storage
  it('asks once per folder before listing, and keeps the answer', () => {
    const js = read('panel.js')
    expect(js).toMatch(/`consent:\$\{folder\.key\}`/)
    expect(js).toMatch(/bridge\.storage\.get\(`consent:/)
    expect(js).toMatch(/bridge\.storage\.set\(`consent:/)
    expect(js).toMatch(/`remote:\$\{folder\.key\}`/)
  })

  // The panel's CSP allows data: images, not blob:
  it('shows a screenshot as a data: address, pieced together', () => {
    const js = read('panel.js')
    expect(js).toMatch(/`data:\$\{type\};base64,\$\{/)
    expect(js).not.toMatch(/blob:|createObjectURL/)
    expect(js).toMatch(/type: 'shot'/)
  })

  it('copies the install command with Astera’s clipboard', () => {
    expect(read('panel.js')).toMatch(/bridge\.clipboard\.writeText\(c\.command\)/)
    expect(read('panel.js')).toMatch(/command: t\('noPlaywrightCommand'\)/)
  })
})

describe('Playwright Testing’s page in the app’s theme', () => {
  it('has no native select: the folder, the filter and the runs are the app’s own lists', () => {
    expect(read('index.html')).not.toMatch(/<select\b/)
    expect(read('panel.js')).not.toMatch(/createElement\('select'\)/)
    for (const id of ['folder', 'filter', 'runs']) expect(read('panel.js')).toMatch(new RegExp(`listbox\\.attach\\(\\$\\('${id}'\\), \\$\\('${id}-list'\\)`))
  })

  it('puts the detail beside the tree from 720 px, under it below', () => {
    expect(read('panel.css')).toMatch(/@media \(min-width: 720px\) \{\s*\.split/)
  })

  it('draws only from --astera variables', () => {
    const css = read('panel.css').replace(/var\(--astera-[a-z-]+(?:,(?:[^()]|\([^()]*\))*)?\)/g, 'VAR')
    expect(css).not.toMatch(/\b(?:Canvas|CanvasText|GrayText|ButtonFace|ButtonText|Field|FieldText|Highlight)\b/)
    expect(css).not.toMatch(/rgba?\(/)
    expect([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff')).toEqual([])
    expect(css).not.toMatch(/var\(--(?!astera-)/)
  })

  it('names each status by its icon and colour from the theme', () => {
    const css = read('panel.css')
    expect(css).toMatch(/\.st-passed \{\s*color: var\(--astera-ok/)
    expect(css).toMatch(/\.st-failed,\s*\.st-timedOut \{\s*color: var\(--astera-danger/)
    expect(css).toMatch(/\.st-flaky,\s*\.st-interrupted \{\s*color: var\(--astera-warn/)
    for (const name of ['x', 'clock', 'skip', 'flaky', 'pending', 'trace', 'check', 'play']) expect(read('index.html')).toContain(`<symbol id="i-${name}"`)
  })
})

// Plugin results in tabs: the result of the test picked in the sidebar shows in one tab, which follows what is picked
describe('Playwright Testing’s page in the sidebar and in the result’s tab', () => {
  it('opens the one result tab from the sidebar’s view, and draws the result beside the tests elsewhere', () => {
    const js = read('panel.js')
    expect(js).toMatch(/if \(where\.view === 'side'\) void openTab\(n\)\s*else void renderDetail\(\)/)
    expect(js).toContain("await bridge.panels.open({ key: tabs.KEY, title: n.title, hint: 'Playwright', data: pickedTest() })")
  })

  it('a run’s end reaches the tab, and a sidebar opened again picks up the test the tab shows', () => {
    const js = read('panel.js')
    expect(js).toContain("if (n !== null) bus.postMessage({ type: 'test', test: n })")
    expect(js).toContain("else if (tests !== null) bus.postMessage({ type: 'none' })")
    expect(js).toContain("bus.postMessage({ type: 'shows', dir: where.test.dir, key: where.test.key })")
    // One project's tab never takes another's test
    expect(js).toContain('new BroadcastChannel(`playwright-testing:${root}`)')
  })

  it('a tab lists nothing and runs nothing: it reads its test’s result', () => {
    const js = read('panel.js')
    const begin = js.slice(js.indexOf('function begin('))
    expect(begin.indexOf("if (where.view !== 'tab') {")).toBeLessThan(begin.indexOf('void refresh()'))
    expect(js).toContain("bridge.host.onMessage((m) => where.view !== 'tab' && onMessage(m))")
  })

  it('draws the page only once it knows where it is', () => {
    expect(read('index.html')).toContain('<div id="app" class="app" hidden>')
    const css = read('panel.css')
    const hidden = css.slice(css.indexOf('.view-side .detail,'), css.indexOf('display: none;', css.indexOf('.view-side .detail,')))
    for (const part of ['.bar', '#card', '.toolbar', '.tree', '.status-line', '#output-wrap']) expect(hidden, part).toContain(`.view-tab ${part}`)
  })
})
