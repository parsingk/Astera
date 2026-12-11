// How main hands text to an Antigravity or OpenCode session (an `agt_` terminal or an `acp_` chat) for the scheduler:
// through the Host's `agent-send`, which types only when the agent is free (release step 5). Main never types into one
// itself. Also the one rule that a write to a session main does not hold is an error, and the tap that turns the Host's
// `agent-terminal-state` pushes into the scheduler's busy, exit and re-arm.
import { isAcpSessionId } from '../core/acpSessions/ids'
import { scheduleConfigOf } from '../core/scheduler/rule'
import { agentTerminalBusy } from '../core/agentTerminals/busy'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import type { SessionState } from '../core/hooks/sessionState'
import type { SessionDriver, ForPerson } from '../core/sessions/sessionDriver'
import type { ScheduleConfig, ScheduleRule } from '../core/types'
import type { SchedulerCoordinator } from './scheduler'

export type AgentSendCode = 'NOT_FOUND' | 'SESSION_ENDED' | 'AGENT_BUSY' | 'EMPTY_TEXT' | 'HOST'

/** A send that did not happen. The scheduler reads `code`: a gone session ends the entry, anything else is a refusal. */
export class AgentSendError extends Error {
  /** `typed`: the text is already in the agent's input, only the Enter was withheld; sending it again would type it twice. */
  constructor(
    readonly code: AgentSendCode,
    message: string,
    readonly typed?: true,
    /** `AGENT_BUSY`: why nothing was typed (the Host's `details.reason`). */
    readonly reason?: string
  ) {
    super(message)
    this.name = 'AgentSendError'
  }
}

export const isAgentSessionId = (id: string): boolean => isAgentTerminalId(id) || isAcpSessionId(id)

const CODES: ReadonlySet<string> = new Set(['NOT_FOUND', 'SESSION_ENDED', 'AGENT_BUSY', 'EMPTY_TEXT'])

type AgentSendCall = (cmd: 'agent-send', args: { id: string; text: string; by: 'schedule' | 'slack' }) => Promise<{ status: number; body: unknown }>

/** `call` is main's route to the Host as the app (ipc.ts `hostAcpSessions`): `agent-send` answers the app only. A person's
 *  Slack reply sends `by: 'slack'`, a schedule's round `'schedule'`. Rejects with an AgentSendError unless the Host typed it. */
export function hostAgentDriver(call: AgentSendCall): SessionDriver {
  return {
    async deliver(id: string, text: string, by?: ForPerson): Promise<void> {
      let answer: { status: number; body: unknown }
      try {
        answer = await call('agent-send', { id, text, by: by?.person ? 'slack' : 'schedule' })
      } catch (e) {
        throw new AgentSendError('HOST', e instanceof Error ? e.message : String(e))
      }
      const body = typeof answer.body === 'object' && answer.body !== null ? (answer.body as Record<string, unknown>) : {}
      if (answer.status === 200 && body.ok === true) return
      const message = typeof body.error === 'string' ? body.error : `the Host answered ${answer.status}`
      const code = typeof body.code === 'string' && CODES.has(body.code) ? (body.code as AgentSendCode) : 'HOST'
      const details = typeof body.details === 'object' && body.details !== null ? (body.details as { reason?: unknown; typed?: unknown }) : null
      const why = code === 'AGENT_BUSY' && typeof details?.reason === 'string' ? details.reason : undefined
      throw new AgentSendError(code, `${message}${why !== undefined ? ` (${why})` : ''}`, details?.typed === true ? true : undefined, why)
    }
  }
}

/** The pty write the scheduler's driver uses for a session main holds. SessionManager.write returns silently for an id it
 *  does not know, which the driver read as "delivered": here it is an error. */
export function ptyWriteOrThrow(sessions: {
  isRunning(id: string): boolean
  write(id: string, data: string, by?: ForPerson): void
}): (id: string, data: string, by?: ForPerson) => void {
  return (id, data, by) => {
    if (!sessions.isRunning(id)) throw new AgentSendError('NOT_FOUND', `no running session: ${id}`)
    sessions.write(id, data, by)
  }
}

/** One Host push about an agent session, into the scheduler: busy while the agent is not free (agentTerminalBusy: unknown and
 *  any prompt count as busy), the entry ended when the session is not alive, and, for an alive session with no entry and a
 *  saved schedule, the entry made again. That one rule re-arms after an app start (the greeted snapshot), a Host restart and a
 *  resume. */
export function agentScheduleTap(d: {
  scheduler: Pick<SchedulerCoordinator, 'handleBusy' | 'handleExit' | 'registerAgent' | 'stateOf'>
  savedConfig(id: string): ScheduleConfig | null
}): (m: { id: string; state: string; prompt: string | null; alive: boolean }, kind: 'terminal' | 'chat') => void {
  return (m, kind) => {
    if (!m.alive) {
      d.scheduler.handleExit({ sessionId: m.id })
      return
    }
    if (d.scheduler.stateOf(m.id) === null) {
      const saved = d.savedConfig(m.id)
      if (saved === null) return
      d.scheduler.registerAgent(m.id, saved, kind)
    }
    const busy = agentTerminalBusy({ alive: true, state: m.state as SessionState, prompt: m.prompt as 'permission' | 'question' | null })
    d.scheduler.handleBusy(m.id, busy ?? true)
  }
}

/** The Host's `acp-session-state` push, narrowed (never trust the wire), or null for anything else. */
export interface AcpSessionState {
  id: string
  status: 'idle' | 'working' | 'waiting' | 'ended'
  prompt: 'permission' | null
  restartOf?: string
}

export function acpSessionStateOf(m: unknown): AcpSessionState | null {
  if (typeof m !== 'object' || m === null) return null
  const v = m as Record<string, unknown>
  if (v.t !== 'acp-session-state' || typeof v.id !== 'string' || !isAcpSessionId(v.id)) return null
  if (v.status !== 'idle' && v.status !== 'working' && v.status !== 'waiting' && v.status !== 'ended') return null
  if (v.prompt !== 'permission' && v.prompt !== null) return null
  if (v.restartOf !== undefined && (typeof v.restartOf !== 'string' || !isAcpSessionId(v.restartOf))) return null
  return { id: v.id, status: v.status, prompt: v.prompt, ...(v.restartOf !== undefined ? { restartOf: v.restartOf } : {}) }
}

/** The app's reader of `acp-session-state`: keeps the last state main heard of each live `acp_` session (what a schedule made
 *  afterwards starts from, `registerAgentSchedule`'s `lastState`), moves a schedule to the session that is a checkpoint
 *  restart of its session, and feeds the scheduler through the same tap as an `agt_` session's, as a chat. */
export function createAcpScheduleFeed(d: {
  scheduler: Pick<SchedulerCoordinator, 'handleBusy' | 'handleExit' | 'registerAgent' | 'stateOf' | 'rekey' | 'relearn'>
  savedConfig(id: string): ScheduleConfig | null
  saveConfig(id: string, config: ScheduleConfig): void
  deleteConfig(id: string): void
}): { pushed(m: unknown): void; stateOf(id: string): { state: string; prompt: string | null; alive: boolean } | null } {
  const tap = agentScheduleTap({ scheduler: d.scheduler, savedConfig: d.savedConfig })
  const last = new Map<string, { state: string; prompt: string | null; alive: boolean }>()
  return {
    pushed: (m) => {
      const s = acpSessionStateOf(m)
      if (s === null) return
      // The restarted session takes the schedule of the one it replaces, first: that one is closed before the restart, so its
      // entry has usually ended already (the saved schedule stays), and the tap below arms the new id from what is saved.
      if (s.restartOf !== undefined && s.status !== 'ended') {
        if (d.scheduler.stateOf(s.restartOf) !== null) {
          // A live entry: rekey moves it, and relearn moves its persistence key (deletes the old key, saves the new one),
          // so a later disable of the new id deletes what is saved.
          d.scheduler.rekey(s.restartOf, s.id)
          d.scheduler.relearn(s.id, s.id)
        } else {
          const saved = d.savedConfig(s.restartOf)
          if (saved !== null && d.savedConfig(s.id) === null) {
            d.saveConfig(s.id, saved)
            d.deleteConfig(s.restartOf)
          }
        }
      }
      const alive = s.status !== 'ended'
      // Working is working; idle and waiting are the agent waiting for input (its prompt tells which); ended is unknown.
      const state = s.status === 'working' ? 'working' : alive ? 'waiting' : 'unknown'
      const now = { state, prompt: s.prompt, alive }
      if (alive) last.set(s.id, now)
      else last.delete(s.id)
      tap({ id: s.id, ...now }, 'chat')
    },
    stateOf: (id) => {
      const s = last.get(id)
      return s ? { ...s } : null
    }
  }
}

/** The `scheduler.registerAgent` IPC's body. False for a config that is not valid, a kind that is not terminal or chat, or an id
 *  of the other kind. A new entry starts busy, and `lastState` (what main last heard of the session) seeds it: agents push only
 *  on a change, so without this a schedule made after the last push would wait for a push that never comes. `lastState` is the
 *  seam for `acp_`: pass that kind's own state store. No known state leaves the entry busy. */
export function registerAgentSchedule(
  d: {
    scheduler: Pick<SchedulerCoordinator, 'registerAgent' | 'handleBusy'>
    lastState(id: string, kind: 'terminal' | 'chat'): { state: string; prompt: string | null; alive: boolean } | null
  },
  id: unknown,
  schedule: unknown,
  kind: unknown
): boolean {
  if (typeof id !== 'string' || (kind !== 'terminal' && kind !== 'chat')) return false
  if (!(kind === 'terminal' ? isAgentTerminalId(id) : isAcpSessionId(id))) return false
  const s = schedule as { rule?: ScheduleRule | null; command?: unknown } | null
  const config = scheduleConfigOf(s?.rule ?? null, typeof s?.command === 'string' ? s.command : '')
  if (config === null) return false
  d.scheduler.registerAgent(id, config, kind)
  const last = d.lastState(id, kind)
  if (last?.alive) {
    d.scheduler.handleBusy(id, agentTerminalBusy({ alive: true, state: last.state as SessionState, prompt: last.prompt as 'permission' | 'question' | null }) ?? true)
  }
  return true
}
