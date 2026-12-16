// The Host's agent terminal sessions, as the app holds them (S5b Task 8): an Antigravity or OpenCode TUI the Host started
// in a pty of its own (note kind `agent`). The app never treats one as a SessionManager session (no SessionInfo, no
// account): the reattach sweep's `agent` adopter puts its pty in the terminal manager under its `agt_` session id (ruling
// R6), and the Host's `agent-terminal-state` pushes go to the renderer and to the one attention verdict, from which the
// desktop notification fires. ipc.ts wires these; they are here so the rules can be tested without Electron.
import type { HostMessage } from '../core/host/protocol'
import type { Attention, AttentionState } from '../core/sessions/attention'
import type { PtyLike } from '../core/sessions/pty'
import type { AgentTerminalInfo, AgentTerminalState, CoreEvents } from '../core/types'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import { isModelBillingKind } from '../core/modelProfiles/types'

const STATES: ReadonlySet<unknown> = new Set(['working', 'waiting', 'unknown'])
const PROMPTS: ReadonlySet<unknown> = new Set(['permission', 'question', null])

/** The Host's `agent-terminal-state` push, narrowed (never trust the wire), or null for anything else. */
export function agentTerminalStateOf(m: unknown): (AgentTerminalState & { notify: boolean }) | null {
  if (typeof m !== 'object' || m === null) return null
  const v = m as Record<string, unknown>
  if (v.t !== 'agent-terminal-state' || typeof v.id !== 'string' || !isAgentTerminalId(v.id)) return null
  if (!STATES.has(v.state) || !PROMPTS.has(v.prompt) || typeof v.alive !== 'boolean' || typeof v.notify !== 'boolean') return null
  if (v.title !== undefined && typeof v.title !== 'string') return null
  // The name a person gave the session (release step 7), or null for none; an older Host says nothing of it
  if (v.customTitle !== undefined && v.customTitle !== null && typeof v.customTitle !== 'string') return null
  // An OpenCode session's model profile (Task 12 real run), or null for none: its provider and model are what the tab
  // shows, and its billing decides whether the bar shows a count of tokens; nothing else of it goes on. An older Host says
  // nothing of it
  const model = v.model === undefined ? undefined : v.model === null ? null : modelOfPush(v.model)
  if (model === false) return null
  return {
    id: v.id,
    state: v.state as AgentTerminalState['state'],
    prompt: v.prompt as AgentTerminalState['prompt'],
    alive: v.alive,
    ...(typeof v.title === 'string' ? { title: v.title } : {}),
    ...(v.customTitle !== undefined ? { customTitle: v.customTitle as string | null } : {}),
    ...(model !== undefined ? { model } : {}),
    notify: v.notify
  }
}

/** A push's model profile as the tab keeps it: its provider and model, and its billing when it is one of the kinds; false
 *  for one that names neither. */
function modelOfPush(v: unknown): NonNullable<AgentTerminalState['model']> | false {
  if (typeof v !== 'object' || v === null) return false
  const m = v as Record<string, unknown>
  if (typeof m.modelProviderId !== 'string' || m.modelProviderId === '' || typeof m.modelId !== 'string' || m.modelId === '') return false
  return { modelProviderId: m.modelProviderId, modelId: m.modelId, ...(isModelBillingKind(m.billingKind) ? { billingKind: m.billingKind } : {}) }
}

/**
 * The values the attention verdict takes, in order, for one push of an agent terminal session whose verdict is `current`.
 *
 * **`waiting` is entered only when the Host says to tell a person (`notify`).** The desktop sink fires on a move into
 * `waiting` (desktopNotifier.ts), and the Host has already applied the rule for these sessions: the first state after a
 * start is silent (agy's sign-in screen, which the person who opened it is looking at), a turn's end and a move into a
 * prompt are told, and two pushes can carry the same public state when only the Host's hidden sign-in bit moved. So:
 * - a push that says to notify is a move into `waiting`, through `idle` when the verdict is `waiting` already (a waiting
 *   that moved to a permission is a new thing to answer, and the sink hears a move);
 * - a waiting that does not say to notify never becomes `waiting`: it reads `idle`, and one already told stays `waiting`;
 * - `working` is `working`; `unknown` and the end are `idle`.
 */
export function agentAttentionSteps(current: Attention, s: { state: AgentTerminalState['state']; alive: boolean; notify: boolean }): Attention[] {
  const to = (v: Attention): Attention[] => (current === v ? [] : [v])
  if (!s.alive || s.state === 'unknown') return to('idle')
  if (s.state === 'working') return to('working')
  if (s.notify) return current === 'waiting' ? ['idle', 'waiting'] : ['waiting']
  return current === 'waiting' ? [] : to('idle')
}

export interface AgentTerminalStates {
  /** Every Host message goes through here; only `agent-terminal-state` is read. Never throws. */
  pushed(m: HostMessage): void
  /** The state last pushed for a live session, or null (none yet, or it ended). */
  stateOf(id: string): AgentTerminalState | null
}

export function createAgentTerminalStates(d: {
  attention: Pick<AttentionState, 'get' | 'set' | 'forget'>
  send(channel: 'agentTerminal:state', payload: CoreEvents['agentTerminal:state']): void
  log?(m: string): void
}): AgentTerminalStates {
  const last = new Map<string, AgentTerminalState>()
  return {
    pushed: (m) => {
      if (m?.t !== 'agent-terminal-state') return
      const s = agentTerminalStateOf(m)
      if (s === null) {
        d.log?.('an agent-terminal-state push this build cannot read was dropped')
        return
      }
      const { notify, ...state } = s
      try {
        // Most pushes carry no title: the one an earlier push carried stays (what a window that mounts later reads). The name a
        // person gave the session, and its model profile, stay the same way through a push that says nothing of them
        const before = last.get(state.id)
        const kept = {
          ...state,
          ...(state.title === undefined && before?.title !== undefined ? { title: before.title } : {}),
          ...(state.customTitle === undefined && before?.customTitle !== undefined ? { customTitle: before.customTitle } : {}),
          ...(state.model === undefined && before?.model !== undefined ? { model: before.model } : {})
        }
        if (state.alive) last.set(state.id, kept)
        else last.delete(state.id)
        for (const v of agentAttentionSteps(d.attention.get(state.id), s)) d.attention.set(state.id, v)
        // The session ended: its verdict goes, as a chat session's does at its exit. A resume starts from idle.
        if (!state.alive) d.attention.forget(state.id)
        d.send('agentTerminal:state', state)
      } catch (err) {
        // A subscriber of the verdict, or the window, threw: the Host's message handler must not.
        d.log?.(`agent-terminal-state for ${state.id} could not be applied: ${String(err)}`)
      }
    },
    stateOf: (id) => {
      const s = last.get(id)
      return s ? { ...s } : null
    }
  }
}

/** The reattach sweep's `agent` adopter (reattach.ts): the pty goes into the terminal manager under the session id, and
 *  the renderer hears `agentTerminal:created`, never `terminal:created` (the bottom panel's). Emitted before the sweep asks
 *  for the replay, as a terminal's is, so a listening tab has the replay. False for a note this build cannot read: the
 *  sweep kills that pty, as any other. */
export function adoptAgentTerminal(
  a: { id: string; kind: string; pty: PtyLike; restore: Record<string, unknown> },
  d: {
    terminals: { adoptAgent(a: { id: string; kind: string; pty: PtyLike; restore: Record<string, unknown> }): AgentTerminalInfo | null }
    send(channel: 'agentTerminal:created', payload: CoreEvents['agentTerminal:created']): void
    log(m: string): void
  }
): boolean {
  const info = d.terminals.adoptAgent(a)
  if (!info) return false
  try {
    d.send('agentTerminal:created', info)
  } catch (err) {
    d.log(`host: agentTerminal:created emit failed session=${info.id}: ${String(err)}`)
  }
  return true
}

/** The name an agent terminal session is told by (the desktop notification's title): the name a person gave it (release
 *  step 7, `customTitleOf`: the Host's last push, as createAgentTerminalStates keeps it), as a Claude session's rename is its
 *  notification's title; else the registration's name, from the `ext_` id its note carries. Null for a session the app does
 *  not hold, or whose registration is gone. */
export function agentTerminalNameOf(
  id: string,
  d: {
    agentOf(id: string): { agentId: string } | null
    reviewers(): ReadonlyArray<{ id: string; name: string }>
    customTitleOf?(id: string): string | null | undefined
  }
): string | null {
  const agent = d.agentOf(id)
  if (!agent) return null
  const custom = d.customTitleOf?.(id)
  if (typeof custom === 'string' && custom !== '') return custom
  return d.reviewers().find((r) => r.id === agent.agentId)?.name ?? null
}
