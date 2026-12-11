import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import { agentAccountRows } from '../lib/agentAccounts'
import { AgentAccountRow, AgentAccountRows } from './AgentAccountRows'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
const HIDDEN = { ...OC, id: 'ext_0000000e', hidden: true }
const DET = {
  presets: { antigravity: { found: true, path: 'C:\\agy\\agy.exe' }, opencode: { found: false, path: null } },
  commandExists: { ext_0000000c: false },
  searchedAt: '2026-12-11T03:00:00.000Z'
}
const none = { onSavePath: () => Promise.resolve(null), onHide: () => {}, onShow: () => {} }
const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'AgentAccountRows.tsx'), 'utf8')
const render = (p: React.ComponentProps<typeof AgentAccountRow>): string => renderToStaticMarkup(React.createElement(AgentAccountRow, p))

describe('AgentAccountRow', () => {
  it('a found Antigravity row shows its kind, its path, change path and remove from list', () => {
    const html = render({ row: agentAccountRows([AGY], DET)[0], usage: null, ...none })
    for (const s of ['Antigravity 계정', 'Antigravity(Gemini) · 자동으로 찾음', 'C:\\agy\\agy.exe', '경로 바꾸기', '목록에서 빼기']) expect(html).toContain(s)
  })
  it('a preset with no registration shows not found and set path, and nothing to remove', () => {
    const html = render({ row: agentAccountRows([], DET)[1], usage: null, ...none })
    for (const s of ['OpenCode 계정', 'OpenCode · 못 찾음', '경로 지정…']) expect(html).toContain(s)
    expect(html).not.toContain('목록에서 빼기')
  })
  it('a hidden row is greyed with show again only', () => {
    const html = render({ row: agentAccountRows([HIDDEN], DET).find((r) => r.hidden)!, usage: null, ...none })
    expect(html).toContain('agent-acct-row is-hidden')
    expect(html).toContain('다시 표시')
    expect(html).not.toContain('목록에서 빼기')
  })
  it('usage shows each bucket with its percentage, a reset one without, and when it was read; no CLI anywhere', () => {
    const html = render({ row: agentAccountRows([AGY], DET)[0], usage: { checkedAt: '2026-12-11T03:00:00.000Z', buckets: [{ name: 'gemini-weekly', reset: false, remainingPercent: 86, resetTime: '2026-12-17T01:34:40Z' }, { name: 'gemini-daily', reset: true }] }, ...none })
    expect(html).toContain('gemini-weekly 86% 남음')
    expect(html).toContain('gemini-daily 리셋됨 · 아직 확인 안 함')
    expect(html).toContain('마지막 확인')
    expect(html).not.toMatch(/\bCLI\b/)
  })
  it('a hidden Antigravity row shows no usage line', () => {
    const hiddenAgy = { ...AGY, hidden: true }
    const usage = { checkedAt: '2026-12-11T03:00:00.000Z', buckets: [{ name: 'gemini-weekly', reset: false, remainingPercent: 86, resetTime: '2026-12-17T01:34:40Z' }] }
    const html = render({ row: agentAccountRows([hiddenAgy], DET)[0], usage, ...none })
    expect(html).not.toContain('gemini-weekly')
    expect(html).not.toContain('마지막 확인')
  })
  it('the path input saves on Enter and cancels on Escape, and the editor stays open until the save resolves', () => {
    expect(src).toContain('onKeyDown')
    expect(src).toContain('!e.nativeEvent.isComposing')
    expect(src).toMatch(/if \(saving\) return\s+setEditing\(false\)/)
    expect(src).toContain('writeAgentSettings(')
    expect(src).toMatch(/e\.key === 'Enter'/)
    expect(src).toMatch(/e\.key === 'Escape'/)
    expect(src).toContain('onSavePath: (command: string) => Promise<string | null>')
    expect(src).toContain('await onSavePath(text)')
    expect(src).toContain('settings.reviewer.saveFailed')
  })
  it('a failed load and a failed search say so', () => {
    expect(src).toContain('settings.agentAccounts.loadFailed')
    expect(src).toContain('agentLoadOutcome(data, settingsRef.current)')
    expect(src).toContain('{loadFailed && <span className="settings-hint is-warning">')
    expect(src).toContain('agentSearchDisabled(settings, loadFailed, searching)')
    expect(src).toContain("toast.error(t('settings.agentAccounts.refreshFailed'))")
    expect(src).toContain('settings.agentAccounts.otherProgram')
  })
  it('search again has its hint beside the button', () => {
    expect(src).toContain('settings.agentAccounts.refreshHint')
  })
  it('the empty-accounts line comes before the agent rows', () => {
    const as = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'AccountSettings.tsx'), 'utf8')
    expect(as.indexOf("t('account.panel.empty')")).toBeGreaterThan(-1)
    expect(as.indexOf("t('account.panel.empty')")).toBeLessThan(as.indexOf('<AgentAccountRows />'))
  })
  it('a successful save reads the rows again so their status is recomputed, and starts no new search', () => {
    const from = src.indexOf('const save = async (next')
    const body = src.slice(from, src.indexOf('\n  }\n', from))
    expect(body).toContain('void load()')
    expect(body).not.toContain('refresh')
  })
  // Final review M8: [다시 찾기] sat alone between the Claude rows and the agent rows, with no sign of a search under way
  it('search again is drawn with the agent rows, after them, in their own block', () => {
    const html = renderToStaticMarkup(React.createElement(AgentAccountRows))
    expect(html.startsWith('<li class="agent-acct-block"><ul>')).toBe(true)
    expect(html).not.toContain('agent-acct-head')
    const button = html.indexOf('다시 찾기')
    expect(button).toBeGreaterThan(html.lastIndexOf('OpenCode 계정'))
    expect(button).toBeGreaterThan(html.indexOf('</ul><div class="agent-acct-foot">'))
  })
  it('search again waits with the small spinner while the search runs', () => {
    expect(src).toContain('disabled={agentSearchDisabled(settings, loadFailed, searching)}')
    expect(src).toContain('{searching && <span className="loading-spinner small" aria-hidden="true" />}')
    const from = src.indexOf('const refresh = (): void => {')
    const body = src.slice(from, src.indexOf('\n  }\n', from))
    expect(body.indexOf('setSearching(true)')).toBeLessThan(body.indexOf('.refresh()'))
    expect(body).toContain('.then(() => load())')
    expect(body).toMatch(/\.finally\(\(\) => \{\s*if \(alive\.current\) setSearching\(false\)/)
  })
  // Final review I1: settings read beside the search's state could be the list from before the start-up search, and a save
  // here writes the whole list back, dropping the registration that search made
  it('the settings a save writes back are read only after the search under way ended', () => {
    const from = src.indexOf('const load = useCallback(')
    const body = src.slice(from, src.indexOf('}, [putSettings])', from))
    expect(body).toContain('await loadAgentPickData(window.api)')
    expect(body).not.toContain('getReviewerSettings')
    expect(body).toContain('putSettings(out.settings)')
  })
})
