// The sidebar's account list holds the Antigravity and OpenCode found on this PC too (the person, 2026-12-16, "왼쪽
// 사이드바에 계정 목록에도 추가되야지"): each is the row Settings > 계정 draws, without its remove button, as a Claude or Codex
// account's row here has none. With none found the list is as it was.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LANGS, t as translate } from '../../../core/i18n'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import { NONE_FOUND, type AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { Account } from '../../../core/types'
import { foundAgentRows } from '../lib/agentAccounts'
import { declaredAgents, declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))
vi.mock('../hooks/useAccountStatus', () => ({ useAccountStatus: () => ({ loginMap: { c1: true }, emailMap: {}, defaultIdByProvider: { claude: 'c1', codex: null } }) }))
vi.mock('../hooks/useAccountUsage', () => ({ useAccountUsage: () => ({}) }))

const { AccountKindPicker, AccountPanel, LOGIN_HINT, TerminalProgramNote, accountKindsOf, loginHintOf } = await import('./AccountPanel')

const here = path.dirname(fileURLToPath(import.meta.url))
const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'C:\\npm\\opencode.cmd', args: ['acp'], preset: 'opencode' as const, source: 'detected' as const }
const FOUND: AgentDetection = { presets: { ...NONE_FOUND, antigravity: { found: true, path: AGY.command }, opencode: { found: true, path: OC.command } }, commandExists: {}, searchedAt: '2026-12-11T03:00:00.000Z' }
const USAGE: AgentUsageStore = { [AGY.id]: { checkedAt: '2026-12-11T03:00:00.000Z', buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2999-12-17T01:34:40Z' } } } }
const C1: Account = { id: 'c1', label: 'Work', configDir: 'D:/c1', color: '#4488ff', createdAt: '', provider: 'claude' }

const panel = (accounts: Account[], reviewers: ReviewerSettings['reviewers']): string =>
  renderToStaticMarkup(
    React.createElement(AccountPanel, { accounts, agents: { settings: { reviewers, reviewBy: null }, det: FOUND, usage: USAGE, count: foundAgentRows(reviewers, FOUND).length, signIn: {}, reload: async () => {} } })
  )
const labels = (html: string): string[] => [...html.matchAll(/<span class="account-label">([^<]*)<\/span>/g)].map((m) => m[1])

describe('the sidebar’s account list', () => {
  it('lists the found Antigravity and OpenCode after the accounts, with their colour, logo and Antigravity’s usage, and counts them', () => {
    const html = panel([C1], [{ ...AGY, color: '#22c55e' }, { ...OC, color: '#e879f9' }])
    expect(labels(html)).toEqual(['Work', 'Antigravity', 'OpenCode'])
    expect([...html.matchAll(/<span class="color-dot" style="([^"]*)">/g)].map((m) => m[1])).toEqual(['background:#4488ff', 'background:#22c55e', 'background:#e879f9'])
    expect(html).toContain('<span class="count">3</span>')
    expect(html).toContain('<span class="provider-badge antigravity"')
    expect(html).toContain('<span class="provider-badge opencode"')
    expect(html).toContain('<span class="acct-meter stale"')
    // No row here has a button: an account is removed in Settings
    expect(html.slice(html.indexOf('<ul>'))).not.toContain('<button')
  })

  it('does not ask for an account while an agent is listed, and does when nothing is', () => {
    expect(panel([], [AGY])).not.toContain('계정을 추가하세요')
    const empty = panel([], [])
    expect(empty).toContain('<li class="empty">계정을 추가하세요</li>')
    expect(empty).toContain('<span class="count">0</span>')
  })

  it('leaves out one taken out of the list in Settings', () => {
    const html = panel([C1], [{ ...AGY, hidden: true }, OC])
    expect(labels(html)).toEqual(['Work', 'OpenCode'])
    expect(html).toContain('<span class="count">2</span>')
  })

  // The person's words (2026-12-16): "계정 추가에 라디오 버튼이 좀 구리다. 테마에 맞게 이쁘게 해줘"
  const KINDS = ['claude', 'codex', 'antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes'] as const
  it('picks the kind of a new account by a card with its logo and name, each a real radio', () => {
    const html = renderToStaticMarkup(React.createElement(AccountKindPicker, { name: 'k', kinds: KINDS, value: 'codex', onChange: () => {} }))
    const cards = html.split('<label class="account-kind">').slice(1)
    expect(cards).toHaveLength(10)
    cards.forEach((c, i) => {
      expect(c).toMatch(/^<input type="radio" [^>]*name="k"/)
      expect(c).toContain(`provider-badge ${KINDS[i]}`)
      expect(c).toContain(`<span class="account-kind-name">${['Claude', 'Codex', 'Antigravity', 'Copilot', 'Grok Build', 'Kimi Code', 'Qwen Code', 'Pi', 'DeepSeek Harness', 'Hermes Agent'][i]}</span>`)
      expect(c.includes('checked=""')).toBe(i === 1)
    })
  })

  it('says how an account of each agent signs in, and that Astera asks in place of Pi', () => {
    expect(LOGIN_HINT).toMatchObject({ copilot: 'account.add.loginHintCommand', kimi: 'account.add.loginHintCommand', grok: 'account.add.loginHintScreen', qwen: 'account.add.loginHintScreen', pi: 'account.add.loginHintPi' })
    for (const l of LANGS) expect(translate(l, 'account.add.loginHintPi'), l).toMatch(/\/login.*Astera/s)
  })

  // DeepSeek signs in with `dsh web` in a tab of its own (as Orca does), and its dsh-tui, found beside its dsh, is allowed
  // with the account: the dialog says both, as the approved mockup has them
  it('says that a DeepSeek account signs in with dsh web, and which terminal program it allows when one was found', () => {
    expect(LOGIN_HINT['deepseek-harness']).toBe('account.add.loginHintDeepSeek')
    expect(translate('ko', 'account.add.loginHintDeepSeek')).toBe('로그인은 이 계정으로 연 터미널에서 dsh web 을 실행해, 브라우저에 열리는 DeepSeek 설정 화면에서 진행합니다. API 키를 넣거나 DeepSeek 계정으로 로그인하세요.')
    for (const l of LANGS) expect(translate(l, 'account.add.loginHintDeepSeek'), l).toContain('dsh web')
    const TUI = 'C:\\Users\\me\\AppData\\Roaming\\npm\\dsh-tui.cmd'
    expect(renderToStaticMarkup(React.createElement(TerminalProgramNote, { path: TUI }))).toBe(
      `<p class="modal-hint terminal-program">터미널 프로그램: ${TUI}<br/>추가하면 이 프로그램도 이 계정으로 실행하도록 허용합니다. 사람이 직접 설치한 공동체 프로그램입니다.</p>`
    )
    // Where it is in the dialog: under the sign-in hint, only for DeepSeek, from what the search found
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    expect(src).toContain("addProvider === 'deepseek-harness' && !agentMissing && agents.det?.presets['deepseek-harness'].terminal !== undefined")
  })

  // Hermes picks a provider and a model with `hermes model` in a tab of its own (as Orca does), and asks before edits and
  // dangerous commands only: the dialog says both, in the approved mockup's words (spec 2026-12-19)
  it('says that a Hermes account signs in with hermes model, and what Hermes asks before', () => {
    expect(LOGIN_HINT.hermes).toBe('account.add.loginHintHermes')
    expect(translate('ko', 'account.add.loginHintHermes')).toBe('로그인은 이 계정으로 연 터미널에서 hermes model 을 실행해, 공급자와 모델을 골라 진행합니다.')
    expect(translate('ko', 'account.add.asksHermes')).toBe('Hermes 는 파일 고치기와 위험한 명령(rm -rf 등)만 묻고, 그 밖의 셸 명령은 묻지 않고 실행합니다. 터미널로 열면 위험한 명령만 묻습니다.')
    for (const l of LANGS) {
      expect(translate(l, 'account.add.loginHintHermes'), l).toContain('hermes model')
      expect(translate(l, 'account.add.asksHermes'), l).toContain('rm -rf')
    }
    // Under the sign-in hint, only for Hermes, and not when its program was not found
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    expect(src).toContain("{addProvider === 'hermes' && !agentMissing && <p className=\"modal-hint\">{t('account.add.asksHermes')}</p>}")
  })

  // Nine kinds: three a row, three rows (the mockup), not four, four and one. The import dialog keeps that
  it('lays the kind cards three a row', () => {
    const css = readFileSync(path.join(here, '../styles.css'), 'utf8')
    const at = css.indexOf('label.account-kind {')
    expect(css.slice(at, css.indexOf('}', at))).toContain('flex: 0 1 calc(33.333% - 6px)')
  })

  // The approved mockup (provider plugin SDK): an eleventh card, a plugin's, keeps the size of the others and starts the
  // next row on the left, in the add dialog and in the import dialog; no rule lets a card grow into a row it is alone on
  it('keeps every card one size, however many there are', () => {
    const css = readFileSync(path.join(here, '../styles.css'), 'utf8')
    const rules = [...css.matchAll(/([^{}]*account-kind[^{}]*)\{([^}]*)\}/g)].filter((m) => /(^|[\s,])label\.account-kind\b|\.account-add label\.account-kind/.test(m[1]))
    expect(rules.length).toBeGreaterThan(0)
    for (const [, selector, body] of rules) {
      const flex = /(?:^|;)\s*flex:\s*([^;]+)/.exec(body)?.[1]
      if (flex !== undefined) expect(flex.trim().split(/\s+/)[0], selector).toBe('0')
      expect(body, selector).not.toMatch(/flex-grow:\s*[1-9]/)
    }
  })

  // Ten kinds with Hermes: the add dialog alone widens to 740px and lays them five a row, two rows of cards as wide as
  // before; under 800px it is three a row again (the person's words, 2026-12-19: "계정 추가 가로 크기를 좀 키우면 되지 않나?")
  it('widens the add dialog alone, five cards a row, three again on a narrow window', () => {
    const css = readFileSync(path.join(here, '../styles.css'), 'utf8')
    expect(css).toContain('.modal.account-add { width: 740px; max-width: calc(100vw - 48px); }')
    expect(css).toContain('.account-add label.account-kind { flex-basis: calc(20% - 6.4px); }')
    expect(css).toContain('@media (max-width: 799px) {\n  .account-add label.account-kind { flex-basis: calc(33.333% - 6px); }\n}')
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    expect(src.split('className="modal account-add"')).toHaveLength(2)
    // The import dialog is as it was
    const from = src.indexOf("t('account.import.title')")
    expect(src.lastIndexOf('<div className="modal" onClick', from)).toBeGreaterThan(src.indexOf('className="modal account-add"'))
  })

  it('adds an agent’s account under the nickname, with the sign-in said to be in its session, and lists it at once', () => {
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    const from = src.indexOf('const submitAdd = async (')
    const body = src.slice(from, src.indexOf('\n  }\n', from))
    expect(body).toContain("await window.api.agentAccounts.add({ preset: addProvider, label, copySettings: addCopySettings })")
    expect(body).toContain('await agents.reload()')
    expect(src).toContain("antigravity: 'account.add.loginHintAntigravity'")
    // With no such program on this PC that is said in place of the sign-in hint, and nothing is added
    expect(src).toContain("t('account.agent.notInstalled', { agent: kindName(addProvider) })")
    // The folder import is for Claude and Codex, whose account is a folder a person keeps
    expect(src).toContain('kinds={PROVIDERS}')
    // 자동 감지 finds this PC's agent sign-ins and account folders taken out of the list before
    expect(src).toContain('window.api.agentAccounts.candidates(!isAuto)')
    // One taken out before is shown only to a person who asked, and not picked for them
    expect(src).toContain('selected: !c.removed')
    expect(src).toContain('window.api.agentAccounts.add({ preset: item.kind, label: item.label.trim(), dir: item.dir })')
    // Why one was refused is said with the count: a Host to restart is something to do about it
    const pick = src.slice(src.indexOf('const importSelected = async ('), src.indexOf('const submitAdd = async ('))
    expect(pick).toContain('refused = r.message')
    expect(pick).toMatch(/\[t\('account\.import\.someFailed', \{ count: failCount \}\), tm\(refused\)\]\.filter\(Boolean\)\.join\(' '\)/)
  })

  // Asking agy who is signed in runs a program per account folder, which takes seconds
  it('says that 자동 감지 is under way, on its button', () => {
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    const from = src.indexOf('const runDetect = async (')
    const body = src.slice(from, src.indexOf('\n  }\n', from))
    expect(body).toContain('if (!isAuto) setDetecting(true)')
    expect(body).toMatch(/finally \{\s*setDetecting\(false\)/)
    const button = src.slice(src.indexOf("aria-label={t('account.detect.button')}"), src.indexOf('</button>', src.indexOf("aria-label={t('account.detect.button')}")))
    expect(button).toContain('disabled={detecting}')
    expect(button).toContain('detecting ? <span className="loading-spinner" /> :')
  })

  // An agent is found, added or taken out in Settings, over this panel: App reads the list again once Settings closes. The
  // status bar counts what the list counts
  it('App reads them, held while Settings is open, and its status bar counts them too', () => {
    const app = readFileSync(path.join(here, '../App.tsx'), 'utf8')
    expect(app).toContain('const agentAccounts = useAgentAccounts(showSettings, agentTabs)')
    expect(app).toContain('<AccountPanel accounts={accounts} agents={agentAccounts} />')
    expect(app).toContain("{t('session.statusbar.accountCount', { count: accounts.length + agentAccounts.count })}")
  })
})

// Provider plugin SDK §4 (D2) and the approved mockup: a plugin that gives its agent accounts adds a card after the
// built-in ones, with the plugin's logo; picked, the dialog says how its plugin signs it in
describe('a plugin\u2019s agent in the add dialog', () => {
  const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn: { in: 'terminal', args: ['login'] } }
  const agent = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, publisher: 'Acme', command: `${id}-agent`, roles: ['interactive'], acp: { args: ['acp'] }, ...more })
  const plugin = (id: string, agents: unknown[], over: Record<string, unknown> = {}) => ({ id, displayName: id === '@acme/mock-agents' ? 'Mock Agents' : id, enabled: true, status: 'ready', dir: `/p/${id}`, permissions: ['agents.register'], contributes: { agents }, ...over })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('adds a card for each live agent its plugin gives accounts, with its name and logo; none for one without, or asleep', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [
      plugin('@acme/mock-agents', [agent('mock', 'Mock Agent', { account: ACCOUNT, icon: { viewBox: '0 0 24 24', d: 'M2 2h20v20H2z' } }), agent('echo', 'Echo Adapter')]),
      plugin('@acme/off', [agent('off', 'Off Agent', { account: ACCOUNT })], { enabled: false })
    ] }))
    const kinds = accountKindsOf(declaredAgents())
    expect(kinds.slice(10)).toEqual(['@acme/mock-agents:mock'])
    const html = renderToStaticMarkup(React.createElement(AccountKindPicker, { name: 'k', kinds, value: '@acme/mock-agents:mock', onChange: () => {} }))
    const cards = html.split('<label class="account-kind">').slice(1)
    expect(cards).toHaveLength(11)
    for (const s of ['checked=""', 'provider-badge plugin', 'd="M2 2h20v20H2z"', '<span class="account-kind-name">Mock Agent</span>']) expect(cards[10]).toContain(s)
  })

  it('says how its plugin signs it in: the tab and the command, the plugin\u2019s own words, or the screen\u2019s', () => {
    const declare = (signIn: unknown): void => setDeclaredAgents(declaredAgentsOf({ plugins: [plugin('@acme/mock-agents', [agent('mock', 'Mock Agent', { account: { ...ACCOUNT, signIn } })])] }))
    declare({ in: 'terminal', args: ['login'] })
    expect(loginHintOf('@acme/mock-agents:mock')).toEqual({ key: 'account.add.loginHintPluginTerminal', params: { command: 'mock-agent login' } })
    // A command ends in any sound, so the Korean names it as a command rather than putting a particle after it (app check:
    // "mock-agent login 로")
    expect(translate('ko', 'account.add.loginHintPluginTerminal', { command: 'mock-agent login' })).toBe('로그인은 계정 줄의 로그인 단추로 여는 터미널 탭에서 mock-agent login 명령으로 진행합니다.')
    declare({ in: 'session', hint: 'Type /login and follow the steps' })
    expect(loginHintOf('@acme/mock-agents:mock')).toEqual({ key: 'account.add.loginHintPlugin', params: { plugin: 'Mock Agents', hint: 'Type /login and follow the steps' } })
    declare({ in: 'session' })
    expect(loginHintOf('@acme/mock-agents:mock')).toEqual({ key: 'account.add.loginHintScreen' })
    expect(loginHintOf('hermes')).toEqual({ key: 'account.add.loginHintHermes' })
    expect(translate('ko', 'account.add.loginHintPlugin', { plugin: 'Mock Agents', hint: 'x' })).toBe('Mock Agents 플러그인 안내: x')
  })

  it('adds one through main under its key, with no settings to copy, and imports a found one the same way', () => {
    const src = readFileSync(path.join(here, 'AccountPanel.tsx'), 'utf8')
    const from = src.indexOf('const submitAdd = async (')
    const body = src.slice(from, src.indexOf('\n  }\n', from))
    expect(body).toContain('await window.api.agentAccounts.add({ plugin: addProvider, label })')
    expect(src).toContain('{!isDeclaredKind(addProvider) && (')
    expect(src).toContain('window.api.agentAccounts.add({ plugin: item.kind, label: item.label.trim(), dir: item.dir })')
  })
})
