import { expect, it } from 'vitest'
import { CONTACT, privacyLink } from './links'

it('leads to the policy in a language it is written in', () => {
  expect(privacyLink('ko')).toBe('https://astera.run/ko/privacy/')
  expect((['en', 'ja', 'es'] as const).map(privacyLink)).toEqual(Array(3).fill('https://astera.run/privacy/'))
})
it('leads to where a person asks', () => expect(CONTACT).toBe('https://github.com/parsingk/Astera/issues'))
