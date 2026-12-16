import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { HistoryEntry, ProjectSummary } from '../../../core/types'
import { ProjectRow, ScanStatus, SessionRow, TranscriptPreviewModal } from './HistoryBrowser'
import { AgentBadge, ProviderBadge } from './ProviderBadge'
import { assistantLabel } from '../lib/agentHistory'

// UnderstandingView.test.ts 와 같은 이유 — I18nProvider 의 효과는 renderToStaticMarkup 에서 돌지
// 않고 실제 window.api 도 없다. 훅을 갈아 끼우면 jsdom 없이 진짜 렌더를 볼 수 있다.
vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const project: ProjectSummary = {
  accountId: 'a1',
  projectPath: 'D:/work/astera',
  name: 'astera',
  updatedAt: '2026-08-31T01:00:00.000Z'
}

/** 펼친 직후의 한 프레임. 효과가 돌지 않으므로 세션 페이지는 아직 오지 않은 상태 그대로다 —
 *  이 결함이 사는 자리가 정확히 여기다. */
const renderExpanded = (): string =>
  renderToStaticMarkup(
    React.createElement(ProjectRow, {
      project,
      expanded: true,
      onToggle: () => {},
      accountId: '',
      refreshNonce: 0,
      scrollRootRef: { current: null },
      accountOf: () => undefined,
      agentColorOfEntry: () => undefined,
      isSeen: () => true,
      markSeen: () => {},
      onOpenPreview: () => {},
      onResume: () => {},
      onContextMenu: () => {}
    })
  )

describe('ProjectRow — 세션 목록을 기다리는 동안', () => {
  // 보고된 결함: 프로젝트를 펼치면 '세션 없음'이 잠깐 보였다가 목록으로 바뀐다. 빈 sessions 가
  // "아직 오지 않았다"와 "정말 없다" 둘 다를 뜻해서 생긴 일이다.
  it("첫 페이지가 오기 전에는 '세션 없음'을 쓰지 않는다", () => {
    expect(renderExpanded()).not.toContain('history.project.noSessions')
  })

  it('그 자리에 불러오는 중 표시를 세운다', () => {
    const html = renderExpanded()
    expect(html).toContain('history-loading')
    expect(html).toContain('loading-dots')
    expect(html).toContain('history.loading') // 글자가 없으므로 읽히는 이름은 aria-label 이 맡는다
  })
})

describe('ScanStatus — Codex 기록을 처음 훑는 동안', () => {
  it('훑는 중이면 진행 문구를 done/total 과 함께 세운다', () => {
    const html = renderToStaticMarkup(React.createElement(ScanStatus, { scan: { active: true, done: 12, total: 340 } }))
    expect(html).toContain('history.scan.codex')
    expect(html).toContain('12')
    expect(html).toContain('340')
    expect(html).toContain('role="status"')
  })

  it('끝났거나 소식이 없으면 아무것도 그리지 않는다', () => {
    expect(renderToStaticMarkup(React.createElement(ScanStatus, { scan: { active: false, done: 340, total: 340 } }))).toBe('')
    expect(renderToStaticMarkup(React.createElement(ScanStatus, { scan: null }))).toBe('')
  })
})

const claudeEntry: HistoryEntry = {
  id: 'a1:s1',
  accountId: 'a1',
  sessionId: 's1',
  projectPath: 'D:/work/astera',
  title: '쿠폰 오류',
  updatedAt: '2026-12-12T01:00:00.000Z',
  filePath: 'D:/x.jsonl',
  awaitingReply: false,
  rootUuid: null
}
const agentEntry: HistoryEntry = { ...claudeEntry, id: 'agent:antigravity:c1', accountId: 'agent:antigravity', filePath: '', agent: { kind: 'antigravity', store: 'agy', steps: 14 } }
const renderRow = (entry: HistoryEntry, agentColor?: string): string =>
  renderToStaticMarkup(React.createElement(SessionRow, { entry, account: undefined, agentColor, unread: false, onOpenPreview: () => {}, onResume: () => {} }))

describe('SessionRow', () => {
  // The person's rule: a row that existed before keeps its form. An agent row is a Claude/Codex row with the agent's logo
  // in the place of the account's badge and the colour of its registration in the account's dot: title, time, resume
  // button, the same tooltip. Grey while no registration is left to have a colour, as a Claude row with no account is.
  it('draws an agent row as a Claude/Codex row: its registration’s colour in the dot, its logo in the badge’s place', () => {
    const agentHtml = renderRow(agentEntry, '#22c55e')
    const agentLogo = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'antigravity' }))
    const ownDot = '<span class="color-dot" style="background:#22c55e"></span>'
    const dotAndBadge = '<span class="color-dot" style="background:#888"></span>' + renderToStaticMarkup(React.createElement(ProviderBadge, { provider: undefined }))
    expect(agentHtml).toContain(`<li class="session-row" title="${/title="([^"]*)"/.exec(agentHtml)?.[1] ?? ''}">${ownDot}${agentLogo}<span class="entry-title">`)
    expect(agentHtml.replace(ownDot + agentLogo, dotAndBadge)).toBe(renderRow(claudeEntry))
    expect(renderRow(agentEntry)).toContain(`<span class="color-dot" style="background:#888"></span>${agentLogo}`)
  })

  it('reads only the time in the row\'s meta and "<title> · <time>" in its tooltip, with no agent name or step count', () => {
    const sub = (h: string): string => /<span class="entry-sub">([^<]*)<\/span>/.exec(h)?.[1] ?? ''
    const tip = (h: string): string => /<li class="session-row" title="([^"]*)"/.exec(h)?.[1] ?? ''
    for (const e of [agentEntry, { ...agentEntry, agent: { kind: 'opencode' as const, store: 'opencode-v2' as const } }]) {
      const html = renderRow(e)
      expect(sub(html)).toBe(sub(renderRow(claudeEntry)))
      expect(tip(html)).toBe(tip(renderRow(claudeEntry)))
      expect(html).not.toContain('Antigravity ·')
      expect(html).not.toContain('OpenCode ·')
      expect(html).not.toContain('history.agent.steps')
    }
  })

  it('leaves a Claude row as it was, and draws each agent row with its own logo', () => {
    const html = renderRow(claudeEntry)
    expect(html).toContain('color-dot')
    expect(html).toContain('provider-badge claude')
    expect(renderRow(agentEntry)).toContain('provider-badge antigravity')
    expect(renderRow({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } })).toContain('provider-badge opencode')
  })
})

describe('TranscriptPreviewModal', () => {
  const preview = { entryId: 'a1:s1', messages: [{ role: 'user' as const, text: 'hi' }, { role: 'assistant' as const, text: 'PONG' }], truncated: false }
  const render = (speaker: string, p = preview): string =>
    renderToStaticMarkup(React.createElement(TranscriptPreviewModal, { preview: p, speaker, onClose: () => {} }))
  // The window as it was before the agents came: heading, the turns, one close button. Only the speaker's name follows the row.
  const before = (speaker: string): string =>
    '<div class="modal-backdrop"><div class="modal preview"><h2>history.entry.preview </h2><div class="preview-scroll">' +
    '<p class="msg user"><b>history.preview.me</b> hi</p>' +
    `<p class="msg assistant"><b>${speaker}</b> PONG</p>` +
    '</div><div class="row right"><button>common.close</button></div></div></div>'

  it('is the same window for an agent row as for a Claude or Codex row: no hint line and no continue button', () => {
    expect(render('Claude')).toBe(before('Claude'))
    expect(render('Antigravity')).toBe(before('Antigravity'))
    expect(render('OpenCode')).toBe(before('OpenCode'))
    expect(render('Antigravity')).not.toContain('modal-hint')
    expect(render('Antigravity')).not.toContain('primary')
  })

  it('names Codex for a Codex row, Claude for a Claude row and the agent for an agent row', () => {
    expect(render(assistantLabel(claudeEntry, 'codex'))).toContain('<b>Codex</b> PONG')
    expect(render(assistantLabel(claudeEntry, 'claude'))).toContain('<b>Claude</b> PONG')
    expect(render(assistantLabel(agentEntry, undefined))).toContain('<b>Antigravity</b> PONG')
  })

  it('keeps the truncated note in the heading', () => {
    expect(render('Claude', { ...preview, truncated: true })).toContain('<h2>history.entry.preview history.preview.truncated</h2>')
  })
})
