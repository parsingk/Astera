// The sidebar's account list holds the Antigravity and OpenCode found on this PC too (the person, 2026-12-16, "왼쪽
// 사이드바에 계정 목록에도 추가되야지"): each is the row Settings > 계정 draws, without its remove button, as a Claude or Codex
// account's row here has none. With none found the list is as it was.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { Account } from '../../../core/types'
import { foundAgentRows } from '../lib/agentAccounts'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))
vi.mock('../hooks/useAccountStatus', () => ({ useAccountStatus: () => ({ loginMap: { c1: true }, emailMap: {}, defaultIdByProvider: { claude: 'c1', codex: null } }) }))
vi.mock('../hooks/useAccountUsage', () => ({ useAccountUsage: () => ({}) }))

const { AccountPanel } = await import('./AccountPanel')

const here = path.dirname(fileURLToPath(import.meta.url))
const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'C:\\npm\\opencode.cmd', args: ['acp'], preset: 'opencode' as const, source: 'detected' as const }
const FOUND: AgentDetection = { presets: { antigravity: { found: true, path: AGY.command }, opencode: { found: true, path: OC.command } }, commandExists: {}, searchedAt: '2026-12-11T03:00:00.000Z' }
const USAGE: AgentUsageStore = { [AGY.id]: { checkedAt: '2026-12-11T03:00:00.000Z', buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2999-12-17T01:34:40Z' } } } }
const C1: Account = { id: 'c1', label: 'Work', configDir: 'D:/c1', color: '#4488ff', createdAt: '', provider: 'claude' }

const panel = (accounts: Account[], reviewers: ReviewerSettings['reviewers']): string =>
  renderToStaticMarkup(
    React.createElement(AccountPanel, { accounts, agents: { settings: { reviewers, reviewBy: null }, det: FOUND, usage: USAGE, count: foundAgentRows(reviewers, FOUND).length } })
  )
const labels = (html: string): string[] => [...html.matchAll(/<span class="account-label">([^<]*)<\/span>/g)].map((m) => m[1])

describe('the sidebar’s account list', () => {
  it('lists the found Antigravity and OpenCode after the accounts, with their colour, logo and Antigravity’s usage, and counts them', () => {
    const html = panel([C1], [{ ...AGY, color: '#22c55e' }, { ...OC, color: '#e879f9' }])
    expect(labels(html)).toEqual(['Work', 'Antigravity 계정', 'OpenCode 계정'])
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
    expect(labels(html)).toEqual(['Work', 'OpenCode 계정'])
    expect(html).toContain('<span class="count">2</span>')
  })

  // An agent is found, added or taken out in Settings, over this panel: App reads the list again once Settings closes. The
  // status bar counts what the list counts
  it('App reads them, held while Settings is open, and its status bar counts them too', () => {
    const app = readFileSync(path.join(here, '../App.tsx'), 'utf8')
    expect(app).toContain('const agentAccounts = useAgentAccounts(showSettings)')
    expect(app).toContain('<AccountPanel accounts={accounts} agents={agentAccounts} />')
    expect(app).toContain("{t('session.statusbar.accountCount', { count: accounts.length + agentAccounts.count })}")
  })
})
