import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { HistoryEntry, ProjectSummary } from '../../../core/types'
import { ProjectRow, ScanStatus, SessionRow } from './HistoryBrowser'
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
const renderRow = (entry: HistoryEntry): string =>
  renderToStaticMarkup(React.createElement(SessionRow, { entry, account: undefined, unread: false, onOpenPreview: () => {}, onResume: () => {} }))

describe('SessionRow', () => {
  it('draws an agent row with its own logo alone, its name in the title and its step count after the time', () => {
    const html = renderRow(agentEntry)
    expect(html).toContain('provider-badge antigravity')
    expect(html).not.toContain('provider-badge claude')
    expect(html).not.toContain('color-dot')
    expect(html).toContain('Antigravity ·')
    expect(html).toContain(' · history.agent.steps {&quot;n&quot;:14}</span>')
  })

  // The approved mockup's row: "Antigravity · 10분 전 · 14단계"
  it('reads "<Agent> · <time> · <steps>" in the row\'s meta, and "<Agent> · <time>" with no steps', () => {
    const sub = (h: string): string => /<span class="entry-sub">([^<]*)<\/span>/.exec(h)?.[1] ?? ''
    expect(sub(renderRow(agentEntry))).toMatch(/^Antigravity · [^·]+ · history\.agent\.steps \{&quot;n&quot;:14\}$/)
    const oc = sub(renderRow({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } }))
    expect(oc).toMatch(/^OpenCode · [^·]+$/)
    expect(sub(renderRow(claudeEntry))).not.toContain('·')
  })

  it('names Codex for a Codex row and the agent for an agent row', () => {
    expect(assistantLabel(claudeEntry, 'codex')).toBe('Codex')
    expect(assistantLabel(agentEntry, undefined)).toBe('Antigravity')
  })

  it('leaves a Claude row as it was, and a row with no step count without one', () => {
    const html = renderRow(claudeEntry)
    expect(html).toContain('color-dot')
    expect(html).toContain('provider-badge claude')
    expect(html).not.toContain('history.agent.steps')
    expect(renderRow({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } })).not.toContain('history.agent.steps')
    expect(renderRow({ ...agentEntry, agent: { kind: 'opencode', store: 'opencode-v2' } })).toContain('provider-badge opencode')
  })
})
