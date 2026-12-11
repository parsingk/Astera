// The words of S5c's account list (New Session and Settings): in every language, with their placeholders, no sentence
// dash and no "CLI" in screen copy. Later S5c tasks append their keys to KEYS.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const KEYS = ['session.pick.usage', 'session.pick.usageReset', 'session.pick.agentAccount', 'session.pick.group.custom', 'session.pick.missing']

const PLACEHOLDERS: Record<string, string[]> = {
  'session.pick.usage': ['{bucket}', '{percent}', '{date}'],
  'session.pick.usageReset': ['{bucket}'],
  'session.pick.agentAccount': ['{name}']
}

describe('the agent accounts’ words', () => {
  it('every S5c key exists in en, ko, ja and es with its placeholders, no sentence dash and no CLI', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      expect(KEYS.filter((k) => /\s[—–-]\s|[—–]/.test(m[k] ?? '')), lang).toEqual([])
      for (const k of KEYS) expect(m[k], `${lang} ${k}`).not.toMatch(/\bCLI\b/)
      for (const [k, ps] of Object.entries(PLACEHOLDERS)) for (const p of ps) expect(m[k], `${lang} ${k}`).toContain(p)
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })
})
