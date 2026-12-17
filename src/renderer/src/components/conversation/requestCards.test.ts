// The cards above the composer that ask the person for something (design A, 2026-12-17): the composer's own colours, one
// small dot for "waiting on you", a short question as the title, who asks at the right, and only Allow drawn as primary.
// A yellow card with two identical grey buttons is what this replaced: the app's global `button` rule beat the buttons'
// Tailwind variants, so the buttons here take the app's own classes, and the card's look is in styles.css.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { LANGS, t as translate, type Lang } from '../../../../core/i18n'
import type { ChatRequest } from '../../../../core/chat/types'

const mocks = vi.hoisted(() => ({ lang: 'ko' as string }))
vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: mocks.lang,
    t: (key: string, p?: Record<string, unknown>) => translate(mocks.lang as Lang, key as never, p as never),
    tm: (m: unknown) => String(m)
  })
}))

const { ChatRequestCard } = await import('./ChatRequestCard')
const { ExitedNotice } = await import('./PendingBanner')
const { scrollTopForCard } = await import('./RequestCardHead')
const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file: string): string => readFileSync(path.join(here, file), 'utf8')

const ALL = ['accept', 'acceptForSession', 'decline'] as const
const approval = (tool: string, lines: string[], decisions: readonly string[] = ALL): ChatRequest =>
  ({ id: 'r1', kind: 'approval', about: { tool, lines }, decisions }) as ChatRequest
const draw = (request: ChatRequest, props: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(React.createElement(ChatRequestCard, { sessionId: 's', request, provider: 'claude', ...props } as never))
const textOf = (html: string): string => html.replace(/<[^>]+>/g, '\n').replace(/\n+/g, '\n')
const buttonsOf = (html: string): { cls: string; text: string }[] =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].map((m) => ({ cls: /class="([^"]*)"/.exec(m[1]!)?.[1] ?? '', text: m[2]!.replace(/<[^>]+>/g, '') }))

const option = (label: string, description: string | null = null): Record<string, unknown> => ({ label, description })
const question = (...qs: { question: string; multiSelect?: boolean }[]): ChatRequest =>
  ({
    id: 'q1',
    kind: 'question',
    form: { questions: qs.map((q) => ({ header: 'HEAD', question: q.question, multiSelect: q.multiSelect === true, options: [option('한 장만', '가장 큰 것'), option('제한 없이')] })) }
  }) as unknown as ChatRequest

// Found with the real Copilot, which asked for two things in one turn: the second card took the first one's "answer on
// its way" with it, so its buttons stayed disabled and the turn could not go on
describe('a card that follows another', () => {
  const cardOf = (request: ChatRequest, sessionId = 's'): React.ReactElement =>
    ChatRequestCard({ sessionId, request, provider: 'claude' } as never) as React.ReactElement

  it('is a new card, whichever pane draws it, and the same request stays the same one', () => {
    for (const first of [approval('other', ['List agent accounts']), question({ question: '몇 장까지?' })]) {
      const next = { ...first, id: 'r2' } as ChatRequest
      expect(cardOf(first).key).not.toBeNull()
      expect(cardOf(next).key).not.toBe(cardOf(first).key)
      expect(cardOf({ ...first } as ChatRequest).key).toBe(cardOf(first).key)
      expect(cardOf(first, 'other').key).not.toBe(cardOf(first).key)
    }
  })
})

describe('the approval card', () => {
  it('asks by what the request would do, and never by the tool’s own word', () => {
    mocks.lang = 'ko'
    expect(textOf(draw(approval('edit', ['Create file', 'D:/w/a.ts'])))).toContain('\n파일을 바꿔도 될까요?\n')
    expect(textOf(draw(approval('Bash', ['npm test'])))).toContain('\n명령을 실행해도 될까요?\n')
    expect(textOf(draw(approval('other', ['Do it'])))).toContain('\n이 작업을 해도 될까요?\n')
    expect(textOf(draw(approval('mcp__x__y', ['{}'])))).toContain('\nmcp__x__y 도구를 써도 될까요?\n')
  })

  it('has a question of its own in every language', () => {
    for (const lang of LANGS) {
      mocks.lang = lang
      const titles = ['edit', 'Bash', 'read', 'delete', 'move', 'fetch', 'other'].map((tool) => /class="req-card-title">([^<]*)</.exec(draw(approval(tool, ['x'])))?.[1] ?? '')
      expect(new Set(titles).size).toBe(titles.length)
      for (const title of titles) expect(title).toMatch(/\?$/)
    }
    mocks.lang = 'ko'
  })

  it('says who asks with a logo: an agent’s name and mark, or the account of a Claude or Codex chat', () => {
    const agent = draw(approval('edit', ['x']), { agentName: '회사', agentId: 'github-copilot-cli', agentSession: true })
    expect(agent).toMatch(/class="req-card-who">.*provider-badge copilot.*회사/s)
    const claude = draw(approval('Bash', ['x']), { accountLabel: 'work' })
    expect(claude).toMatch(/class="req-card-who">.*provider-badge claude.*work/s)
    // No account known (a Runtime's chat): the CLI's name
    expect(draw(approval('shell', ['x']), { provider: 'codex' })).toMatch(/class="req-card-who">.*provider-badge codex.*Codex/s)
    // An agent not yet known has no mark, rather than Claude's
    expect(draw(approval('edit', ['x']), { agentName: '회사', agentSession: true })).not.toContain('provider-badge')
  })

  it('offers Deny, Always allow and Allow in that order, and draws only Allow as primary', () => {
    expect(buttonsOf(draw(approval('edit', ['x'])))).toEqual([
      { cls: 'quiet', text: '거절' },
      { cls: '', text: '이 세션에서는 항상 허용' },
      { cls: 'primary', text: '허용' }
    ])
    expect(buttonsOf(draw(approval('execute', ['x'], ['accept', 'decline']))).map((b) => b.text)).toEqual(['거절', '허용'])
    // Allowing for the whole session is never the one it points at
    expect(buttonsOf(draw(approval('edit', ['x'], ['acceptForSession', 'decline']))).some((b) => b.cls === 'primary')).toBe(false)
  })

  it('draws the command, what is said about it, and an edit’s lines apart', () => {
    const cmd = draw(approval('Bash', ['npm test', 'Run the suite']))
    expect(cmd).toContain('<span>npm test</span><span class="sub">Run the suite</span>')
    const edit = draw(approval('Edit', ['a.ts', '- a\n  b', '+ x']))
    expect(edit).toContain('<span class="del">- a\n  b</span><span class="add">+ x</span>')
  })
})

describe('the question card', () => {
  it('one question is the card’s title, said once', () => {
    const html = draw(question({ question: '어디까지 겹칠까요?' }), { accountLabel: 'work' })
    expect(html).toMatch(/class="req-card-title">어디까지 겹칠까요\?</)
    expect(textOf(html).split('어디까지 겹칠까요?')).toHaveLength(2)
    expect(html).toMatch(/class="req-card-who">.*work/s)
  })

  it('several questions are counted in the title and each asked above its own answers', () => {
    const html = draw(question({ question: '첫째?' }, { question: '둘째?', multiSelect: true }))
    expect(html).toMatch(/class="req-card-title">질문 2개에 답해 주세요</)
    expect(textOf(html)).toMatch(/첫째\?[^]*둘째\?/)
    expect(html).toContain('role="radiogroup" aria-label="첫째?"')
    expect(html).toContain('role="group" aria-label="둘째?"')
  })

  it('offers each answer with its description, a row to type one in, and one primary button', () => {
    const html = draw(question({ question: '어디까지?' }))
    expect(html.match(/role="radio"/g)).toHaveLength(2)
    expect(textOf(html)).toContain('한 장만\n가장 큰 것')
    expect(html).toContain('placeholder="직접 입력"')
    const buttons = buttonsOf(html)
    expect(buttons.at(-1)).toEqual({ cls: 'primary', text: '답변 보내기' })
    // Nothing is answered yet
    expect(html).toMatch(/<button[^>]*class="primary"[^>]*disabled=""|<button[^>]*disabled=""[^>]*class="primary"/)
  })
})

describe('an ended session’s notice', () => {
  it('is drawn as the same card, with its reason and its way back', () => {
    const html = renderToStaticMarkup(React.createElement(ExitedNotice, { exitCode: 1, reason: 'no such version', detail: 'tail', onRestart: () => {} }))
    expect(html).toContain('class="req-card"')
    expect(html).toContain('이 세션은 종료되었습니다 (코드 1)')
    expect(html).toContain('no such version')
    expect(buttonsOf(html)).toEqual([
      { cls: 'quiet', text: '자세히' },
      { cls: 'primary', text: '다시 시작' }
    ])
    // Over, not waiting: not the waiting dot
    expect(html).toContain('req-card-dot failed')
    expect(renderToStaticMarkup(React.createElement(ExitedNotice, { exitCode: null }))).toContain('req-card-dot ended')
  })
})

// The thread does not follow its end on its own (turnAnchor="top"), so a card that takes room above the composer covered the
// last thing the agent said: what the person decides by.
describe('a card that appears over the conversation', () => {
  it('keeps the end in view for a person who was at the end', () => {
    // 1359 is the furthest it scrolls once the 393px card and its gap are in; it was at 950, the end before that
    expect(scrollTopForCard({ scrollTop: 950, scrollHeight: 1959, clientHeight: 600 }, 393)).toBe(1359)
  })
  it('leaves a person reading further up where they are', () => {
    expect(scrollTopForCard({ scrollTop: 500, scrollHeight: 1959, clientHeight: 600 }, 393)).toBeNull()
  })
  it('does nothing where everything fits', () => {
    expect(scrollTopForCard({ scrollTop: 0, scrollHeight: 600, clientHeight: 600 }, 167)).toBeNull()
  })
})

describe('how the cards are styled', () => {
  it('none of them is a yellow panel any more', () => {
    for (const file of ['ChatRequestCard.tsx', 'QuestionCard.tsx', 'PendingBanner.tsx']) expect(read(file)).not.toContain('--warn-bg')
  })
  it('styles.css draws the card in the composer’s colours', () => {
    const css = read('../../styles.css')
    const rule = css.slice(css.indexOf('\n.req-card {'), css.indexOf('}', css.indexOf('\n.req-card {')))
    expect(rule).toContain('background: var(--panel)')
    expect(rule).toContain('border-radius: var(--radius-lg)')
  })
  it('the panes hand the card who asks', () => {
    expect(read('ConversationPane.tsx')).toMatch(/<ChatRequestCard[^>]*accountLabel=\{accountLabel\}/s)
    expect(read('RemoteConversationPane.tsx')).toMatch(/<ChatRequestCard[^>]*agentId=\{agentId\}/s)
    expect(read('AcpConversationPane.tsx')).toContain('agentId={agentId}')
    expect(read('../PaneGrid.tsx')).toContain('agentId={a.agentId}')
    expect(read('../PaneGrid.tsx')).toContain('accountLabel={accounts.find((a) => a.id === s.accountId)?.label}')
  })
})
