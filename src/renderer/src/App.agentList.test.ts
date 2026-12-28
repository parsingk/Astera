import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// App needs a DOM; Settings › 에이전트 목록's place and wiring (agents screen design 4.1, 3.2) are pinned by its text, as the
// other App.*.test.ts files pin theirs. The tab itself is AgentListSettings.test.ts's, New Session's seed is
// NewSessionDialog.initialPick.test.ts's.
const here = path.dirname(fileURLToPath(import.meta.url))
const app = readFileSync(path.join(here, 'App.tsx'), 'utf8')
const preload = readFileSync(path.join(here, '../../preload/index.ts'), 'utf8')
const types = readFileSync(path.join(here, '../../core/types.ts'), 'utf8')

describe('Settings › 에이전트 목록 in App', () => {
  it('is keyed agentList, labelled by its catalog string, right before agent', () => {
    expect(app).toMatch(/\|\s*'agentList'/)
    const list = "['agentList', t('settings.tab.agentList')],"
    const agent = "['agent', t('settings.tab.agent')]"
    const a = app.indexOf(list)
    const b = app.indexOf(agent)
    expect(a).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(a)
    // Only comments stand between the two entries
    const between = app
      .slice(a + list.length, b)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('//'))
    expect(between).toEqual([])
  })

  it('draws the tab with its three ways out: 계정, the 검토자 add form, and New Session on an agent’s terminal', () => {
    const at = app.indexOf("settingsTab === 'agentList' && (")
    expect(at).toBeGreaterThan(-1)
    const block = app.slice(at, app.indexOf('/>', at) + 2)
    expect(block).toContain('<AgentListSettings')
    expect(block).toContain("onOpenAccounts={() => setSettingsTab('accounts')}")
    expect(block).toMatch(/onAddCustom=\{\(\) => \{\s*setSettingsTab\('agent'\)\s*setReviewerAddFocus\(\(n\) => n \+ 1\)\s*\}\}/)
    expect(block).toContain('onOpenTerminal={openAgentTerminalDialog}')
    // A plugin's agent that cannot start finds its plugin in Settings › 플러그인
    expect(block).toContain("onOpenPlugins={() => setSettingsTab('plugins')}")
  })

  it('hands the 검토자 group its add form nonce, and drops it once the agent tab is left, so a later visit asks nothing', () => {
    expect(app).toContain('<ReviewerSettings focusAdd={reviewerAddFocus} />')
    expect(app).toMatch(/const \[reviewerAddFocus, setReviewerAddFocus\] = useState\(0\)/)
    expect(app).toMatch(/useEffect\(\(\) => \{\s*if \(!showSettings \|\| settingsTab !== 'agent'\) setReviewerAddFocus\(0\)\s*\}, \[showSettings, settingsTab\]\)/)
  })

  // Ruling R4: Settings closes and New Session mounts afresh under a new key, so the seed applies even over a dialog that
  // was already open under Settings
  it('[터미널 열기] closes Settings and opens New Session on that agent in the terminal kind, under a new key', () => {
    const at = app.indexOf('const openAgentTerminalDialog = (id: string): void => {')
    expect(at).toBeGreaterThan(-1)
    const body = app.slice(at, app.indexOf('\n  }\n', at))
    expect(body).toContain('setShowSettings(false)')
    expect(body).toContain("setNewSessionSeed({ key: ++newSessionKey.current, pick: { kind: 'agent', id }, kind: 'terminal' })")
    expect(body).toContain('setShowNew(true)')
    const dialog = app.slice(app.indexOf('<NewSessionDialog'), app.indexOf('/>', app.indexOf('<NewSessionDialog')))
    expect(dialog).toContain('key={newSessionSeed?.key ?? 0}')
    expect(dialog).toContain('initialPick={newSessionSeed?.pick}')
    expect(dialog).toContain('initialKind={newSessionSeed?.kind}')
    // The seed is for the one dialog it opened: a later New Session opens as before
    expect(app).toMatch(/useEffect\(\(\) => \{\s*if \(!showNew\) setNewSessionSeed\(null\)\s*\}, \[showNew\]\)/)
  })

  // Ruling R14: the tab's 이 PC line names the architecture beside the OS, a synchronous value as `platform` is
  it('preload exposes the architecture beside the platform, typed for window.api', () => {
    expect(preload).toMatch(/  platform: process\.platform,\n  arch: process\.arch,\n/)
    expect(types).toMatch(/\n  platform: string\n  \/\*\*[^]*?\*\/\n  arch: string\n/)
  })
})
