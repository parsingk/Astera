// A finished remote run's outputs strip speaks in every language the app does (remote render and outputs design §7.4).
// The three lines are the ones the person approved with the mockup; ko is the source.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS, t } from './index'

const COPY: Record<string, Record<string, string>> = {
  'run.outputs.title': { ko: '결과 {count}', en: 'Outputs {count}', ja: '結果 {count}', es: 'Resultados {count}' },
  'run.outputs.incomplete': {
    ko: '끝까지 실행되지 않아 완성되지 않았을 수 있습니다',
    en: 'The run did not finish, so these may be incomplete',
    ja: '最後まで実行されなかったため、完成していない可能性があります',
    es: 'La ejecución no terminó, así que pueden estar incompletos'
  },
  'run.outputs.more': { ko: '외 {count}개', en: '{count} more', ja: 'ほか {count} 件', es: '{count} más' }
}

describe('the run outputs catalog', () => {
  it('has the approved lines in every language', () => {
    for (const lang of LANGS) {
      const messages = CATALOGS[lang].messages as Record<string, string | undefined>
      for (const [key, by] of Object.entries(COPY)) expect(messages[key], `${lang}:${key}`).toBe(by[lang])
    }
  })
  it('fills in the counts', () => {
    expect(t('ko', 'run.outputs.title' as never, { count: 300 })).toBe('결과 300')
    expect(t('ko', 'run.outputs.more' as never, { count: 280 })).toBe('외 280개')
    expect(t('en', 'run.outputs.more' as never, { count: 280 })).toBe('280 more')
  })
  it('has no dash inside a sentence', () => {
    for (const lang of LANGS) for (const key of Object.keys(COPY)) expect((CATALOGS[lang].messages as Record<string, string>)[key] ?? '', `${lang}:${key}`).not.toMatch(/[—–]/)
  })
})
