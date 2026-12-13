// Model profiles speak in every language the app does. ko is the source: a key it has under these prefixes, every
// language has, so a new string cannot fall back to English. The words the person reads obey the screen-text rules:
// "Ollama" and never "로컬 Ollama", no revision number, never the word CLI.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const PREFIXES = ['settings.modelProfiles.', 'settings.tab.modelProfiles', 'modelProfiles.']

const keysOf = (): string[] => Object.keys(CATALOGS.ko.messages).filter((k) => PREFIXES.some((p) => k.startsWith(p)))

describe('model profiles catalog', () => {
  it('has strings to check', () => {
    expect(keysOf().length).toBeGreaterThan(30)
  })

  it('has every key in all four languages', () => {
    for (const key of keysOf()) for (const lang of LANGS) expect(CATALOGS[lang].messages[key as keyof typeof CATALOGS.ko.messages], `${lang} ${key}`).toBeTruthy()
  })

  it('names the tab 모델 프로필', () => {
    expect(CATALOGS.ko.messages['settings.tab.modelProfiles']).toBe('모델 프로필')
  })

  it('never says 로컬 Ollama, CLI or a revision (판)', () => {
    for (const key of keysOf()) {
      const ko = CATALOGS.ko.messages[key as keyof typeof CATALOGS.ko.messages]
      expect(ko, key).not.toContain('로컬 Ollama')
      expect(ko, key).not.toMatch(/CLI/)
      expect(ko, key).not.toContain('판')
      for (const lang of LANGS) {
        const text = CATALOGS[lang].messages[key as keyof typeof CATALOGS.ko.messages]
        expect(text, `${lang} ${key}`).not.toMatch(/\bCLI\b/)
        expect(text, `${lang} ${key}`).not.toMatch(/revision|revisión|リビジョン/i)
      }
    }
  })

  it('has the given Korean copy', () => {
    const ko = CATALOGS.ko.messages
    expect(ko['settings.modelProfiles.thisComputer']).toBe('이 컴퓨터')
    expect(ko['settings.modelProfiles.rowLine']).toBe('OpenCode · {provider} · {where} · {auth}')
    expect(ko['settings.modelProfiles.auth']).toBe('키 필요 없음')
    expect(ko['settings.modelProfiles.billing']).toBe('로컬')
    expect(ko['settings.modelProfiles.allow']).toBe('에이전트가 협업에서 고를 수 있음')
    expect(ko['settings.modelProfiles.load']).toBe('모델 불러오기')
    expect(ko['settings.modelProfiles.try']).toBe('시험해 보기')
    expect(ko['settings.modelProfiles.check.ok']).toBe('연결되고 이 모델이 도구를 씁니다')
    expect(ko['settings.modelProfiles.check.modelMissing']).toBe('이 Ollama에 {model} 모델이 없습니다')
    expect(ko['settings.modelProfiles.check.noTools']).toBe('이 모델은 도구 호출을 하지 않습니다')
    expect(ko['settings.modelProfiles.check.unreachable']).toBe('이 주소에 닿지 않습니다')
    expect(ko['settings.modelProfiles.check.badAnswer']).toBe('이 주소가 Ollama처럼 답하지 않습니다')
    expect(ko['settings.modelProfiles.check.refused']).toBe('허용하지 않는 주소입니다')
    expect(ko['settings.modelProfiles.endpoints']).toBe('허용할 주소')
  })

  it('keeps the placeholders of the source in every language', () => {
    const holes = (text: string | undefined): string[] => (text?.match(/\{\w+\}/g) ?? []).sort()
    for (const key of keysOf())
      for (const lang of LANGS) expect(holes((CATALOGS[lang].messages as Record<string, string>)[key]), `${lang} ${key}`).toEqual(holes((CATALOGS.ko.messages as Record<string, string>)[key]))
  })

  it('has the New Session field’s copy', () => {
    const ko = CATALOGS.ko.messages
    expect(ko['modelProfiles.pick.none']).toBe('OpenCode 설정 그대로')
    expect(ko['modelProfiles.pick.label']).toBe('모델 프로필')
    expect(ko['modelProfiles.billing.local']).toBe('로컬')
    expect(ko['modelProfiles.pick.hint']).toBe('{provider} · {where} · {auth}')
    for (const code of ['unknown', 'archived', 'unsupportedAgent', 'unsupportedRuntime', 'checkFailed', 'notAllowed'])
      for (const lang of LANGS) expect(CATALOGS[lang].messages[`modelProfiles.refused.${code}` as keyof typeof ko], `${lang} ${code}`).toBeTruthy()
    for (const lang of LANGS) expect(CATALOGS[lang].messages['modelProfiles.refused.checkFailed'], lang).toContain('{reason}')
  })
})
