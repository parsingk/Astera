// The words of the launch gate's refusals (custom agents, ruling R1): in every language, with their placeholders, no
// sentence dash and no "CLI" in screen copy.
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const PLACEHOLDERS: Record<string, string[]> = {
  'agents.refusal.untrusted': ['{agent}'],
  'agents.refusal.secretMissing': ['{agent}', '{names}'],
  'agents.refusal.unavailable': ['{agent}']
}
const KEYS = Object.keys(PLACEHOLDERS)

describe('the launch gate refusals’ words', () => {
  it('every key exists in en, ko, ja and es with its placeholders, no sentence dash and no CLI', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      expect(KEYS.filter((k) => /\s[—–-]\s|[—–]/.test(m[k] ?? '')), lang).toEqual([])
      for (const k of KEYS) expect(m[k], `${lang} ${k}`).not.toMatch(/\bCLI\b/)
      for (const [k, ps] of Object.entries(PLACEHOLDERS)) for (const p of ps) expect(m[k], `${lang} ${k}`).toContain(p)
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })
  // Ruling R8: the section is Settings › 에이전트 › 검토자, so the path names the tab too
  it('the Korean texts are the ones the plan gives', () => {
    const ko = CATALOGS.ko.messages as Record<string, string>
    expect(ko['agents.refusal.untrusted']).toBe('{agent} 은(는) 아직 실행이 허용되지 않았습니다. 설정 › 에이전트 › 검토자에서 확인하세요.')
    expect(ko['agents.refusal.secretMissing']).toBe('{agent} 에 필요한 비밀 값이 없습니다: {names}. 설정 › 에이전트 › 검토자 › 자세히에서 다시 넣으세요.')
    expect(ko['agents.refusal.unavailable']).toBe('에이전트 확인 정보를 읽지 못해 {agent} 을(를) 시작하지 않았습니다.')
  })
  it('every language points at the tab and the section by the names its screen shows', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string>
      const path = `${m['settings.title']} › ${m['settings.tab.agent']} › ${m['settings.reviewer.title']}`
      expect(m['agents.refusal.untrusted'], lang).toContain(path)
      expect(m['agents.refusal.secretMissing'], lang).toContain(`${path} › ${m['agents.details.open']}`)
    }
  })
})
