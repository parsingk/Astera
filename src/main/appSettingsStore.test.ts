import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AppSettingsStore, readSkillSettings } from './appSettingsStore'
import { GITHUB_LIFECYCLE_DEFAULTS } from '../core/github/lifecycle'
import { RepairNeeded } from '../core/settings/repairNeeded'
import type { DesktopNotifySettings } from '../core/notify/settings'
import { WORKSPACE_FEATURES_DEFAULTS } from '../core/settings/workspaceFeatures'
import { createHeadlessSettingsIfMissing } from '../core/settings/headlessSettings'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-app-settings-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const file = (): string => path.join(dir, 'app-settings.json')

describe('AppSettingsStore', () => {
  it('파일이 없으면 lang은 null이다 (사용자가 고른 적 없음)', async () => {
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: false })
    expect(store.getLang()).toBeNull()
  })

  it('저장한 언어를 다시 로드한다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setLang('en')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getLang()).toBe('en')
  })

  it('setLang은 즉시 getLang에 반영된다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setLang('ko')
    expect(store.getLang()).toBe('ko')
  })

  it('손상 파일은 .bak으로 보존하고 null로 기동한다', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getLang()).toBeNull()
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe('{ not json')
  })

  it('배열 JSON ([1,2]) → 손상 취급(null + .bak)', async () => {
    await fs.writeFile(file(), '[1,2]', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getLang()).toBeNull()
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe('[1,2]')
  })

  it('lang이 지원 언어가 아니면 무시한다', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'fr' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getLang()).toBeNull()
  })

  it('디렉토리가 없어도 저장한다', async () => {
    const nested = path.join(dir, 'sub', 'app-settings.json')
    const store = new AppSettingsStore(nested)
    await store.load()
    await store.setLang('en')
    // persist는 falsy 값을 생략한다(정해진 관례) — load가 `=== true`로 읽으므로
    // workUnitTrackingEnabled:false를 파일에 남기지 않아도 결과가 같다.
    // firstRunAsked 는 그 관례의 반대편이라 여기 남는다: 없는 키가 "이미 물었다"를 뜻하므로,
    // 아직 묻지 않았다는 사실은 파일이 직접 말해야 한다(필드 주석 참조)
    expect(JSON.parse(await fs.readFile(nested, 'utf8'))).toEqual({
      lang: 'en',
      firstRunAsked: false,
      firstSessionMade: false
    })
  })

  // Headless runtime design §1: `runtime start` writes these five on a profile no app has run. A person who later
  // opens the app there gets ask mode and Job Continuity, no second migration, and its first-run screens.
  it('loads the headless defaults as written', async () => {
    await createHeadlessSettingsIfMissing(file())
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: false })
    expect(store.getAgentPermissionMode()).toBe('manual')
    expect(store.getJobContinuityEnabled()).toBe(true)
    expect(store.orchAlwaysOnMigration()).toBeNull()
    expect(store.getFirstRunAsked()).toBe(false)
    expect(store.getFirstSessionMade()).toBe(false)
  })

  it('agent browser is off until turned on, and survives a reload', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getAgentBrowserEnabled()).toBe(false)
    await store.setAgentBrowserEnabled(true)
    expect(store.getAgentBrowserEnabled()).toBe(true)
    const again = new AppSettingsStore(file())
    await again.load()
    expect(again.getAgentBrowserEnabled()).toBe(true)
  })

  it('job continuity is off by default and round-trips', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getJobContinuityEnabled()).toBe(false)
    await store.setJobContinuityEnabled(true)
    expect(store.getJobContinuityEnabled()).toBe(true)
    const again = new AppSettingsStore(file())
    await again.load()
    expect(again.getJobContinuityEnabled()).toBe(true)
  })

  it('turning job continuity on with Smart Resume off turns Smart Resume on, once, and persists both', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getResumeStrategy()).toBe('original')
    expect(await store.setJobContinuityEnabled(true)).toEqual({ smartResumeTurnedOn: true })
    expect(store.getResumeStrategy()).toBe('smart')
    const again = new AppSettingsStore(file())
    await again.load()
    expect(again.getResumeStrategy()).toBe('smart')
    expect(again.getJobContinuityEnabled()).toBe(true)
  })

  it('turning job continuity off leaves Smart Resume as it was', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setJobContinuityEnabled(true)
    expect(await store.setJobContinuityEnabled(false)).toEqual({ smartResumeTurnedOn: false })
    expect(store.getResumeStrategy()).toBe('smart')
    expect(store.getJobContinuityEnabled()).toBe(false)
  })

  it('the key is absent from the file while job continuity is off', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setLang('en') // forces a write
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('jobContinuityEnabled')
    await store.setJobContinuityEnabled(true)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).jobContinuityEnabled).toBe(true)
  })
})

describe('lang — System은 null이다', () => {
  it('저장한 적 없으면 null', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getLang()).toBeNull()
  })
  it('언어를 고르면 그 값이 남는다', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    await a.setLang('ja')
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getLang()).toBe('ja')
  })
  it('null을 저장하면 System으로 되돌아간다', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    await a.setLang('es')
    await a.setLang(null)
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getLang()).toBeNull()
  })
})

// 오케스트레이션이 설정이 아니게 된 첫 실행에서 한 번만 도는 일시 중지 (ruling F62).
// **키는 옛 필드가 아니라 자기 표식이다** — 옛 필드는 켜져 있을 때만 파일에 적혔으므로, 없다는
// 것이 곧 꺼져 있었다는 뜻이고 거기에 "했음" 을 적을 자리가 없다.
describe('orchAlwaysOnMigration', () => {
  it('토글이 켜져 있던 적 없는 프로필은 한 번 세우라고 답한다', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'en' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.orchAlwaysOnMigration()).toEqual({ pause: true })
  })

  // **켜져 있던 프로필도 마이그레이션 대상이다 — 세울 것이 없을 뿐이다**(ruling F64).
  it('토글이 켜져 있던 프로필은 세우지 말라고 답한다 — 그래도 null 은 아니다', async () => {
    await fs.writeFile(file(), JSON.stringify({ orchestrationEnabled: true }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.orchAlwaysOnMigration()).toEqual({ pause: false })
  })

  it('표식을 적고 나면 새 인스턴스에서도 null 이다', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'en' }), 'utf8')
    const a = new AppSettingsStore(file())
    await a.load()
    await a.markOrchAlwaysOnMigrated()
    expect(a.orchAlwaysOnMigration()).toBeNull()
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.orchAlwaysOnMigration()).toBeNull()
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).orchAlwaysOnMigrated).toBe(true)
  })

  // **순서 하나: 마이그레이션이 끝나면 옛 키는 다시 쓰이지 않는다.** 표식과 키가 함께 움직인다는
  // 말의 절반이고, 나머지 절반이 아래 테스트다.
  it('켜져 있던 프로필: 표식을 적고 나면 옛 키는 파일에서 사라지고 돌아오지 않는다', async () => {
    await fs.writeFile(file(), JSON.stringify({ orchestrationEnabled: true, lang: 'en' }), 'utf8')
    const first = new AppSettingsStore(file())
    await first.load()
    expect(first.orchAlwaysOnMigration()).toEqual({ pause: false })
    await first.markOrchAlwaysOnMigrated()

    // 표식을 적는 persist 자신이 이미 키를 떨어뜨린다.
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).orchestrationEnabled).toBeUndefined()

    // 그 뒤의 평범한 저장도 다시 쓰지 않는다.
    await first.setTheme('umbra')
    const onDisk = JSON.parse(await fs.readFile(file(), 'utf8'))
    expect(onDisk.orchestrationEnabled).toBeUndefined()
    expect(onDisk.orchAlwaysOnMigrated).toBe(true)

    const later = new AppSettingsStore(file())
    await later.load()
    expect(later.orchAlwaysOnMigration()).toBeNull()
  })

  // **순서 둘, ruling F67.** 마이그레이션에 닿지 못한 실행(Host 를 읽지 못해 bootOrch 가 일찍 돌아온
  // 경우가 그것이다)에서 상관없는 설정 저장이 신호를 지우면, 다음 실행은 켜 두고 쓰던 사람의 회차를
  // 세운다. 그래서 질문이 열려 있는 동안에는 키를 그대로 들고 간다. **디스크에서 확인한다** — 살아
  // 남는지가 요점이므로 store 의 기억으로는 아무것도 증명되지 않는다.
  it('켜져 있던 프로필: 표식을 적기 전에는 상관없는 저장이 옛 키를 지우지 못한다', async () => {
    await fs.writeFile(file(), JSON.stringify({ orchestrationEnabled: true, lang: 'en' }), 'utf8')
    const first = new AppSettingsStore(file())
    await first.load()
    await first.setTheme('umbra') // 마이그레이션에 닿지 못한 실행에서의 평범한 저장
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).orchestrationEnabled).toBe(true)

    // 그래서 다음 실행도 여전히 "켜져 있었다" 를 읽는다 — 세우라고 답하지 않는다.
    const later = new AppSettingsStore(file())
    await later.load()
    expect(later.orchAlwaysOnMigration()).toEqual({ pause: false })
  })

  // 여러 번 반복해도 쌓이는 것이 없다 — 같은 키 하나가 다시 쓰일 뿐이다. 'vega' 를 쓰는 것은
  // 기본 테마가 파일에 적히지 않기 때문이다: 기본값으로 저장하면 "상관없는 저장이 일어났다" 자체를
  // 이 테스트가 보여 주지 못한다.
  it('마이그레이션에 끝내 닿지 못해도 파일은 자라지 않는다', async () => {
    await fs.writeFile(file(), JSON.stringify({ orchestrationEnabled: true, lang: 'en' }), 'utf8')
    for (let i = 0; i < 3; i++) {
      const s = new AppSettingsStore(file())
      await s.load()
      await s.setTheme('vega')
    }
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({
      lang: 'en',
      orchestrationEnabled: true,
      theme: 'vega'
    })
  })

  // 꺼져 있던 프로필에는 애초에 키가 없었다. 보존이 "없던 키를 만든다" 가 되어서는 안 된다 —
  // false 를 적으면 그다음 load 가 그것을 읽고, 마이그레이션 판정은 같아도 파일이 거짓말을 한다.
  it('꺼져 있던 프로필에는 옛 키를 만들어 넣지 않는다', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'en' }), 'utf8')
    const s = new AppSettingsStore(file())
    await s.load()
    await s.setTheme('vega')
    expect('orchestrationEnabled' in JSON.parse(await fs.readFile(file(), 'utf8'))).toBe(false)
  })

  it('설정 파일이 없던 프로필에도 만들어 넣지 않는다', async () => {
    const s = new AppSettingsStore(file())
    await s.load()
    await s.setTheme('vega')
    expect('orchestrationEnabled' in JSON.parse(await fs.readFile(file(), 'utf8'))).toBe(false)
  })

  // 설정 파일이 아예 없다 = 이 기계에서 앱을 쓴 적이 없다. 세울 것도 없고 세워서도 안 된다.
  it('설정 파일이 없으면 세우지 말라고 답한다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.orchAlwaysOnMigration()).toEqual({ pause: false })
  })

  // 읽지 못한 파일은 토글이 무엇이었는지 말해 주지 않는다. 짐작으로 Run 을 세우지 않는다.
  it('손상 파일 복구 뒤에는 세우지 말라고 답한다 — 없는 근거로 세우지 않는다', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.orchAlwaysOnMigration()).toEqual({ pause: false })
  })

  it('표식은 다른 설정을 지우지 않는다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setLang('ko')
    await a.markOrchAlwaysOnMigrated()
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getLang()).toBe('ko')
  })
})

describe('agentBrowserEnabled', () => {
  it('lang과 함께 저장돼도 서로를 지우지 않는다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setLang('en')
    await store.setAgentBrowserEnabled(true)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getLang()).toBe('en')
    expect(b.getAgentBrowserEnabled()).toBe(true)
  })

  it('불리언이 아닌 값은 false로 떨어진다', async () => {
    await fs.writeFile(file(), JSON.stringify({ agentBrowserEnabled: 'yes' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getAgentBrowserEnabled()).toBe(false)
  })

  it('손상 파일 복구 뒤에는 false로 기동한다 — 이전 인스턴스 값이 남지 않는다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setAgentBrowserEnabled(true)
    await fs.writeFile(file(), '{ not json', 'utf8')
    await a.load()
    expect(a.getAgentBrowserEnabled()).toBe(false)
  })

  it('파일이 없으면(ENOENT) false로 기동한다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setAgentBrowserEnabled(true)
    await fs.rm(file())
    await a.load()
    expect(a.getAgentBrowserEnabled()).toBe(false)
  })
})

describe('agentAppEnabled', () => {
  it('defaults to off, round trips, and does not disturb the agent browser toggle', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getAgentAppEnabled()).toBe(false)
    await store.setAgentBrowserEnabled(true)
    await store.setAgentAppEnabled(true)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getAgentAppEnabled()).toBe(true)
    expect(b.getAgentBrowserEnabled()).toBe(true)
  })

  it('a value that is not true reads as off, and a repaired or missing file starts off', async () => {
    await fs.writeFile(file(), JSON.stringify({ agentAppEnabled: 1 }), 'utf8')
    const a = new AppSettingsStore(file())
    await a.load()
    expect(a.getAgentAppEnabled()).toBe(false)
    await a.setAgentAppEnabled(true)
    await fs.writeFile(file(), '{ not json', 'utf8')
    await a.load()
    expect(a.getAgentAppEnabled()).toBe(false)
    await a.setAgentAppEnabled(true)
    await fs.rm(file())
    await a.load()
    expect(a.getAgentAppEnabled()).toBe(false)
  })
})

describe('githubPolling', () => {
  it('githubPolling defaults to on', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getGithubPolling()).toBe(true)
  })

  it('only an explicit false turns githubPolling off, and it persists', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setGithubPolling(false)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getGithubPolling()).toBe(false)
  })

  it('a corrupt file resets githubPolling to on', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getGithubPolling()).toBe(true)
  })
})

describe('resumeStrategy', () => {
  it('기본값은 original이다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getResumeStrategy()).toBe('original')
  })

  it('smart를 저장하고 새 인스턴스가 다시 읽는다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setResumeStrategy('smart')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getResumeStrategy()).toBe('smart')
  })

  it('알 수 없는 값은 original로 떨어진다', async () => {
    for (const raw of [{ resumeStrategy: 'ask' }, { resumeStrategy: 42 }, { resumeStrategy: null }]) {
      await fs.writeFile(file(), JSON.stringify(raw), 'utf8')
      const store = new AppSettingsStore(file())
      await store.load()
      expect(store.getResumeStrategy()).toBe('original')
    }
  })

  it('original일 때는 파일에 그 키를 쓰지 않는다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setResumeStrategy('original')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('resumeStrategy')
  })
})

describe('defaultSessionKind', () => {
  it('기본값은 terminal이다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getDefaultSessionKind()).toBe('terminal')
  })

  it('chat을 저장하고 새 인스턴스가 다시 읽는다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setDefaultSessionKind('chat')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getDefaultSessionKind()).toBe('chat')
  })

  it('알 수 없는 값은 terminal로 떨어진다', async () => {
    for (const raw of [{ defaultSessionKind: 'both' }, { defaultSessionKind: 1 }, { defaultSessionKind: null }]) {
      await fs.writeFile(file(), JSON.stringify(raw), 'utf8')
      const store = new AppSettingsStore(file())
      await store.load()
      expect(store.getDefaultSessionKind()).toBe('terminal')
    }
  })

  it('terminal일 때는 파일에 그 키를 쓰지 않는다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setDefaultSessionKind('terminal')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('defaultSessionKind')
  })

  // 이 설정이 대신한 예전 키(conversationDefault)를 이어받는다. 예전 것은 "새 세션의 기본 화면"
  // 이라는 이름에 터미널/대화 두 선택지였고, 거기서 '대화'를 고른 사람이 원한 것이 지금 이 설정이
  // 정하는 바로 그것이다 — 그래서 다시 고르게 하지 않고 넘겨받는다.
  it('예전 conversationDefault=conversation 은 chat 으로 이어받는다', async () => {
    await fs.writeFile(file(), JSON.stringify({ conversationDefault: 'conversation' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getDefaultSessionKind()).toBe('chat')
  })

  it('예전 conversationDefault=terminal 은 terminal 그대로다', async () => {
    await fs.writeFile(file(), JSON.stringify({ conversationDefault: 'terminal' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getDefaultSessionKind()).toBe('terminal')
  })

  it('새 키가 있으면 예전 키는 무시한다', async () => {
    await fs.writeFile(
      file(),
      JSON.stringify({ defaultSessionKind: 'terminal', conversationDefault: 'conversation' }),
      'utf8'
    )
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getDefaultSessionKind()).toBe('terminal')
  })
})

describe('닫은 업데이트 캠페인 id', () => {
  it('없으면 null이다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getDismissedCampaignId()).toBeNull()
  })

  it('저장한 id를 다시 로드한다', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setDismissedCampaignId('upgrade-0.3.9')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getDismissedCampaignId()).toBe('upgrade-0.3.9')
  })

  it('문자열이 아니거나 비면 무시한다', async () => {
    for (const raw of ['{"dismissedCampaignId":42}', '{"dismissedCampaignId":"  "}']) {
      await fs.writeFile(file(), raw, 'utf8')
      const store = new AppSettingsStore(file())
      await store.load()
      expect(store.getDismissedCampaignId()).toBeNull()
    }
  })

  it('두 필드가 서로를 지우지 않는다 — 예전 setLang은 {lang}만 써서 다른 필드를 날렸다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setLang('en')
    await store.setDismissedCampaignId('c1')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual({
      lang: 'en',
      dismissedCampaignId: 'c1',
      // 아직 묻지 않은 첫 실행 질문 — 없는 키가 "이미 물었다"라 이쪽이 파일에 남는다
      firstRunAsked: false,
      firstSessionMade: false
    })
    // 반대 순서도 — 캠페인을 닫은 뒤 언어를 바꿔도 닫은 기록이 남아야 한다
    await store.setLang('ko')
    const reloaded = new AppSettingsStore(file())
    await reloaded.load()
    expect(reloaded.getLang()).toBe('ko')
    expect(reloaded.getDismissedCampaignId()).toBe('c1')
  })
})

describe('terminalFont', () => {
  it('defaults to both unset', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getTerminalFont()).toEqual({ latin: null, hangul: null })
  })

  it('round-trips through disk', async () => {
    const filePath = file()
    const a = new AppSettingsStore(filePath)
    await a.load()
    await a.setTerminalFont({ latin: 'Fira Code', hangul: 'D2Coding' })
    const b = new AppSettingsStore(filePath)
    await b.load()
    expect(b.getTerminalFont()).toEqual({ latin: 'Fira Code', hangul: 'D2Coding' })
  })

  it('drops a name that does not survive sanitising, on write and on read', async () => {
    const filePath = file()
    const a = new AppSettingsStore(filePath)
    await a.load()
    await a.setTerminalFont({ latin: 'Foo"; color:red', hangul: 'D2Coding' })
    expect(a.getTerminalFont()).toEqual({ latin: null, hangul: 'D2Coding' })

    await fs.writeFile(filePath, JSON.stringify({ terminalFont: { latin: 42, hangul: 'D2Coding' } }))
    const b = new AppSettingsStore(filePath)
    await b.load()
    expect(b.getTerminalFont()).toEqual({ latin: null, hangul: 'D2Coding' })
  })

  it('is cleared by corrupt-file recovery, like the other fields', async () => {
    const filePath = file()
    const store = new AppSettingsStore(filePath)
    await store.load()
    await store.setTerminalFont({ latin: 'Fira Code', hangul: null })
    await fs.writeFile(filePath, 'not json')
    expect((await store.load()).recovered).toBe(true)
    expect(store.getTerminalFont()).toEqual({ latin: null, hangul: null })
  })
})

describe('theme', () => {
  it('아무것도 저장하지 않았으면 기본은 umbra', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getTheme()).toBe('umbra')
  })

  // 기본값이 아닌 테마로 왕복시킨다 — 기본값을 쓰면 파일에 키가 없어도(생략 규칙) 통과해 버려서
  // 저장이 실제로 됐는지 확인하지 못한다.
  it('저장하고 다시 읽으면 유지된다', async () => {
    const filePath = file()
    const store = new AppSettingsStore(filePath)
    await store.load()
    await store.setTheme('vega')

    const again = new AppSettingsStore(filePath)
    await again.load()
    expect(again.getTheme()).toBe('vega')
  })

  it('파일에 든 알 수 없는 테마 이름은 기본값으로 떨어진다', async () => {
    // 사람이 손으로 고칠 수 있는 파일이다. 구버전에서 지운 테마 이름이 남아 있을 수도 있다.
    const filePath = file()
    await fs.writeFile(filePath, JSON.stringify({ theme: 'darcula' }), 'utf8')
    const store = new AppSettingsStore(filePath)
    await store.load()
    expect(store.getTheme()).toBe('umbra')
  })

  // Phase 2 remaining: a plugin's theme is stored by its id, kept while its plugin is off
  it('keeps a plugin theme id across a restart, and drops any other shape to the default', async () => {
    const filePath = file()
    const store = new AppSettingsStore(filePath)
    await store.load()
    await store.setTheme('plugin:dusk-theme:dusk')
    const again = new AppSettingsStore(filePath)
    await again.load()
    expect(again.getTheme()).toBe('plugin:dusk-theme:dusk')
    await again.setTheme('plugin:Dusk:x' as never)
    expect(again.getTheme()).toBe('umbra')
  })

  it('기본 테마는 파일에 쓰지 않는다 — 다른 필드의 falsy 생략 관례와 같다', async () => {
    const filePath = file()
    const store = new AppSettingsStore(filePath)
    await store.load()
    await store.setTheme('umbra')
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).not.toHaveProperty('theme')
  })

  it('테마를 저장해도 터미널 폰트가 지워지지 않는다', async () => {
    // persist() 가 항상 전체 객체를 쓰는 이유가 이것이다(그 주석이 기록한 과거 결함)
    const filePath = file()
    const store = new AppSettingsStore(filePath)
    await store.load()
    await store.setTerminalFont({ latin: 'Consolas', hangul: null })
    await store.setTheme('quasar')

    const again = new AppSettingsStore(filePath)
    await again.load()
    expect(again.getTerminalFont()).toEqual({ latin: 'Consolas', hangul: null })
    expect(again.getTheme()).toBe('quasar')
  })
})

// PE-D part 3 final review m10: the crash loop the desktop notification last told of, so a restart does not tell it again
describe('AppSettingsStore and the crash loop told', () => {
  it('remembers the crash loop it last told of across a reload, and forgets it with a corrupt file', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    expect(a.getPluginsCrashLoopToldAt()).toBeNull()
    await a.setPluginsCrashLoopToldAt(1234)
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getPluginsCrashLoopToldAt()).toBe(1234)
    await fs.writeFile(f, '{ not json', 'utf8')
    await b.load()
    expect(b.getPluginsCrashLoopToldAt()).toBeNull()
  })
})

// Agent accounts: an agent's PC login a person took out of the list is not offered by itself again (agentAccounts.ts)
describe('AppSettingsStore and the agents’ PC logins taken out', () => {
  // Provider plugin SDK D2: a declared agent's, by its key
  it('remembers a declared agent\u2019s PC login taken out by its key, and drops what is not a key', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    await a.setPcLoginDismissed('@acme/mock-agents:mock', true)
    expect(JSON.parse(await fs.readFile(f, 'utf8')).declaredPcLoginDismissed).toEqual(['@acme/mock-agents:mock'])
    const b = new AppSettingsStore(f)
    await b.load()
    expect([b.getPcLoginDismissed('@acme/mock-agents:mock'), b.getPcLoginDismissed('@acme/mock-agents:other')]).toEqual([true, false])
    await b.setPcLoginDismissed('@acme/mock-agents:mock', false)
    expect(JSON.parse(await fs.readFile(f, 'utf8'))).not.toHaveProperty('declaredPcLoginDismissed')
    await fs.writeFile(f, JSON.stringify({ declaredPcLoginDismissed: ['bad key', 7, '@acme/mock-agents:mock'] }), 'utf8')
    await b.load()
    expect([b.getPcLoginDismissed('@acme/mock-agents:mock'), b.getPcLoginDismissed('bad key')]).toEqual([true, false])
  })
  it('remembers it across a reload, drops it once added again, and forgets it with a corrupt or missing file', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    expect(a.getPcLoginDismissed('antigravity')).toBe(false)
    await a.setPcLoginDismissed('antigravity', true)
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getPcLoginDismissed('antigravity')).toBe(true)
    expect(b.getPcLoginDismissed('copilot')).toBe(false)
    await b.setPcLoginDismissed('copilot', true)
    await b.setPcLoginDismissed('antigravity', false)
    const kept = JSON.parse(await fs.readFile(f, 'utf8'))
    expect(kept).not.toHaveProperty('agyPcLoginDismissed')
    expect(kept.copilotPcLoginDismissed).toBe(true)
    for (const p of ['grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes'] as const) await b.setPcLoginDismissed(p, true)
    const c = new AppSettingsStore(f)
    await c.load()
    expect(['grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes'].map((p) => c.getPcLoginDismissed(p as 'grok'))).toEqual([true, true, true, true, true, true])
    expect(JSON.parse(await fs.readFile(f, 'utf8')).dshPcLoginDismissed).toBe(true)
    expect(JSON.parse(await fs.readFile(f, 'utf8')).hermesPcLoginDismissed).toBe(true)
    await a.setPcLoginDismissed('antigravity', true)
    await fs.writeFile(f, '{ not json', 'utf8')
    await a.load()
    expect(a.getPcLoginDismissed('antigravity')).toBe(false)
    await a.setPcLoginDismissed('antigravity', true)
    await fs.rm(f)
    await a.load()
    expect(a.getPcLoginDismissed('antigravity')).toBe(false)
  })
})

describe('AppSettingsStore desktop notifications', () => {
  it('defaults: the two stopped-work events on, the two progress events off', async () => {
    const s = new AppSettingsStore(file())
    await s.load()
    expect(s.getDesktopNotify()).toEqual({
      inputNeeded: true,
      limitWaiting: true,
      accountSwitched: false,
      pluginRevoked: true,
      pluginsCrashLoop: true
    })
  })

  it('stores and reloads every flag', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    await a.setDesktopNotify({
      inputNeeded: false,
      limitWaiting: true,
      accountSwitched: true,
      pluginRevoked: false,
      pluginsCrashLoop: false
    })

    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getDesktopNotify()).toEqual({
      inputNeeded: false,
      limitWaiting: true,
      accountSwitched: true,
      pluginRevoked: false,
      pluginsCrashLoop: false
    })
  })

  // The file is user-editable, so the narrowing is per default: a default-on flag reads as off only
  // on an explicit false (as githubPolling does), a default-off flag reads as on only on an explicit
  // true. 'yes' and 1 must not turn anything on or off.
  it('narrows each flag against its own default', async () => {
    const f = file()
    await fs.writeFile(
      f,
      JSON.stringify({
        desktopNotify: { inputNeeded: 'no', limitWaiting: 0, accountSwitched: 'yes', pluginRevoked: 'no', pluginsCrashLoop: 'no' }
      }),
      'utf8'
    )
    const s = new AppSettingsStore(f)
    await s.load()
    expect(s.getDesktopNotify()).toEqual({
      inputNeeded: true, // not an explicit false
      limitWaiting: true, // not an explicit false
      accountSwitched: false, // not an explicit true
      pluginRevoked: true, // not an explicit false
      pluginsCrashLoop: true // not an explicit false
    })
  })

  // This is the boundary the renderer writes through. Before the fix, setDesktopNotify narrowed
  // every field with a uniform `=== true`, so a malformed value on a default-on flag (not an
  // explicit false) was written as false — silently disabling an "input needed" or
  // "limit waiting" notification, the one direction this feature must never fail in.
  it("setDesktopNotify narrows malformed input against each flag's own default, not to false", async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setDesktopNotify({
      inputNeeded: 'no',
      limitWaiting: 0,
      accountSwitched: 'yes'
    } as unknown as DesktopNotifySettings)
    expect(s.getDesktopNotify()).toEqual({
      inputNeeded: true, // not an explicit false
      limitWaiting: true, // not an explicit false
      accountSwitched: false, // not an explicit true
      pluginRevoked: true, // absent
      pluginsCrashLoop: true // absent
    })
  })

  it('a non-object desktopNotify is the defaults', async () => {
    for (const raw of ['[]', '"on"', 'null', '3']) {
      const f = file()
      await fs.writeFile(f, `{"desktopNotify": ${raw}}`, 'utf8')
      const s = new AppSettingsStore(f)
      await s.load()
      expect(s.getDesktopNotify()).toEqual({
        inputNeeded: true,
        limitWaiting: true,
        accountSwitched: false,
        pluginRevoked: true,
        pluginsCrashLoop: true
      })
    }
  })

  // The corrupt-file recovery must reset these too — otherwise, on a reload through the same
  // instance, a previous value survives and leaves a setting the file does not contain.
  it('a corrupt file recovers to the defaults, not to the previous values', async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setDesktopNotify({
      inputNeeded: false,
      limitWaiting: false,
      accountSwitched: true,
      pluginRevoked: false,
      pluginsCrashLoop: false
    })
    await fs.writeFile(f, '{ not json', 'utf8')
    const r = await s.load()
    expect(r.recovered).toBe(true)
    expect(s.getDesktopNotify()).toEqual({
      inputNeeded: true,
      limitWaiting: true,
      accountSwitched: false,
      pluginRevoked: true,
      pluginsCrashLoop: true
    })
  })

  it('the key is omitted from the file while every flag is at its default', async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setDesktopNotify({
      inputNeeded: true,
      limitWaiting: true,
      accountSwitched: false,
      pluginRevoked: true,
      pluginsCrashLoop: true
    })
    const parsed = JSON.parse(await fs.readFile(f, 'utf8')) as Record<string, unknown>
    expect(parsed.desktopNotify).toBeUndefined()
  })
})

// Orca ships its agents' launch args with the permission bypass on (DEFAULT_TUI_AGENT_ARGS =
// YOLO_TUI_AGENT_ARGS, src/shared/tui-agent-launch-defaults.ts), and this app follows it — a Job
// worker starts in a worktree with no approval history of its own, so manual is a wall by default.
// The narrowing is githubPolling's: a default-on setting reads as off only on the explicit value.
describe('agentPermissionMode', () => {
  it('defaults to yolo — a fresh install runs Jobs without a permission wall', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getAgentPermissionMode()).toBe('yolo')
  })

  it("only an explicit 'manual' turns it off, and it persists", async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setAgentPermissionMode('manual')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getAgentPermissionMode()).toBe('manual')
  })

  it('anything else in the user-editable file reads as yolo', async () => {
    const f = file()
    await fs.writeFile(f, JSON.stringify({ agentPermissionMode: 'nope' }), 'utf8')
    const store = new AppSettingsStore(f)
    await store.load()
    expect(store.getAgentPermissionMode()).toBe('yolo')
  })

  // I2: a file that cannot be read may have said 'manual'. Recovering to the 'yolo' default would
  // turn the person's permission prompts off without their knowing, so recovery takes the narrower
  // side for this one field. Every other field keeps its recovery default.
  it('a corrupt file recovers to manual, not to the yolo default', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getAgentPermissionMode()).toBe('manual')
    expect(store.getResumeStrategy()).toBe('original')
    expect(store.getGithubPolling()).toBe(true)
  })

  // The repair the CLI's and the Host's message points to ("open Astera to repair it") has to be on
  // disk, or the Host keeps refusing and the next app start recovers all over again.
  it('writes the recovered settings back, so the next reader sees a valid file that says manual', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    await new AppSettingsStore(file()).load()
    const b = new AppSettingsStore(file())
    expect(await b.load()).toEqual({ recovered: false })
    expect(b.getAgentPermissionMode()).toBe('manual')
    expect(await fs.readFile(file() + '.bak', 'utf8')).toBe('{ not json')
  })

  it('a missing file is still the yolo default, and nothing is announced', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getAgentPermissionMode()).toBe('yolo')
    expect(store.takeRecoveryNotice()).toBe(false)
  })

  // The person is told once per recovery: the renderer asks at mount, and a reload must not repeat it.
  it('a recovery is announced once', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.takeRecoveryNotice()).toBe(true)
    expect(store.takeRecoveryNotice()).toBe(false)
  })
})

// The first-run question asks once, and only of someone who has never used this app here. Everything
// about telling those two apart lives in load's three branches, so that is what these hold down.
describe('AppSettingsStore first-run question', () => {
  it('is still to be asked when there is no settings file at all', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getFirstRunAsked()).toBe(false)
  })

  // The one that matters most: someone who has been using the app since before this question existed
  // has a settings file with no such key, and must not be interrupted by it.
  it('is treated as asked for a settings file written before it existed', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'ko', theme: 'vega' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getFirstRunAsked()).toBe(true)
  })

  it('stays open across a restart when a first run wrote settings before answering', async () => {
    const a = new AppSettingsStore(file())
    await a.load() // no file: still to be asked
    await a.setLang('en') // ...and they change something else first
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getFirstRunAsked()).toBe(false)
  })

  it('is closed once, by answering or dismissing, and stays closed', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.markFirstRunAsked()
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getFirstRunAsked()).toBe(true)
  })

  // A file that cannot be read is still a file: this person has used the app before, and a corrupt
  // settings file is no reason to put a first-run question in front of them.
  it('is treated as asked when the file is corrupt', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getFirstRunAsked()).toBe(true)
  })

  // 첫 실행에서 두 설정이 한꺼번에 저장되면(이전 처리의 표시와 첫 실행 질문의 답) 두 쓰기가 한
  // 파일에 겹쳐 짧은 내용 뒤에 긴 내용의 꼬리가 남았다. 다음 실행은 그 파일을 깨진 것으로 보고
  // .bak 으로 옮긴 뒤 모든 설정을 기본값으로 되돌린다 — 사람이 켠 것이 조용히 꺼진다.
  it('동시에 저장해도 파일이 깨지지 않고 마지막 상태를 담는다', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    for (let i = 0; i < 20; i++) {
      await Promise.all([
        store.setLang(i % 2 === 0 ? 'en' : null),
        store.setDismissedCampaignId('campaign-' + 'x'.repeat(i % 7) + String(i)),
        store.setAgentBrowserEnabled(i % 3 === 0)
      ])
      const raw = await fs.readFile(file(), 'utf8')
      expect(() => JSON.parse(raw), `round ${i}: ${raw}`).not.toThrow()
    }
    const b = new AppSettingsStore(file())
    expect(await b.load()).toEqual({ recovered: false })
    expect(b.getLang()).toBe(store.getLang())
    expect(b.getAgentBrowserEnabled()).toBe(store.getAgentBrowserEnabled())
  })
})

describe('readSkillSettings on a corrupt file', () => {
  it('is refused as a RepairNeeded naming the file, with the repair message', async () => {
    const dirX = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-skillset-'))
    try {
      const f = path.join(dirX, 'app-settings.json')
      await fs.writeFile(f, '{ not json', 'utf8')
      const err = await readSkillSettings(f).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(RepairNeeded)
      expect((err as RepairNeeded).file).toBe('app-settings.json')
      expect((err as Error).message).toMatch(/open Astera to repair it/)
    } finally {
      await fs.rm(dirX, { recursive: true, force: true })
    }
  })
})

describe('mcpAccess', () => {
  it('defaults to control and is not written while it is', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpAccess()).toBe('control')
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpAccess')
    await store.setMcpAccess('read')
    await store.setMcpAccess('control')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpAccess')
  })

  it('keeps read and off across a reload', async () => {
    for (const value of ['read', 'off'] as const) {
      const a = new AppSettingsStore(file())
      await a.load()
      await a.setMcpAccess(value)
      expect(JSON.parse(await fs.readFile(file(), 'utf8')).mcpAccess).toBe(value)
      const b = new AppSettingsStore(file())
      await b.load()
      expect(b.getMcpAccess()).toBe(value)
    }
  })

  it('an unknown value in the file reads as control', async () => {
    await fs.writeFile(file(), JSON.stringify({ mcpAccess: 'nope' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpAccess()).toBe('control')
  })

  it('a recovered profile reads off, the narrower side', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getMcpAccess()).toBe('off')
  })
})

describe('mcpSessions', () => {
  it('defaults to false and is not written while it is', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpSessions()).toBe(false)
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpSessions')
    await store.setMcpSessions(true)
    await store.setMcpSessions(false)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpSessions')
  })

  it('keeps true across a reload', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setMcpSessions(true)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).mcpSessions).toBe(true)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getMcpSessions()).toBe(true)
  })

  it('anything but true in the file reads as false', async () => {
    await fs.writeFile(file(), JSON.stringify({ mcpSessions: 'yes' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpSessions()).toBe(false)
  })

  it('a recovered profile reads false', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getMcpSessions()).toBe(false)
  })
})

// G7a: the GitHub lifecycle's defaults (design §5.1), written only when they are not the built-in ones
describe('githubLifecycle', () => {
  const MINE = { autoRerunInfrastructureFailures: false, maxInfrastructureReruns: 4, ciWaitMinutes: 45, postRunReport: true }
  it('is the built-in defaults until set, and is not written while it is', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getGithubLifecycle()).toEqual(GITHUB_LIFECYCLE_DEFAULTS)
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('githubLifecycle')
    await store.setGithubLifecycle(MINE)
    await store.setGithubLifecycle({ ...GITHUB_LIFECYCLE_DEFAULTS })
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('githubLifecycle')
  })

  it('keeps what was set across a reload', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setGithubLifecycle(MINE)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).githubLifecycle).toEqual(MINE)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getGithubLifecycle()).toEqual(MINE)
  })

  it('narrows the file as the Host does, each value on its own', async () => {
    await fs.writeFile(file(), JSON.stringify({ githubLifecycle: { maxInfrastructureReruns: 50, ciWaitMinutes: 30 } }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getGithubLifecycle()).toEqual({ ...GITHUB_LIFECYCLE_DEFAULTS, ciWaitMinutes: 30 })
  })

  // G7a final review M4: the narrower side, as the permission mode and MCP access take — the file may have said "do not
  // rerun", and the recovered file is what the Host reads next
  it('a recovered profile does not rerun CI by itself, and the Host reads that', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getGithubLifecycle()).toEqual({ ...GITHUB_LIFECYCLE_DEFAULTS, autoRerunInfrastructureFailures: false, postRunReport: false })
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).githubLifecycle).toEqual({ ...GITHUB_LIFECYCLE_DEFAULTS, autoRerunInfrastructureFailures: false, postRunReport: false })
  })
})

describe('mcpGithubWrite', () => {
  it('defaults to false and is not written while it is', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpGithubWrite()).toBe(false)
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpGithubWrite')
    await store.setMcpGithubWrite(true)
    await store.setMcpGithubWrite(false)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpGithubWrite')
  })

  it('keeps true across a reload', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setMcpGithubWrite(true)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).mcpGithubWrite).toBe(true)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getMcpGithubWrite()).toBe(true)
  })

  it('anything but true in the file reads as false', async () => {
    await fs.writeFile(file(), JSON.stringify({ mcpGithubWrite: 'yes' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpGithubWrite()).toBe(false)
  })

  it('a recovered profile reads false', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getMcpGithubWrite()).toBe(false)
  })
})

// Phase 3 Part 3: the "언어 서버" settings, in the shape the Host reads (core/settings/languageServers.ts)
describe('languageServers', () => {
  const DEFAULTS = { typescript: { enabled: true }, python: { enabled: true, venvProjects: [] } }

  it('defaults to both languages on, and is not written while at the defaults', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getLanguageServers()).toEqual(DEFAULTS)
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('languageServers')
  })

  it('keeps language server settings across a reload, and drops a relative path', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    const tsc = path.join(dir, 'ts', 'tsc.exe')
    const py = path.join(dir, 'py', 'python.exe')
    await a.setLanguageServers({ typescript: { enabled: false, path: tsc }, python: { enabled: true, path: 'relative/langserver.index.js', interpreter: py, venvProjects: [dir] } })
    const want = { typescript: { enabled: false, path: tsc }, python: { enabled: true, interpreter: py, venvProjects: [dir] } }
    expect(a.getLanguageServers()).toEqual(want)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).languageServers).toEqual(want)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getLanguageServers()).toEqual(want)
  })

  it('a recovered profile reads both languages off', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getLanguageServers()).toEqual({ typescript: { enabled: false }, python: { enabled: false, venvProjects: [] } })
  })
})

describe('mcpHttp', () => {
  const DEFAULTS = { enabled: false, port: 7871, lan: false, hosts: [] }

  it('defaults to off and is not written while every field is at its default', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpHttp()).toEqual(DEFAULTS)
    await store.setLang('ko')
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpHttp')
    await store.setMcpHttp({ ...DEFAULTS, enabled: true })
    await store.setMcpHttp(DEFAULTS)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('mcpHttp')
  })

  it('keeps every field across a reload, in the shape the Host reads', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    const v = { enabled: true, port: 9000, lan: true, hosts: ['box.tailnet.ts.net'] }
    await a.setMcpHttp(v)
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).mcpHttp).toEqual(v)
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getMcpHttp()).toEqual(v)
  })

  it('a port written by hand that is not one reads as the default, and only true turns a switch on', async () => {
    await fs.writeFile(file(), JSON.stringify({ mcpHttp: { enabled: 'yes', port: 70000, lan: 1, hosts: ['a', 3] } }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getMcpHttp()).toEqual({ ...DEFAULTS, hosts: ['a'] })
  })

  it('a recovered profile reads off', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    expect(await store.load()).toEqual({ recovered: true })
    expect(store.getMcpHttp()).toEqual(DEFAULTS)
  })

  it('a value handed out cannot change the store', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    await store.setMcpHttp({ ...DEFAULTS, hosts: ['a'] })
    store.getMcpHttp().hosts.push('b')
    expect(store.getMcpHttp().hosts).toEqual(['a'])
  })
})

describe('reviewer settings', () => {
  const entry = { id: 'ext_0123abcd', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] }

  it('keeps source and hidden through set and a fresh load', async () => {
    const agy = { id: 'ext_0123abce', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const, hidden: true }
    const a = new AppSettingsStore(file()); await a.load()
    await a.setReviewerSettings({ reviewers: [agy], reviewBy: null })
    const b = new AppSettingsStore(file()); await b.load()
    expect(b.getReviewerSettings().reviewers).toEqual([agy])
  })

  it('are empty by default and a default write leaves both keys out of the file', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getReviewerSettings()).toEqual({ reviewers: [], reviewBy: null })
    await store.setReviewerSettings({ reviewers: [], reviewBy: null })
    const onDisk = JSON.parse(await fs.readFile(file(), 'utf8')) as Record<string, unknown>
    expect(onDisk).not.toHaveProperty('externalReviewers')
    expect(onDisk).not.toHaveProperty('reviewBy')
  })

  it('round-trip through set and a fresh load', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    const saved = await a.setReviewerSettings({ reviewers: [entry], reviewBy: entry.id })
    expect(saved).toEqual({ reviewers: [entry], reviewBy: entry.id })
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getReviewerSettings()).toEqual({ reviewers: [entry], reviewBy: entry.id })
  })

  it('stores the narrowed value: an entry that does not fit and a dangling choice are dropped', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    const saved = await a.setReviewerSettings({ reviewers: [entry, { ...entry, id: 'bad' }], reviewBy: 'ext_ffffffff' })
    expect(saved).toEqual({ reviewers: [entry], reviewBy: null })
  })

  it('a hand-edited file narrows on load', async () => {
    await fs.writeFile(file(), JSON.stringify({ externalReviewers: [entry, { ...entry, id: 'ext_11111111', name: 'a\nb' }], reviewBy: 'ext_11111111' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getReviewerSettings()).toEqual({ reviewers: [entry], reviewBy: null })
  })

  it('a corrupt file recovers to no reviewers', async () => {
    await fs.writeFile(file(), '{ not json', 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getReviewerSettings()).toEqual({ reviewers: [], reviewBy: null })
  })

  it('writing another setting keeps the reviewers', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setReviewerSettings({ reviewers: [entry], reviewBy: null })
    await a.setLang('en')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getReviewerSettings().reviewers).toEqual([entry])
  })

  // Model profiles design 3.7 (Ruling 18): the model profile Settings' OpenCode reviewer reviews on, beside reviewBy
  describe('the reviewer model profile (reviewByModelProfile)', () => {
    const oc = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
    const MP = 'mp_0123456789ab'

    it('round-trips beside reviewBy through set and a fresh load, and a default write leaves it out', async () => {
      const a = new AppSettingsStore(file())
      await a.load()
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id })
      const saved = await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: MP })
      expect(saved).toEqual({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: MP })
      const b = new AppSettingsStore(file())
      await b.load()
      expect(b.getReviewerSettings()).toEqual({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: MP })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toMatchObject({ reviewByModelProfile: MP })
      await b.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('reviewByModelProfile')
    })

    it('is read back only when it is a model profile id, and only beside a reviewBy', async () => {
      for (const bad of ['GPT OSS', 'mp_123', 'mp_0123456789AB', 5, null]) {
        await fs.writeFile(file(), JSON.stringify({ externalReviewers: [oc], reviewBy: oc.id, reviewByModelProfile: bad }), 'utf8')
        const store = new AppSettingsStore(file())
        await store.load()
        expect(store.getReviewerSettings(), String(bad)).toEqual({ reviewers: [oc], reviewBy: oc.id })
      }
      await fs.writeFile(file(), JSON.stringify({ externalReviewers: [oc], reviewByModelProfile: MP }), 'utf8')
      const none = new AppSettingsStore(file())
      await none.load()
      expect(none.getReviewerSettings()).toEqual({ reviewers: [oc], reviewBy: null })
    })

    it('is cleared when reviewBy changes or is unset', async () => {
      const a = new AppSettingsStore(file())
      await a.load()
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id })
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: MP })
      // Another reviewer, even one sent with the profile still on it
      expect(await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: entry.id, reviewByModelProfile: MP })).toEqual({ reviewers: [oc, entry], reviewBy: entry.id })
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id })
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: MP })
      // Automatic
      expect(await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: null, reviewByModelProfile: MP })).toEqual({ reviewers: [oc, entry], reviewBy: null })
      const b = new AppSettingsStore(file())
      await b.load()
      expect(b.getReviewerSettings()).toEqual({ reviewers: [oc, entry], reviewBy: null })
    })

    it('a file an older build wrote (no key) loads as before, and an older build reading a file with the key reads the rest', async () => {
      await fs.writeFile(file(), JSON.stringify({ externalReviewers: [oc], reviewBy: oc.id }), 'utf8')
      const store = new AppSettingsStore(file())
      await store.load()
      expect(store.getReviewerSettings()).toEqual({ reviewers: [oc], reviewBy: oc.id })
      // What an older build's narrowing keeps of a file with the key: the same function minus the key, so nothing else moves
      const { reviewerSettingsOf } = await import('../core/settings/externalReviewers')
      const withKey = reviewerSettingsOf({ externalReviewers: [oc], reviewBy: oc.id, reviewByModelProfile: MP })
      const { reviewByModelProfile: _model, ...older } = withKey
      expect(older).toEqual({ reviewers: [oc], reviewBy: oc.id })
    })
  })

  // Model profiles design 3.11 (controller ruling 19): 다른 모델 요구 under Settings › 검토자, stored beside reviewBy as
  // reviewRequireDifferentModel: true. It is for every reviewer, so a reviewer chosen again, or automatic, keeps it
  describe('다른 모델 요구 (reviewRequireDifferentModel)', () => {
    const oc = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }

    it('round-trips through set and a fresh load, and turning it off leaves it out of the file', async () => {
      const a = new AppSettingsStore(file())
      await a.load()
      const saved = await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: null, reviewRequireDifferentModel: true })
      expect(saved).toEqual({ reviewers: [oc, entry], reviewBy: null, reviewRequireDifferentModel: true })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toMatchObject({ reviewRequireDifferentModel: true })
      const b = new AppSettingsStore(file())
      await b.load()
      expect(b.getReviewerSettings()).toEqual({ reviewers: [oc, entry], reviewBy: null, reviewRequireDifferentModel: true })
      await b.setReviewerSettings({ reviewers: [oc, entry], reviewBy: null })
      expect(JSON.parse(await fs.readFile(file(), 'utf8'))).not.toHaveProperty('reviewRequireDifferentModel')
      expect(b.getReviewerSettings()).toEqual({ reviewers: [oc, entry], reviewBy: null })
    })

    it('stays when the reviewer is chosen again, beside its model profile, and only true is kept', async () => {
      const a = new AppSettingsStore(file())
      await a.load()
      await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id, reviewRequireDifferentModel: true })
      expect(await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: oc.id, reviewByModelProfile: 'mp_0123456789ab', reviewRequireDifferentModel: true })).toEqual({
        reviewers: [oc, entry],
        reviewBy: oc.id,
        reviewByModelProfile: 'mp_0123456789ab',
        reviewRequireDifferentModel: true
      })
      expect(await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: entry.id, reviewRequireDifferentModel: true })).toEqual({
        reviewers: [oc, entry],
        reviewBy: entry.id,
        reviewRequireDifferentModel: true
      })
      expect(await a.setReviewerSettings({ reviewers: [oc, entry], reviewBy: null, reviewRequireDifferentModel: 'yes' as never })).toEqual({ reviewers: [oc, entry], reviewBy: null })
    })

    it('a file an older build wrote (no key) loads with it off, and the rest of a file with it reads as an older build reads it', async () => {
      await fs.writeFile(file(), JSON.stringify({ externalReviewers: [oc], reviewBy: oc.id }), 'utf8')
      const store = new AppSettingsStore(file())
      await store.load()
      expect(store.getReviewerSettings()).toEqual({ reviewers: [oc], reviewBy: oc.id })
      const { reviewerSettingsOf } = await import('../core/settings/externalReviewers')
      const { reviewRequireDifferentModel: _on, ...older } = reviewerSettingsOf({ externalReviewers: [oc], reviewBy: oc.id, reviewRequireDifferentModel: true })
      expect(older).toEqual({ reviewers: [oc], reviewBy: oc.id })
    })
  })
})

describe('kubectl settings', () => {
  it('read as null and [] when the file does not mention them, and write() omits them', async () => {
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getKubectlPath()).toBeNull()
    expect(store.getKubeconfigFiles()).toEqual([])
    await store.setLang('en')
    const written = JSON.parse(await fs.readFile(file(), 'utf8'))
    expect('kubectlPath' in written).toBe(false)
    expect('kubeconfigFiles' in written).toBe(false)
  })

  it('persist and reload', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setKubectlPath('C:/tools/kubectl.exe')
    await a.setKubeconfigFiles(['C:/k/one', 'C:/k/two'])
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getKubectlPath()).toBe('C:/tools/kubectl.exe')
    expect(b.getKubeconfigFiles()).toEqual(['C:/k/one', 'C:/k/two'])
    await b.setKubectlPath(null)
    await b.setKubeconfigFiles([])
    const written = JSON.parse(await fs.readFile(file(), 'utf8'))
    expect('kubectlPath' in written).toBe(false)
    expect('kubeconfigFiles' in written).toBe(false)
  })

  it('values of an unknown type read as the defaults, and bad list items are dropped', async () => {
    await fs.writeFile(file(), JSON.stringify({ kubectlPath: 5, kubeconfigFiles: 'x' }), 'utf8')
    const a = new AppSettingsStore(file())
    await a.load()
    expect(a.getKubectlPath()).toBeNull()
    expect(a.getKubeconfigFiles()).toEqual([])
    await fs.writeFile(file(), JSON.stringify({ kubectlPath: '', kubeconfigFiles: ['a', 3, '', 'b'] }), 'utf8')
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getKubectlPath()).toBeNull()
    expect(b.getKubeconfigFiles()).toEqual(['a', 'b'])
  })

  it('a corrupt file resets them to the defaults', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    await a.setKubectlPath('k')
    await fs.writeFile(file(), '{ not json', 'utf8')
    await a.load()
    expect(a.getKubectlPath()).toBeNull()
    expect(a.getKubeconfigFiles()).toEqual([])
  })
})

// How the person arranged the left rail's plugins: their order and those left to its More menu
// (core/settings/pluginRail.ts, the person 2026-12-08)
describe('pluginRail', () => {
  it('arranges nothing in a profile that never chose, and keeps an arrangement across a reload', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    expect(a.getPluginRail()).toEqual({ order: [], hidden: [] })
    await a.setPluginRail({ order: ['b:side', 'a:side', 'b:side'], hidden: ['@astera-app/http-client:side'] })
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getPluginRail()).toEqual({ order: ['b:side', 'a:side'], hidden: ['@astera-app/http-client:side'] })
  })

  it('leaves the key out of the file while nothing is arranged, and reads anything else in the file as nothing arranged', async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setPluginRail({ order: [], hidden: [] })
    expect((JSON.parse(await fs.readFile(f, 'utf8')) as Record<string, unknown>).pluginRail).toBeUndefined()
    for (const raw of ['[]', '"x"', 'null', '3', '{"order": 1}']) {
      const g = file()
      await fs.writeFile(g, `{"pluginRail": ${raw}}`, 'utf8')
      const t = new AppSettingsStore(g)
      await t.load()
      expect(t.getPluginRail(), raw).toEqual({ order: [], hidden: [] })
    }
  })

  it('hands out a copy, so changing what it gave changes nothing stored', async () => {
    const s = new AppSettingsStore(file())
    await s.load()
    await s.setPluginRail({ order: ['a:side'], hidden: [] })
    s.getPluginRail().order.push('b:side')
    expect(s.getPluginRail()).toEqual({ order: ['a:side'], hidden: [] })
  })
})

// The Phase 1 gate's switches (core/settings/workspaceFeatures.ts): stored as one object like desktopNotify.
describe('workspaceFeatures', () => {
  it('reads every switch on in a profile that never saved one', async () => {
    const s = new AppSettingsStore(file())
    await s.load()
    expect(s.getWorkspaceFeatures()).toEqual(WORKSPACE_FEATURES_DEFAULTS)
  })

  it('keeps a switch turned off across a reload', async () => {
    const f = file()
    const a = new AppSettingsStore(f)
    await a.load()
    await a.setWorkspaceFeatures({ ...WORKSPACE_FEATURES_DEFAULTS, problemsTab: false })
    const b = new AppSettingsStore(f)
    await b.load()
    expect(b.getWorkspaceFeatures()).toEqual({ layoutMemory: true, problemsTab: false, contextBridge: true, testsTab: true, languageServers: true, agentReview: true })
  })

  it('leaves the key out of the file while every switch is on', async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setWorkspaceFeatures({ ...WORKSPACE_FEATURES_DEFAULTS })
    const parsed = JSON.parse(await fs.readFile(f, 'utf8')) as Record<string, unknown>
    expect(parsed.workspaceFeatures).toBeUndefined()
  })

  it('a non-object workspaceFeatures in the file is the defaults', async () => {
    for (const raw of ['[]', '"off"', 'null', '0']) {
      const f = file()
      await fs.writeFile(f, `{"workspaceFeatures": ${raw}}`, 'utf8')
      const s = new AppSettingsStore(f)
      await s.load()
      expect(s.getWorkspaceFeatures()).toEqual(WORKSPACE_FEATURES_DEFAULTS)
    }
  })

  it('a corrupt file recovers to the defaults, not to the previous values', async () => {
    const f = file()
    const s = new AppSettingsStore(f)
    await s.load()
    await s.setWorkspaceFeatures({ layoutMemory: false, problemsTab: false, contextBridge: false, testsTab: false, languageServers: false, agentReview: false })
    await fs.writeFile(f, '{ not json', 'utf8')
    expect((await s.load()).recovered).toBe(true)
    expect(s.getWorkspaceFeatures()).toEqual(WORKSPACE_FEATURES_DEFAULTS)
  })
})

describe('AppSettingsStore first session', () => {
  it('is not made yet with no settings file, and the file says so only while unset', async () => {
    const a = new AppSettingsStore(file())
    await a.load()
    expect(a.getFirstSessionMade()).toBe(false)
    await a.setLang('en')
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).firstSessionMade).toBe(false)
    await a.markFirstSessionMade()
    expect(JSON.parse(await fs.readFile(file(), 'utf8')).firstSessionMade).toBeUndefined()
    const b = new AppSettingsStore(file())
    await b.load()
    expect(b.getFirstSessionMade()).toBe(true)
  })

  it('is treated as made for a settings file without the key', async () => {
    await fs.writeFile(file(), JSON.stringify({ lang: 'ko' }), 'utf8')
    const store = new AppSettingsStore(file())
    await store.load()
    expect(store.getFirstSessionMade()).toBe(true)
  })
})
