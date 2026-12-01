// Every README names the command palette, go to file and find in files with the app's own words in that language and
// says where they open, the way src/core/github/readme.test.ts holds the GitHub lifecycle's words, so the README and
// the palette cannot drift apart. The README is a short landing page since 2026-12-01: the keys, the Problems tab, the
// layout actions and where each workspace feature is turned off are in the guide on astera.run, whose what's-new
// section the README links.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { CATALOGS, type Lang } from '../i18n'

const READMES: [string, Lang][] = [
  ['README.md', 'en'],
  ['README.ko.md', 'ko'],
  ['README.ja.md', 'ja'],
  ['README.es.md', 'es']
]

/** Where the three open, in each README: the search box in the title bar, which a person can see without knowing a key. */
const OPENED_FROM: Record<Lang, string> = {
  en: 'opened from the search box in the title bar',
  ko: '타이틀바 검색창에서 여는',
  ja: 'タイトルバーの検索ボックスから開く',
  es: 'abiertos desde el cuadro de búsqueda de la barra de título'
}

/** Whitespace and case are dropped before comparing: a README wraps its lines anywhere, and a name starts a sentence in
 *  one language and sits mid-list in another ('Command palette' in the app, 'A command palette, …' in the README). */
const squash = (s: string): string => s.replace(/\s+/g, '').toLowerCase()

describe('the READMEs and the command palette', () => {
  it.each(READMES)('%s names the palette, go to file and find in files as the app does, and where they open', (file, lang) => {
    const text = squash(readFileSync(path.resolve(__dirname, '../../..', file), 'utf8'))
    const m = CATALOGS[lang].messages
    for (const key of ['palette.title', 'shortcut.file.quickOpen', 'shortcut.search.text'] as const) {
      const word = m[key]
      expect(word, key).toBeDefined()
      expect(text).toContain(squash(word ?? ''))
    }
    expect(text).toContain(squash(OPENED_FROM[lang]))
    expect(text).toContain('#development-preview)')
  })

  // Final review M3: the palette, go to file and find in files are one box, so one key alone does not turn it off
  const ALL_THREE: Record<Lang, string> = { en: 'all three', ko: '세 키를 모두', ja: '3 つのキーをすべて', es: 'sus tres teclas' }
  it.each(READMES.map(([, lang]) => lang))('the %s settings hint says all three keys go to turn the box off', lang => {
    expect(CATALOGS[lang].messages['settings.workspace.hint']).toContain(ALL_THREE[lang])
  })
})
