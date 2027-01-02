// What is written in the two stores (docs/mobile-store), held to what their forms take.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')
/** Each text of a file: its heading, how long it may be, and what is copied. */
const textsOf = (file) => [...read(file).matchAll(/^## (.+?) \((?:.+, )?(\d+)\)\n\n```text\n([\s\S]+?)\n```$/gm)].map(([, name, most, text]) => ({ name, most: Number(most), text }))
const LANGUAGES = ['ko', 'en', 'ja', 'es']
const FIELDS = { Name: 30, Subtitle: 30, 'Short description': 80, 'Promotional text': 170, Description: 4000, Keywords: 100, 'What’s new': 500 }

describe('the texts for the stores', () => {
  it.each(LANGUAGES)('are all there in %s, and fit', (l) => {
    const texts = textsOf(`docs/mobile-store/${l}.md`)
    expect(Object.fromEntries(texts.map((t) => [t.name, t.most]))).toEqual(FIELDS)
    // Apple counts the keywords in bytes, and takes none of two characters
    for (const t of texts) expect(t.name === 'Keywords' ? Buffer.byteLength(t.text) : t.text.length, `${l} ${t.name}`).toBeLessThanOrEqual(t.most)
    for (const word of texts.find((t) => t.name === 'Keywords').text.split(',')) expect(word.length, `${l} ${word}`).toBeGreaterThan(2)
  })
  it.each(LANGUAGES)('name the button of the app as %s has it', (l) => {
    const button = /'welcome\.look': '(.+)'/.exec(read(`apps/mobile/src/words/${l}.ts`))[1]
    expect(read(`docs/mobile-store/${l}.md`)).toContain(button)
  })
  it('have no dash in a sentence, and no other maker’s name in the keywords', () => {
    for (const l of LANGUAGES)
      for (const { name, text } of textsOf(`docs/mobile-store/${l}.md`)) {
        expect(text, `${l} ${name}`).not.toMatch(/[–—]| - /)
        if (name === 'Keywords') expect(text).not.toMatch(/claude|codex|openai|anthropic/i)
      }
  })
  it('tell the reviewers of what is on the screen', () => {
    const review = read('docs/mobile-store/review.md')
    const en = read('apps/mobile/src/words/en.ts')
    for (const key of ['welcome.look', 'settings.contact', 'notices.awake']) expect(review).toContain(`"${new RegExp(`'${key}': '(.+)'`).exec(en)[1]}"`)
    for (const key of ['settings.lock', 'settings.diagnose']) expect(review, 'what the example has not').toContain(`"${new RegExp(`'${key}': '(.+)'`).exec(en)[1]}"`)
    for (const t of textsOf('docs/mobile-store/review.md')) expect(t.text.length).toBeLessThanOrEqual(t.most)
  })
  it('are led to by the guide, with commands that are there', () => {
    const guide = read('docs/mobile-release.md')
    for (const [, file] of guide.matchAll(/node (scripts\/\S+\.mjs)/g)) expect(existsSync(path.join(root, file)), file).toBe(true)
    expect(read('apps/mobile/app.config.ts')).toMatch(/^const BUILD = \d+$/m)
    expect(read('src/core/remote/phonesReleased.ts')).toContain('PHONES_RELEASED')
  })
})
