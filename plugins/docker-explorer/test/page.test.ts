// Docker Explorer's page (PE-04 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, and no way out but its own Host code: it asks Astera for no
// network, file or secret.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/view.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('Docker Explorer’s page', () => {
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
    const named = [...read('index.html').matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
    expect(named).toContain('panel.css')
    for (const file of named) expect(existsSync(path.join(ui, file)), file).toBe(true)
  })

  it('keeps to what a plugin page may do', () => {
    expect(read('index.html')).not.toMatch(/\son[a-z]+=/i)
    for (const file of ['index.html', 'panel.css', ...scripts()]) expect(read(file), file).not.toMatch(/https?:\/\//)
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

  it('renews its runs and cancels them when the page goes', () => {
    expect(read('panel.js')).toMatch(/type: 'renew'/)
    expect(read('panel.js')).toMatch(/addEventListener\('pagehide'/)
  })

  it('draws dark, on a background of its own', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
    expect(read('panel.css')).toMatch(/body \{[^}]*background: Canvas;/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['text', 'view'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })

  // The real run showed "Done" wiped at once: the refresh after an action cleared the status line it had just written
  it('says how an action ended after the refresh that follows it', () => {
    expect(read('panel.js')).toMatch(/const sentence = [^\n]*view\.runEndSentence\(t, m, command\)\s*void refresh\(\)\.then\(\(\) => showStatus\(sentence\)\)/)
  })

  // The design: "Cancel stops it (the containers started so far stay, and the panel says so)"; the first build had no
  // Cancel for an action at all
  it('offers Cancel while an action runs, and says what a cancelled Up leaves', () => {
    expect(read('index.html')).toMatch(/<button id="run-cancel"[^>]*data-text="cancelRun"/)
    expect(read('panel.js')).toMatch(/\$\('run-cancel'\)\.addEventListener\('click'/)
    expect(read('panel.js')).toMatch(/m\.failure === 'cancelled' && effect === 'up' \? t\('upCancelled'\)/)
  })

  // The real run showed stats asked for every 5 s while the Compose tab was shown
  it('asks for stats only while the containers tab shows them', () => {
    expect(read('panel.js')).toMatch(/if \(tab !== 'containers' \|\| detailTab !== 'stats'/)
  })

  // The real run showed a picked container's details below a long list in the narrow sidebar view, out of sight; and
  // with 'nearest' they came only half into view, since they grow once inspect has answered
  it('brings a picked container’s details into view in the one-column layout, once they are filled', () => {
    expect(read('panel.js')).toMatch(/if \(reveal && window\.matchMedia\('\(max-width: 719px\)'\)\.matches\) \$\('detail-body'\)\.scrollIntoView\(\{ block: 'start' \}\)/)
    expect(read('panel.css')).toMatch(/@media \(min-width: 720px\) \{\s*\.split/)
    // On picking, and again once inspect (its text or its refusal), logs or stats have filled the details: the page is
    // only that long then. Four calls and the function itself.
    expect(read('panel.js')).toMatch(/reveal = true\s*revealDetail\(\)/)
    expect(read('panel.js').match(/\brevealed\(\)/g)?.length).toBe(5)
  })
})
