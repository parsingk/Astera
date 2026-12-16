// What decides how an ACP session that lost its agent comes back (S5 Task 10, spec 4.5, 10.2, UA-21 to UA-23).
//
// - **Native resume** (session/resume, else session/load) continues the agent's own conversation, so it is allowed only
//   with the binding the session was started with: before anything is spawned, the same `ext_` registration with the
//   same command and args (its own values, never the resolved spawn), the same local runtime and the same folder
//   (bindingMismatch); once the new process answers initialize, the same agent name and version, compared as they were
//   kept, redacted and cut (handshakeMismatch, run as the connection's checkHandshake, before any session/* request).
//   A resume never goes on with another agent's conversation: a mismatch refuses it (BindingRefused) and points to the
//   checkpoint restart.
// - **Checkpoint restart** starts a NEW session and sends it a briefing made from the old one's journal: the handover a
//   tab resume formats (checkpointBriefing). Nothing of the old agent's state is assumed.
// Pure functions: the manager (acpSessions.ts) does the reading, spawning and journaling.
import type { HandshakeFacts } from '../core/acp/handshake'
import { redactAgentText } from '../core/acp/shared'
import type { AcpBinding } from '../core/acpSessions/registry'
import { resumeInputOf } from '../core/acpSessions/conversation'
import type { ConvTurn } from '../core/history/convTypes'
import { formatTabResume, type TabResumeInput } from '../core/orchestration/tabResume'
import type { ExternalReviewer } from '../core/settings/externalReviewers'

export type BindingMismatch = 'instance' | 'command' | 'args' | 'runtime' | 'agent-name' | 'agent-version'

/** A native resume refused because the session was started with another `field`: 409 BINDING_MISMATCH. */
export class BindingRefused extends Error {
  readonly code = 'BINDING_MISMATCH'
  constructor(public field: BindingMismatch) {
    super(`the session was started with another ${field}; native resume is refused. Use sessions resume --checkpoint for a new session from this one's record`)
    this.name = 'BindingRefused'
  }
}

/** What a resume answers when the agent, as the record last knew it, offers neither way back: 409 UNSUPPORTED_CAPABILITY. */
export const UNSUPPORTED_RESUME = "the agent offers neither session/resume nor session/load: use sessions resume --checkpoint for a new session from this one's record"

/** The deadline of a session/load, which replays the whole conversation before it answers (carried from Task 3: the
 *  connection's 60 s open deadline covers the whole replay). With initialize's 120 s it stays within the CLI's five
 *  minute wait for an answer. */
export const ACP_LOAD_OPEN_MS = 3 * 60_000

const NAME_MAX = 100
const TITLE_MAX = 300
const OPTIONS_MAX = 20

/** The handshake as it is journaled and kept: the agent's own words redacted and cut. The binding's agent name and
 *  version are these, so a later handshake is compared through it too (handshakeMismatch). */
export function shownHandshake(h: HandshakeFacts): HandshakeFacts {
  const agent: HandshakeFacts['agent'] = {}
  for (const k of ['name', 'title', 'version'] as const) {
    const v = h.agent[k]
    if (v !== undefined) agent[k] = redactAgentText(v, k === 'title' ? TITLE_MAX : NAME_MAX)
  }
  return {
    ...h,
    sessionCapabilities: { ...h.sessionCapabilities },
    mcp: { ...h.mcp },
    prompt: { ...h.prompt },
    agent,
    authMethods: h.authMethods
      .slice(0, OPTIONS_MAX)
      .map((m) => ({ id: redactAgentText(m.id, NAME_MAX), ...(m.name !== undefined ? { name: redactAgentText(m.name, TITLE_MAX) } : {}) }))
  }
}

/** The first part of `b` that differs from what a resume would start now, in order: the registration (`instance`, then
 *  its `command` and `args`), then the local `runtime` id. Null when none does: a registration renamed in Settings is
 *  still the same agent. Runs before anything is spawned. The folder is not compared: a resume starts the agent in the
 *  record's own folder, the one the binding was made from (fix round 1). */
export function bindingMismatch(b: AcpBinding, now: { registration: ExternalReviewer | undefined; runtimeId: string }): BindingMismatch | null {
  const r = now.registration
  if (r === undefined || r.id !== b.instanceId) return 'instance'
  if (r.command !== b.command) return 'command'
  if (r.args.length !== b.args.length || r.args.some((a, i) => a !== b.args[i])) return 'args'
  if (now.runtimeId !== b.runtimeId) return 'runtime'
  return null
}

/** `agent-name` when the agent now names itself otherwise, `agent-version` when its version differs or is reported now
 *  and was not then (or the reverse); null for the same agent. Both as the binding kept them: through shownHandshake. */
export function handshakeMismatch(b: AcpBinding, h: HandshakeFacts): BindingMismatch | null {
  const agent = shownHandshake(h).agent
  if ((agent.name ?? null) !== b.agentName) return 'agent-name'
  if ((agent.version ?? null) !== b.agentVersion) return 'agent-version'
  return null
}

/** The first prompt of a checkpoint restart: the handover a tab resume formats from the old session's turns (its
 *  requests, the files its edit tools touched, the folder's git state and its last turns, redacted), or, for a record
 *  that holds no conversation to carry, one line naming the folder. */
export function checkpointBriefing(turns: readonly ConvTurn[], o: { cwd: string; title: string | null; git: TabResumeInput['git'] }): string {
  return (
    formatTabResume(resumeInputOf(turns, o), 'handover') ??
    `Continue the work of an earlier Astera session in ${o.cwd}. Its record holds no conversation to carry over: inspect the folder and its git status before editing.`
  )
}

/** The first prompt of a checkpoint restart of a chat that coordinates a Run: the chat coordinator `brief` of that Run as
 *  it stands now, then the old chat's conversation as a record (formatTabResume 'record': evidence, no editing
 *  instructions). A record that holds no conversation leaves the brief alone. */
export function coordinatorRestartPrompt(brief: string, turns: readonly ConvTurn[], o: { cwd: string; title: string | null; git: TabResumeInput['git'] }): string {
  const record = formatTabResume(resumeInputOf(turns, o), 'record')
  return record === null ? brief : `${brief}\n\n${record}`
}
