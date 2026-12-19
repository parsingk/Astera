import { describe, it, expect, vi, beforeEach } from 'vitest'
import { isValidElement } from 'react'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { PluginsCallAnswer } from '../../../core/types'
import type { ConfirmRequest } from '../lib/confirm'

const asked: ConfirmRequest[] = []
let answer = true
vi.mock('../lib/confirm', () => ({
  confirmModal: async (r: ConfirmRequest) => (asked.push(r), answer),
  confirmModalWithChoices: async () => ({ ok: false, checked: [] })
}))

const { endingSessionsFirst } = await import('./installFlow')
const ko = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)

const SESSIONS = [{ id: 'acp_1', title: 'Mock Agent 대화', kind: 'chat' as const, agent: '@acme/mock:mock' }]
const refused = (busy: string[] = []): PluginsCallAnswer => ({ ok: false, code: 'PLUGIN_AGENT_IN_USE', message: 'x', inUse: { sessions: SESSIONS, busy } })
const DIALOG = { title: 'Mock 플러그인 끄기', body: 'BODY', action: 'disable' as const }

// Provider plugin SDK §8: a turn off or an update the Host refused because the plugin's agents are in use asks once, in the
// approved mockup's dialog, to end their chats and terminals first, and runs again with endSessions
describe('endingSessionsFirst', () => {
  beforeEach(() => {
    asked.length = 0
    answer = true
  })

  it('asks nothing of a change the Host made', async () => {
    const run = vi.fn(async (): Promise<PluginsCallAnswer> => ({ ok: true, body: {} }))
    expect(await endingSessionsFirst(DIALOG, ko, run)).toEqual({ ok: true, body: {} })
    expect(run.mock.calls).toEqual([[]])
    expect(asked).toEqual([])
  })

  it('lists the sessions with their badges and, once the person agrees, runs it again ending them first', async () => {
    const run = vi.fn(async (ends?: { endSessions: true }): Promise<PluginsCallAnswer> => (ends ? { ok: true, body: { changed: true } } : refused()))
    expect(await endingSessionsFirst(DIALOG, ko, run)).toEqual({ ok: true, body: { changed: true } })
    expect(run.mock.calls).toEqual([[], [{ endSessions: true }]])
    expect(asked).toHaveLength(1)
    const [r] = asked
    expect([r.title, r.body, r.confirmLabel]).toEqual(['Mock 플러그인 끄기', 'BODY', '세션 끝내고 끄기'])
    expect(r.notice?.title).toBe('이 플러그인의 에이전트로 세션 1개가 돌고 있습니다')
    expect(r.notice?.items.map((i) => [i.label, i.meta])).toEqual([['Mock Agent 대화', '대화']])
    const icon = r.notice?.items[0].icon
    expect(isValidElement(icon) && (icon.props as { agentId?: string; kind?: string })).toEqual({ kind: 'plugin', agentId: '@acme/mock:mock' })
    expect(r.notice?.note).toBe('끄려면 먼저 끝내야 합니다. 끝내면 대화 기록은 남습니다.')
  })

  it('answers as cancelled when the person keeps the sessions, running nothing more', async () => {
    answer = false
    const run = vi.fn(async (): Promise<PluginsCallAnswer> => refused())
    expect(await endingSessionsFirst(DIALOG, ko, run)).toMatchObject({ ok: false, cancelled: true })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('asks nothing while an agent of it works on a Task, whose refusal says to wait', async () => {
    const run = vi.fn(async (): Promise<PluginsCallAnswer> => refused(['Fix the login']))
    expect(await endingSessionsFirst(DIALOG, ko, run)).toEqual(refused(['Fix the login']))
    expect(asked).toEqual([])
  })
})
