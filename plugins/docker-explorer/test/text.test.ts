// Docker Explorer's own text (PE-G design): English, Korean, Japanese and Spanish, chosen by the app's language from the
// panel's context, English when it names none or one the panel has no text for. No dash as sentence punctuation.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { text } = loadUi(['lib/text.js'])
const placeholders = (s: string): string[] => [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort()

describe('the panel’s text', () => {
  // HTTP Client agent tools final review: 'Asked by' in Korean, and a deadline that can be a date in Spanish
  it('says who asked and the deadline so they read well in Korean and Spanish', () => {
    expect(text.STRINGS.ko.agentBy).toBe('요청한 곳')
    expect(text.STRINGS.es.agentNote).not.toContain('antes de las')
  })

  it('has every key in all four languages and nothing else', () => {
    expect([...text.LANGS]).toEqual(['en', 'ko', 'ja', 'es'])
    const keys = Object.keys(text.STRINGS.en).sort()
    expect(keys.length).toBeGreaterThan(40)
    for (const lang of text.LANGS) {
      expect(Object.keys(text.STRINGS[lang]).sort(), lang).toEqual(keys)
      for (const k of keys) expect(String(text.STRINGS[lang][k]).trim(), `${lang}:${k}`).not.toBe('')
    }
  })

  it('says each problem and effect', () => {
    const problems = ['bad-message', 'unknown-type', 'bad-input', 'elsewhere', 'no-plan', 'context-changed', 'not-found', 'daemon', 'permission', 'timeout', 'failed', 'cancelled', 'lease']
    for (const p of problems) expect(Object.keys(text.STRINGS.en), p).toContain(`problem.${p}`)
    for (const e of ['start', 'stop', 'restart', 'up', 'down']) expect(Object.keys(text.STRINGS.en), e).toContain(`effect.${e}`)
    for (const s of ['running', 'exited', 'paused', 'all']) expect(Object.keys(text.STRINGS.en), s).toContain(`state.${s}`)
    expect(text.STRINGS.en.cancelRun).toBe('Cancel')
    expect(text.STRINGS.en.upCancelled).toMatch(/started so far/)
    // Final review I2: on Windows the group to join is docker-users
    for (const lang of text.LANGS) expect(text.STRINGS[lang]['problem.permission'], lang).toContain('docker-users')
    // Final review M9: Up can recreate a container, and a stop timeout is the container's own
    expect(text.STRINGS.en['effect.up']).toMatch(/recreates/)
    expect(text.STRINGS.en['effect.stop']).toMatch(/stop timeout/)
    // Final review I3: an approved action runs on when the panel closes
    expect(text.STRINGS.en.approveNote).toMatch(/even if you close this panel/)
    // What the approval says of each action that removes or downloads anything
    expect(text.STRINGS.en['effect.down']).toMatch(/Volumes are kept/)
    expect(text.STRINGS.en['effect.up']).toMatch(/download missing images and build/)
  })

  // A particle after a placeholder depends on the word put there ("md를", not "md을"; "3으로", not "3로"): the Korean
  // text is written so none follows one
  // Plugin agent tools design §3 to §5: the switch says where the data goes and when the allowance ends
  it('has the words of agent tools', () => {
    const keys = [
      'agentsLabel',
      'agentsNote',
      'agentsRemote',
      'agentPill',
      'agentActionTitle',
      'agentBy',
      'agentTarget',
      'agentContext',
      'agentOwnTerminal',
      'agentNote',
      'agentDecline',
      'agentRun',
      'activityTitle',
      'activityScope',
      'activityEmpty',
      'activityRefresh',
      'outcome.done',
      'outcome.refused',
      'outcome.failed',
      'outcome.not-approved',
      'problem.no-request',
      'problem.not-allowed',
      'problem.no-context'
    ]
    for (const k of keys) expect(Object.keys(text.STRINGS.en), k).toContain(k)
    expect(text.STRINGS.en.agentsNote).toMatch(/model provider/)
    expect(text.STRINGS.en.agentsNote).toMatch(/endpoint changes/)
    expect(text.STRINGS.en.agentsRemote).toContain('{endpoint}')
    expect(text.STRINGS.en.agentNote).toContain('{time}')
  })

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

  it('translates by the app language and falls back to English', () => {
    expect(text.translator('ko')('refresh')).toBe(text.STRINGS.ko.refresh)
    expect(text.translator('ko-KR')('refresh')).toBe(text.STRINGS.ko.refresh)
    expect(text.translator('fr')('refresh')).toBe(text.STRINGS.en.refresh)
    expect(text.translator(undefined)('refresh')).toBe(text.STRINGS.en.refresh)
    expect(text.translator('ja')('effect.stop', { target: 'web-1' })).toContain('web-1')
    expect(text.translator('en')('nope.key')).toBe('nope.key')
  })
})
