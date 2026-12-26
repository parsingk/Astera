// What a Runtime's status, its checks and its three actions say (remote status design §9). The Korean is the copy the
// person approved, and the codes are the ones the checks send.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CATALOGS, LANGS } from './index'
import { OVERVIEW_CASE_CODES } from '../remote/overview'

const P = 'settings.remote.now.'
const ko = CATALOGS.ko.messages as Record<string, string | undefined>
const holes = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort()

describe("the words for a Runtime's status", () => {
  it('has the twenty-eight cases of the table, in its order, each with a title and a line', () => {
    expect(OVERVIEW_CASE_CODES).toEqual([
      'disk.low',
      'disk.critical',
      'disk.holding',
      'memory.holding',
      'worktrees.leftover',
      'agents.absent',
      'service.notInstalled',
      'service.notEnabled',
      'service.noLinger',
      'service.notActive',
      'terminal.unloadable',
      'settings.missing',
      'settings.unreadable',
      'settings.skip',
      'settings.continuityOff',
      'accounts.unreadable',
      'accounts.none',
      'accounts.folderMissing',
      'accounts.open',
      'sandbox.missing',
      'sandbox.userns',
      'version.mismatch',
      'media.noFfprobe',
      'login.none',
      'port.inUse',
      'network.agent',
      'network.agentSome',
      'network.github'
    ])
    for (const code of OVERVIEW_CASE_CODES) {
      expect(ko[`${P}case.${code}.title`], code).toBeTruthy()
      expect(ko[`${P}case.${code}.line`], code).toBeTruthy()
    }
    // And no case has words that no check sends
    const worded = Object.keys(ko)
      .filter((k) => k.startsWith(`${P}case.`))
      .map((k) => k.slice(`${P}case.`.length).replace(/\.(title|line)$/, ''))
    expect([...new Set(worded)].filter((c) => !OVERVIEW_CASE_CODES.includes(c))).toEqual([])
  })

  // The list is what the app has words for. A check that sends a code outside it shows its name and status alone
  // (design §7.4), which is decided for one case only: a tool the Host finds and an installed service would not
  it('every case a check sends has words, but the one left to the check’s name', () => {
    const source = readFileSync(path.join(process.cwd(), 'src/core/runtime/statusChecks.ts'), 'utf8')
    // The list itself lives in core/remote/overview.ts, which the window reads too: nothing here but the checks
    expect(source).not.toContain('OVERVIEW_CASE_CODES')
    // The internet's cases are sent apart, by the module that tries the addresses
    const checks = source + readFileSync(path.join(process.cwd(), 'src/core/runtime/internet.ts'), 'utf8')
    const sent = [...new Set([...checks.matchAll(/'((?:disk|memory|worktrees|agents|service|terminal|settings|accounts|sandbox|version|media|login|port|network)\.[a-zA-Z]+)'/g)].map((m) => m[1]))]
    expect(sent.filter((c) => !OVERVIEW_CASE_CODES.includes(c))).toEqual(['agents.hidden'])
    expect(OVERVIEW_CASE_CODES.filter((c) => !sent.includes(c))).toEqual([])
  })

  it('each case asks for what its check sends, and nothing else', () => {
    const sends: Record<string, string[]> = {
      'disk.low': ['free'],
      'disk.critical': ['free'],
      'disk.holding': ['free'],
      'memory.holding': ['total', 'used'],
      // It also sends `paths`, which the screen draws below the words in the code face
      'worktrees.leftover': ['n'],
      'agents.absent': ['tools'],
      'accounts.folderMissing': ['ids'],
      'accounts.open': ['ids'],
      'sandbox.missing': ['tools'],
      'version.mismatch': ['installed', 'running'],
      'login.none': ['ids'],
      'port.inUse': ['port'],
      'network.agent': ['agent', 'host'],
      'network.agentSome': ['agent', 'host'],
      'network.github': ['host']
    }
    for (const code of OVERVIEW_CASE_CODES) {
      const asked = [...new Set([...holes(ko[`${P}case.${code}.title`] ?? ''), ...holes(ko[`${P}case.${code}.line`] ?? '')])].sort()
      expect(asked, code).toEqual(sends[code] ?? [])
    }
  })

  it('names the fourteen checks', () => {
    const names: Record<string, string> = {
      disk: '디스크',
      memory: '메모리',
      worktrees: '작업 폴더',
      agents: '에이전트와 Git',
      service: '서비스',
      terminal: '터미널',
      settings: '설정',
      accounts: '계정',
      sandbox: '보호',
      version: '버전',
      media: 'ffprobe',
      network: '인터넷',
      login: '로그인',
      port: '포트'
    }
    for (const [id, name] of Object.entries(names)) expect(ko[`${P}check.${id}`], id).toBe(name)
    expect(Object.keys(ko).filter((k) => k.startsWith(`${P}check.`))).toHaveLength(14)
  })

  // The person's rule for Korean: the other computer is 원격. A language server keeps its name
  it('says 서버 only of the language servers', () => {
    expect(Object.keys(ko).filter((k) => k.startsWith(P) && (ko[k] ?? '').includes('서버'))).toEqual([`${P}own`])
  })

  it('keeps the approved Korean', () => {
    const copy: Record<string, string> = {
      'disconnect.line': '이 PC 만 떨어집니다. 작업은 거기서 계속됩니다.',
      'stopAll.line': '돌고 있는 작업 {n}개를 끝냅니다. Astera 는 켜 둡니다.',
      'turnOff.line': '작업이 모두 끝나고, 다시 켤 때까지 아무도 연결할 수 없습니다.',
      'stopAll.title': '{name} 의 작업을 모두 멈출까요?',
      'turnOff.title': '{name} 의 Astera 를 끌까요?',
      'disconnected.band': '{name} 와의 연결을 끊었습니다 · 작업은 거기서 계속됩니다',
      'stopAll.ends': '끝나는 것: {list}',
      'turnOff.appOpen': '그 컴퓨터에서 Astera 앱이 열려 있어 여기서 끌 수 없습니다.',
      older: '{name} 의 Astera 가 오래되어 지금 상태를 볼 수 없습니다',
      'span.dayHour': '{n}일 {m}시간',
      title: '지금',
      uptime: '{span}째 켜져 있음',
      running: '돌고 있는 것',
      'by.you': '이 PC',
      'by.runtime': '그 컴퓨터',
      own: 'Astera 와 언어 서버 {size}',
      busiest: '가장 바쁜 것: {kind} {rowName} · CPU {cpu}% · {size}',
      'checks.counts': '통과 {ok} · 주의 {warn}',
      'checks.countsFail': '통과 {ok} · 주의 {warn} · 실패 {fail}',
      'disconnect.label': '연결 끊기',
      'disconnected.state': '연결 끊음',
      reconnect: '다시 연결',
      'stopAll.label': '모두 멈추기',
      'stopAll.others': '다른 컴퓨터가 시작한 것 {n}개가 들어 있습니다.',
      'turnOff.label': 'Astera 끄기',
      'turnOff.count': '돌고 있는 작업 {n}개가 끝납니다.',
      'turnOff.jobs': 'Job 은 다시 켜면 이어집니다.',
      'bar.disk': '디스크 {free} GB 남음',
      'bar.memory': '메모리 {free} GB 남음',
      'case.disk.low.line': '렌더 결과와 Job 작업 폴더를 쓸 자리가 모자랄 수 있습니다',
      // Remote short resources design §6
      'case.disk.holding.title': '디스크 {free} GB 남음',
      'case.disk.holding.line': '새 Job 작업이 기다립니다',
      'case.memory.holding.title': '메모리 {used} / {total} GB',
      'case.memory.holding.line': '새 Job 작업이 기다립니다',
      'case.worktrees.leftover.title': '지워지지 않은 작업 폴더 {n}개',
      'case.worktrees.leftover.line': '원격에서 직접 지워야 합니다',
      waiting: '기다리는 Job 작업 {n}',
      'kind.waiting': '대기',
      'limits.title': '한도',
      'limits.note': 'Job 작업에만 적용됩니다',
      'limits.jobWorkers': '동시에 도는 Job 작업',
      'limits.freeDisk': '남겨 둘 디스크',
      'limits.freeMemory': '남겨 둘 메모리',
      'limits.change': '바꾸기',
      'limits.save': '저장',
      'limits.range': '{min}에서 {max} 사이의 수를 넣으세요',
      'limits.gb': '{n} GB',
      'limits.percent': '{n}%',
      'case.service.noLinger.title': '로그아웃하면 멈춤',
      'case.version.mismatch.line': '실행 중 {running}, 설치된 것 {installed}. 다시 켜야 새 버전이 돕니다'
    }
    for (const [key, korean] of Object.entries(copy)) expect(ko[`${P}${key}`], key).toBe(korean)
  })

  // The setting is named as Settings names it, in each language, so a person can find the switch the line speaks of
  it('names Job Continuity by the name its setting has', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string>
      const name = m['settings.jobContinuity.label']
      expect(m[`${P}turnOff.jobsOff`], lang).toContain(name)
      expect(m[`${P}case.settings.continuityOff.title`], lang).toContain(name)
    }
  })

  // A sentence with a count in it is read with any count, one too
  it('has no count that reads wrong for one', () => {
    const en = CATALOGS.en.messages as Record<string, string>
    const counted = Object.keys(en).filter((k) => k.startsWith(P) && /\{(n|m)\} [a-z]+s\b/.test(en[k]))
    expect(counted).toEqual([])
  })
})

// Remote short resources design §6: what the Jobs screen says while a Runtime holds work back, and the one sentence for a
// write on a full disk. The Korean is the copy the person approved.
describe('the words for work a Runtime holds back', () => {
  const APPROVED: Record<string, string> = {
    'jobs.hold.disk': '{name} 의 디스크가 모자라 새 작업을 시작하지 않습니다',
    'jobs.hold.memory': '{name} 의 메모리가 모자라 새 작업을 시작하지 않습니다',
    'jobs.hold.disk.here': '이 컴퓨터의 디스크가 모자라 새 작업을 시작하지 않습니다',
    'jobs.hold.memory.here': '이 컴퓨터의 메모리가 모자라 새 작업을 시작하지 않습니다',
    'jobs.hold.details': '자세히',
    'jobs.held': '대기 {n}',
    'jobs.held.why.disk': '디스크가 모자라서',
    'jobs.held.why.memory': '메모리가 모자라서',
    'jobs.held.why.limit': '동시에 {n}개까지 돕니다',
    'remote.diskFull': '원격의 디스크가 가득 찼습니다'
  }
  const NOW_KEYS = ['waiting', 'kind.waiting', 'limits.title', 'limits.note', 'limits.jobWorkers', 'limits.freeDisk', 'limits.freeMemory', 'limits.change', 'limits.save', 'limits.range', 'limits.gb', 'limits.percent'].map((k) => `${P}${k}`)
  const ALL = [...Object.keys(APPROVED), ...NOW_KEYS, 'preview.remote.gaveUp']

  it('keeps the approved Korean', () => {
    for (const [key, korean] of Object.entries(APPROVED)) expect(ko[key], key).toBe(korean)
  })

  it('says each of them in every language, with the same holes, and no other language is left in Korean', () => {
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      for (const key of ALL) {
        expect(m[key], `${lang} ${key}`).toBeTruthy()
        expect(holes(m[key] ?? ''), `${lang} ${key}`).toEqual(holes(ko[key] ?? ''))
        // Figures alone (`{n} GB`, `{n}%`) are the same everywhere
        if (lang !== 'ko' && /[가-힣]/.test(ko[key] ?? '')) expect(m[key], `${lang} ${key}`).not.toBe(ko[key])
      }
    }
  })

  // The person's rules: the other computer is 원격, never 서버, and no sentence has a dash in it
  it('never says 서버, and has no dash', () => {
    for (const key of ALL) expect(ko[key] ?? '', key).not.toContain('서버')
    for (const lang of LANGS) {
      const m = CATALOGS[lang].messages as Record<string, string | undefined>
      for (const key of ALL) expect(m[key] ?? '', `${lang} ${key}`).not.toMatch(/[\u2012-\u2015]| - /)
    }
  })

  it('has no English count that reads wrong for one', () => {
    const en = CATALOGS.en.messages as Record<string, string | undefined>
    expect(ALL.filter((k) => /\{(n|m)\} [a-z]+s\b/.test(en[k] ?? ''))).toEqual([])
  })

  // The limits block's Cancel is the app's own word for it: no second key
  it('has no second word for cancel', () => {
    expect(ko['common.cancel']).toBe('취소')
    expect(ko[`${P}limits.cancel`]).toBeUndefined()
  })
})

// Remote update design §6: the words a person approved, verbatim, and the version number apart from any particle.
describe('changing a remote to the version installed on it', () => {
  const KO: Record<string, string> = {
    'settings.remote.now.update.title': '새 버전이 깔려 있습니다 · {installed}',
    'settings.remote.now.update.running': '지금 도는 것은 {running}',
    'settings.remote.now.update.working': '일하는 중',
    'settings.remote.now.update.ends': '바꾸면 끝남',
    'settings.remote.now.update.idleSessions': '쉬고 있는 세션 {n}',
    'settings.remote.now.update.whenDone': '일이 끝나면 바꾸기',
    'settings.remote.now.update.now': '지금 바꾸기',
    'settings.remote.now.update.go': '바꾸기',
    'settings.remote.now.update.waiting': '일이 끝나면 새 버전으로 바꿉니다 · {installed}',
    'settings.remote.now.update.waitsFor': '기다리는 것',
    'settings.remote.now.update.cancel': '그만두기',
    'settings.remote.now.update.changing': '새 버전으로 바꾸는 중…',
    'settings.remote.now.update.linkDrops': '잠시 연결이 끊깁니다',
    'settings.remote.now.update.done': '새 버전으로 바뀌었습니다 · {installed}',
    'settings.remote.now.update.confirmTitle': '{name} 의 Astera 를 지금 바꿀까요?',
    'settings.remote.now.update.jobs': 'Job 은 새 버전에서 이어집니다.',
    'settings.remote.now.update.coordinated': '코디네이터가 이끄는 Job {n}개는 코디네이터를 다시 시작해야 합니다.',
    'jobs.hold.update': '{name} 의 Astera 가 새 버전으로 바뀔 때까지 새 작업을 시작하지 않습니다',
    'jobs.held.why.update': '새 버전으로 바뀌면 시작합니다',
    'settings.remote.start.recordsNewer': '{name} 에 깔린 Astera {installed} 버전이 시작하지 않았습니다. 기록이 더 새 버전({writtenBy})의 것입니다.',
    'settings.remote.start.recordsNewerHelp': '{writtenBy} 이상을 깔거나, 그 컴퓨터에서 사본으로 되돌리세요.',
    'settings.remote.detail.howToInstall': '설치 방법'
  }

  it('says the approved Korean', () => {
    for (const [key, text] of Object.entries(KO)) expect(ko[key], key).toBe(text)
  })

  it('puts no particle after a version: 1.6.0 and 1.5.12 take different ones', () => {
    for (const [key, text] of Object.entries(KO))
      for (const m of text.matchAll(/\{(?:installed|running|writtenBy)\}(.{0,3})/g)) expect(m[1], key).toMatch(/^$|^\)| 버전| 이상/)
  })

  it('has the same places to fill in every language', () => {
    for (const lang of LANGS)
      for (const [key, text] of Object.entries(KO))
        expect(holes((CATALOGS[lang].messages as Record<string, string | undefined>)[key] ?? ''), `${lang} ${key}`).toEqual(holes(text))
  })
})
