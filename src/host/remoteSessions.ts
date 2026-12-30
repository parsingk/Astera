// A Runtime's sessions as a controller reads and drives them (remote runtime design Phase 9a, C2 N13, N17). Answered by
// the Host itself in orch.ts, behind the controller gate: the reads above the receipt line beside `jobs-view`, the
// changes below it so a retried request replays its answer instead of typing twice.
//
// - `sessions-facts { id }`: status, the waiting prompt, usage and model with the source of each (sessionFacts.ts), and a
//   chat's open requests.
// - `sessions-conversation { id, before? }`: the conversation in the page shape the app's view takes (`turns`, `from`,
//   `more`), read from the end of its file and bounded there (core/history/conversationRead.ts): a Claude terminal's
//   transcript (its statusline names it), a Codex terminal's rollout, a chat's transcript or rollout, and an agent
//   terminal's where its agent keeps it.
// - `sessions-input { id, data }`: raw bytes to the session's live pty, as a person's write.
// - `sessions-resize { id, cols, rows }`: applied when no local app holds the pty, else answered `applied: false`
//   (N17: a controller's resize must not change the terminal under the person at that machine).
// - `sessions-stop { id }`: ends the session's pty or chat process.
// - `sessions-answer { id, request, answer }`: a chat's approval or question, answered as Slack answers it: by the Host
//   when it writes the chat, else by the Runtime's own app (review I2), which is the usual case under N17.
// - An ACP agent session (S5 Task 9, `acp_` ids): the four above answer it from the Host's ACP session manager and its
//   permission gate. `sessions-cancel { id }` stops its turn, and that of a Claude or Codex chat by whoever writes it (Mobile
//   M3b design §4.2). `sessions-models { id }` and `sessions-model { id, model, effort? }` read and pick the model of either
//   (mobile model design): of a chat by whoever writes it, of an agent session through its own model and thinking options,
//   and of a terminal not at all, whose own screen picks it. `sessions-option { id, config, value }` (one of its config
//   options) is a change of an agent session alone, and so is `sessions-resume { id, checkpoint? }` (S5 Task 10: the session
//   again, or with --checkpoint a new one briefed from its record; a sandboxed caller is refused there, as at a start). The CLI's
//   `sessions stop` ends only an ACP session; another id from a caller that is not a controller is refused. An agent
//   caller reaches only the ACP sessions it started (ADR-UA-11, preflight finding 33), and an answer is a person's
//   (answerRefusal) whoever asks.
// - An agent terminal session (S5b Task 6, `agt_` ids): `sessions-stop` and `sessions-resume` go to the Host's agent
//   terminal manager, answered as an ACP session's are: a stop kills its pty, a resume starts the agent again on its own
//   conversation in the same session (no --checkpoint), each refusal a 409 with its code. Held to the same agent rule: an
//   agent caller reaches only the agent sessions it started.
// - An OpenCode session's facts (model profiles design 3.6, 3.9) carry its usage by model (`modelUsage`: a chat's from its
//   record, a terminal's read from OpenCode's own store) and the model OpenCode reports it runs on (`observedModel`: a
//   chat's model option, a terminal's last answer). Any other session's facts are as they were.
// - A session started on a model profile that changed or went since (model profiles design 3.5): either kind's resume is
//   a 409 MODEL_PROFILE_CHANGED with what changed in `details`, until `acceptModelChange` (`--accept-model-change`) says a
//   person accepted it. An agent caller may not accept it for them: a 403.
import { stat } from 'node:fs/promises'
import type { PtyRegistry } from './registry'
import type { ProcRegistry } from './procRegistry'
import type { HostSessions } from './sessions'
import type { HostChats } from './hostChats'
import {
  acpScopeRefusal,
  acpStartRefusal,
  agentCaller,
  answerRefusal,
  chatModelRefusal,
  chatStopRefusal,
  modelChangeAcceptRefusal,
  outsideSandbox,
  promptRefusal,
  type AgentTerminalsPort,
  type HostSession,
  type RuleCaller
} from '../core/orchestration/command'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import type { AcpSessionManager } from './acpSessions'
import type { AcpPermissionGate } from './acpPermissions'
import { ACP_COMMAND_DESCRIPTION_MAX, ACP_COMMAND_HINT_MAX, ACP_COMMAND_NAME_MAX, type AcpConfigOption } from '../core/acp/connection'
import type { ControllerPrincipal } from '../core/host/orchProtocol'
import type { ChatAnswer } from '../core/chat/types'
import { HOST_ACT_CHAT_INTERRUPT, HOST_ACT_CHAT_MODELS, HOST_ACT_CHAT_SET_MODEL, HOST_ACT_SLACK_ANSWER } from '../core/host/protocol'
import { acpSessionModels, agentOption, offeredPick, type SessionModels } from '../core/models/sessionModels'
import { createSessionFacts, type SessionFactsDeps } from './sessionFacts'
import type { Account } from '../core/types'
import { readConversationWindow } from '../core/history/conversationRead'
import { reduceTranscript, type ConvTurn } from '../core/history/conversation'
import { reduceCodexRollout } from '../core/history/codexConversation'
import { extractStatusLineSession } from '../core/usage/statusline'
import { findClaudeTranscript } from '../core/history/strategies/claude'
import { chatAnswerFailureOf } from '../core/sessions/chatRead'
import { lastLine, type TurnSaid } from '../core/host/phoneGlance'

import { SESSION_INPUT_MAX, ANSWER_MESSAGE_MAX } from '../core/remote/sessions'
import { redactAgentText } from '../core/acp/shared'
import { redactedOptions } from '../core/acpSessions/envelope'
import { modelUsageRowsOf, observedModelOfOptions, type ModelUsageTotal } from '../core/modelProfiles/usage'
export { SESSION_INPUT_MAX, ANSWER_MESSAGE_MAX }

export const REMOTE_SESSION_READS: ReadonlySet<string> = new Set(['sessions-facts', 'sessions-conversation', 'sessions-commands', 'sessions-models'])
export const REMOTE_SESSION_CHANGES: ReadonlySet<string> = new Set([
  'sessions-input',
  'sessions-resize',
  'sessions-stop',
  'sessions-answer',
  // S5 Task 9: an ACP agent session's turn cancelled, and one of its config options set
  'sessions-cancel',
  'sessions-option',
  'sessions-model',
  // S5 Task 10: an ACP agent session resumed, or restarted from its record
  'sessions-resume'
])

/** Who asks, from orch.ts: the agent rules' caller (its session dropped for a controller and a plugin there) and whether
 *  its session runs in the sandbox. */
export interface RemoteSessionCaller {
  rule: RuleCaller
  boxed: boolean
}

/** The Host's ACP session manager as these reads and changes use it (host/acpSessions.ts). */
export type RemoteAcpSessions = Pick<AcpSessionManager, 'has' | 'rows' | 'facts' | 'commands' | 'turnOf' | 'conversation' | 'cancel' | 'stop' | 'setOption' | 'resume'> & {
  /** `usage`: an OpenCode chat's usage by model, as its record keeps it (model profiles design 3.9). */
  record(id: string): { createdBy?: string; updatedAt?: string; configOptions?: AcpConfigOption[]; usage?: ModelUsageTotal[] } | undefined
  gate: Pick<AcpPermissionGate, 'open' | 'answer'>
}

/** The Host's agent terminal manager as these reads and changes use it (host/agentTerminals.ts, S5b). */
export type RemoteAgentTerminals = Pick<AgentTerminalsPort, 'has' | 'record' | 'stop' | 'resume' | 'usageOf' | 'modelOf' | 'modelUsageOf' | 'conversation' | 'lastSaid'>

/** What refuses an agent terminal's resume before it starts, each answered 409 with its code (S5b Task 6). */
const AGENT_TERMINAL_RESUME_REFUSALS: ReadonlySet<string> = new Set(['NO_CONVERSATION', 'BUSY', 'NOT_FOUND', 'UNSUPPORTED_AGENT', 'CONVERSATION_OPEN', 'MODEL_PROFILE_CHANGED'])

const REMOTE_DECISIONS: ReadonlySet<string> = new Set(['accept', 'acceptForSession', 'decline'])

/** How long a list waits for what was said last in its sessions: what takes longer is in the next one. */
const GLANCE_WAIT_MS = 100
const REDUCE = { claude: reduceTranscript, codex: reduceCodexRollout }

type LastSaid = { text?: string; at: string }
const lastTextIn = (turns: readonly ConvTurn[]): string | undefined =>
  turns.reduce<string | undefined>((last, t) => t.parts.reduce((l, p) => (p.kind === 'text' ? p.text : l), last), undefined)

type Reply = { status: number; body: unknown }
const bad = (error: string): Reply => ({ status: 400, body: { error } })
const notFound = (id: unknown): Reply => ({ status: 404, body: { error: `no session ${String(id)} on this Runtime` } })
/** A card that was answered already, or whose turn is over. `reason` is the app's word for it, which it has a sentence of
 *  its own for (ChatAnswerResult). */
const notOpen = (request: string, id: string): Reply => ({ status: 409, body: { error: `no open card ${request} on session ${id}`, reason: 'not-open' } })
const PICKS_ITSELF = 'a terminal session picks its model on its own screen'
const ended = (id: string): Reply => ({ status: 409, body: { error: `session ${id} has ended` } })

export interface RemoteSessionDeps {
  ptys: Pick<PtyRegistry, 'write' | 'resizeFor' | 'ownerOf' | 'kill' | 'metaOf' | 'lastWrite'>
  procs: Pick<ProcRegistry, 'list'>
  sessions: Pick<HostSessions, 'listSessions' | 'sessionTurn' | 'sessionById' | 'askingOf'>
  /** The local sockets that hold this pty (exits.ts `holdersOf`): a resize yields to them (N17). null when this Host
   *  cannot tell (it keeps no holders), and then a resize is not applied (review M1). */
  holdersOf(ptyId: string): number[] | null
  /** Whether an app is attached, and an action asked of it: a chat the app writes is answered there (review I2). */
  hasApp(): boolean
  askApp(act: string, args: unknown[]): Promise<unknown>
  statusLinePayload(sessionId: string): Promise<unknown | null>
  /** The profile's accounts: a Claude chat's transcript lives under its account's folder. */
  accounts(): Promise<Account[]>
  chats: (Pick<HostChats, 'turnOf' | 'requests' | 'chosenModelOf' | 'subscribe' | 'kill' | 'answerCard' | 'interrupt' | 'models' | 'pickModel' | 'has' | 'isWriter'>) | null
  readTail?: SessionFactsDeps['readTail']
  /** The Host's ACP agent sessions (S5 Task 9). Null or absent: an `acp_` id is no session here. */
  acp?: RemoteAcpSessions | null
  /** The Host's agent terminal sessions (S5b): agy's usage and model in their facts (Task 5), their stop and resume
   *  (Task 6). Null or absent (a Host built without them), an `agt_` id is answered as any other id is, through
   *  `sessions`: its facts carry no usage or model, and its stop and resume are not an agent terminal's. */
  agentTerminals?: RemoteAgentTerminals | null
  /** The Host's log: whose answer a card got, when a paired computer gave it (remote verification design F4). */
  log?(line: string): void
}

export interface RemoteSessions {
  /** A read, or null when `cmd` is not one of REMOTE_SESSION_READS. `caller` is who asks (orch.ts); absent, no agent
   *  rule binds the read. */
  read(cmd: string, args: Record<string, unknown>, caller?: RemoteSessionCaller): Promise<Reply> | null
  /** A change, marking an effect through `marked` when it acted; null when `cmd` is not one of REMOTE_SESSION_CHANGES. */
  /** `side` is the caller's side for the pty's size (`controller:<clientId>`, registry `sizeOwner`). `principal` is the
   *  controller the Host bound the call to: the agent rules read its kind (remote governance design §7.3). Absent for a
   *  local caller, which they leave alone. */
  change(
    cmd: string,
    args: Record<string, unknown>,
    marked: () => void,
    side?: string,
    principal?: ControllerPrincipal,
    caller?: RemoteSessionCaller
  ): Promise<Reply> | null
  /** What a list says of a session (Mobile M3a design §4): the last thing said, as one line, and when. Neither for one whose
   *  conversation cannot be read. */
  glance(s: HostSession): Promise<{ last?: string; lastAt?: string }>
  /** Whether it works and what it waits for a person with, as its facts say it. */
  turn(s: HostSession): Promise<TurnSaid>
  dispose(): void
}

export function createRemoteSessions(d: RemoteSessionDeps): RemoteSessions {
  /** One session by id: computed for it alone where the registry can (performance audit H4), else from the list. */
  const byId = async (id: string): Promise<HostSession | null> =>
    d.sessions.sessionById ? d.sessions.sessionById(id) : ((await d.sessions.listSessions()).find((s) => s.id === id) ?? null)
  const facts = createSessionFacts({
    sessionById: byId,
    sessionTurn: async (id) => (d.sessions.sessionTurn ? d.sessions.sessionTurn(id) : null),
    askingOf: async (id) => d.sessions.askingOf?.(id) ?? null,
    statusLinePayload: d.statusLinePayload,
    rolloutOf: (ptyId) => {
      const p = d.ptys.metaOf(ptyId)?.restore?.rolloutPath
      return typeof p === 'string' && p !== '' ? p : null
    },
    chats: d.chats,
    agentTerminals: d.agentTerminals ?? null,
    ...(d.readTail ? { readTail: d.readTail } : {})
  })
  const find = async (id: unknown): Promise<HostSession | null> => (typeof id === 'string' && id !== '' ? byId(id) : null)

  const noteOf = (s: HostSession): Record<string, unknown> => {
    if (s.ptyId) return (d.ptys.metaOf(s.ptyId)?.restore ?? {}) as Record<string, unknown>
    const proc = d.procs.list().find((e) => e.id === s.procId)
    return (proc?.meta?.restore ?? {}) as Record<string, unknown>
  }
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
  /** Where a session's conversation is written, and in which format; null when the Host cannot say. */
  const sourceOf = async (s: HostSession): Promise<{ path: string; format: 'claude' | 'codex' } | null> => {
    const note = noteOf(s)
    if (s.kind === 'terminal') {
      if (s.provider === 'codex') {
        const p = str(note.rolloutPath)
        return p ? { path: p, format: 'codex' } : null
      }
      if (s.provider !== 'claude') return null
      const payload = await d.statusLinePayload(s.id).catch(() => null)
      const p = payload ? extractStatusLineSession(payload).transcriptPath : null
      return p ? { path: p, format: 'claude' } : null
    }
    if (s.provider === 'codex') {
      const p = str(note.rolloutPath)
      return p ? { path: p, format: 'codex' } : null
    }
    const threadId = str(note.threadId)
    const account = (await d.accounts().catch(() => [] as Account[])).find((x) => x.id === s.accountId)
    if (!threadId || !account) return null
    const file = await findClaudeTranscript(account.configDir, threadId)
    return file ? { path: file, format: 'claude' } : null
  }

  /** The longest model name an ACP session's facts carry. */
  const ACP_MODEL_MAX = 200
  /** ACP_SOURCES: what an ACP session's row says when the manager has no row for it any more. */
  const ACP_SOURCES = { status: 'chat', prompt: 'chat', usage: 'none', conversation: 'chat' } as const

  /** An ACP session's facts and conversation (S5 Task 9), from its manager: the facts a chat's are, with `acp` beside
   *  them (lifecycle, uncertainty, what the agent offers, what the journal knows), and the conversation page as its
   *  journal holds it. */
  const acpFactsOf = (acp: RemoteAcpSessions, id: string): ReturnType<RemoteAcpSessions['facts']> => {
    const f = acp.facts(id)
    return f === undefined ? undefined : { ...f, configOptions: redactedOptions(f.configOptions) }
  }

  const acpReads = async (acp: RemoteAcpSessions, cmd: string, id: string, args: Record<string, unknown>): Promise<Reply> => {
    if (cmd === 'sessions-facts') {
      const row = acp.rows().find((r) => r.id === id)
      const turn = acp.turnOf(id)
      const requests = acp.gate.open(id)
      const rec = acp.record(id)
      const model = (rec?.configOptions ?? []).find((o) => o.category === 'model' && typeof o.currentValue === 'string')?.currentValue
      // An OpenCode chat's usage by model and the model it runs now (model profiles design 3.6, 3.9); no other agent's
      const opencode = row?.agent?.id === 'opencode'
      // The record keeps its rows redacted already (host/acpSessions.ts keepTurnUsage)
      const modelUsage = opencode ? modelUsageRowsOf(rec?.usage) : []
      const observed = opencode ? observedModelOfOptions(rec?.configOptions) : null
      return {
        status: 200,
        body: {
          id,
          alive: row?.alive ?? false,
          status: turn ? turn.status : 'unknown',
          prompt: requests.length > 0 ? 'permission' : null,
          usage: null,
          // The agent's own text, redacted as every agent text shown is
          model: typeof model === 'string' ? redactAgentText(model, ACP_MODEL_MAX) : null,
          sources: row?.sources ?? { ...ACP_SOURCES },
          ...(modelUsage.length > 0 ? { modelUsage } : {}),
          // The agent's own text, redacted as every agent text shown is
          ...(observed !== null ? { observedModel: { modelProviderId: redactAgentText(observed.modelProviderId, ACP_MODEL_MAX), modelId: redactAgentText(observed.modelId, ACP_MODEL_MAX) } } : {}),
          requests,
          // The agent's own text, redacted as every agent text shown is
          acp: acpFactsOf(acp, id)
        }
      }
    }
    if (cmd === 'sessions-models') return { status: 200, body: acpSessionModels(optionsOf(acp, id)) }
    if (cmd === 'sessions-commands') {
      const list = acp.commands(id)
      if (list === undefined) return notFound(id)
      // The agent's own text, redacted as every agent text shown is
      return {
        status: 200,
        body: {
          commands: list.map((c) => ({
            name: redactAgentText(c.name, ACP_COMMAND_NAME_MAX),
            description: redactAgentText(c.description, ACP_COMMAND_DESCRIPTION_MAX),
            ...(c.hint !== undefined ? { hint: redactAgentText(c.hint, ACP_COMMAND_HINT_MAX) } : {})
          }))
        }
      }
    }
    if (args.before !== undefined && (typeof args.before !== 'number' || !Number.isInteger(args.before) || args.before < 0))
      return bad('--before is a whole number from 0: an earlier page’s from')
    const page = await acp.conversation(id, args.before as number | undefined)
    return page ? { status: 200, body: page } : notFound(id)
  }

  const reads = async (cmd: string, args: Record<string, unknown>, caller: RemoteSessionCaller | undefined): Promise<Reply> => {
    if (typeof args.id !== 'string' || args.id === '') return bad(`${cmd} needs --id`)
    const acp = d.acp
    if (acp?.has(args.id)) {
      const refused = caller ? acpScopeRefusal(acp, caller.rule, args.id) : null
      return refused ?? acpReads(acp, cmd, args.id, args)
    }
    if (cmd === 'sessions-commands') return notFound(args.id)
    if (cmd === 'sessions-facts') {
      const f = await facts.factsOf(args.id)
      return f ? { status: 200, body: f } : notFound(args.id)
    }
    const s = await find(args.id)
    if (!s) return notFound(args.id)
    if (cmd === 'sessions-models') {
      if (s.kind !== 'chat') return bad(PICKS_ITSELF)
      return s.alive ? chatModel(s, (c) => c.models(s.id), HOST_ACT_CHAT_MODELS, []) : ended(s.id)
    }
    // sessions-conversation
    if (args.before !== undefined && (typeof args.before !== 'number' || !Number.isInteger(args.before) || args.before < 0))
      return bad('--before is a whole number from 0: an earlier page’s from')
    // Not readable yet (no statusline, no rollout named, no transcript found) says so, apart from an empty
    // conversation (review M7).
    const unavailable = { status: 200, body: { turns: [], from: 0, more: false, available: false } }
    const agents = d.agentTerminals
    if (agents?.has(s.id)) {
      const refused = caller ? acpScopeRefusal(agents, caller.rule, s.id) : null
      return refused ?? { status: 200, body: (await agents.conversation(s.id, args.before as number | undefined)) ?? unavailable.body }
    }
    const source = await sourceOf(s)
    if (!source) return unavailable
    const window = await readConversationWindow(source.path, {
      reduce: REDUCE[source.format],
      ...(args.before !== undefined ? { endAt: args.before as number } : {})
    })
    return window ? { status: 200, body: { turns: window.turns, from: window.from, more: window.more, available: true } } : unavailable
  }

  /** A list's own reads are of files that changed: of a Claude or Codex session, what its file said when it was last read. */
  const files = new Map<string, { path: string; stamp: string; last: LastSaid }>()
  const lastSaidOf = async (s: HostSession): Promise<LastSaid | null> => {
    if (d.acp?.has(s.id)) {
      const turns = (await d.acp.conversation(s.id))?.turns ?? []
      // A turn is dated by its start, and its end changes the record
      const at = [turns.at(-1)?.timestamp, d.acp.record(s.id)?.updatedAt].reduce((a, b) => (a === undefined || (b !== undefined && b > a) ? b : a))
      return at === undefined ? null : { text: lastTextIn(turns), at }
    }
    if (d.agentTerminals?.has(s.id)) return d.agentTerminals.lastSaid(s.id)
    const source = await sourceOf(s)
    if (!source) return null
    const { size, mtimeMs, mtime } = await stat(source.path)
    const stamp = `${size}:${mtimeMs}`
    // Of the same file: what was said in the conversation before this one is not of it
    const had = files.get(s.id)
    const was = had?.path === source.path ? had : undefined
    if (was?.stamp === stamp) return was.last
    const window = await readConversationWindow(source.path, { reduce: REDUCE[source.format] })
    // The end of a file may be the work of one long turn, with no word in it
    const last = { text: lastTextIn(window?.turns ?? []) ?? was?.last.text, at: mtime.toISOString() }
    files.set(s.id, { path: source.path, stamp, last })
    return last
  }

  const glances = new Map<string, { last?: string; lastAt?: string }>()
  const glancing = new Map<string, Promise<void>>()
  const glance = async (s: HostSession): Promise<{ last?: string; lastAt?: string }> => {
    const asked =
      glancing.get(s.id) ??
      lastSaidOf(s)
        // What cannot be read has nothing to say; its own read says why
        .catch(() => null)
        .then((r) => {
          const last = r?.text && lastLine(r.text)
          glances.set(s.id, { ...(last ? { last } : {}), ...(r ? { lastAt: r.at } : {}) })
          glancing.delete(s.id)
        })
    glancing.set(s.id, asked)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([asked, new Promise((done) => (timer = setTimeout(done, GLANCE_WAIT_MS)))])
    clearTimeout(timer)
    return glances.get(s.id) ?? {}
  }

  /** An answer of the right shape, or why not (review M4). */
  const answerProblem = (answer: unknown): string | null => {
    const a = answer as { kind?: unknown; decision?: unknown; message?: unknown; answers?: unknown } | null
    if (a?.kind === 'approval') {
      if (!REMOTE_DECISIONS.has(String(a.decision))) return 'an approval needs a decision'
      if (a.message !== undefined && (typeof a.message !== 'string' || a.message.length > ANSWER_MESSAGE_MAX))
        return `a message is text of at most ${ANSWER_MESSAGE_MAX} characters`
      return null
    }
    if (a?.kind === 'question') {
      const ok =
        Array.isArray(a.answers) &&
        a.answers.every(
          (x) =>
            typeof x === 'object' &&
            x !== null &&
            Array.isArray((x as { picks?: unknown }).picks) &&
            (x as { picks: unknown[] }).picks.every((n) => Number.isInteger(n) && (n as number) >= 0) &&
            typeof (x as { other?: unknown }).other === 'string' &&
            (x as { other: string }).other.length <= ANSWER_MESSAGE_MAX
        )
      return ok ? null : 'a question needs one { picks, other } per question'
    }
    return 'sessions-answer needs an approval decision or the question answers'
  }

  const answerChat = async (s: HostSession, request: string, answer: ChatAnswer, marked: () => void): Promise<Reply> => {
    if (d.chats?.has(s.id) && d.chats.isWriter(s.id)) {
      const card = d.chats.requests(s.id).find((r) => r.id === request)
      if (!card) return notOpen(request, s.id)
      if (card.kind !== answer.kind) return bad(`card ${request} is ${card.kind === 'approval' ? 'an approval' : 'a question'}`)
      if (card.kind === 'approval' && answer.kind === 'approval' && !card.decisions.includes(answer.decision))
        return bad(`card ${request} offers ${card.decisions.join(', ')}`)
      try {
        await d.chats.answerCard(s.id, request, answer)
      } catch (e) {
        const failed = chatAnswerFailureOf(e)
        return { status: 409, body: { error: e instanceof Error ? e.message : String(e), ...(failed.answered ? {} : { reason: failed.reason }) } }
      }
      marked()
      return { status: 200, body: { answered: true } }
    }
    // The Runtime's own app writes the chat: answered there, as Slack's answer goes (slackRoutes.ts answerChat).
    if (!d.hasApp()) return { status: 503, body: { error: `session ${s.id} is held by no one who can answer it now`, code: 'BUSY' } }
    const r = (await d.askApp(HOST_ACT_SLACK_ANSWER, [s.id, request, answer]).catch((e: unknown) => ({ reason: e instanceof Error ? e.message : String(e) }))) as {
      answered?: unknown
      reason?: unknown
    } | null
    if (r?.answered !== true)
      return { status: 409, body: { error: `Astera on that machine did not answer it (${String(r?.reason ?? 'unknown')})`, ...(r?.reason === 'not-open' ? { reason: 'not-open' } : {}) } }
    marked()
    return { status: 200, body: { answered: true } }
  }

  /** The model of a Claude or Codex chat, read or picked by whoever writes it: the same holders in the same order. */
  const chatModel = async (s: HostSession, here: (chats: NonNullable<RemoteSessionDeps['chats']>) => Promise<SessionModels>, act: string, args: unknown[]): Promise<Reply> => {
    if (d.chats?.has(s.id) && d.chats.isWriter(s.id)) {
      try {
        return { status: 200, body: await here(d.chats) }
      } catch (e) {
        return e instanceof RangeError ? bad(e.message) : { status: 409, body: { error: messageOf(e) } }
      }
    }
    if (!d.hasApp()) return { status: 503, body: { error: `session ${s.id} is held by no one who can say or change its model now`, code: 'BUSY' } }
    const r = (await d.askApp(act, [s.id, ...args]).catch((e: unknown) => ({ reason: messageOf(e) }))) as (Partial<SessionModels> & { reason?: unknown; unlisted?: unknown }) | null
    if (Array.isArray(r?.models)) return { status: 200, body: r }
    if (r?.unlisted === true) return bad(String(r.reason))
    return { status: 409, body: { error: `Astera on that machine did not answer for its model (${String(r?.reason ?? 'unknown')})` } }
  }
  const pickProblem = (args: Record<string, unknown>): string | null => {
    if (typeof args.model !== 'string' || args.model === '') return 'sessions-model needs a model: an id from sessions-models'
    if (args.effort !== undefined && (typeof args.effort !== 'string' || args.effort === '')) return 'effort is one of those the model takes'
    return null
  }
  /** The options as anybody reads them, so a pick is held to what was read. */
  const optionsOf = (acp: RemoteAcpSessions, id: string): AcpConfigOption[] => redactedOptions(acp.record(id)?.configOptions ?? [])

  /** The turn of a Claude or Codex chat stopped, by whoever writes it: the same holders in the same order as an answer. The
   *  outcome is an ACP session's word. */
  const cancelChat = async (s: HostSession, marked: () => void): Promise<Reply> => {
    let outcome: unknown
    if (d.chats?.has(s.id) && d.chats.isWriter(s.id)) {
      try {
        outcome = (await d.chats.interrupt(s.id)).outcome
      } catch (e) {
        return { status: 409, body: { error: messageOf(e) } }
      }
    } else {
      if (!d.hasApp()) return { status: 503, body: { error: `session ${s.id} is held by no one who can stop its turn now`, code: 'BUSY' } }
      const r = (await d.askApp(HOST_ACT_CHAT_INTERRUPT, [s.id]).catch((e: unknown) => ({ reason: messageOf(e) }))) as { outcome?: unknown; reason?: unknown } | null
      outcome = r?.outcome
      if (outcome !== 'confirmed' && outcome !== 'not-running')
        return { status: 409, body: { error: `Astera on that machine did not stop it (${String(r?.reason ?? 'unknown')})` } }
    }
    if (outcome === 'confirmed') marked()
    return { status: 200, body: { outcome } }
  }

  /** A boolean option takes true or false as the CLI types them; a select option takes its value as given. */
  const optionValueOf = (acp: RemoteAcpSessions, id: string, config: string, value: unknown): string | boolean | null => {
    if (typeof value === 'boolean') return value
    if (typeof value !== 'string' || value === '') return null
    const option = (acp.record(id)?.configOptions ?? []).find((o) => o.id === config)
    if (option?.type === 'boolean') return value === 'true' ? true : value === 'false' ? false : null
    return value
  }
  /** What a session offers, for a refusal that names it: `mode (ask, code), think (true, false)`. */
  const offeredOf = (acp: RemoteAcpSessions, id: string): string => {
    const options = acp.record(id)?.configOptions ?? []
    if (options.length === 0) return 'it offers no options'
    return `it offers ${options.map((o) => `${o.id} (${o.type === 'boolean' ? 'true, false' : (o.options ?? []).map((x) => x.value).join(', ')})`).join(', ')}`
  }
  const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code
  const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  /** An ACP session's changes (S5 Task 9), each marked only when it acted. */
  const acpChanges = async (acp: RemoteAcpSessions, cmd: string, id: string, args: Record<string, unknown>, marked: () => void, caller: RemoteSessionCaller | undefined): Promise<Reply> => {
    try {
      if (cmd === 'sessions-cancel') {
        const r = await acp.cancel(id)
        if (r.outcome !== 'not-running') marked()
        return { status: 200, body: { outcome: r.outcome } }
      }
      if (cmd === 'sessions-option') {
        if (typeof args.config !== 'string' || args.config === '') return bad('sessions-option needs --config: the option to set')
        if (args.value === undefined || args.value === '') return bad('sessions-option needs --value: its new value')
        // An option changes how the agent works (its mode, its model): from a sandboxed session that is work handed
        // outside its sandbox, as a send to the session is
        if (caller?.boxed) return outsideSandbox(`session ${id}`)
        const value = optionValueOf(acp, id, args.config, args.value)
        if (value === null) return bad(`${args.config} takes true or false`)
        try {
          const configOptions = await acp.setOption(id, args.config, value)
          marked()
          // The agent's own option text crosses the pairing link as the facts read does: redacted
          return { status: 200, body: { configOptions: redactedOptions(configOptions) } }
        } catch (e) {
          if (e instanceof RangeError) return bad(`${e.message}; ${offeredOf(acp, id)}`)
          // A session that is not ready: the app holds the pick and sends it then (told from the agent's own refusal below)
          if (codeOf(e) === 'BUSY') return { status: 409, body: { error: messageOf(e), code: 'BUSY' } }
          throw e
        }
      }
      if (cmd === 'sessions-model') {
        // As an option of it is (above)
        if (caller?.boxed) return outsideSandbox(`session ${id}`)
        const options = optionsOf(acp, id)
        const now = acpSessionModels(options)
        const { model, effort = null } = args as { model: string; effort?: string }
        const problem = offeredPick(now, model, effort)
        if (problem !== null) return bad(problem)
        // One option at most: an effort is offered with the model the session is on
        const [option, value] = model === now.model ? [agentOption(options, 'thought_level'), effort] : [agentOption(options, 'model'), model]
        if (option && value !== null && value !== option.currentValue) {
          try {
            await acp.setOption(id, option.id, value)
          } catch (e) {
            if (e instanceof RangeError) return bad(e.message)
            if (codeOf(e) === 'BUSY') return { status: 409, body: { error: messageOf(e), code: 'BUSY' } }
            throw e
          }
          marked()
        }
        return { status: 200, body: acpSessionModels(optionsOf(acp, id)) }
      }
      if (cmd === 'sessions-resume') {
        if (args.checkpoint !== undefined && typeof args.checkpoint !== 'boolean') return bad('sessions-resume takes --checkpoint as a switch, with no value')
        try {
          // The manager refuses a sandboxed caller, as a start does: ACP is no sandbox (UA-18)
          const row = await acp.resume(id, { checkpoint: args.checkpoint === true, ...(args.acceptModelChange === true ? { acceptModelChange: true } : {}) }, { callerBoxed: caller?.boxed === true })
          marked()
          return { status: 200, body: row }
        } catch (e) {
          // A refusal keeps its code: the binding's field, a resume the agent cannot do, the lifecycle, a conversation held
          // elsewhere; the spawn path's
          // own (Enforce, the sandbox, the registration, the folder, the agent's start) are a start's
          const code = codeOf(e)
          if (code === 'BINDING_MISMATCH') return { status: 409, body: { error: messageOf(e), code, field: (e as { field?: unknown }).field } }
          if (code === 'UNSUPPORTED_CAPABILITY') return { status: 409, body: { error: messageOf(e), code } }
          if (code === 'BUSY') return { status: 409, body: { error: messageOf(e) } }
          // Another session holds its conversation (round 3 fix round, H1): named, as an agent terminal's resume names it.
          // Its model profile changed or went (model profiles design 3.5): what changed, for the person to accept
          if (code === 'CONVERSATION_OPEN' || code === 'MODEL_PROFILE_CHANGED') return { status: 409, body: { error: messageOf(e), code, details: (e as { details?: unknown }).details } }
          return acpStartRefusal(e)
        }
      }
      if (cmd === 'sessions-stop') {
        const r = await acp.stop(id)
        if (r.via === 'already-closed') return ended(id)
        marked()
        return { status: 200, body: { stopped: true, via: r.via } }
      }
      if (cmd === 'sessions-answer') {
        const request = args.request as string
        const answer = args.answer as ChatAnswer
        const card = acp.gate.open(id).find((r) => r.id === request)
        if (!card) return notOpen(request, id)
        if (card.kind !== answer.kind) return bad(`card ${request} is ${card.kind === 'approval' ? 'an approval' : 'a question'}`)
        if (card.kind === 'approval' && answer.kind === 'approval' && !card.decisions.includes(answer.decision))
          return bad(`card ${request} offers ${card.decisions.join(', ')}`)
        // A person's answer (the app, a paired person's computer); a shell's raw call answers as the CLI does, once only.
        // A refusal says why in a word (`reason`): the app words it itself, and the gate's sentence is the CLI's
        const r = acp.gate.answer(id, request, answer, caller?.rule.role === 'cli' ? 'cli' : 'person')
        if (!r.answered) return { status: 409, body: { error: `card ${request} on session ${id} was not answered`, reason: r.reason } }
        marked()
        return { status: 200, body: { answered: true } }
      }
      return bad(`${cmd} is for terminal sessions; a chat takes sessions-send`)
    } catch (e) {
      if (codeOf(e) === 'NOT_FOUND') return notFound(id)
      // BUSY (a turn running, a card open, a stop under way) names the lifecycle; an agent that offers no option, or
      // refused one, says so
      return { status: 409, body: { error: messageOf(e) } }
    }
  }

  /** An agent terminal session's stop and resume (S5b Task 6), from its manager, answered as an ACP session's are; each
   *  marked only when it acted. */
  const agentTerminalChanges = async (
    at: RemoteAgentTerminals,
    cmd: 'sessions-stop' | 'sessions-resume',
    id: string,
    args: Record<string, unknown>,
    marked: () => void,
    caller: RemoteSessionCaller | undefined
  ): Promise<Reply> => {
    const refusal = (e: unknown): Reply => {
      const code = codeOf(e)
      const agent = (e as { agent?: unknown } | null)?.agent
      // CONVERSATION_OPEN names the session that holds the conversation
      const details = (e as { details?: unknown } | null)?.details
      return {
        status: 409,
        body: {
          error: messageOf(e),
          ...(typeof code === 'string' ? { code } : {}),
          ...(typeof agent === 'string' ? { agent } : {}),
          ...(details !== null && typeof details === 'object' ? { details } : {})
        }
      }
    }
    if (cmd === 'sessions-stop') {
      try {
        const r = await at.stop(id)
        // `wait-ended` (an ended session whose limit wait the stop ended) answers success below, as `killed` does
        if (r.via === 'already-closed') return ended(id)
        marked()
        return { status: 200, body: { stopped: true, via: r.via } }
      } catch (e) {
        // A resume under way (BUSY)
        return refusal(e)
      }
    }
    // Its own conversation is what it resumes on: there is no new session briefed from its record
    if (args.checkpoint !== undefined && args.checkpoint !== false)
      return bad(`${id} is an agent's own terminal, which resumes on its own conversation: --checkpoint is for an agent session in a chat`)
    try {
      // The manager refuses a sandboxed caller, as a start does
      const row = await at.resume(id, { callerBoxed: caller?.boxed === true, ...(args.acceptModelChange === true ? { acceptModelChange: true } : {}) })
      marked()
      return { status: 200, body: row }
    } catch (e) {
      // The session's own refusals, and Enforce and the sandbox, keep their code; the rest are a start's (the folder, the
      // agent's version and command, its pty)
      const code = codeOf(e)
      if (typeof code === 'string' && AGENT_TERMINAL_RESUME_REFUSALS.has(code)) return refusal(e)
      return acpStartRefusal(e)
    }
  }

  const changes = async (
    cmd: string,
    args: Record<string, unknown>,
    marked: () => void,
    side: string | undefined,
    principal: ControllerPrincipal | undefined,
    from: RemoteSessionCaller | undefined
  ): Promise<Reply> => {
    // Every local agent rule applies to a controller that is an agent (remote governance design §7.3), through the
    // command layer's own checks: an answer is chats answer's, refused before anything is read as there.
    const controller: RuleCaller | null = principal ? { sessionId: '', role: 'controller', principal } : null
    if (cmd === 'sessions-answer' && controller) {
      const refused = answerRefusal(controller)
      if (refused) return refused
    }
    // The id is checked before the sessions are read (review M2).
    if (typeof args.id !== 'string' || args.id === '') return bad(`${cmd} needs --id`)
    if (cmd === 'sessions-answer' && (typeof args.request !== 'string' || args.request === '')) return bad('sessions-answer needs --request')
    if (cmd === 'sessions-answer') {
      const problem = answerProblem(args.answer)
      if (problem) return bad(problem)
    }
    if (cmd === 'sessions-model') {
      const problem = pickProblem(args)
      if (problem) return bad(problem)
    }
    // A change of a session's model profile is a person's to accept (model profiles design 3.5): an agent that reopens a
    // session it started is told what changed, and leaves the choice to them
    if (cmd === 'sessions-resume' && args.acceptModelChange !== undefined) {
      if (typeof args.acceptModelChange !== 'boolean') return bad('sessions-resume takes --accept-model-change as a switch, with no value')
      const caller = from?.rule ?? controller
      const refused = args.acceptModelChange && caller !== null ? modelChangeAcceptRefusal(caller) : null
      if (refused) return refused
    }
    // An ACP agent session, before any registry is read (S5 Task 9). With who asks given (orch.ts), every caller is held
    // to the agent rules: an agent session answers no card (chats answer's rule) and reaches only the sessions it started
    const acp = d.acp
    if (acp?.has(args.id)) {
      const caller = from?.rule ?? controller
      const refused = !caller ? null : (cmd === 'sessions-answer' ? answerRefusal(caller) : null) ?? acpScopeRefusal(acp, caller, args.id)
      return refused ?? acpChanges(acp, cmd, args.id, args, marked, from)
    }
    // An agent terminal session's stop and resume (S5b Task 6), before the CLI's rule below: it is an agent session too,
    // and held to the same agent rule (an agent reaches only the agent sessions it started)
    const at = d.agentTerminals
    if ((cmd === 'sessions-stop' || cmd === 'sessions-resume') && at && isAgentTerminalId(args.id)) {
      if (!at.has(args.id)) return notFound(args.id)
      const caller = from?.rule ?? controller
      const refused = caller ? acpScopeRefusal(at, caller, args.id) : null
      return refused ?? agentTerminalChanges(at, cmd, args.id, args, marked, from)
    }
    if (cmd === 'sessions-model') {
      const s = await find(args.id)
      if (!s) return notFound(args.id)
      if (s.kind !== 'chat') return bad(PICKS_ITSELF)
      const caller = from?.rule ?? controller
      const refused = caller ? chatModelRefusal(caller, s.id) : null
      if (refused) return refused
      if (!s.alive) return ended(s.id)
      const [model, effort] = [args.model as string, (args.effort as string | undefined) ?? null]
      const r = await chatModel(s, (c) => c.pickModel(s.id, model, effort), HOST_ACT_CHAT_SET_MODEL, [model, effort])
      if (r.status === 200) marked()
      return r
    }
    if (cmd === 'sessions-cancel' || cmd === 'sessions-option' || cmd === 'sessions-resume') {
      const s = await find(args.id)
      if (!s) return notFound(args.id)
      if (cmd === 'sessions-cancel' && s.kind === 'chat') {
        const caller = from?.rule ?? controller
        const refused = caller ? chatStopRefusal(caller, s.id) : null
        return refused ?? (s.alive ? cancelChat(s, marked) : ended(s.id))
      }
      // An agent terminal session is an agent session, whose own screen takes what is typed: no turn to cancel through
      // a protocol and no options an agent offers over one (S5b Task 7)
      if (at?.has(args.id))
        return bad(`${cmd} does not apply to ${args.id}, a terminal agent session: it is for an agent session in a chat, started with --agent without --kind terminal`)
      return bad(`${cmd} is for an agent session started with --agent; ${args.id} is not one`)
    }
    // The CLI's `sessions stop` ends an agent session only: a terminal or chat session is the person's, in the app. A
    // controller stops either, as before, and so does a caller with no role (the Host's own)
    if (cmd === 'sessions-stop' && from?.rule.role !== undefined && from.rule.role !== 'controller')
      return bad('sessions stop ends an agent session started with --agent; end a terminal or chat session in the app')
    const s = await find(args.id)
    if (!s) return notFound(args.id)
    if (cmd === 'sessions-answer') {
      if (s.kind !== 'chat') return bad('sessions-answer is for chat sessions')
      if (args.proc !== undefined && args.proc !== s.procId) return notOpen(args.request as string, s.id)
      return answerChat(s, args.request as string, args.answer as ChatAnswer, marked)
    }
    if (cmd === 'sessions-stop') {
      if (!s.alive) return ended(s.id)
      if (s.kind === 'chat') {
        // Only a chat this Host holds is ended here. One the app holds is the app's to end: killing its process from
        // the Host would read as a crash there (review I3).
        if (!d.chats?.has(s.id)) return { status: 409, body: { error: `session ${s.id} is held by Astera on that machine; stop it there` } }
        d.chats.kill(s.id)
      } else if (s.ptyId) d.ptys.kill(s.ptyId)
      marked()
      return { status: 200, body: { stopped: true } }
    }
    if (s.kind === 'chat') return bad(`${cmd} is for terminal sessions; a chat takes sessions-send`)
    if (!s.alive || !s.ptyId) return ended(s.id)
    if (cmd === 'sessions-input') {
      if (typeof args.data !== 'string' || args.data === '') return bad('sessions-input needs --data')
      if (args.data.length > SESSION_INPUT_MAX) return bad(`sessions-input takes at most ${SESSION_INPUT_MAX} characters at a time`)
      // Raw input is sessions send's text: an agent's into a terminal at a prompt would answer it, and nothing is typed
      const fromAgent = controller !== null && agentCaller(controller)
      if (controller && fromAgent && d.sessions.sessionTurn) {
        const refused = await promptRefusal(d.sessions.sessionTurn, controller, s.id)
        if (refused) return refused
      }
      // Typing takes the size for this controller (registry `sizeOwner`); its terminal's own reports do not. An agent's
      // input is not a person's, as an agent's sessions send is not (controller ruling R6-1): it moves no person-write
      // mark, so it neither counts as a person's prompt in token accounting nor holds a finished Run's sessions open.
      d.ptys.write(s.ptyId, args.data, { ...(fromAgent ? {} : { person: true as const }), ...(side !== undefined ? { side } : {}) })
      marked()
      return { status: 200, body: { written: args.data.length } }
    }
    // sessions-resize
    const size = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000
    if (!size(args.cols) || !size(args.rows)) return bad('sessions-resize needs whole --cols and --rows from 1')
    // Applied while this controller owns the size, or when no local app holds the pty; otherwise kept for when it
    // types (registry `sizeOwner`, tmux's `window-size latest`).
    // `latest` tells the controller that typing takes the size here (an older Runtime does not say it); `reason` says who
    // has it: this machine's app (`held`), another controller (`other`), or a Host that keeps no holders (`unknown`).
    // A caller with no controller side acts for this machine (final review M4).
    const holders = d.holdersOf(s.ptyId)
    const applied = d.ptys.resizeFor(s.ptyId, side ?? 'local', args.cols, args.rows, { free: holders !== null && holders.length === 0 })
    if (!applied) {
      const owner = d.ptys.ownerOf(s.ptyId)
      const reason = holders === null ? 'unknown' : owner !== null && owner !== 'local' ? 'other' : 'held'
      return { status: 200, body: { applied: false, reason, latest: true } }
    }
    marked()
    return { status: 200, body: { applied: true, latest: true } }
  }

  /** Whose answer a card got, or did not take, when it came from a paired computer: several can show one card, and which of
   *  them let the agent go on is seen nowhere else. A decision, never the words of an answer. */
  const answerLine = (args: Record<string, unknown>, by: string, r: Reply): string => {
    const name = (v: unknown): string => JSON.stringify(String(v).slice(0, 80))
    const answer = args.answer as { kind?: unknown; decision?: unknown } | null | undefined
    const what = answer?.kind === 'approval' ? `approval ${REMOTE_DECISIONS.has(String(answer.decision)) ? String(answer.decision) : 'of no known kind'}` : answer?.kind === 'question' ? 'question' : 'of no known kind'
    const reason = (r.body as { reason?: unknown } | null)?.reason
    return `answer to ${name(args.request)} of session ${name(args.id)} by ${by}: ${what}${r.status === 200 ? '' : `, refused: ${typeof reason === 'string' ? reason : r.status}`}`
  }

  return {
    read: (cmd, args, caller) => (REMOTE_SESSION_READS.has(cmd) ? reads(cmd, args, caller) : null),
    change: (cmd, args, marked, side, principal, caller) => {
      if (!REMOTE_SESSION_CHANGES.has(cmd)) return null
      const done = changes(cmd, args, marked, side, principal, caller)
      if (cmd !== 'sessions-answer' || !principal || !d.log) return done
      const log = d.log
      return done.then((r) => (log(answerLine(args, principal.name, r)), r))
    },
    glance,
    turn: async (s) => {
      if (!d.acp?.has(s.id)) return facts.turnOf(s)
      return { status: d.acp.turnOf(s.id)?.status ?? 'unknown', prompt: d.acp.gate.open(s.id).length > 0 ? 'permission' : null }
    },
    dispose: () => facts.dispose()
  }
}
