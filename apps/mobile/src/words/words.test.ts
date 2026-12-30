import { describe, expect, it } from 'vitest'
import { en } from './en'
import { languageOf, sayIn, type Key } from './index'
import { ko } from './ko'

const keys = Object.keys(ko) as Key[]
const valuesIn = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('the words of the app', () => {
  it('are there in both languages, with the same values', () => {
    expect(Object.keys(en).sort()).toEqual([...keys].sort())
    for (const k of keys) expect([k, valuesIn(en[k])]).toEqual([k, valuesIn(ko[k])])
  })

  it('are never empty, and hold no dash that joins two sentences', () => {
    for (const k of keys) for (const s of [ko[k], en[k]]) expect([k, s.trim() === s && s !== '', /[–—]| - /.test(s)]).toEqual([k, true, false])
  })

  it('call the device 모바일 in Korean', () => {
    for (const k of keys) expect([k, /휴대폰|핸드폰|스마트폰|폰/.test(ko[k])]).toEqual([k, false])
  })

  it('take a name with no particle after it that a name could make wrong', () => {
    // 와/과, 을/를, 이/가 and 은/는 go by the last sound of a name nobody here knows
    for (const k of keys) expect([k, /\}(와|과|을|를|이|가|은|는|으로|로)(?![가-힣])/.test(ko[k])]).toEqual([k, false])
  })

  it('have their values put in, whatever those hold', () => {
    expect(sayIn('ko')('connected.title', { name: '$& {name} "PC"' })).toBe(ko['connected.title'].replace('{name}', () => '$& {name} "PC"'))
  })
})

describe('the language of the phone', () => {
  it.each([
    [['ko'], 'ko'],
    [['ja', 'ko', 'en'], 'ko'],
    [['de', 'fr'], 'en'],
    [[null, 'en', 'ko'], 'en'],
    [['constructor'], 'en'],
    [[], 'en']
  ] as const)('%j is %s', (codes, want) => expect(languageOf(codes)).toBe(want))
})
