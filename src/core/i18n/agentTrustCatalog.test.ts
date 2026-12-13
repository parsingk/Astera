// The words of Settings › 에이전트 › 검토자's confirm and 자세히 dialog (custom agents, Task 10): in every language, with their
// placeholders and no "CLI"; the Korean texts as the plan gives them (the dialog's title with a colon, ruling R9).
import { describe, it, expect } from 'vitest'
import { CATALOGS, LANGS } from './index'

const KO: Record<string, string> = {
  'agents.trust.needed': '확인 필요',
  'agents.trust.confirm': '확인',
  'agents.trust.title': '이 에이전트를 실행해도 될까요?',
  'agents.trust.run': '실행: {line}',
  'agents.trust.env': '환경 변수: {list}',
  'agents.trust.secret': '{name}(비밀)',
  'agents.trust.warning': '이 명령은 이 PC 에서 내 권한으로 실행됩니다. 직접 등록했거나 믿을 수 있는 프로그램인지 확인하세요.',
  'agents.trust.allow': '실행 허용',
  'agents.trust.problem': '에이전트 확인 정보를 읽지 못해 등록한 에이전트를 시작하지 않습니다.',
  // Ruling R11: main signed nothing, since the registration is not the one the confirm showed
  'agents.trust.changed': '등록 내용이 그사이 바뀌었습니다. 바뀐 내용을 보고 다시 확인하세요.',
  'agents.details.open': '자세히',
  'agents.details.title': '{name}: 자세히',
  'agents.details.env': '환경 변수',
  'agents.details.name': '이름',
  'agents.details.value': '값',
  'agents.details.secret': '비밀',
  'agents.details.stored': '저장됨 · 새로 넣기',
  'agents.details.add': '+ 변수 추가',
  'agents.details.remove': '삭제',
  'agents.details.secretHint': '비밀 값은 저장한 뒤 다시 보이지 않고, 자격 증명 목록에 이 에이전트 전용으로 보입니다.',
  'agents.details.terminalHint': '터미널 탭에 실시간으로 나오는 글자에서는 비밀 값이 가려지지 않습니다.',
  'agents.details.problem.name': '이름은 영문자나 _ 로 시작하고 영문자·숫자·_ 로 64자까지 쓸 수 있습니다.',
  'agents.details.problem.reserved': 'Astera 가 쓰는 이름이라 쓸 수 없습니다.',
  'agents.details.problem.duplicate': '같은 이름이 이미 있습니다.',
  'agents.details.problem.tooMany': '환경 변수는 최대 {max}개입니다.',
  'agents.details.problem.value': '값은 한 줄로 {max}자까지 쓸 수 있습니다.',
  'agents.details.problem.secretEmpty': '비밀 값을 넣으세요.',
  'agents.details.problem.secretTooLong': '비밀 값이 너무 깁니다.',
  'agents.details.problem.secretInvalid': '비밀 값에 쓸 수 없는 문자가 있습니다.'
}
const KEYS = Object.keys(KO)
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('the confirm and 자세히 dialog words', () => {
  it('has every new key in en, ko, ja and es, none saying CLI', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      expect(KEYS.filter((k) => !m[k]?.trim()), lang).toEqual([])
      for (const k of KEYS) {
        expect(m[k], `${lang} ${k}`).not.toMatch(/\bCLI\b/)
        expect(placeholders(m[k] ?? ''), `${lang} ${k}`).toEqual(placeholders(KO[k]))
      }
    }
    expect([...LANGS].sort()).toEqual(['en', 'es', 'ja', 'ko'])
  })

  it('the Korean texts are the ones the plan gives', () => {
    const ko = CATALOGS.ko.messages as Record<string, string>
    for (const k of KEYS) expect(ko[k], k).toBe(KO[k])
  })
})
