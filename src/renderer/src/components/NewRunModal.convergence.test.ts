// The New Run form's convergence defaults line: the defaults text alone, with no parenthesised note after it.
// The form's source is read as text, the way the other modal tests read theirs: the renderer tests run in node, with no DOM.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOGS, LANGS } from '../../../core/i18n'

describe('the New Run form convergence defaults line', () => {
  it('is the defaults text alone, with no parenthesised note, and the note key is in no locale', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(path.join(here, 'NewRunModal.tsx'), 'utf8')
    const start = source.indexOf("t('jobs.new.convergenceDefaults'")
    expect(start).toBeGreaterThan(-1)
    const paragraph = source.slice(start, source.indexOf('</p>', start))
    expect(paragraph).not.toContain('convergenceCliOnly')
    expect(paragraph).not.toContain("' ('")
    expect(paragraph).not.toContain("')'")
    for (const lang of LANGS) expect(Object.keys(CATALOGS[lang].messages), lang).not.toContain('jobs.new.convergenceCliOnly')
  })
})
