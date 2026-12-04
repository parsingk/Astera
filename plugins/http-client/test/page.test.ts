// The HTTP client's page (PE-02 under ADR-008's CSP): classic scripts of its own, loaded in order, no inline script or
// handler, no address in its own code, no HTML from text, and no way to the network but the broker: a panel's page has
// connect-src 'none', and this one never tries.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
const read = (file: string): string => readFileSync(path.join(ui, file), 'utf8')
const LIBS = ['lib/text.js', 'lib/request.js', 'lib/mask.js', 'lib/store.js', 'lib/response.js', 'lib/snapshot.js']
const scripts = (): string[] => ['panel.js', ...readdirSync(path.join(ui, 'lib')).map((f) => `lib/${f}`)]

describe('the HTTP client’s page', () => {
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

  it('reaches the network only through the broker', () => {
    for (const file of scripts()) expect(read(file), file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/)
    expect(read('panel.js')).toContain('window.astera.net.request(')
  })

  it('draws dark', () => {
    expect(read('panel.css')).toMatch(/color-scheme: dark;/)
  })

  it('its modules load together and each names itself', () => {
    expect(Object.keys(loadUi(LIBS)).sort()).toEqual(['mask', 'request', 'response', 'snapshot', 'store', 'text'])
  })

  it('asks Astera for the language and the project', () => {
    expect(read('panel.js')).toContain('window.astera.context()')
  })

  // The real run showed Astera's secret prompt with an English purpose on a Korean app
  it('states a secret’s purpose in the panel’s language', () => {
    expect(read('panel.js')).toMatch(/secrets\.request\(name, t\('secretLabel', \{ name, origin \}\)/)
  })

  // The real run showed a long request name pushing its row's buttons under the request column in a 730 px tab
  it('lets the side column’s lists shrink to the column', () => {
    expect(read('panel.css')).toMatch(/\.list \{[^}]*grid-template-columns: minmax\(0, 1fr\);/)
  })
})
