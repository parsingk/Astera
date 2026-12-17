// The sidebar's account list holds the Antigravity and OpenCode found on this PC too (the person, 2026-12-16, "왼쪽
// 사이드바에 계정 목록에도 추가되야지"): each is the row Settings > 계정 draws, without its remove button, as a Claude or Codex
// account's row here has none. With none found the list is as it was.
import { describe, it, expect, vi } from 'vitest'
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

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))
vi.mock('../hooks/useAccountStatus', () => ({ useAccountStatus: () => ({ loginMap: { c1: true }, emailMap: {}, defaultIdByProvider: { claude: 'c1', codex: null } }) }))
vi.mock('../hooks/useAccountUsage', () => ({ useAccountUsage: () => ({}) }))

const { AccountKindPicker, AccountPanel, LOGIN_HINT } = await import('./AccountPanel')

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
  const KINDS = ['claude', 'codex', 'antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi'] as const
  it('picks the kind of a new account by a card with its logo and name, each a real radio', () => {
    const html = renderToStaticMarkup(React.createElement(AccountKindPicker, { name: 'k', kinds: KINDS, value: 'codex', onChange: () => {} }))
    const cards = html.split('<label class="account-kind">').slice(1)
    expect(cards).toHaveLength(8)
    cards.forEach((c, i) => {
      expect(c).toMatch(/^<input type="radio" [^>]*name="k"/)
      expect(c).toContain(`provider-badge ${KINDS[i]}`)
      expect(c).toContain(`<span class="account-kind-name">${['Claude', 'Codex', 'Antigravity', 'Copilot', 'Grok Build', 'Kimi Code', 'Qwen Code', 'Pi'][i]}</span>`)
      expect(c.includes('checked=""')).toBe(i === 1)
    })
  })

  it('says how an account of each agent signs in, and that Astera asks in place of Pi', () => {
    expect(LOGIN_HINT).toMatchObject({ copilot: 'account.add.loginHintCommand', kimi: 'account.add.loginHintCommand', grok: 'account.add.loginHintScreen', qwen: 'account.add.loginHintScreen', pi: 'account.add.loginHintPi' })
    for (const l of LANGS) expect(translate(l, 'account.add.loginHintPi'), l).toMatch(/\/login.*Astera/s)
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
