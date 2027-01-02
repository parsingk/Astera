import { describe, expect, it } from 'vitest'
import { CATALOGS as OF_THE_PC } from '../../../../src/core/i18n'
import { CATALOGS, languageOf, sayIn, type Key, type Language } from './index'
import { ko } from './ko'

const LANGUAGES = Object.keys(CATALOGS) as Language[]
const keys = Object.keys(ko) as Key[]
const valuesIn = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('the words of the app', () => {
  it('are in the languages of the PC app', () => expect([...LANGUAGES].sort()).toEqual(Object.keys(OF_THE_PC).sort()))

  it.each(LANGUAGES)('are all there in %s, with the same values', (l) => {
    expect(Object.keys(CATALOGS[l]).sort()).toEqual([...keys].sort())
    for (const k of keys) expect([k, valuesIn(CATALOGS[l][k])]).toEqual([k, valuesIn(ko[k])])
  })

  it.each(LANGUAGES)('call what is on the PC by its name there, in %s', (l) => {
    const { 'settings.title': settings, 'settings.tab.phones': phones, 'settings.phones.add': add, 'settings.phones.pair.show': show, 'settings.remote.connect.button': connect } = OF_THE_PC[l].messages as Record<string, string>
    const says = CATALOGS[l]
    expect(says['scan.where']).toContain(`${settings} › ${phones} › ${add}`)
    for (const k of ['failed.off.sub', 'find.allowed.sub', 'connected.change', 'remove.away', 'remove.untold.sub', 'note.off.sub', 'sent.why.not-allowed', 'cannot.reply.sub', 'ask.off', 'start.nowhere'] as const) expect([k, says[k].replace('\n', ' ')]).toEqual([k, expect.stringContaining(`${settings} › ${phones}`)])
    for (const k of ['manual.where', 'failed.not-a-code.sub'] as const) expect([k, says[k]]).toEqual([k, expect.stringContaining(add)])
    expect(says['manual.where']).toContain(show)
    expect(says['pairing.press']).toContain(connect)
  })

  it('are never empty, and hold no dash that joins two sentences', () => {
    for (const l of LANGUAGES) for (const k of keys) expect([l, k, CATALOGS[l][k].trim() === CATALOGS[l][k] && CATALOGS[l][k] !== '', /[–—]| - /.test(CATALOGS[l][k])]).toEqual([l, k, true, false])
  })

  it('call the device 모바일 in Korean', () => {
    for (const k of keys) expect([k, /휴대폰|핸드폰|스마트폰|폰/.test(ko[k])]).toEqual([k, false])
  })

  it('take a name with no particle after it that a name could make wrong', () => {
    // 와/과, 을/를, 이/가 and 은/는 go by the last sound of a name nobody here knows; a size is always so many 바이트
    for (const k of keys) expect([k, /(?<!\{size)\}(와|과|을|를|이|가|은|는|으로|로)(?![가-힣])/.test(ko[k])]).toEqual([k, false])
  })

  it('have their values put in, whatever those hold', () => {
    expect(sayIn('ko')('connected.title', { name: '$& {name} "PC"' })).toBe(ko['connected.title'].replace('{name}', () => '$& {name} "PC"'))
  })
})

describe('the language of the phone', () => {
  it.each([
    [['ko'], 'ko'],
    [['ja', 'ko', 'en'], 'ja'],
    [['fr', 'es'], 'es'],
    [['de', 'fr'], 'en'],
    [[null, 'en', 'ko'], 'en'],
    [['constructor'], 'en'],
    [[], 'en']
  ] as const)('%j is %s', (codes, want) => expect(languageOf(codes)).toBe(want))
  it('keep a number of minutes, hours or days on the line of its unit', () => {
    for (const [language, words] of Object.entries(CATALOGS))
      for (const key of ['time.minutes', 'time.hours', 'time.days'] as const) expect(`${language} ${key}: ${words[key].includes(' ')}`).toBe(`${language} ${key}: false`)
    expect(CATALOGS.es['time.minutes']).toBe('{n}\u00a0min')
  })
})
