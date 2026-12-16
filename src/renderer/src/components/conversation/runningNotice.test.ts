// While an answer is on its way the chat has to look alive (2026-12-17). An agent chat showed nothing for up to two seconds
// after Enter, and then the still word "running"; a Claude or Codex chat showed one small dot. Both now draw the app's own
// three dots, say what the wait is, and count it.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { t as translate } from '../../../../core/i18n'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (k: string, p?: Record<string, string>) => translate('ko', k as never, p), tm: (m: unknown) => String(m) })
}))

const { RunningNotice } = await import('./PendingBanner')
const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file: string): string => readFileSync(path.join(here, file), 'utf8')
const draw = (props: Record<string, unknown>): string => renderToStaticMarkup(React.createElement(RunningNotice, props as never))

describe('the mark at the end of the output', () => {
  it('moves, says what the wait is, and counts it', () => {
    const html = draw({ tool: false })
    expect(html).toContain('class="loading-dots"')
    expect(html).toContain('생각 중')
    expect(html).toContain('0:00')
    expect(draw({ tool: true })).toContain('실행 중')
  })

  it('a screen reader hears the word and not every second', () => {
    const html = draw({ tool: false })
    expect(html).toContain('role="status"')
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>0:00</)
  })

  it('carries the stop only where the composer has none', () => {
    expect(draw({ tool: false, onStop: () => undefined })).toContain('중단 (Esc)')
    expect(draw({ tool: false })).not.toContain('<button')
  })
})

describe('the panes draw it', () => {
  const remote = read('RemoteConversationPane.tsx')
  const acp = read('AcpConversationPane.tsx')
  const local = read('ConversationPane.tsx')

  it('an agent chat shows the sent words and the mark from Enter on, not from the next read', () => {
    const onNew = remote.slice(remote.indexOf('const onNew = useCallback('), remote.indexOf('const answer = useMemo('))
    expect(onNew.indexOf('echoSend(')).toBeGreaterThan(0)
    expect(onNew.indexOf('echoSend(')).toBeLessThan(onNew.indexOf('run("sessions-send"'))
    expect(onNew.indexOf('setSending(true)')).toBeLessThan(onNew.indexOf('run("sessions-send"'))
    expect(remote).toContain('show: sending || status === "working"')
    // the read that follows the send, not one already on its way, is what may take the mark down
    expect(onNew).toContain('pollRef.current?.now()')
  })

  // A session the Host no longer has answers neither the send nor the facts: the mark would count for ever
  it('a refused send takes its copy and the mark back, and facts that cannot be read do not keep the mark', () => {
    expect(remote).toMatch(/if \(r\?\.status !== 200 [^\n]*dropPending\(/)
    expect(remote).toContain('if (r?.status !== 200 && nth === sendsRef.current.asked) setSending(false);')
    const tick = remote.slice(remote.indexOf('const tick = async'), remote.indexOf('pollEvery(tick'))
    expect(tick).toMatch(/\n      if \(taken === sendsRef\.current\.asked\) setSending\(false\);/)
  })

  it('a chat on this computer is read faster while it is answered; a paired Runtime keeps its pace', () => {
    expect(remote).toContain('LIVE_CHAT_POLL_MS')
    expect(acp).toContain('live={!remote}')
  })

  it('the head row takes its facts from the pane’s own read', () => {
    expect(acp).toContain('onFacts={')
    expect(acp).not.toContain('pollEvery(')
  })

  it('all three kinds of chat use the one mark, and name a running tool by the conversation', () => {
    for (const src of [remote, local]) {
      expect(src).toContain('<RunningNotice')
      expect(src).toContain('isToolRunning(turns)')
    }
  })
})

describe('the space before the answer', () => {
  it('a turn with nothing in it yet takes no room between the sent words and the mark', () => {
    const thread = readFileSync(path.join(here, '../assistant-ui/elements/thread.aui.tsx'), 'utf8')
    expect(thread).toContain('s.message.content.length === 0')
  })

  // assistant-ui puts the words just sent at the top of the view by an empty block after the last message. The mark came
  // after that block, so from the second message on it stood down by the composer, far from the words it answers.
  it('the mark comes before the block that holds the sent words at the top', () => {
    const thread = readFileSync(path.join(here, '../assistant-ui/elements/thread.aui.tsx'), 'utf8')
    const group = thread.slice(thread.indexOf('data-slot="aui_message-group"'), thread.indexOf('<ThreadPrimitive.Messages>'))
    expect(group).toContain('[&>[data-aui-top-anchor-reserve]]:order-last')
  })

  it('an answer being written has no second mark at the end of its words', () => {
    expect(readFileSync(path.join(here, '../assistant-ui/elements/markdown-text.tsx'), 'utf8')).not.toMatch(/^import .*dot\.css/m)
  })
})
