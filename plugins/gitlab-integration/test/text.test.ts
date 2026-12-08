// The panel's own text (batch C design §7): every key in all four languages, the same placeholders in each, and no dash
// used as sentence punctuation (the person's rule for everything people read).
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadUi } from './loadUi'

const { text } = loadUi(['lib/text.js'])
const placeholders = (s: string): string[] => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort()

describe('the panel text', () => {
  it('has every key in every language, with the same placeholders', () => {
    const keys = Object.keys(text.STRINGS.en)
    for (const lang of text.LANGS) {
      expect(Object.keys(text.STRINGS[lang]).sort(), lang).toEqual([...keys].sort())
      for (const k of keys) expect(placeholders(text.STRINGS[lang][k]), `${lang}.${k}`).toEqual(placeholders(text.STRINGS.en[k]))
    }
  })

  it('uses no dash as sentence punctuation', () => {
    for (const lang of text.LANGS)
      for (const [k, v] of Object.entries(text.STRINGS[lang] as Record<string, string>)) {
        expect(v, `${lang}.${k}`).not.toMatch(/[–—]/)
        expect(v, `${lang}.${k}`).not.toMatch(/\s-\s/)
      }
  })

  // Final review M13: no string the panel never shows
  it('has only strings the panel or its models use', () => {
    const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui')
    const src = ['panel.js', 'lib/view.js'].map((f) => readFileSync(path.join(ui, f), 'utf8')).join('\n')
    for (const k of Object.keys(text.STRINGS.en)) expect(src.includes(`'${k}'`), k).toBe(true)
  })

  it('speaks the app language by its base, English otherwise', () => {
    expect(text.langOf('ko-KR')).toBe('ko')
    expect(text.langOf('fr')).toBe('en')
    expect(text.langOf(undefined)).toBe('en')
    expect(text.translator('ko')('proposalsTitle', { n: 3 })).toBe('제안 3')
  })
})
