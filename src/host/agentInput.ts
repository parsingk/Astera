// The Host's one input path into agent sessions for the scheduler, Slack (release step 5), the app's browser send
// (release step 7, a person's, as a Slack reply is) and the limit resume (release step 9). An Enter at a confirm
// prompt approves it, so nothing is typed unless the agent is free right now (agentTerminalBusy: alive, waiting, no
// prompt; working, a prompt, an unread state and a gone session all refuse), and the Enter is not sent when a prompt
// opened while the text was being drawn. An `acp_` chat session takes the text as one structured prompt through its
// manager, which refuses unless it is ready (so a permission card can never be answered by it).
import { agentTerminalBusy } from '../core/agentTerminals/busy'
import type { SessionState } from '../core/hooks/sessionState'
import { untilEnter } from '../core/sessions/sessionDriver'
import { agentInputText, type AgentInput, type AgentInputBy, type AgentInputResult } from '../core/sessions/agentInput'
import type { AcpSessionManager } from './acpSessions'

/** `resendsEnter`: its input box can let an Enter go by while it gets ready (DeepSeek's dsh-tui, as Orca found). */
type Turn = { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null; resendsEnter?: true }

/** How often, and for how long, such an Enter is given again while the agent's state has not moved since the first. */
const ENTER_AGAIN_MS = 1000
const ENTER_AGAIN_TIMES = 30

const busyReason = (t: Turn): 'working' | 'prompt' | 'unknown' =>
  t.prompt !== null ? 'prompt' : t.state === 'working' ? 'working' : 'unknown'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function createAgentInput(d: {
  /** `since`: a state that has not moved since then reads unknown. */
  agentTurn(id: string, since?: number): Turn | null
  agentPty(id: string): string | null
  write(pty: string, data: string, by?: { person: true }): void
  lastOutput(pty: string): number | null
  acp(): Pick<AcpSessionManager, 'has' | 'send' | 'record'> | null
  wait?: (ms: number) => Promise<void>
  now?: () => number
}): AgentInput {
  const now = d.now ?? Date.now
  // One delivery at a time per session: the text and its Enter are two writes with a wait between them.
  const queues = new Map<string, Promise<unknown>>()
  const serial = <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const prev = queues.get(id)
    const p = prev ? prev.then(run) : run()
    const settled = p.catch(() => {})
    queues.set(id, settled)
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id)
    })
    return p
  }

  const toAcp = async (acp: Pick<AcpSessionManager, 'send' | 'record'>, id: string, text: string): Promise<AgentInputResult> => {
    try {
      await acp.send(id, text)
      return { ok: true }
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (code === 'BUSY') {
        // The manager refuses any lifecycle but ready; one with no agent behind it is an ended chat, a starting one is not
        const lifecycle = acp.record(id)?.lifecycle
        if (lifecycle === 'closing' || lifecycle === 'closed' || lifecycle === 'failed' || lifecycle === 'disconnected') return { ok: false, code: 'ENDED' }
        return { ok: false, code: 'BUSY', reason: 'not-ready' }
      }
      if (code === 'NOT_FOUND') return { ok: false, code: 'NOT_FOUND' }
      throw e
    }
  }

  const toTerminal = async (id: string, text: string, by: AgentInputBy): Promise<AgentInputResult> => {
    const before = d.agentTurn(id)
    if (before === null) return { ok: false, code: 'NOT_FOUND' }
    if (!before.alive) return { ok: false, code: 'ENDED' }
    if (agentTerminalBusy(before)) return { ok: false, code: 'BUSY', reason: busyReason(before) }
    const pty = d.agentPty(id)
    if (pty === null) return { ok: false, code: 'ENDED' }
    // A Slack reply and the app's send are a person's typing; a schedule's round is not, nor the limit's continue
    const person = by === 'slack' || by === 'person' ? ({ person: true } as const) : undefined
    const wroteAt = now()
    d.write(pty, text, person)
    await untilEnter({
      wroteAt,
      now,
      wait: d.wait,
      outputAfter: () => {
        const last = d.lastOutput(pty)
        return last !== null && last >= wroteAt ? last : null
      }
    })
    // The agent may have opened a prompt, started working, or gone unreadable while the text was being drawn: Enter needs the
    // same known-free verdict as the paste did, since an Enter at a prompt approves it.
    const after = d.agentTurn(id)
    if (after === null || !after.alive) return { ok: false, code: 'ENDED', typed: true }
    if (agentTerminalBusy(after)) return { ok: false, code: 'BUSY', reason: busyReason(after), typed: true }
    const enteredAt = now()
    d.write(pty, '\r', person)
    if (after.resendsEnter === true) {
      // Unmoved since the Enter is the state it was free in, no prompt opened meanwhile, so another Enter answers nothing
      for (let i = 0; i < ENTER_AGAIN_TIMES; i++) {
        await (d.wait ?? sleep)(ENTER_AGAIN_MS)
        const t = d.agentTurn(id, enteredAt)
        if (t === null || !t.alive || t.state !== 'unknown') break
        d.write(pty, '\r', person)
      }
    }
    return { ok: true }
  }

  return {
    deliver(id, text, by) {
      if (agentInputText(text) === '') return Promise.resolve({ ok: false, code: 'EMPTY' })
      return serial(id, async () => {
        const acp = d.acp()
        if (acp?.has(id)) return toAcp(acp, id, text)
        return toTerminal(id, agentInputText(text), by)
      })
    }
  }
}
