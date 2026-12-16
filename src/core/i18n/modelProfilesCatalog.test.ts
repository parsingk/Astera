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
    expect(ko['settings.modelProfiles.check.tooLarge']).toBe('이 주소의 답이 너무 커서 읽지 않았습니다')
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

  // Task 7: reopening a conversation whose profile changed
  it('has the copy of a changed profile, and every language says it', () => {
    const ko = CATALOGS.ko.messages
    expect(ko['modelProfiles.changed.title']).toBe('모델 프로필이 바뀌었습니다')
    expect(ko['modelProfiles.changed.model']).toBe("이 대화는 {from}로 시작했는데, 그 뒤에 '{name}' 프로필의 모델이 {to}로 바뀌었습니다. 이어 가면 대화 중간부터 {to}가 답합니다.")
    expect(ko['modelProfiles.changed.keepsLast']).toBe('이 터미널 대화는 마지막에 쓰던 {from}로 이어집니다. {to}로 바꾸려면 터미널에서 /models로 고르세요.')
    expect(ko['modelProfiles.changed.address']).toBe("이 대화는 {from} 주소의 Ollama로 시작했는데, 그 뒤에 '{name}' 프로필의 주소가 {to}로 바뀌었습니다.")
    expect(ko['modelProfiles.changed.mayNotAnswer']).toBe('바뀐 주소의 Ollama에 {model}가 없으면 이어 가도 답하지 않을 수 있습니다.')
    expect(ko['modelProfiles.changed.gone']).toBe("이 대화를 시작한 '{name}' 프로필이 보관되었거나 없어졌습니다.")
    expect(ko['modelProfiles.changed.continueWith']).toBe('{model}로 이어 가기')
    expect(ko['modelProfiles.changed.continue']).toBe('이어 가기')
    expect(ko['modelProfiles.changed.continueAsIs']).toBe('OpenCode 설정 그대로 이어 가기')
    for (const key of ['title', 'model', 'keepsLast', 'address', 'mayNotAnswer', 'gone', 'continueWith', 'continue', 'continueAsIs'])
      for (const lang of LANGS) expect(CATALOGS[lang].messages[`modelProfiles.changed.${key}` as keyof typeof ko], `${lang} ${key}`).toBeTruthy()
  })

  // Ruling 29: a chat reopened on its profile whose agent did not take the profile's model is not reopened
  it('has the copy of a reopen whose model could not be set, and every language says it', () => {
    expect(CATALOGS.ko.messages['modelProfiles.refused.notSelectable' as keyof typeof CATALOGS.ko.messages]).toBe('OpenCode가 이 대화를 모델 프로필의 모델로 바꾸지 못해 다시 열지 않았습니다')
    expect(CATALOGS.en.messages['modelProfiles.refused.notSelectable' as keyof typeof CATALOGS.ko.messages]).toBe("OpenCode could not switch this conversation to the model profile's model, so it was not reopened")
    for (const lang of LANGS) expect(CATALOGS[lang].messages['modelProfiles.refused.notSelectable' as keyof typeof CATALOGS.ko.messages], lang).toBeTruthy()
  })

  // Task 9: the status bar's observed model and tokens
  it('has the status bar copy, and every language says it', () => {
    const ko = CATALOGS.ko.messages
    expect(ko['modelProfiles.bar.observedDiffers']).toBe('{observed} (프로필: {profile})')
    expect(ko['modelProfiles.bar.tokens']).toBe('{n} 토큰')
    for (const key of ['observedDiffers', 'tokens'] as const)
      for (const lang of LANGS) expect(CATALOGS[lang].messages[`modelProfiles.bar.${key}`], `${lang} ${key}`).toBeTruthy()
  })

  // Task 10 (controller ruling 19): the Settings › 검토자 box
  it('has the 다른 모델 요구 box, and every language says it', () => {
    expect(CATALOGS.ko.messages['modelProfiles.review.requireDifferent']).toBe('다른 모델 요구')
    for (const lang of LANGS) expect(CATALOGS[lang].messages['modelProfiles.review.requireDifferent' as keyof typeof CATALOGS.ko.messages], lang).toBeTruthy()
  })
})
