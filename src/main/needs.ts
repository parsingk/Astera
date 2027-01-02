// This computer's list of what needs a person (IDE-04): its Jobs (core/orchestration/jobNeeds.ts), the sessions the app
// holds, and the agent chat sessions only the Host holds. What a session asks is read from where the screens read it, each
// time; kept here is what comes as an event only: when a wait began, where a limit stands, and the Host's word on its chat
// sessions. ipc.ts wires it; the window hears `needs:changed` and reads `needs.list` when it mounts.
import type { HostMessage } from '../core/host/protocol'
import type { JobNeeds, JobNeedsFrom } from '../core/orchestration/jobNeeds'
import { parseAskUserQuestion } from '../core/prompts/askUserQuestion'
import { describeToolRequest } from '../core/prompts/toolRequest'
import { defaultSessionTitle } from '../core/sessions/title'
import type { Attention, NeedItem, NeedsPersonKind, RollStateEvent } from '../core/types'

/** A live session of this app, and what it asks now. */
export interface NeedSession {
  id: string
  title: string
  cwd: string
  agent?: NeedItem['agent']
  wait: { ask: NeedsPersonKind; detail?: string } | null
}

export interface NeedsDeps {
  /** The Jobs' part, given what the app knows of its sessions. Empty while there is no state yet. */
  jobs(from: Pick<JobNeedsFrom, 'waitOf' | 'isLiveSession'>): JobNeeds
  sessions(): NeedSession[]
  projectOf(cwd: string): NeedItem['project']
  send(items: NeedItem[]): void
  log(m: string): void
  now?: () => number
  /** Defaults to setImmediate, as orchPush.ts. */
  schedule?: (fn: () => void) => void
}

export interface Needs {
  /** The list now: what a window that mounts reads. */
  list(): NeedItem[]
  /** Something it is folded from changed. */
  changed(): void
  /** Every move of the attention verdict (core/sessions/attention.ts). */
  attention(sessionId: string, value: Attention, quiet: boolean): void
  rollState(e: RollStateEvent): void
  /** A turn of the session runs: one whose resume had not taken goes on. */
  working(sessionId: string): void
  /** Every Host message: only an agent chat session's state is read. Never throws. The Host says where each stands right
   *  after it is greeted, so nothing is asked for. */
  pushed(m: HostMessage): void
  /** The Host went: what its chat sessions ask is not known until it says so again. */
  hostGone(): void
  /** The Host gave back every session it holds: where each stands at its limit is asked, as a roll state is told only as it
   *  moves and the Host may have begun to wait with no app there. `stateOf` rejects where it cannot be told. */
  takenBack(stateOf: (sessionId: string) => Promise<RollStateEvent | null>): Promise<void>
  /** A session ended. */
  forget(sessionId: string): void
}

/** What a tool call held at a prompt is about, in a line: the question, the command or the file. */
export function promptDetailOf(tool: string, input: unknown): string | undefined {
  if (tool === 'AskUserQuestion') return parseAskUserQuestion(input)?.questions[0]?.question
  return describeToolRequest(tool, input)?.lines[0]?.split('\n')[0]
}

/** An agent chat session (`acp_`) the Host says asks something, out of its push (never trust the wire); null for one that
 *  asks nothing or cannot be read. */
function asksOf(m: HostMessage): Omit<NeedSession, 'id'> | null {
  const v = m as unknown as Record<string, unknown>
  if (v.status !== 'waiting' || v.prompt !== 'permission' || typeof v.cwd !== 'string') return null
  const title = [v.customTitle, v.title].find((x): x is string => typeof x === 'string' && x !== '') ?? defaultSessionTitle(v.cwd)
  return { title, cwd: v.cwd, ...(typeof v.name === 'string' && v.name !== '' ? { agent: { name: v.name } } : {}), wait: { ask: 'permission' } }
}

export function createNeeds(d: NeedsDeps): Needs {
  const now = d.now ?? Date.now
  const schedule = d.schedule ?? ((fn: () => void): void => void setImmediate(fn))
  /** The sessions that wait, each with when it began; undefined where nobody heard it begin. */
  const waits = new Map<string, number | undefined>()
  const limits = new Map<string, { resetsAt?: number; manual?: true }>()
  /** Of those, the ones whose resume did not take: no more is heard of the limit, so the next turn ends it. */
  const stalled = new Set<string>()
  /** The Host's live chat sessions: what each asks, or null, and since when where it was heard to begin. */
  const chats = new Map<string, (Omit<NeedSession, 'id'> & { at?: number }) | null>()
  /** How many roll states each session was heard to go through. */
  const rolls = new Map<string, number>()
  /** Whether the sessions listed are all there are: not until the Host has given back the ones it holds. */
  let complete = false
  let sentKey: string | null = null
  let queued = false

  const fold = (): NeedItem[] => {
    const sessions = d.sessions()
    const byId = new Map(sessions.map((s) => [s.id, s]))
    const began = (id: string): { at?: number } => {
      const at = waits.get(id)
      return at === undefined ? {} : { at }
    }
    const lineOf = (s: NeedSession): Omit<NeedItem, 'kind'> => ({ key: `session:${s.id}`, title: s.title, project: d.projectOf(s.cwd), open: { sessionId: s.id }, ...(s.agent ? { agent: s.agent } : {}) })
    const jobs = d.jobs({
      waitOf: (id) => {
        const detail = byId.get(id)?.wait?.detail
        return { ...(detail !== undefined ? { detail } : {}), ...began(id) }
      },
      isLiveSession: (id) => !complete || byId.has(id) || chats.has(id)
    })
    const out = [...jobs.items]
    for (const s of sessions) {
      if (jobs.sessions.has(s.id)) continue
      const line = lineOf(s)
      const limit = limits.get(s.id)
      // At its limit with nothing asked, it stands at the limit: the prompt it is back at asks for nothing
      if (s.wait && (s.wait.ask !== 'input' || !limit)) out.push({ ...line, kind: 'waiting', ...s.wait, ...began(s.id) })
      else if (limit) out.push({ ...line, kind: 'limit', ...limit })
    }
    for (const [id, c] of chats) {
      if (c === null || jobs.sessions.has(id)) continue
      out.push({ ...lineOf({ id, ...c }), kind: 'waiting', ...c.wait, ...(c.at !== undefined ? { at: c.at } : {}) })
    }
    return out
  }

  const flush = (): void => {
    queued = false
    try {
      const items = fold()
      const key = JSON.stringify(items)
      if (key === sentKey) return
      sentKey = key
      d.send(items)
    } catch (err) {
      d.log(`needs: the list could not be folded: ${String(err)}`)
    }
  }
  const changed = (): void => {
    if (queued) return
    queued = true
    schedule(flush)
  }

  const unlimited = (id: string): void => {
    stalled.delete(id)
    if (limits.delete(id)) changed()
  }

  const rolled = (e: RollStateEvent): void => {
    // An agent terminal's banner is taken down right after its resume did not take (host/agentLimitResume.ts): it still stands
    if (e.state === 'none' && stalled.has(e.sessionId)) return
    unlimited(e.sessionId)
    // The resume did not take, and nothing tries it again (rollTap.ts: no other state follows)
    if (e.state === 'stalled') {
      stalled.add(e.sessionId)
      limits.set(e.sessionId, { manual: true })
    } else if (e.state === 'waiting') {
      const at = e.nextRetryAt === undefined || e.retryOnly ? NaN : Date.parse(e.nextRetryAt)
      limits.set(e.sessionId, { ...(Number.isFinite(at) ? { resetsAt: at } : {}), ...(e.manual ? { manual: true as const } : {}) })
    } else return
    changed()
  }

  return {
    list: () => {
      const items = fold()
      sentKey = JSON.stringify(items)
      return items
    },
    changed,
    attention: (id, value, quiet) => {
      if (value !== 'waiting') {
        if (value === 'working' && stalled.has(id)) unlimited(id)
        if (waits.delete(id)) changed()
        return
      }
      waits.set(id, quiet ? undefined : now())
      changed()
    },
    rollState: (e) => {
      rolls.set(e.sessionId, (rolls.get(e.sessionId) ?? 0) + 1)
      rolled(e)
    },
    working: (id) => {
      if (stalled.has(id)) unlimited(id)
    },
    pushed: (m) => {
      if (m?.t !== 'acp-session-state' || typeof m.id !== 'string') return
      const held = chats.get(m.id)
      const asks = asksOf(m)
      if (m.status === 'ended') chats.delete(m.id)
      else {
        // Heard for the first time as it asks: since when is not known
        const at = held === undefined ? undefined : held === null ? now() : held.at
        chats.set(m.id, asks && { ...asks, ...(at !== undefined ? { at } : {}) })
      }
      if (held || asks) changed()
    },
    hostGone: () => {
      const had = [...chats.values()].some((c) => c !== null)
      chats.clear()
      complete = false
      if (had) changed()
    },
    takenBack: async (stateOf) => {
      complete = true
      changed()
      for (const { id } of d.sessions()) {
        const before = rolls.get(id)
        try {
          const e = await stateOf(id)
          // It moved, or ended, while it was asked: what was heard is newer
          if (rolls.get(id) !== before || !d.sessions().some((s) => s.id === id)) continue
          rolled(e ?? { sessionId: id, state: 'none' })
        } catch (err) {
          d.log(`needs: where session ${id} stands at its limit is not known: ${String(err)}`)
        }
      }
    },
    forget: (id) => {
      unlimited(id)
      rolls.delete(id)
      if (waits.delete(id)) changed()
    }
  }
}
