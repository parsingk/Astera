// Playwright Testing's own text (PE-G design): English, Korean, Japanese and Spanish, chosen by the app's language from
// the panel's context, English when it names none or one the panel has no text for. The app's own words where it has
// them (its Tests tab says 통과, 실패, 건너뜀, 실패만 다시 실행), and no dash as sentence punctuation.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { text } = loadUi(['lib/text.js'])
const placeholders = (s: string): string[] => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort()

describe('the panel’s text', () => {
  it('has every key in all four languages and nothing else', () => {
    expect([...text.LANGS]).toEqual(['en', 'ko', 'ja', 'es'])
    const keys = Object.keys(text.STRINGS.en).sort()
    expect(keys.length).toBeGreaterThan(80)
    for (const lang of text.LANGS) {
      expect(Object.keys(text.STRINGS[lang]).sort(), lang).toEqual(keys)
      for (const k of keys) expect(String(text.STRINGS[lang][k]).trim(), `${lang}:${k}`).not.toBe('')
    }
  })

  it('says each problem the Host code answers, each status and each filter', () => {
    const problems = ['bad-message', 'unknown-type', 'bad-input', 'outside', 'not-found', 'no-config', 'no-playwright', 'unsupported', 'busy', 'nothing-failed', 'no-list', 'no-report', 'running', 'not-image', 'not-trace', 'too-large', 'too-many', 'no-plan', 'timeout', 'cancelled', 'failed', 'spawn', 'config', 'malformed', 'stale-list']
    for (const p of problems) expect(Object.keys(text.STRINGS.en), p).toContain(`problem.${p}`)
    for (const s of ['passed', 'failed', 'timedOut', 'skipped', 'flaky', 'interrupted', 'none']) expect(Object.keys(text.STRINGS.en), s).toContain(`status.${s}`)
    for (const f of ['all', 'failed', 'passed', 'skipped', 'flaky']) expect(Object.keys(text.STRINGS.en), f).toContain(`filter.${f}`)
    for (const s of ['running', 'done', 'cancelled', 'timeout', 'failed']) expect(Object.keys(text.STRINGS.en), s).toContain(`state.${s}`)
  })

  it('uses the app’s own words in Korean', () => {
    expect(text.STRINGS.ko['status.passed']).toBe('통과')
    expect(text.STRINGS.ko['status.failed']).toBe('실패')
    expect(text.STRINGS.ko['status.skipped']).toBe('건너뜀')
    expect(text.STRINGS.ko.runFailed).toBe('실패만 다시 실행')
  })

  it('says what the design asks the panel to say', () => {
    expect(text.STRINGS.en.trustedNote).toMatch(/runs this folder’s tests as you/)
    expect(text.STRINGS.en.consentBody).toMatch(/with your permissions/)
    expect(text.STRINGS.en.installBody).toMatch(/a few hundred MB/)
    expect(text.STRINGS.en.remoteRemember).toBe('Don’t ask again for this folder')
    expect(text.STRINGS.en.runOnNote).toMatch(/close this panel/)
    expect(text.STRINGS.en.noPlaywrightCommand).toBe('npm i -D @playwright/test')
  })

  // A particle after a placeholder depends on the word put there ("md를", not "md을"; "3으로", not "3로"): the Korean
  // text is written so none follows one
  it('puts no Korean particle that depends on the word before right after a placeholder', () => {
    for (const [k, v] of Object.entries(text.STRINGS.ko)) expect(v as string, k).not.toMatch(/\}(?:을|를|이|가|은|는|과|와|으로|로)(?![가-힣])/)
  })

  it('has no dash as sentence punctuation', () => {
    for (const lang of text.LANGS) for (const [k, v] of Object.entries(text.STRINGS[lang])) expect(v as string, `${lang}:${k}`).not.toMatch(/[—–]/)
  })

  it('uses the same placeholders in every language', () => {
    for (const k of Object.keys(text.STRINGS.en)) {
      const want = placeholders(text.STRINGS.en[k])
      for (const lang of text.LANGS) expect(placeholders(text.STRINGS[lang][k]), `${lang}:${k}`).toEqual(want)
    }
  })

  it('translates every line it shows, beyond names and commands', () => {
    const same = Object.keys(text.STRINGS.en).filter((k) => text.STRINGS.ko[k] === text.STRINGS.en[k])
    expect(same.sort()).toEqual(['noPlaywrightCommand', 'nodeVersion', 'version'].sort())
  })

  it('translates by the app language and falls back to English', () => {
    expect(text.translator('ko')('refresh')).toBe(text.STRINGS.ko.refresh)
    expect(text.translator('ko-KR')('refresh')).toBe(text.STRINGS.ko.refresh)
    expect(text.translator('fr')('refresh')).toBe(text.STRINGS.en.refresh)
    expect(text.translator(undefined)('refresh')).toBe(text.STRINGS.en.refresh)
    expect(text.translator('ja')('version', { version: '1.65.2' })).toContain('1.65.2')
    expect(text.translator('en')('nope.key')).toBe('nope.key')
  })
})
