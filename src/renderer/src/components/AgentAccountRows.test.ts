// Settings > 계정's Antigravity and OpenCode (R9, the person's rule 2026-12-12: "설정 > 계정도 1번"). With none found on this
// PC the list is as it was before the agents came; a found one is a row in the Claude/Codex row's form, carrying only what
// applies to it: its logo, its name, Antigravity's weekly usage in the usage slot, its path as the row's tooltip, and the
// remove button, which takes it out of the list.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NONE_FOUND } from '../../../core/agents/detect'
import { t as translate } from '../../../core/i18n'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import type { Account, AccountUsage } from '../../../core/types'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))
vi.mock('../hooks/useAccountStatus', () => ({
  useAccountStatus: () => ({ loginMap: { c1: true, x1: false }, emailMap: { c1: 'me@example.com' }, defaultIdByProvider: { claude: 'c1', codex: null } })
}))
vi.mock('../hooks/useAccountUsage', () => ({
  useAccountUsage: () => ({ 'D:/c1': { session: { usedPercent: 12, resetsAt: null }, weekly: { usedPercent: 41, resetsAt: null }, readAt: '2026-12-12T00:00:00.000Z', remembered: false } })
}))

const { AgentAccountRow, AgentAccountRowList } = await import('./AgentAccountRows')
const { AccountSettings, RemoveAccountConfirm } = await import('./AccountSettings')
const { AccountRow } = await import('./AccountRow')
const { agentAccountRows } = await import('../lib/agentAccounts')

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, 'AgentAccountRows.tsx'), 'utf8')
const hookSrc = readFileSync(path.join(here, '../hooks/useAgentAccounts.ts'), 'utf8')
const settingsSrc = readFileSync(path.join(here, 'AccountSettings.tsx'), 'utf8')

const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'C:\\npm\\opencode.cmd', args: ['acp'], preset: 'opencode' as const, source: 'detected' as const }
const FOUND = { presets: { ...NONE_FOUND, antigravity: { found: true, path: AGY.command }, opencode: { found: true, path: OC.command } }, commandExists: {}, searchedAt: '2026-12-11T03:00:00.000Z' }
const NONE = { presets: NONE_FOUND, commandExists: {}, searchedAt: '2026-12-11T03:00:00.000Z' }
const NOW = Date.parse('2026-12-12T00:00:00.000Z')
const AGY_USAGE = { [AGY.id]: { checkedAt: '2026-12-11T03:00:00.000Z', buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' } } } }
const C1: Account = { id: 'c1', label: 'Work', configDir: 'D:/c1', color: '#4488ff', createdAt: '', provider: 'claude' }
const X1: Account = { id: 'x1', label: 'Home', configDir: 'D:/x1', color: '#22aa66', createdAt: '', provider: 'codex' }
const off = { expandedId: null, onToggle: () => {}, onRemove: () => {} }
const list = (p: Partial<React.ComponentProps<typeof AgentAccountRowList>>): string =>
  renderToStaticMarkup(React.createElement(AgentAccountRowList, { settings: null, det: null, usage: {}, now: NOW, ...off, ...p }))

// Settings > 계정 as c102087c drew it, with no account and with a Claude and a Codex account
const C102087C_NONE = "<div class=\"settings-accounts\"><span class=\"settings-hint\">⤓ 는 같은 CLI의 기본 계정에서 설정을 가져옵니다. 기본 계정은 로그인된 계정 중 가장 먼저 등록된 것으로, CLI마다 하나씩 있습니다.</span><ul><li class=\"empty\">계정을 추가하세요</li></ul></div>"
const C102087C_TWO = "<div class=\"settings-accounts\"><span class=\"settings-hint\">⤓ 는 같은 CLI의 기본 계정에서 설정을 가져옵니다. 기본 계정은 로그인된 계정 중 가장 먼저 등록된 것으로, CLI마다 하나씩 있습니다.</span><ul><li class=\"account-row\" title=\"Work · me@example.com\" tabindex=\"0\" aria-expanded=\"false\"><span class=\"color-dot\" style=\"background:#4488ff\"></span><span class=\"provider-badge claude\" title=\"Claude\">✳</span><span class=\"account-label\">Work</span><span class=\"badge\">default</span><span class=\"acct-meter\" aria-hidden=\"true\"><span><i class=\"ok\" style=\"width:12%\"></i></span><span><i class=\"ok\" style=\"width:41%\"></i></span></span><span class=\"login-dot on\" title=\"로그인됨\"></span><span class=\"account-row-actions\"><button class=\"ghost danger\" aria-label=\"등록 해제\" title=\"등록 해제\"><svg width=\"14\" height=\"14\" viewBox=\"0 0 16 16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\"><line x1=\"4\" y1=\"4\" x2=\"12\" y2=\"12\"></line><line x1=\"12\" y1=\"4\" x2=\"4\" y2=\"12\"></line></svg></button></span></li><li class=\"account-row\" title=\"D:/x1\"><span class=\"color-dot\" style=\"background:#22aa66\"></span><span class=\"provider-badge codex\" title=\"Codex\"><svg width=\"12\" height=\"12\" viewBox=\"0 0 24 24\" fill=\"currentColor\" aria-hidden=\"true\"><path d=\"M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z\"></path></svg></span><span class=\"account-label\">Home</span><span class=\"login-dot\" title=\"미로그인\"></span><span class=\"account-row-actions\"><button class=\"ghost danger\" aria-label=\"등록 해제\" title=\"등록 해제\"><svg width=\"14\" height=\"14\" viewBox=\"0 0 16 16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\"><line x1=\"4\" y1=\"4\" x2=\"12\" y2=\"12\"></line><line x1=\"12\" y1=\"4\" x2=\"4\" y2=\"12\"></line></svg></button></span></li></ul></div>"

const X_BUTTON = (label: string): string =>
  `<button class="ghost danger" aria-label="${label}" title="${label}"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><line x1="4" y1="4" x2="12" y2="12"></line><line x1="12" y1="4" x2="4" y2="12"></line></svg></button>`

describe('Settings > 계정 with no Antigravity or OpenCode found', () => {
  it('is the list c102087c drew, with no account and with a Claude and a Codex account', () => {
    expect(renderToStaticMarkup(React.createElement(AccountSettings, { accounts: [] }))).toBe(C102087C_NONE)
    expect(renderToStaticMarkup(React.createElement(AccountSettings, { accounts: [C1, X1] }))).toBe(C102087C_TWO)
  })
  it('adds nothing once read: nothing registered, a registration whose program is gone, one taken out of the list, or no read', () => {
    expect(list({ settings: { reviewers: [], reviewBy: null }, det: NONE })).toBe('')
    expect(list({ settings: { reviewers: [AGY, OC], reviewBy: null }, det: { ...NONE, commandExists: { [AGY.id]: false, [OC.id]: false } } })).toBe('')
    expect(list({ settings: { reviewers: [{ ...AGY, hidden: true }], reviewBy: null }, det: FOUND })).toBe('')
    expect(list({ settings: null, det: FOUND })).toBe('')
  })
  it('has no not-found row, no search-again footer and no block of its own in its code', () => {
    for (const gone of ['settings.agentAccounts.missing', 'settings.agentAccounts.refresh', 'agent-acct-block', 'agent-acct-foot', 'settings.agentAccounts.setPath', 'settings.agentAccounts.changePath', 'settings.agentAccounts.show'])
      expect(src).not.toContain(gone)
  })
})

describe('a found Antigravity or OpenCode', () => {
  const agyRow = (): string => list({ settings: { reviewers: [{ ...AGY, color: '#22c55e' }, { ...OC, color: '#e879f9' }], reviewBy: null }, det: FOUND, usage: AGY_USAGE })

  it('is a row of the Claude/Codex row form: dot, logo, name, usage meter, login dot and the remove button, in that order', () => {
    const html = agyRow()
    const agy = html.slice(0, html.indexOf('</li>') + 5)
    const oc = html.slice(agy.length)
    expect(agy).toBe(
      `<li class="account-row" title="C:\\agy\\agy.exe" tabindex="0" aria-expanded="false"><span class="color-dot" style="background:#22c55e"></span>` +
        `<span class="provider-badge antigravity" title="Antigravity(Gemini)">${agy.slice(agy.indexOf('<svg'), agy.indexOf('</svg>') + 6)}</span>` +
        `<span class="account-label">Antigravity</span><span class="acct-meter stale" aria-hidden="true"><span></span><span><i class="ok" style="width:14%"></i></span></span>` +
        `<span class="login-dot" style="visibility:hidden"></span><span class="account-row-actions">${X_BUTTON('등록 해제')}</span></li>`
    )
    expect(oc).toBe(
      `<li class="account-row" title="C:\\npm\\opencode.cmd"><span class="color-dot" style="background:#e879f9"></span>` +
        `<span class="provider-badge opencode" title="OpenCode">${oc.slice(oc.indexOf('<svg'), oc.indexOf('</svg>') + 6)}</span>` +
        `<span class="account-label">OpenCode</span><span class="login-dot" style="visibility:hidden"></span><span class="account-row-actions">${X_BUTTON('목록에서 빼기')}</span></li>`
    )
  })

  // The person's decision (2026-12-16): an Antigravity account is added, signed in and shown as a Claude one is. OpenCode
  // needs no account, so its login dot keeps its place with nothing drawn, as does one nobody could ask (an older agy)
  it('an Antigravity account shows who is signed in as a Claude account does, and the PC’s own is the default', () => {
    const work = { ...AGY, id: 'ext_0000000b', name: '회사', args: ['acp', '--gemini_dir=C:\\Users\\me\\.antigravity-accounts\\work'] }
    const signIn = { [AGY.id]: { loggedIn: true, who: 'me@example.com' }, [work.id]: { loggedIn: false, who: null } }
    const html = list({ settings: { reviewers: [AGY, work], reviewBy: null }, det: FOUND, usage: { ...AGY_USAGE, [work.id]: AGY_USAGE[AGY.id] }, signIn })
    const [pc, own] = html.split('</li>')
    expect(pc).toContain('title="Antigravity · me@example.com"')
    expect(pc).toContain('<span class="badge">default</span>')
    expect(pc).toContain('<span class="login-dot on" title="로그인됨"></span>')
    expect(own).toContain('title="C:\\Users\\me\\.antigravity-accounts\\work"')
    expect(own).toContain('<span class="login-dot" title="미로그인"></span>')
    expect(own).not.toContain('default')
    // A signed-out account has no usage to show, as a Claude one has none
    expect(own).not.toContain('acct-meter')
  })
  it('a Copilot account is one too: its GitHub user, its folder, and no default badge while who is signed in to the PC’s is not known', () => {
    const pcLogin = { id: 'ext_0000000d', name: 'Copilot', command: '/copilot', args: ['--acp'], preset: 'copilot' as const }
    const work = { ...pcLogin, id: 'ext_0000000e', name: '회사', env: [{ name: 'COPILOT_HOME', secret: false as const, value: '/h/.copilot-accounts/work' }] }
    const show = (signIn: React.ComponentProps<typeof AgentAccountRowList>['signIn']): string[] =>
      list({ settings: { reviewers: [pcLogin, work], reviewBy: null }, det: FOUND, signIn, onSync: () => {} }).split('</li>')
    const [pc, own] = show({ [work.id]: { loggedIn: true, who: 'octo' } })
    expect(own).toContain('title="회사 · octo"')
    expect(own).toContain('<span class="provider-badge copilot" title="Copilot">')
    expect(own).toContain('<span class="login-dot on" title="로그인됨"></span>')
    expect(own).toContain('aria-label="기본 계정 설정 가져오기"')
    expect(own).toContain(X_BUTTON('등록 해제'))
    expect(pc).not.toContain('default')
    expect(pc).not.toContain('aria-label="기본 계정 설정 가져오기"')
    expect(pc).toContain('<span class="login-dot" style="visibility:hidden"></span>')
    expect(show({ [pcLogin.id]: { loggedIn: true, who: 'octo' } })[0]).toContain('<span class="badge">default</span>')
  })
  it('offers the settings import on an account of its own, not on the PC’s, which is where they come from, nor on OpenCode', () => {
    const work = { ...AGY, id: 'ext_0000000b', name: '회사', args: ['acp', '--gemini_dir=/h/work'] }
    const html = list({ settings: { reviewers: [AGY, work, OC], reviewBy: null }, det: FOUND, onSync: () => {} })
    expect(html.split('</li>').slice(0, 3).map((r) => r.includes('aria-label="기본 계정 설정 가져오기"'))).toEqual([false, true, false])
  })
  it('keeps an account a person added in the list while agy is gone from this PC, unlike the PC’s own', () => {
    const work = { ...AGY, id: 'ext_0000000b', name: '회사', args: ['acp', '--gemini_dir=/h/work'] }
    const html = list({ settings: { reviewers: [AGY, work], reviewBy: null }, det: { ...NONE, commandExists: { [AGY.id]: false, [work.id]: false } } })
    expect(html.match(/account-label">([^<]*)</g)).toEqual(['account-label">회사<'])
  })

  // Whatever its logo, and whatever its sign-in: the login dot keeps its place on an agent's row, with nothing drawn
  it('has the elements and classes of an AccountRow, in its order', () => {
    const shape = (html: string): string[] =>
      [...html.matchAll(/<([a-z]+)(?: class="([^"]*)")?/g)].map((m) => `${m[1]}.${(m[2] ?? '').replace(/^provider-badge .*/, 'provider-badge').replace(/^login-dot on$/, 'login-dot')}`)
    const usage: AccountUsage = { session: null, weekly: { usedPercent: 14, resetsAt: null }, readAt: '2026-12-11T03:00:00.000Z', remembered: true }
    const claude = renderToStaticMarkup(
      React.createElement(AccountRow, { account: { ...C1, provider: 'codex' }, loggedIn: true, email: null, usage, onToggle: () => {} }, React.createElement('button', { className: 'ghost danger' }, React.createElement('svg', null, React.createElement('line'), React.createElement('line'))))
    )
    const agy = agyRow()
    expect(shape(agy.slice(0, agy.indexOf('</li>') + 5))).toEqual(shape(claude))
  })

  it('opens the usage detail of a Claude/Codex row when it is the open one, with when it was read', () => {
    const html = list({ settings: { reviewers: [AGY], reviewBy: null }, det: FOUND, usage: AGY_USAGE, expandedId: AGY.id })
    expect(html).toContain('<li class="account-row expanded"')
    expect(html).toContain('<span class="acct-detail"><span class="dline"><span class="k">주간</span><span class="v">14%</span>')
    expect(html).toContain('<span class="acct-detail-stale">')
  })

  it('says no CLI, no path line, no found/manual note and no hint', () => {
    const html = agyRow()
    expect(html).not.toMatch(/\bCLI\b/)
    for (const s of ['자동으로 찾음', '직접 지정함', '못 찾음', '다시 찾기', 'settings-hint', 'agent-acct']) expect(html).not.toContain(s)
    expect(html.replace(/title="[^"]*"/g, '')).not.toContain('agy.exe')
  })

  it('a row with usage opens its detail on a click or Enter; its remove button asks to take it out of the list, without opening the row', () => {
    type Props = { className?: string; onClick?: (e?: unknown) => void; onKeyDown?: (e: unknown) => void; children?: unknown }
    const seen: string[] = []
    const row = agentAccountRows([AGY], FOUND)[0]
    const usage: AccountUsage = { session: null, weekly: { usedPercent: 14, resetsAt: null }, readAt: '2026-12-11T03:00:00.000Z', remembered: true }
    const make = (u: AccountUsage | undefined): React.ReactElement<Props> =>
      AgentAccountRow({ row, usage: u, expanded: false, onToggle: () => seen.push('toggle'), onRemove: () => seen.push('remove') }) as React.ReactElement<Props>
    const li = make(usage)
    li.props.onClick!()
    li.props.onKeyDown!({ key: 'Enter', preventDefault: () => {} })
    const actions = (li.props.children as React.ReactElement<Props>[]).find((c) => c?.props?.className === 'account-row-actions')!
    actions.props.onClick!({ stopPropagation: () => seen.push('stopped') })
    ;(actions.props.children as React.ReactElement<Props>[]).at(-1)!.props.onClick!()
    expect(seen).toEqual(['toggle', 'toggle', 'stopped', 'remove'])
    // OpenCode, or Antigravity with no reading: nothing to open, so not a control
    expect(make(undefined).props.onClick).toBeUndefined()
  })
})

describe('the list that holds them', () => {
  it('one row is open at a time across the Claude/Codex rows and these', () => {
    expect(settingsSrc).toContain('expandedId={expandedId}')
    expect(settingsSrc).toContain('onToggle={(id) => setExpandedId((cur) => (cur === id ? null : id))}')
    expect(settingsSrc.indexOf("t('account.panel.empty')")).toBeLessThan(settingsSrc.indexOf('<AgentAccountRowList'))
  })
  it('removing hides the registration at once, puts it back with a toast when the write fails', () => {
    const from = hookSrc.indexOf('const hide = (id: string)')
    const body = hookSrc.slice(from, hookSrc.indexOf('\n  }\n', from))
    expect(body).toContain('const settings = settingsRef.current')
    expect(body).toContain('writeAgentSettings(withAgentHidden(settings, id, true), settings,')
    expect(body).toContain("toast.error(t('settings.reviewer.saveFailed'))")
  })
  // Final review I1: settings read beside the search's state could be the list from before the start-up search, and a save
  // here writes the whole list back, dropping the registration that search made
  it('the settings a save writes back are read only after the search under way ended', () => {
    const from = hookSrc.indexOf('const load = useCallback(')
    const body = hookSrc.slice(from, hookSrc.indexOf('}, [putSettings])', from))
    expect(body).toContain('await loadAgentPickData(window.api)')
    expect(body).not.toContain('getReviewerSettings')
    expect(body).toContain('putSettings(agentLoadOutcome(data, settingsRef.current).settings)')
  })
})

// Review I2 and the person's answer (2026-12-12, "확인 후 숨기기"): the × of an agent row asks first, in the window the × of
// a Claude/Codex row opens (등록 해제), with the agent's name where the account's label goes. 등록 해제 hides it, as before;
// 취소 does nothing. An agent has no sign-in here, so the window has no log-out box, and nothing new is said.
describe('the × of a found Antigravity or OpenCode', () => {
  // c102087c's window, rendered from `git show c102087c:…/AccountSettings.tsx` with its target set (fix-f2-c102087c-modal.txt)
  const C102087C_REMOVE =
    '<div class="modal-backdrop"><div class="modal"><h2>계정 등록 해제</h2><p class="confirm-text">‘Work’ 계정 등록을 해제하시겠습니까?</p><label class="toggle-row"><input type="checkbox"/><span>로그아웃까지 진행 (인증 제거)</span></label><div class="row right"><button type="button">취소</button><button class="primary" type="button">등록 해제</button></div></div></div>'
  const C102087C_REMOVE_LOGOUT =
    '<div class="modal-backdrop"><div class="modal"><h2>계정 등록 해제</h2><p class="confirm-text">‘Work’ 계정 등록을 해제하시겠습니까?</p><label class="toggle-row"><input type="checkbox" checked=""/><span>로그아웃까지 진행 (인증 제거)</span></label><p class="warn-text">로그아웃하면 이 계정의 인증이 제거되어 다시 로그인해야 합니다. 홈 디렉토리(~/.claude, ~/.codex)를 쓰는 계정이면 이 앱 밖에서 쓰던 로그인도 함께 해제됩니다.</p><div class="row right"><button type="button">취소</button><button class="primary" type="button">해제 + 로그아웃</button></div></div></div>'
  const confirm = (p: Partial<React.ComponentProps<typeof RemoveAccountConfirm>>): string =>
    renderToStaticMarkup(React.createElement(RemoveAccountConfirm, { label: 'Work', removing: false, onCancel: () => {}, onConfirm: () => {}, ...p }))

  it('a Claude/Codex account’s window is c102087c’s, with and without the log-out box ticked', () => {
    expect(confirm({ logout: { checked: false, onChange: () => {} } })).toBe(C102087C_REMOVE)
    expect(confirm({ logout: { checked: true, onChange: () => {} } })).toBe(C102087C_REMOVE_LOGOUT)
  })

  it('OpenCode’s is the same window with its name, and no log-out box, which it has no use for', () => {
    const logoutRow = '<label class="toggle-row"><input type="checkbox"/><span>로그아웃까지 진행 (인증 제거)</span></label>'
    expect(confirm({ label: 'OpenCode' })).toBe(C102087C_REMOVE.replace('‘Work’', '‘OpenCode’').replace(logoutRow, ''))
  })
  it('an Antigravity account’s has the log-out box, and says what its log-out reaches', () => {
    const html = confirm({ label: '회사', logout: { checked: true, onChange: () => {}, warning: 'w' } })
    expect(html).toContain('<p class="warn-text">w</p>')
    expect(html).not.toContain('~/.claude')
    expect(settingsSrc).toContain("warning: t(accountDirOf(agentRemove) === null ? 'account.agy.logoutWarningPc' : 'account.agy.logoutWarning')")
  })
  // Copilot's token is under its GitHub user in the operating system's store, where other accounts of that user share it
  it('a Copilot account’s has no log-out box, and says how to sign out', () => {
    const html = confirm({ label: '회사', note: 'n' })
    expect(html).toContain('<p class="modal-hint">n</p>')
    expect(html).not.toContain('checkbox')
    expect(settingsSrc).toContain('note={agentSignOutNote(agentRemove, t)}')
  })
  it('the settings import names the PC’s account of the same agent, and what that agent’s is made of', () => {
    expect(settingsSrc).toContain('isPcLogin(r) && presetOf(r) === syncPreset && r.hidden !== true')
    expect(settingsSrc).toContain('MERGE_NOTE[syncPreset]')
  })

  it('opens from the row’s ×: an agent’s account is removed by main, which says who holds it; OpenCode is hidden', () => {
    const from = settingsSrc.indexOf('const confirmAgentRemove = async (')
    const body = settingsSrc.slice(from, settingsSrc.indexOf('\n  }\n', from))
    expect(body).toContain('agents.hide(agentRemove.id)')
    expect(body).toContain('window.api.agentAccounts.remove(agentRemove.id, logoutToo)')
    expect(body).toContain('toast.error(agentInUseText(r.titles, t))')
    expect(body).toContain('await agents.reload()')
    expect(settingsSrc.indexOf('{agentRemove && (')).toBeGreaterThan(settingsSrc.indexOf('</ul>'))
  })

  it('cancels and confirms through its two buttons, and the backdrop cancels unless a removal is under way', () => {
    type P = { className?: string; onClick?: () => void; children?: unknown; disabled?: boolean }
    const seen: string[] = []
    const el = RemoveAccountConfirm({ label: 'Antigravity', removing: false, onCancel: () => seen.push('cancel'), onConfirm: () => seen.push('confirm') }) as React.ReactElement<P>
    const modal = el.props.children as React.ReactElement<P>
    const kids = (modal.props.children as unknown[]).flat().filter(Boolean) as React.ReactElement<P>[]
    const buttons = kids.find((c) => c.props.className === 'row right')!.props.children as React.ReactElement<P>[]
    buttons[0].props.onClick!()
    buttons[1].props.onClick!()
    expect(seen).toEqual(['cancel', 'confirm'])
    const src2 = settingsSrc.slice(settingsSrc.indexOf('export function RemoveAccountConfirm('))
    expect(src2).toContain('{...backdropProps(() => !removing && onCancel())}')
  })
})

// A DeepSeek account signs in with dsh web in a tab of its own (as Orca does): its row in Settings › 계정 opens that tab.
// The sidebar's rows have no button, as before
describe('the sign-in of a DeepSeek account', () => {
  const DSH = { id: 'ext_0000000d', name: '개인', command: 'C:\\npm\\dsh.cmd', args: ['--profile', 'acp'], preset: 'deepseek-harness' as const, source: 'manual' as const, env: [{ name: 'DSH_HOME', secret: false, value: 'D:/homes/d1' }] }
  const DSH_FOUND = { ...FOUND, presets: { ...FOUND.presets, 'deepseek-harness': { found: true, path: DSH.command } } }
  const SIGN_IN = '<button class="ghost" aria-label="dsh web 으로 로그인" title="dsh web 으로 로그인">'
  it('has a sign-in button on its row in Settings, before the settings import, and none on another agent’s', () => {
    const html = list({ settings: { reviewers: [DSH, AGY], reviewBy: null }, det: DSH_FOUND, onSync: () => {}, onSignIn: () => {} })
    const rows = html.split('<li ').slice(1)
    expect(rows[0]).toContain('<span class="account-label">Antigravity</span>')
    expect(rows[0]).not.toContain(SIGN_IN)
    expect(rows[1]).toContain('<span class="account-label">개인</span>')
    expect(rows[1]).toContain(`<span class="account-row-actions">${SIGN_IN}`)
    expect(rows[1].indexOf(SIGN_IN)).toBeLessThan(rows[1].indexOf('aria-label="기본 계정 설정 가져오기"'))
    // The sidebar's list: no button at all
    const side = renderToStaticMarkup(React.createElement(AgentAccountRowList, { settings: { reviewers: [DSH], reviewBy: null }, det: DSH_FOUND, usage: {}, now: NOW, expandedId: null, onToggle: () => {} }))
    expect(side).not.toContain('<button')
  })
  it('opens the tab for that account from Settings, Settings closing so the tab is seen', () => {
    expect(src).toContain('onSignIn={onSignIn && signInButtonOf(row) !== null ? () => onSignIn(row.reg) : undefined}')
    // A built-in agent's row has it by signsInByTerminal; a plugin's agent's by its declaration (signInButtonOf)
    expect(src).toContain("row.preset !== 'plugin' && signsInByTerminal(row.preset)")
    expect(settingsSrc).toContain('onSignIn={onSignIn && ((reg) => onSignIn(reg.id))}')
    const app = readFileSync(path.join(here, '../App.tsx'), 'utf8')
    expect(app).toContain('<AccountSettings accounts={accounts} onSignIn={(id) => {')
    const from = app.indexOf('const signInAccount = async (')
    const body = app.slice(from, app.indexOf('\n  }\n', from))
    expect(body).toContain('await window.api.agentAccounts.signInTerminal(id, root)')
    expect(body).toContain('setBottomTab(r.terminal.id)')
    expect(body).toContain('setRunPanelOpen(true)')
    expect(body).toContain("toast.error(tm(r.message) ?? '')")
  })
  it('names the tab after the account, with the logo of the agent it is badged with', () => {
    expect(translate('ko', 'terminal.signInTab', { account: '개인' })).toBe('개인 · 로그인')
    const bottom = readFileSync(path.join(here, 'BottomPanel.tsx'), 'utf8')
    expect(bottom).toContain("{term.label !== undefined ? (")
    expect(bottom).toContain('{isTerminalPreset(term.badge) ? (\n                    <AgentBadge kind={term.badge} />')
    // A declared account's sign-in tab is badged with its agent's key: its plugin's logo (provider plugin SDK)
    expect(bottom).toContain('term.badge !== undefined && DECLARED_AGENT_KEY.test(term.badge) && <AgentBadge kind="plugin" agentId={term.badge} />')
    expect(bottom).toContain("t('terminal.signInTab', { account: term.label })")
    // The badge comes with the tab, opened now or listed again on coming back (main's terminalManager keeps it)
    const app = readFileSync(path.join(here, '../App.tsx'), 'utf8')
    expect(app).toContain("...(r.terminal.badge !== undefined ? { badge: r.terminal.badge } : {})")
  })
  it('is offered in a DeepSeek chat that failed for a sign-in, with the same button', () => {
    const pane = readFileSync(path.join(here, 'conversation/AcpConversationPane.tsx'), 'utf8')
    // Its words and button by chatSignInOf (agentAccounts.test), which a plugin's agent's account shares
    expect(pane).toContain('acp.signInNeeded === true && signInTab !== null && onSignIn !== undefined')
    expect(pane).toContain('{tm(signInTab.chat)}')
    expect(pane).toContain('{tm(signInTab.button)}')
    expect(pane).toContain('const signInTab = chatSignInOf(agentId)')
    const grid = readFileSync(path.join(here, 'PaneGrid.tsx'), 'utf8')
    expect(grid).toContain('onSignIn={chatSignInOf(a.agentId) !== null && a.registration !== undefined && onSignInAccount ? () => onSignInAccount(a.registration!) : undefined}')
    expect(readFileSync(path.join(here, '../App.tsx'), 'utf8')).toContain('onSignInAccount={(id) => void signInAccount(id)}')
    expect(translate('ko', 'chat.signIn.deepseek')).toBe('DeepSeek 에 로그인해야 합니다. 이 계정의 로그인 탭에서 dsh web 으로 로그인한 뒤 다시 보내세요.')
  })
})

// A Hermes account picks its provider and model with `hermes model` in a tab of its own (as Orca does): its row in
// Settings › 계정 opens that tab as a DeepSeek one does, and a Hermes chat that failed for a sign-in offers it
describe('the sign-in of a Hermes account', () => {
  const HERMES = { id: 'ext_0000000e', name: '업무', command: 'C:\\hermes\\bin\\hermes.exe', args: ['acp'], preset: 'hermes' as const, source: 'manual' as const, env: [{ name: 'HERMES_HOME', secret: false, value: 'C:/Users/me/AppData/Local/hermes/profiles/astera-work' }] }
  const HERMES_FOUND = { ...FOUND, presets: { ...FOUND.presets, hermes: { found: true, path: HERMES.command } } }
  const SIGN_IN = '<button class="ghost" aria-label="hermes model 로 로그인" title="hermes model 로 로그인">'
  it('has its sign-in button on its row in Settings, with the Nous mark, and none in the sidebar', () => {
    const html = list({ settings: { reviewers: [HERMES], reviewBy: null }, det: HERMES_FOUND, onSync: () => {}, onSignIn: () => {} })
    expect(html).toContain('<span class="account-label">업무</span>')
    expect(html).toContain(`<span class="account-row-actions">${SIGN_IN}`)
    expect(html).toContain('<span class="provider-badge hermes" title="Hermes Agent">')
    const side = renderToStaticMarkup(React.createElement(AgentAccountRowList, { settings: { reviewers: [HERMES], reviewBy: null }, det: HERMES_FOUND, usage: {}, now: NOW, expandedId: null, onToggle: () => {} }))
    expect(side).not.toContain('<button')
  })
  it('says what a Hermes chat that failed for a sign-in does about it, and what its settings import copies', () => {
    expect(translate('ko', 'chat.signIn.hermes')).toBe('Hermes 에 로그인해야 합니다. 이 계정의 로그인 탭에서 hermes model 로 공급자와 모델을 고른 뒤 다시 보내세요.')
    expect(translate('ko', 'account.hermes.mergeNote')).toBe('성격 파일(SOUL.md), 메모, 스킬만 복사합니다. 로그인이 따라가지 않도록 설정 파일과 키 파일은 복사하지 않습니다.')
    expect(settingsSrc).toContain("hermes: 'account.hermes.mergeNote'")
  })
})

// Provider plugin SDK §4 and the approved mockup: a plugin's agent's accounts are rows of the same form, with its plugin's
// logo; one whose plugin is gone stays, dimmed, with the puzzle and 플러그인 없음, until a person takes it out
describe('a plugin\u2019s agent\u2019s accounts', () => {
  const KEY = '@acme/mock-agents:mock'
  const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn: { in: 'terminal', args: ['login'] } }
  const MOCK = { id: 'ext_0000000f', name: '회사 Mock', command: '', args: [], plugin: KEY, color: '#a855f7', env: [{ name: 'MOCK_HOME', secret: false, value: 'C:/Users/me/.astera-agent-accounts/@acme+mock-agents+mock/a1' }] }
  const GONE = { id: 'ext_00000010', name: '테스트용', command: '', args: [], plugin: '@acme/gone:sample' }
  const declare = (): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
      contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, account: ACCOUNT, icon: { viewBox: '0 0 24 24', d: 'M2 2h20v20H2z' } }] } }] }))
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('draws each as a built-in account\u2019s row with its plugin\u2019s logo, and the one whose plugin is gone dimmed with a puzzle', () => {
    declare()
    const side = renderToStaticMarkup(React.createElement(AgentAccountRowList, { settings: { reviewers: [MOCK, GONE], reviewBy: null }, det: FOUND, usage: {}, now: NOW, expandedId: null, onToggle: () => {} }))
    const rows = side.split('<li ').slice(1)
    expect(rows).toHaveLength(2)
    for (const s of ['class="account-row"', 'background:#a855f7', 'class="provider-badge plugin" title="Mock Agent"', 'd="M2 2h20v20H2z"', '<span class="account-label">회사 Mock</span>']) expect(rows[0]).toContain(s)
    for (const s of ['class="account-row dormant"', 'lucide-puzzle', '<span class="account-label">테스트용</span>', '<span class="account-gone">플러그인 없음</span>']) expect(rows[1]).toContain(s)
  })

  it('has the sign-in its plugin declares on its row in Settings, no settings import, and its × takes it out through main', () => {
    declare()
    const html = list({ settings: { reviewers: [MOCK], reviewBy: null }, det: FOUND, onSync: () => {}, onSignIn: () => {} })
    expect(html).toContain('<button class="ghost" aria-label="mock-agent login 명령으로 로그인" title="mock-agent login 명령으로 로그인">')
    expect(html).not.toContain(translate('ko', 'account.sync.title'))
    expect(html).toContain(`aria-label="${translate('ko', 'account.remove.button')}"`)
    expect(settingsSrc).toContain('if (!isAccountPreset(presetOf(agentRemove)) && agentRemove.plugin === undefined) {')
  })
})
