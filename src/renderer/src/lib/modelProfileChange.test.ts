// What the app says when a session reopened on its conversation finds its model profile changed (model profiles design
// 3.5, Task 7): the Host's 409 MODEL_PROFILE_CHANGED read, the person asked in Astera's own confirm with Cancel focused,
// and the request sent once more with `acceptModelChange` when they agree. The words name the models, the addresses and
// the profile, never a revision.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { ModelBindingChange } from '../../../core/modelProfiles/types'
import { settle, subscribe, type PendingConfirm } from './confirm'
import { confirmModelChange, modelChangeDetailsOf, modelChangeText, sendAcceptingModelChange, type ModelChangeDetails } from './modelProfileChange'
import { modelProfileRefusalMessage } from './modelProfilesText'
import { acpRefusalMessage } from './acpSessions'

const t = (key: MessageKey, params?: MessageParams): string => translate('ko', key, params)
const HERE = 'http://127.0.0.1:11434'
const THERE = 'http://10.0.0.5:11434'
const changed = (from: { modelId: string; baseUrl: string }, to: { modelId: string; baseUrl: string }): ModelBindingChange => ({ kind: 'changed', name: 'GPT OSS', from, to })
const MODEL: ModelBindingChange = changed({ modelId: 'gpt-oss:20b', baseUrl: HERE }, { modelId: 'qwen3:4b', baseUrl: HERE })
const ADDRESS: ModelBindingChange = changed({ modelId: 'gpt-oss:20b', baseUrl: HERE }, { modelId: 'gpt-oss:20b', baseUrl: THERE })
const GONE: ModelBindingChange = { kind: 'gone', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: HERE } }
const refused = (details: ModelChangeDetails) => ({ status: 409, body: { error: 'model profile GPT OSS changed', code: 'MODEL_PROFILE_CHANGED', details } })

let unsubscribe: (() => void) | null = null
afterEach(() => {
  unsubscribe?.()
  unsubscribe = null
  settle(false)
})

/** The confirm the store holds once `confirmModelChange` asked, answered `ok`. */
async function asked(details: ModelChangeDetails, ok: boolean): Promise<{ request: PendingConfirm; answer: boolean }> {
  let request: PendingConfirm | null = null
  unsubscribe = subscribe((p) => {
    if (p !== null) request = p
  })
  const answer = confirmModelChange(details, t)
  expect(request).not.toBeNull()
  settle(ok)
  return { request: request!, answer: await answer }
}

describe('modelChangeDetailsOf', () => {
  it('reads a 409 MODEL_PROFILE_CHANGED whose details are whole, and nothing else', () => {
    const details = { change: MODEL, terminalKeepsLast: true }
    expect(modelChangeDetailsOf(refused(details))).toEqual(details)
    expect(modelChangeDetailsOf(refused({ change: GONE, terminalKeepsLast: false }))).toEqual({ change: GONE, terminalKeepsLast: false })
    expect(modelChangeDetailsOf({ status: 409, body: { error: 'x', code: 'BUSY' } })).toBeNull()
    expect(modelChangeDetailsOf({ status: 200, body: { code: 'MODEL_PROFILE_CHANGED', details } })).toBeNull()
    expect(modelChangeDetailsOf({ status: 409, body: { code: 'MODEL_PROFILE_CHANGED' } })).toBeNull()
    expect(modelChangeDetailsOf({ status: 409, body: { code: 'MODEL_PROFILE_CHANGED', details: { change: { kind: 'changed', name: 'x' }, terminalKeepsLast: true } } })).toBeNull()
    expect(modelChangeDetailsOf({ status: 409, body: null })).toBeNull()
  })
})

describe('confirmModelChange', () => {
  it('a model that changed: the models and the profile by name, and "{model}로 이어 가기", with Cancel focused', async () => {
    const { request, answer } = await asked({ change: MODEL, terminalKeepsLast: false }, true)
    expect(answer).toBe(true)
    expect(request.title).toBe('모델 프로필이 바뀌었습니다')
    expect(request.body).toBe("이 대화는 gpt-oss:20b로 시작했는데, 그 뒤에 'GPT OSS' 프로필의 모델이 qwen3:4b로 바뀌었습니다. 이어 가면 대화 중간부터 qwen3:4b가 답합니다.")
    expect(request.confirmLabel).toBe('qwen3:4b로 이어 가기')
    expect(request.cancelFocus).toBe(true)
  })

  it('a 2.x terminal keeps its last model: it says so and how to change it, and its confirm is "이어 가기"', async () => {
    const { request } = await asked({ change: MODEL, terminalKeepsLast: true }, true)
    expect(request.body).toBe('이 터미널 대화는 마지막에 쓰던 gpt-oss:20b로 이어집니다. qwen3:4b로 바꾸려면 터미널에서 /models로 고르세요.')
    expect(request.confirmLabel).toBe('이어 가기')
  })

  it('an address that changed names both addresses; on a 2.x terminal it adds that the model may not be there', async () => {
    const plain = modelChangeText({ change: ADDRESS, terminalKeepsLast: false }, t)
    expect(plain.body).toBe(`이 대화는 ${HERE} 주소의 Ollama로 시작했는데, 그 뒤에 'GPT OSS' 프로필의 주소가 ${THERE}로 바뀌었습니다.`)
    expect(plain.confirmLabel).toBe('gpt-oss:20b로 이어 가기')
    const terminal = modelChangeText({ change: ADDRESS, terminalKeepsLast: true }, t)
    expect(terminal.body).toBe(`이 대화는 ${HERE} 주소의 Ollama로 시작했는데, 그 뒤에 'GPT OSS' 프로필의 주소가 ${THERE}로 바뀌었습니다.\n\n바뀐 주소의 Ollama에 gpt-oss:20b가 없으면 이어 가도 답하지 않을 수 있습니다.`)
  })

  it('a model and an address that both changed say both', () => {
    const both = modelChangeText({ change: changed({ modelId: 'gpt-oss:20b', baseUrl: HERE }, { modelId: 'qwen3:4b', baseUrl: THERE }), terminalKeepsLast: false }, t)
    expect(both.body).toBe(
      `이 대화는 gpt-oss:20b로 시작했는데, 그 뒤에 'GPT OSS' 프로필의 모델이 qwen3:4b로 바뀌었습니다. 이어 가면 대화 중간부터 qwen3:4b가 답합니다.\n\n이 대화는 ${HERE} 주소의 Ollama로 시작했는데, 그 뒤에 'GPT OSS' 프로필의 주소가 ${THERE}로 바뀌었습니다.`
    )
  })

  it('a profile that is gone: it says so, and its confirm goes on with OpenCode’s own settings; Cancel answers false', async () => {
    const { request, answer } = await asked({ change: GONE, terminalKeepsLast: true }, false)
    expect(answer).toBe(false)
    expect(request.body).toBe("이 대화를 시작한 'GPT OSS' 프로필이 보관되었거나 없어졌습니다.")
    expect(request.confirmLabel).toBe('OpenCode 설정 그대로 이어 가기')
    expect(request.cancelFocus).toBe(true)
  })

  it('never shows a revision, in any language', () => {
    for (const lang of ['ko', 'en', 'ja', 'es'] as const)
      for (const change of [MODEL, ADDRESS, GONE])
        for (const terminalKeepsLast of [false, true]) {
          const text = modelChangeText({ change, terminalKeepsLast }, (key, params) => translate(lang, key, params))
          expect(JSON.stringify(text), lang).not.toMatch(/revision|revisión|リビジョン|판|\{\w+\}/i)
        }
  })
})

describe('a MODEL_PROFILE_CHANGED no one was asked about', () => {
  it('is said as the change, in the words of any refusal of an agent session', () => {
    const r = refused({ change: MODEL, terminalKeepsLast: false })
    expect(modelProfileRefusalMessage(r, 'qwen3:4b')).toEqual({ key: 'modelProfiles.changed.title' })
    expect(acpRefusalMessage(r, { agent: 'OpenCode' })).toEqual({ key: 'modelProfiles.changed.title' })
  })
})

describe('sendAcceptingModelChange', () => {
  const row = { status: 200, body: { id: 'agt_0123456789ab' } }

  it('sends once when nothing changed, and asks no one', async () => {
    const send = vi.fn(async () => row)
    const confirm = vi.fn(async () => true)
    expect(await sendAcceptingModelChange(send, confirm)).toEqual(row)
    expect(send.mock.calls).toEqual([[{}]])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('on MODEL_PROFILE_CHANGED asks, and on yes sends once more with acceptModelChange', async () => {
    const details = { change: MODEL, terminalKeepsLast: true }
    const send = vi.fn(async (extra: { acceptModelChange?: true }) => (extra.acceptModelChange === true ? row : refused(details)))
    const confirm = vi.fn(async () => true)
    expect(await sendAcceptingModelChange(send, confirm)).toEqual(row)
    expect(confirm.mock.calls).toEqual([[details]])
    expect(send.mock.calls).toEqual([[{}], [{ acceptModelChange: true }]])
  })

  it('on no it is canceled, and nothing more is sent', async () => {
    const send = vi.fn(async () => refused({ change: GONE, terminalKeepsLast: false }))
    expect(await sendAcceptingModelChange(send, async () => false)).toBe('canceled')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('with no one to ask, the refusal is the answer', async () => {
    const r = refused({ change: MODEL, terminalKeepsLast: false })
    const send = vi.fn(async () => r)
    expect(await sendAcceptingModelChange(send, undefined)).toEqual(r)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a second answer is taken as it comes: it is never asked twice', async () => {
    const details = { change: MODEL, terminalKeepsLast: false }
    const send = vi.fn(async () => refused(details))
    const confirm = vi.fn(async () => true)
    expect(await sendAcceptingModelChange(send, confirm)).toEqual(refused(details))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(2)
  })
})

// The screens that reopen a conversation ask through confirmModelChange: the chat pane's resume and checkpoint (its own
// `act`), the terminal pane's resume and History's open (the lib functions above, handed the confirm). Guarded by their
// text, as the panes' other wiring is.
describe('the screens that reopen a conversation', () => {
  const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

  it("the chat pane's resume and checkpoint ask, and a cancel says nothing and offers no restart", () => {
    const pane = read('../components/conversation/AcpConversationPane.tsx')
    expect(pane).toContain('sendAcceptingModelChange(send, (d) => confirmModelChange(d, t))')
    expect(pane).toContain('act("sessions-resume", {}, { askModelChange: true })')
    expect(pane).toContain('act("sessions-resume", { checkpoint: true }, { askModelChange: true })')
    expect(pane).toMatch(/if \(r === "canceled"\) return "canceled";/)
    expect(pane).toContain('if (r === null) setResumeFailed(true);')
  })

  it("the terminal pane's resume and History's open hand the confirm on", () => {
    const terminal = read('../components/AgentTerminalPane.tsx')
    expect(terminal).toContain('resumeAgentTerminal(localAcpCall(tab.route), tab, (d) => confirmModelChange(d, t))')
    const history = read('../components/ResumeDialog.tsx')
    expect(history.match(/\(d\) => confirmModelChange\(d, t\)/g)).toHaveLength(2)
    expect(history).toContain("if ('canceled' in r) return")
  })
})
