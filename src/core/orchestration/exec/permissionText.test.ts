import { describe, expect, it } from 'vitest'
import { LANGS, type Lang } from '../../i18n'
import { askedFor, permissionText } from './permissionText'

const SAID: Record<Lang, string> = {
  ko: '외부 에이전트 Goose의 권한 요청: npm test (execute)',
  en: 'The external agent Goose asks for permission: npm test (execute)',
  ja: '外部エージェント Goose が許可を求めています: npm test (execute)',
  es: 'El agente externo Goose pide permiso: npm test (execute)'
}

describe.each(LANGS)('askedFor (%s)', (lang) => {
  const of = (title?: string, kind?: string, name = 'Goose'): string =>
    askedFor(permissionText(lang, name, { ...(title === undefined ? {} : { title }), ...(kind === undefined ? {} : { kind }) }))

  it('is what is asked for alone, out of the sentence a person is asked with', () => {
    expect(permissionText(lang, 'Goose', { title: 'npm test', kind: 'execute' })).toBe(SAID[lang])
    expect(of('npm test', 'execute')).toBe('npm test')
    expect(of('npm test')).toBe('npm test')
    expect(of(undefined, 'execute')).toBe('execute')
    expect(of('npm test', 'execute', 'My (best) Goose')).toBe('npm test')
  })
  it('leaves out nothing of a command: its lines, brackets of its own and a sentence like this one', () => {
    for (const title of ['a \\\n  && b', 'echo (execute)', `echo "${SAID[lang]}"`, 'say (hello)', 'echo $& $1']) {
      for (const kind of [undefined, 'execute', 'some_new_kind']) expect(of(title, kind)).toBe(title)
    }
  })
})

describe('askedFor', () => {
  it('is any other question as it is', () => {
    for (const q of ['어느 쪽으로 할까요? (read)', 'run npm?', 'Which external agent asks for permission: a or b?', '']) expect(askedFor(q)).toBe(q)
  })
})
