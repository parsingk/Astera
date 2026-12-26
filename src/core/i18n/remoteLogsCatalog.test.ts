// What the app says of a remote's logs and its diagnostic file (remote logs and diagnosis design §6). The Korean is the
// copy the person approved.
import { describe, expect, it } from 'vitest'
import { CATALOGS, LANGS } from './index'

const ko = CATALOGS.ko.messages as Record<string, string | undefined>
const holes = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort()
const APPROVED: Record<string, string> = {
  'settings.remote.logs.title': '로그와 진단',
  'settings.remote.logs.size': '로그 {size}',
  'settings.remote.logs.open': '로그 보기',
  'settings.remote.logs.openLine': '원격의 Astera 가 남긴 기록을 봅니다.',
  'settings.remote.logs.window': '{name} 의 로그',
  'settings.remote.logs.group.astera': 'Astera',
  'settings.remote.logs.group.plugin': '플러그인',
  'settings.remote.logs.group.lsp': '언어 서버',
  'settings.remote.logs.name.host': 'Astera',
  'settings.remote.logs.name.host-stderr': '오류 출력',
  'settings.remote.logs.name.gateway': '연결',
  'settings.remote.logs.name.mcp-http': 'MCP 서버',
  'settings.remote.logs.name.rolling': '계정 전환',
  'settings.remote.logs.name.slack': 'Slack',
  'settings.remote.logs.search': '로그에서 찾기',
  'settings.remote.logs.hits': '{n}개 중 {i}',
  'settings.remote.logs.noHits': '찾은 것 없음',
  'settings.remote.logs.prev': '이전',
  'settings.remote.logs.next': '다음',
  'settings.remote.logs.copy': '복사',
  'settings.remote.logs.older': '앞부분 더 보기',
  'settings.remote.logs.reading': '읽는 중…',
  'settings.remote.logs.empty': '남은 기록이 없습니다',
  'settings.remote.diagnose.save': '진단 파일 저장',
  'settings.remote.diagnose.saveLine': '점검 결과와 로그를 파일 하나로 모아 이 PC 에 저장합니다.',
  'settings.remote.diagnose.title': '{name} 의 진단 파일을 저장할까요?',
  'settings.remote.diagnose.in': '넣음',
  'settings.remote.diagnose.in.list': '점검 결과, 버전, 컴퓨터 사양, Astera 의 로그',
  'settings.remote.diagnose.out': '뺌',
  'settings.remote.diagnose.out.list': '로그인 정보, 소스 코드, 대화와 터미널 내용',
  'settings.remote.diagnose.hidden': '가림',
  'settings.remote.diagnose.hidden.list': '사용자와 컴퓨터 이름, 메일 주소, IP 주소',
  'settings.remote.diagnose.stays': '남음',
  'settings.remote.diagnose.stays.list': '프로젝트와 폴더 이름',
  'settings.remote.diagnose.all': '다른 프로그램이 남긴 글도 넣기',
  'settings.remote.diagnose.allHint': '플러그인, 언어 서버, 에이전트, MCP 서버. 코드 조각이 들어 있을 수 있습니다',
  'settings.remote.diagnose.confirm': '저장',
  'settings.remote.now.check.network': '인터넷',
  'settings.remote.now.check.login': '로그인',
  'settings.remote.now.check.port': '포트',
  'settings.remote.now.case.network.agent.title': '{host} 에 연결할 수 없음',
  'settings.remote.now.case.network.agent.line': '{agent} 에이전트가 일할 수 없습니다',
  'settings.remote.now.case.network.agentSome.title': '{host} 에 연결할 수 없음',
  'settings.remote.now.case.network.agentSome.line': '{agent} 에이전트가 일하지 못할 수 있습니다',
  'settings.remote.now.case.network.github.title': '{host} 에 연결할 수 없음',
  'settings.remote.now.case.network.github.line': '푸시와 PR 이 되지 않습니다',
  'settings.remote.now.case.login.none.title': '로그인 안 됨',
  'settings.remote.now.case.login.none.line': '원격에서 로그인해야 합니다: {ids}',
  'settings.remote.now.case.port.inUse.title': '다른 프로그램이 쓰는 포트 {port}',
  'settings.remote.now.case.port.inUse.line': '다른 컴퓨터가 새로 연결할 수 없습니다',
  'settings.remote.now.tools.none': '없음'
}

describe("a remote's logs and its diagnostic file, in words", () => {
  it('says the approved Korean, and nothing beside it', () => {
    for (const [key, text] of Object.entries(APPROVED)) expect(ko[key], key).toBe(text)
    expect(Object.keys(ko).filter((k) => /^settings\.remote\.(logs|diagnose)\./.test(k) && !(k in APPROVED))).toEqual([])
  })
  it('says each in every language with the same places, and leaves no other language in Korean', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      for (const [key, text] of Object.entries(APPROVED)) {
        expect(holes(m[key] ?? ''), `${lang} ${key}`).toEqual(holes(text))
        if (lang !== 'ko') expect(m[key] ?? '', `${lang} ${key}`).toMatch(/^[^가-힣]+$/)
        expect(m[key] ?? '', `${lang} ${key}`).not.toMatch(/[\u2012-\u2015]| - /)
      }
    }
  })
  // The person's rule: the other computer is 원격. Language servers and MCP servers keep their names
  it('says 서버 only of a language server and an MCP server', () => {
    for (const [key, text] of Object.entries(APPROVED)) expect(text.replace(/언어 서버|MCP 서버/g, ''), key).not.toContain('서버')
  })
  it('puts no particle after a number', () => {
    for (const [key, text] of Object.entries(APPROVED)) for (const m of text.matchAll(/\{(?:port|size)\}(.?)/g)) expect(m[1], key).toBe('')
  })
})
