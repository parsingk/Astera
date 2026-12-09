// The infrastructure rerun question names how many reruns the Job allowed (GitHub lifecycle G4, G7a): with Settings ›
// GitHub a Job may allow one, and "reran it 1 times" is not a sentence.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

describe('the rerun-spent question', () => {
  it('puts no count before a plural noun, in any language that has it', () => {
    for (const lang of LANGS) {
      const text = (CATALOGS[lang].messages as Record<string, string | undefined>)['jobs.gate.github.q.infraRerunSpent']
      if (text === undefined) continue
      expect(text, lang).toContain('{reruns}')
      expect(text, lang).not.toMatch(/\{reruns\} (times|veces|回)/)
    }
  })
})

// PE-C final review m7: the catalog's count of entries needing a newer Astera is not "1 entries"
describe('the catalog’s unavailable line', () => {
  it('puts no count before a plural noun, in any language that has it', () => {
    for (const lang of LANGS) {
      const text = (CATALOGS[lang].messages as Record<string, string | undefined>)['settings.plugins.catalog.unavailable']
      expect(text, lang).toContain('{count}')
      expect(text, lang).not.toMatch(/\{count\} (entries|entradas)/)
    }
  })
})

// Git panel G4 final review: undoing the last commit with a hard reset does not say "1 commits leave main"
describe('the hard reset question', () => {
  it('puts no count before a plural noun, in any language that has it', () => {
    for (const lang of LANGS) {
      const text = (CATALOGS[lang].messages as Record<string, string | undefined>)['git.reset.hardCommits']
      expect(text, lang).toContain('{count}')
      expect(text, lang).not.toMatch(/\{count\} commits/)
    }
  })
})

// Git panel G4 screen check: the markers question asks only, its title already says the markers are left
describe('the conflict markers question', () => {
  it('quotes no marker lines, in any language', () => {
    for (const lang of LANGS) {
      const text = (CATALOGS[lang].messages as Record<string, string | undefined>)['git.conflict.markersBody']
      if (text === undefined) continue
      expect(text, lang).not.toMatch(/<{7}|>{7}/)
    }
  })
})
