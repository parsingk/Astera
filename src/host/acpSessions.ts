// The Host's ACP conversation sessions (S5 Task 7): each one an Astera session id (`acp_<12 hex>`), a registry record, a
// journal under the profile and, while it runs, one ACP connection to one agent process (no multiplex, spec 4.3). The
// Host owns them: they outlive the app, and every surface that reads a chat session reads them as `kind: 'chat'` rows.
//
// - **Spawn path** (create, native resume and checkpoint restart): Enforce and a sandboxed caller are refused before
//   anything is written or started (ACP is not an OS sandbox, spec 4.4, UA-18); then the `ext_` registration, its
//   folder, the launch gate (a person confirmed its exact command, args and env, and every secret it needs is stored:
//   nothing of it runs before, `--version` included), the version gate and the command as the reviewers resolve it; then
//   the spawn, as its own process group, with the protocol's line limit. The registration's env goes over
//   agentChildEnv's, for the version gate too, and under Astera's own values. A create of an OpenCode chat on a model
//   profile (model profiles design 3.3) reads the profile after the registration and checks its Ollama after the folder,
//   the version gate and the command, refused before anything is written; the child gets its inline config, and the
//   record keeps the binding it started on, beside `binding`.
// - **Resume** (Task 10, acpResume.ts): natively only from disconnected or unknown, and only with the binding the
//   session was started with (checked before the spawn, after the launch gate, and the agent's name and version once it
//   answers initialize); then recovering, the last agent seen to end, the next generation (its journal closed and
//   opened again), session/resume, else session/load (whose replay, the history the journal already holds, is counted
//   on the reconnect line and kept nowhere), and ready, or unknown with the error. A chat on a model profile is set to
//   the profile's model once its conversation is open and before it reads ready (ruling 29, putProfileModel); an agent
//   that cannot take it is refused MODEL_PROFILE_NOT_SELECTABLE, closed, and the session left as it was (refuseReopen).
//   A checkpoint restart closes the old session and starts a new one restartOf it, whose only prompt is a briefing made
//   from the old journal; a stop of the old one meanwhile cancels it.
// - **Lifecycle** (spec 3.3 and the plan's Ruling edges): every change goes through nextLifecycle, is journaled as
//   `session.state` and written to the registry. A turn runs only from `ready`; a second prompt meanwhile is refused
//   (BUSY), never queued or interleaved (Review Focus 2).
// - **Ends**: an agent that breaks the protocol fails the session (its tree is killed by the connection); one that exits
//   leaves it `disconnected`, `uncertain` when a turn was running. A cancel that is not seen to land kills the tree, waits
//   for its end and leaves `unknown` (spec 12.1: no orphan process).
// - **Journal**: opened lazily, one per session, never twice. What reaches it before it is open is held and written in
//   order. The conversation the views read is kept in memory from the lines the journal reports written (`onWrite`), so a
//   session that has not changed is answered without the disk; the journal itself is read once, at the first read after a
//   Host start (Review Focus 1).
// - **Host restart**: records are mapped through restartMapping and journaled; nothing is spawned or re-prompted (§3.5).
// - **A past conversation** (round 3, R10: History's 세션 이어하기 › 대화 for an Antigravity or OpenCode conversation): a
//   create that names one is checked as an agent terminal's start on it is (agentConversation.ts: the store, the version,
//   a session of either manager that holds it), then opened as the handshake allows, session/load (its replay is journaled
//   as the conversation the chat shows) else session/resume, and on a model profile set to the profile's model before its
//   first prompt (ruling 29). One that does not open, or whose agent does not take that model, leaves nothing: no row, no
//   record, no journal, no process.
// - **Permissions** (Task 8, acpPermissions.ts): a request asked within a turn goes to the approval gate with the
//   session's own choice when its start gave one (release step 5, Task 7a: a tick answers allow_once alone, an untick
//   asks), else the agentPermissionMode (yolo/manual) read then, and the record's unattended policy; while a card is open
//   the session is awaitingApproval, and a card never outlives its turn (a cancel, the turn's end or the agent's end
//   closes it). Outside a turn (a request read with an open's answer, while the session starts or recovers, between
//   turns, or late from a cancelled turn) ACP v1 gives a request no use and no card can wait: it is refused (reject_once,
//   else cancelled), in yolo too, and under a session's own tick. During a cancel, a close or the agent's end it is
//   answered cancelled. Never an option the agent did not offer.
// - **Usage** (model profiles design 3.9): an OpenCode chat's record keeps what each turn's prompt result reported, by
//   model (keepTurnUsage); `sessions facts` and `sessions read` carry it, never a list row.
import { randomBytes } from 'node:crypto'
import { homedir as osHomedir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ProcFactory, ProcLike } from '../core/sessions/proc'
import {
  openAcpConnection,
  type AcpAttachment,
  type AcpCommand,
  type AcpConfigOption,
  type AcpConnection,
  type AcpConnectionOptions,
  type AcpOpen,
  type AcpPermissionAsk,
  type AcpPermissionOutcome,
  type AcpUpdate,
  pastOpenOf,
  promptBlocksOf
} from '../core/acp/connection'
import type { HandshakeFacts } from '../core/acp/handshake'
import { JSONRPC_LINE_MAX_CHARS } from '../core/acp/jsonRpc'
import { AcpFailure, redactAgentText, watchExit } from '../core/acp/shared'
import { agentDialectOf, withheldCommandIn, type AcpDialect } from '../core/acp/dialect'
import { declaredStartOf } from '../core/agents/declared'
import { agentChildEnv, decidesAskingAtStart, resolveAgentCommand } from '../core/acp/spawn'
import { checkAgentVersion } from '../core/acp/version'
import { launchRefusalError, type LaunchCheck, type LaunchContext, type LaunchGate } from '../core/agents/launchGate'
import { applyRegistrationEnv } from '../core/agents/registrationEnv'
import { rm } from 'node:fs/promises'
import { catalogIdOf } from '../core/agents/catalog'
import { agentErrorOf, type AgentErrorCode } from '../core/agents/errors'
import { enforceUnavailable } from '../core/audit/enforce'
import type { AuditMode } from '../core/audit/types'
import { sandboxUnavailable } from '../core/sandbox/unavailable'
import { GROUP_KILL_GRACE_MS } from '../core/sessions/nodeProcFactory'
import { checkCwd } from '../core/sessions/pathProbe'
import { EXTERNAL_AGENT_ID, presetOf, type ExternalReviewer } from '../core/settings/externalReviewers'
import { profilePaths } from '../core/profile/paths'
import { normalizeUpdate, TOOL_TEXT_MAX, type EnvelopeDraft, type MessageDelta, type ProviderEventEnvelope } from '../core/acpSessions/envelope'
import { readGitSummary } from '../core/orchestration/exec/gitSummary'
import type { AgentHistoryStore } from '../core/agentHistory/types'
import { HOME_STORES } from '../core/agentHistory/homeStores'
import { accountDirOf } from '../core/agents/agentAccount'
import { isHomePreset } from '../core/agents/homeAgents'
import { homeOf } from '../core/agents/homeSignIn'
import { hermesAsksNever } from '../core/agents/hermesHome'
import type { VersionCheck } from '../core/acp/version'
import { JOURNAL_SEGMENT_MAX_BYTES, openSessionJournal, readJournal, type SessionJournal } from '../core/acpSessions/journal'
import { chatTurnsOf, conversationOf } from '../core/acpSessions/conversation'
import {
  CHECKPOINT_FROM,
  chatStatusOf,
  LifecycleError,
  NATIVE_RESUME_FROM,
  nextLifecycle,
  restartMapping,
  stateOf,
  stopPath,
  type AcpLifecycle
} from '../core/acpSessions/lifecycle'
import { localRuntimeId, newAcpSessionId, optionsUnredacted, readAcpRegistry, updateAcpRegistry, type AcpSessionRecord } from '../core/acpSessions/registry'
import { agentSessionTitle } from '../core/agentTerminals/registry'
import { defaultSessionTitle } from '../core/sessions/title'
import type { ChatToolsPort } from './chatTools'
import { createAcpPermissionGate, type AcpPermissionGate } from './acpPermissions'
import { checkConversationAgent, checkConversationStore, conversationOpen } from './agentConversation'
import { ACP_LOAD_OPEN_MS, BindingRefused, bindingMismatch, checkpointBriefing, coordinatorRestartPrompt, handshakeMismatch, shownHandshake, UNSUPPORTED_RESUME, type BindingMismatch } from './acpResume'
import type { AcpSessionCreate, AcpSessionsPort, ChatSendResult, ChatTurnState, HostSession, SessionSources } from '../core/orchestration/command'
import type { ConvTurn } from '../core/history/convTypes'
import type { ChatTurn } from '../core/sessions/chatRead'
import type { NotedThread } from '../core/slack/threadNote'
import { mergeOpencodeContent } from '../core/modelProfiles/opencodeConfig'
import { modelNotSelectable, modelOptionOf, modelProfileReopen, modelProfileStart, profileModelPick, type ConversationModel, type ModelProfileStart } from '../core/modelProfiles/start'
import { modelBindingOf } from '../core/modelProfiles/store'
import type { ModelBinding, ModelProfilesPort } from '../core/modelProfiles/types'
import { addModelUsage, answerUsageKeyOf, modelUsageRowsOf, observedModelOfOptions } from '../core/modelProfiles/usage'
import { tokensOf } from '../core/acp/client'
import { foreignLine } from '../core/log/foreign'

export type { AcpSessionCreate } from '../core/orchestration/command'

export type AcpSessionSignal = { type: 'status'; status: 'idle' | 'working' | 'waiting'; prompt?: 'permission' } | { type: 'ended' }

export interface AcpFacts {
  lifecycle: AcpLifecycle
  uncertain: boolean
  agentName: string
  resume: boolean
  load: boolean
  restartOf?: string
  /** Earlier events were rotated away, as far as the last read of the conversation knows. */
  trimmed: boolean
  /** The journal could not record everything (a failed write, an event it had to replace), also before a Host restart. */
  incomplete: boolean
  exitObserved?: boolean
  /** What the agent's prompt accepts besides text (its initialize answer); null before it answered. */
  prompt: { image: boolean; embeddedContext: boolean } | null
  /** The options the record holds, a copy. */
  configOptions: AcpConfigOption[]
  /** How many command lists the session has taken on any connection, never back down; the `/` list is read again when it moves. */
  commandsRev: number
  /** What became of the Astera tools at the last open: handed, none (no entry could be made), or refused by the agent. */
  tools?: 'handed' | 'none' | 'refused'
  /** The last start or turn failed for a sign-in the agent asked for (AUTH_REQUIRED), until a turn starts again: the chat
   *  says what to do about it (DeepSeek's sign-in tab). Absent otherwise. */
  signInNeeded?: true
}

export interface AcpSessionDeps {
  profileDir: string
  clientVersion: string
  platform: NodeJS.Platform
  agents(): Promise<ExternalReviewer[]>
  spawn: ProcFactory
  /** The environment an agent started in `cwd` gets before agentChildEnv takes Astera's own keys out. */
  env(cwd: string): NodeJS.ProcessEnv
  permissionMode(): Promise<'yolo' | 'manual'>
  policyMode(): Promise<AuditMode>
  appAttached(): boolean
  onAppChange(cb: () => void): () => void
  now?(): Date
  log(m: string): void
  /** The connection's timeouts (tests shorten the cancel wait); absent, the connection's own. */
  timeouts?: AcpConnectionOptions['timeouts']
  /** The version gate; absent, checkAgentVersion. Tests stub it, as the agent terminals' (no test runs a real agent). */
  checkVersion?(agent: ExternalReviewer, env: NodeJS.ProcessEnv, o?: { fresh?: boolean; timeoutMs?: number }): Promise<VersionCheck | null>
  /** The Host's launch gate (launchGate.ts), asked at every start before the version gate: a refusal is thrown as
   *  launchRefusalError and nothing of the agent runs. What it answers is the registration's env. */
  launch: LaunchGate
  /** The Host's agent terminal session that holds a conversation, running, being resumed or starting on it (round 3,
   *  R10): a create on it is refused as CONVERSATION_OPEN naming that session. Absent, none. */
  conversationHolder?(conversationId: string): string | undefined
  /** The last agent terminal session on a conversation (model profiles design 3.5): a new chat on it is compared against
   *  whichever of the two kinds was started last. Absent, none. */
  conversationBinding?(conversationId: string): ConversationModel | undefined
  /** The model profiles an OpenCode create names (model profiles design 3.3): read, and the profile's Ollama checked, at
   *  each such create. Absent, a create that names one is refused as MODEL_PROFILE_UNKNOWN. */
  modelProfiles?: ModelProfilesPort
  /** The Astera MCP server handed to each chat's agent at every open, with the gateway token it carries (chatTools.ts).
   *  Absent, a chat is handed none, as before. */
  chatTools?: ChatToolsPort
  /** The chat coordinator brief of the Run whose coordinator slot names this session, read as the orchestration state is
   *  now; null when it holds none (a finished Run, a Job that is gone or not coordinated from a chat). A checkpoint
   *  restart of such a session starts its replacement with this brief. Absent, none does. */
  coordinatorBrief?(sessionId: string): Promise<string | null>
  /** Moves a Run's coordinator slot from the old session to its checkpoint restart, before the restart's first prompt:
   *  the brief's first tool call is accepted by the slot's gate. Answers whether a slot moved. Absent, none moves here
   *  (the coordinator watch still moves it when it sees the new session). */
  rekeyCoordinator?(a: { oldSessionId: string; newSessionId: string }): Promise<boolean>
}

export interface AcpSessionManager {
  /** Reads the registry; maps every record through restartMapping, journals it, spawns nothing. */
  start(): Promise<void>
  create(o: AcpSessionCreate, c: { callerBoxed: boolean }): Promise<HostSession>
  rows(): HostSession[]
  /** `rows`, each chat's `skipsChecks` settled against Astera's permission mode, which is read once for the whole list. */
  listRows(): Promise<HostSession[]>
  /** The sessions whose agent process is alive now (the test `rows` gives `alive`); title is its tab's name:
   *  the one a person gave it, else its own, else its folder's. */
  live(): Array<{ id: string; cwd: string; title: string }>
  has(id: string): boolean
  /** The agent process of a session that is alive now, for a Runtime's overview to sum its process tree; null for one
   *  that is not alive or not known. */
  pidOf(id: string): number | null
  record(id: string): AcpSessionRecord | undefined
  facts(id: string): AcpFacts | undefined
  /** The commands the agent last offered, as its connection holds them; undefined for an unknown id. */
  commands(id: string): AcpCommand[] | undefined
  /** `attachments` (release step 8) go after the text as the blocks they make; the journal's user line holds the text and
   *  one placeholder line each, never a file's bytes. An image file that cannot be read rejects before the turn starts. */
  promptCapabilities(id: string): { image: boolean; embeddedContext: boolean } | null | undefined
  send(id: string, text: string, by?: { person: true }, attachments?: readonly AcpAttachment[]): Promise<ChatSendResult>
  turnOf(id: string): ChatTurnState | undefined
  cancel(id: string): Promise<{ outcome: 'confirmed' | 'unconfirmed' | 'not-running' }>
  stop(id: string): Promise<{ via: 'session/close' | 'kill' | 'already-closed' }>
  setOption(id: string, configId: string, value: string | boolean): Promise<AcpConfigOption[]>
  conversation(id: string, before?: number): Promise<{ turns: ConvTurn[]; from: number; more: boolean; available: true; version: string } | null>
  chatTurns(id: string, last: number): Promise<ChatTurn[]>
  /** Remembers the Slack thread the session owns (null: none) in its record. An unknown id is ignored. */
  setSlackThread(id: string, t: NotedThread | null): void
  /** The name a person gives the session (release step 7): AcpSessionsPort.rename. */
  rename(id: string, title: string | null): Promise<boolean>
  subscribe(cb: (id: string, s: AcpSessionSignal) => void): () => void
  /** Task 10. Without `checkpoint`: the session itself again, natively (session/resume, else session/load), from
   *  NATIVE_RESUME_FROM and only with the binding it was started with (BINDING_MISMATCH names what differs). With it: a
   *  new session restartOf this one, briefed from its journal, from CHECKPOINT_FROM; this one is closed first. Both go
   *  through the spawn path's refusals. Answers the row of the session that runs: this one, or the new one. A session
   *  started on a model profile is started on it again as it is now: one that changed or went since rejects `code:
   *  'MODEL_PROFILE_CHANGED'` (`details`) before anything is spawned, unless `acceptModelChange`. A chat resumed natively
   *  on a profile is set to the profile's model before it reads ready (ruling 29): an agent that cannot take it rejects
   *  `code: 'MODEL_PROFILE_NOT_SELECTABLE'` (`reason`), closed, with the session left as it was. */
  resume(id: string, o: { checkpoint: boolean; acceptModelChange?: boolean }, c: { callerBoxed: boolean }): Promise<HostSession>
  /** The session of this manager on a past conversation that holds it now (round 3, R10): one whose agent runs, or one
   *  starting or resuming on it; undefined for none. Its own sessions alone, for the Host's agent terminals: it never asks
   *  them back. */
  conversationHolder(conversationId: string): string | undefined
  /** The session of this manager started last on a conversation, whether or not on a model profile (design 3.5): its
   *  profile and its last start; undefined for none. Its own sessions alone, for the Host's agent terminals. */
  conversationBinding(conversationId: string): ConversationModel | undefined
  /** The sessions' open permission cards (Task 8): what the app shows and `chats pending`/`chats answer` reach. */
  readonly gate: Pick<AcpPermissionGate, 'open' | 'prompts' | 'answer'>
  /** Disposes connections, flushes journals; records stay as they are. */
  dispose(): Promise<void>
}

/** The command layer's port is a structural view of the manager: this fails to compile when the two drift apart. */
type PortOf<T extends AcpSessionsPort> = T
export type AcpSessionManagerPort = PortOf<AcpSessionManager>

/** How many turns one `conversation` page holds; `before` pages back from a page's `from`. */
export const CONVERSATION_PAGE_TURNS = 100
/** The events the in-memory conversation keeps, by their serialized size: the journal's own two segments. Past it the
 *  oldest go and the conversation reads as trimmed, as the journal does. */
const CONVERSATION_MEMORY_MAX = 2 * JOURNAL_SEGMENT_MAX_BYTES
/** Distinct unknown or malformed update names noticed per session; past this many no further notice is journaled. */
const NOTICED_MAX = 100
const NAME_MAX = 100
const ROW_SOURCES: SessionSources = { status: 'chat', prompt: 'chat', usage: 'none', conversation: 'chat' }
/** OpenCode's catalog id (core/agents/catalog.ts): the one agent whose chats keep their usage by model. */
const OPENCODE_CATALOG_ID = 'opencode'
/** The longest model name a usage row keeps, as the chat facts' `model` (remoteSessions.ts ACP_MODEL_MAX). */
const MODEL_MAX = 200
/** The lifecycles with no agent process behind them: a signal says the session ended there. */
const NO_PROCESS: ReadonlySet<AcpLifecycle> = new Set(['disconnected', 'unknown', 'failed', 'closed'])
/** How long an ended agent is waited for: the POSIX group kill's SIGTERM-to-SIGKILL grace, then time for the exit to be
 *  reported, so an agent that ignores SIGTERM is still seen to end. */
const EXIT_WAIT_MS = GROUP_KILL_GRACE_MS + 2_000
/** An attachment as the journal's user line holds it: where a link points, or that an image went; never bytes. */
const placeholderOf = (a: AcpAttachment): string => (a.kind === 'link' ? `[resource: ${pathToFileURL(a.path).href}]` : '[image]')

/** How long a lifecycle change waits for the journal to write what came before it. */
const FLUSH_WAIT_MS = 2_000
/** An agent's last words kept in a log line: their end, where a crash says why. */
const LAST_WORDS_MAX = 500

type EndReport = Parameters<NonNullable<AcpConnectionOptions['onEnd']>>[0]
type CancelOutcome = { outcome: 'confirmed' | 'unconfirmed' | 'not-running' }
type StopOutcome = { via: 'session/close' | 'kill' | 'already-closed' }
type CodedError = Error & { code: string; agent?: string; agentId?: string }

/** One turn in flight: its id, the messages it carried (each gets its `message.completed`), and when its end is journaled. */
interface Turn {
  id: string
  messages: Map<string, { messageId?: string; role: 'user' | 'assistant' }>
  done: Promise<void>
}

/** The session's conversation as the views read it: the journal's lines, bounded, and the turns made from them. */
interface Conv {
  events: ProviderEventEnvelope[]
  sizes: number[]
  bytes: number
  /** The journal on the disk was read (or the session began in this Host, its journal new). */
  loaded: boolean
  loading: Promise<void> | null
  trimmed: boolean
  turns: ConvTurn[] | null
  readFailed: boolean
}

interface Live {
  id: string
  rec: AcpSessionRecord
  /** The generation whose connection is listened to; a callback of any other is ignored (spec 4.3). 0: none. */
  gen: number
  proc: ProcLike | null
  /** `proc`'s end as it is seen (watchExit): a resume waits for the last agent's, an open's or a generation's. */
  procExit: { exited: Promise<void>; hasExited(): boolean } | null
  conn: AcpConnection | null
  /** The running agent's own ways (core/acp/dialect.ts), for the few agents that have some. */
  dialect?: AcpDialect
  journal: SessionJournal | null
  journalOpening: Promise<SessionJournal> | null
  /** The last generation's journal closing (Task 10): the next one opens once it has written everything. */
  journalClosing: Promise<void> | null
  /** Drafts put before the journal was open, written in order once it is. */
  drafts: EnvelopeDraft[]
  conv: Conv
  turn: Turn | null
  noticed: Set<string>
  lastError: string | null
  /** lastError is a sign-in the agent asked for (AcpFacts.signInNeeded). */
  signInNeeded: boolean
  /** An end the connection reported while a cancel waited: the cancel decides what it means. */
  pendingEnd: EndReport | null
  /** create's start or a native resume, while it runs: a stop waits for it (after ending the process, so a hung start
   *  does not hold it). */
  opening: Promise<void> | null
  /** A checkpoint restart from this session is under way: a second one, and a native resume, are refused meanwhile. */
  restarting: boolean
  /** A stop of this session that is not the restart's own close came during the restart: it cancels the restart. */
  restartStopped: boolean
  /** The updates a session/load replayed in this generation: counted on the reconnect line, journaled nowhere, except while
   *  `keepsReplay`. */
  replayed: number
  /** How many command lists this session has taken, on any of its connections: never goes back while the Host runs. */
  commandsRev: number
  /** What became of the Astera tools at this session's last open; undefined before the first open. */
  tools: 'handed' | 'none' | 'refused' | undefined
  /** A start on a past conversation is opening it (round 3, R10): what the agent replays is that conversation, journaled
   *  as it comes, since no journal holds it yet. */
  keepsReplay: boolean
  /** A start on a past conversation that did not open, taken back (forget): nothing of it is written any more. */
  forgotten: boolean
  stopAsked: boolean
  /** The last turn's end, until it is written and the session is ready again (a turn's lines are flushed first). */
  settling: Promise<void> | null
  /** The agent's end (an exit, a violation), until its lines are written and the lifecycle says so. */
  ending: Promise<void> | null
  canceling: Promise<CancelOutcome> | null
  stopping: Promise<StopOutcome> | null
  /** A registry write of this record queued and not begun: the next change rides on it. */
  queuedWrite: Promise<void> | null
  /** What subscribers were last told. */
  told: AcpSessionSignal | null
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/** The name a person gave a session (release step 7), when its record holds one: a record an edit spoiled holds none. */
const customTitleOf = (r: AcpSessionRecord): string | undefined => (typeof r.customTitle === 'string' && r.customTitle !== '' ? r.customTitle : undefined)

/** `agent`: its name; `agentId`: which one it is (catalogIdOf), where the command layer's words depend on it. */
function coded(message: string, code: string, agent?: string, agentId?: string): CodedError {
  return Object.assign(new Error(message), { code, ...(agent !== undefined ? { agent } : {}), ...(agentId !== undefined ? { agentId } : {}) })
}

/** A reopened chat whose agent did not take its profile's model (ruling 29, modelNotSelectable). */
const notSelectable = (e: unknown): e is Error & { code: 'MODEL_PROFILE_NOT_SELECTABLE' } => e instanceof Error && (e as { code?: unknown }).code === 'MODEL_PROFILE_NOT_SELECTABLE'

/** True once `p` settles, false when `ms` pass first. Never rejects. */
function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p.then(
      () => true,
      () => true
    ),
    new Promise<boolean>((r) => {
      timer = setTimeout(() => r(false), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

/** True once `conn`'s process is seen to end, false when `ms` pass first. */
function exitWithin(conn: AcpConnection, ms: number): Promise<boolean> {
  if (conn.hasExited()) return Promise.resolve(true)
  return settledWithin(conn.exited, ms)
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff
/** The first `n` characters of `s`, never half a surrogate pair. */
const headOf = (s: string, n: number): string => (n > 0 && isHigh(s.charCodeAt(n - 1)) ? s.slice(0, n - 1) : s.slice(0, n))
/** The last `n` characters of `s`, never half a surrogate pair. */
function endOf(s: string, n: number): string {
  if (n <= 0) return ''
  const from = Math.max(0, s.length - n)
  return from > 0 && isLow(s.charCodeAt(from)) ? s.slice(from + 1) : s.slice(from)
}
/** An agent's last words, redacted, kept to `max` characters from their end: a crash says why at the end. */
function lastWords(text: string, max: number): string {
  const r = redactAgentText(text, Number.MAX_SAFE_INTEGER)
  return r.length <= max ? r : `…${endOf(r, max - 1)}`
}
/** `text` redacted and, past `max`, cut in the middle: its start says what failed, its end (a crash's last words) why. */
function bothEnds(text: string, max: number): string {
  const r = redactAgentText(text, Number.MAX_SAFE_INTEGER)
  if (r.length <= max) return r
  const gap = ' … '
  const head = Math.floor(max / 4)
  return `${headOf(r, head)}${gap}${endOf(r, max - head - gap.length)}`
}

export function createAcpSessionManager(d: AcpSessionDeps): AcpSessionManager {
  const sessions = new Map<string, Live>()
  const listeners = new Set<(id: string, s: AcpSessionSignal) => void>()
  let disposed = false
  let disposing: Promise<void> | null = null
  /** Every registry write, in order: what settles before an answer reads the disk. */
  let writes: Promise<void> = Promise.resolve()

  const now = (): Date => (d.now ? d.now() : new Date())
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      // a log that throws is no reason for a session to fail
    }
  }
  const dirOf = (id: string): string => path.join(profilePaths(d.profileDir).acpSessions, id)

  // The approval gate (Task 8): its lines go to the session's journal with the running turn's id, and its first card
  // opening or last closing moves the lifecycle (cardsChanged)
  const gate = createAcpPermissionGate({
    journal: (sid, draft) => {
      const s = sessions.get(sid)
      if (s === undefined) return
      put(s, draft.turnId === undefined && s.turn !== null ? { ...draft, turnId: s.turn.id } : draft)
    },
    appAttached: () => d.appAttached(),
    onAppChange: (cb) => d.onAppChange(cb),
    signal: (sid, waiting) => {
      const s = sessions.get(sid)
      if (s !== undefined) cardsChanged(s, waiting)
    },
    log
  })

  function liveOf(rec: AcpSessionRecord, fresh: boolean): Live {
    return {
      id: rec.id,
      rec,
      gen: 0,
      proc: null,
      procExit: null,
      conn: null,
      journal: null,
      journalOpening: null,
      journalClosing: null,
      drafts: [],
      conv: { events: [], sizes: [], bytes: 0, loaded: fresh, loading: null, trimmed: false, turns: null, readFailed: false },
      turn: null,
      noticed: new Set(),
      lastError: null,
      signInNeeded: false,
      pendingEnd: null,
      opening: null,
      restarting: false,
      restartStopped: false,
      replayed: 0,
      commandsRev: 0,
      tools: undefined,
      keepsReplay: false,
      forgotten: false,
      stopAsked: false,
      settling: null,
      ending: null,
      canceling: null,
      stopping: null,
      queuedWrite: null,
      told: null
    }
  }

  // ---- the registry ----

  /** Writes the record as it is when the write begins; never rejects (a failure is logged). */
  function persist(s: Live): Promise<void> {
    if (s.forgotten) return Promise.resolve()
    if (s.queuedWrite) return s.queuedWrite
    const p = writes.then(async () => {
      s.queuedWrite = null
      const snapshot = structuredClone(s.rec)
      await updateAcpRegistry(d.profileDir, (records) => {
        const i = records.findIndex((r) => r.id === snapshot.id)
        if (i < 0) return [...records, snapshot]
        const out = records.slice()
        out[i] = snapshot
        return out
      })
    })
    const quiet = p.catch((e: unknown) => log(`acp session ${s.id}: its record could not be written: ${messageOf(e)}`))
    s.queuedWrite = quiet
    writes = quiet
    return quiet
  }

  function markIncomplete(s: Live): void {
    if (s.rec.journalIncomplete === true) return
    s.rec.journalIncomplete = true
    void persist(s)
  }

  // ---- the journal and the conversation it feeds ----

  function openJournal(s: Live): Promise<SessionJournal> {
    if (s.journal) return Promise.resolve(s.journal)
    if (s.journalOpening) return s.journalOpening
    const open = (): Promise<SessionJournal> =>
      openSessionJournal(dirOf(s.id), {
        sessionId: s.id,
        providerId: s.rec.agent.id,
        runtimeId: s.rec.binding.runtimeId,
        generation: s.rec.generation,
        ...(d.now ? { now: d.now } : {}),
        // The journal logs only a failure, and is incomplete from then on: the record says so, also after a restart
        log: (m) => {
          log(m)
          markIncomplete(s)
        },
        onWrite: (e) => written(s, e)
      })
    // A new generation's journal opens once the last one's has written everything (carried from Tasks 5 and 7): two
    // journals never write the folder at once, and the open reads the last one's lines
    const opening = (s.journalClosing ? s.journalClosing.then(open) : open()).then(
      (j) => {
        s.journal = j
        s.journalOpening = null
        for (const x of s.drafts.splice(0)) j.append(x)
        if (j.incomplete) markIncomplete(s)
        // Opened after the Host disposed: closed at once, nothing is left open behind it
        if (disposed) void j.close()
        return j
      },
      (e: unknown) => {
        s.journalOpening = null
        s.drafts.length = 0
        log(`acp session ${s.id}: its journal could not be opened: ${messageOf(e)}`)
        markIncomplete(s)
        throw e
      }
    )
    s.journalOpening = opening
    return opening
  }

  /** One event for the session's journal, in order with every other. A message of the running turn is remembered for
   *  its `message.completed`. Nothing is journaled once the manager is disposed. */
  function put(s: Live, draft: EnvelopeDraft): void {
    if (disposed || s.forgotten) return
    if (draft.kind === 'message.delta' && draft.replayed !== true && draft.turnId !== undefined && s.turn?.id === draft.turnId) {
      const p = draft.payload as MessageDelta
      s.turn.messages.set(`${p.role}\n${p.messageId ?? ''}`, { ...(p.messageId !== undefined ? { messageId: p.messageId } : {}), role: p.role })
    }
    if (s.journal) {
      s.journal.append(draft)
      return
    }
    s.drafts.push(draft)
    void openJournal(s).catch(() => {})
  }

  /** A line the journal wrote: the in-memory conversation follows it (Review Focus 1). */
  function written(s: Live, e: ProviderEventEnvelope): void {
    addEvent(s.conv, e)
    s.conv.turns = null
  }

  function addEvent(c: Conv, e: ProviderEventEnvelope): void {
    let size = 0
    try {
      size = JSON.stringify(e).length
    } catch {
      size = 0
    }
    c.events.push(e)
    c.sizes.push(size)
    c.bytes += size
    while (c.bytes > CONVERSATION_MEMORY_MAX && c.events.length > 1) {
      c.events.shift()
      c.bytes -= c.sizes.shift() ?? 0
      c.trimmed = true
    }
  }

  /** The journal on the disk, read once after a Host start, joined with what was written since. A failed read is logged
   *  once and tried again at the next read; what is in memory is answered meanwhile. */
  function load(s: Live): Promise<void> {
    const c = s.conv
    if (c.loaded) return Promise.resolve()
    if (c.loading) return c.loading
    c.loading = (async () => {
      try {
        const r = await readJournal(dirOf(s.id))
        const known = new Set(r.events.map((e) => e.eventId))
        const since = c.events.filter((e) => !known.has(e.eventId))
        c.events = []
        c.sizes = []
        c.bytes = 0
        for (const e of [...r.events, ...since]) addEvent(c, e)
        c.trimmed = c.trimmed || r.trimmed
        c.loaded = true
        c.turns = null
      } catch (e) {
        if (!c.readFailed) log(`acp session ${s.id}: its journal could not be read: ${messageOf(e)}`)
        c.readFailed = true
      } finally {
        c.loading = null
      }
    })()
    return c.loading
  }

  async function turnsOf(s: Live): Promise<ConvTurn[]> {
    await load(s)
    if (s.conv.turns === null) s.conv.turns = conversationOf(s.conv.events)
    return s.conv.turns
  }

  /** Waits, at most FLUSH_WAIT_MS, until the journal has written every line put so far (one still opening included). */
  function flushed(s: Live): Promise<void> {
    const flush = (async () => {
      const j = s.journal ?? (s.journalOpening ? await s.journalOpening.catch(() => null) : null)
      await j?.flush()
    })()
    return settledWithin(flush, FLUSH_WAIT_MS).then(() => undefined)
  }

  /** The session's next generation (spec 4.3): the journal of the last one is closed once what it holds is written, and
   *  the next line opens it again under the new generation, numbered from 1 (carried from Tasks 5 and 7: the close is
   *  awaited before the reopen). The generation is on the disk before the new agent is spawned. */
  async function nextGeneration(s: Live): Promise<void> {
    const last = s.journal ?? (s.journalOpening ? await s.journalOpening.catch(() => null) : null)
    // Synchronous from here: nothing is put between the close and the new generation
    s.journal = null
    if (last !== null) {
      const closing = last.close().catch(() => {})
      s.journalClosing = closing
      void closing.then(() => {
        if (s.journalClosing === closing) s.journalClosing = null
      })
    }
    s.rec.generation += 1
    s.rec.updatedAt = now().toISOString()
    await persist(s)
  }

  const versionOf = (s: Live): string => {
    const last = s.conv.events.at(-1)
    return last === undefined ? '0:0' : `${last.generation}:${last.sequence}`
  }

  // ---- the lifecycle ----

  /** Tells subscribers what the lifecycle means for a chat session, when that changed. `quiet`: only remembered (a
   *  record loaded at start, which nothing has heard of yet). */
  function signal(s: Live, quiet = false): void {
    const next = signalOf(s.rec.lifecycle)
    if (s.told !== null && JSON.stringify(s.told) === JSON.stringify(next)) return
    s.told = next
    if (quiet) return
    tellAll(s, next)
  }

  /** What the lifecycle means for a chat session's subscribers. */
  function signalOf(l: AcpLifecycle): AcpSessionSignal {
    if (NO_PROCESS.has(l)) return { type: 'ended' }
    return { type: 'status', status: chatStatusOf(l), ...(l === 'awaitingApproval' ? { prompt: 'permission' as const } : {}) }
  }

  /** Tells every subscriber, each apart: one that throws stops neither the others nor the session. */
  function tellAll(s: Live, next: AcpSessionSignal): void {
    for (const cb of [...listeners]) {
      try {
        cb(s.id, next)
      } catch (e) {
        log(`acp session ${s.id}: a subscriber failed: ${messageOf(e)}`)
      }
    }
  }

  /** One lifecycle change, through the table: journaled, written, told. False, and logged, for one the table refuses. */
  function transition(s: Live, to: AcpLifecycle, reason: string, patch?: (r: AcpSessionRecord) => void): boolean {
    if (disposed) return false
    const from = s.rec.lifecycle
    try {
      nextLifecycle(from, to)
    } catch (e) {
      if (!(e instanceof LifecycleError)) throw e
      log(`acp session ${s.id}: ${e.message} (${reason}); left ${from}`)
      return false
    }
    s.rec.lifecycle = to
    // The agent's process is gone: its gateway token goes with it
    if (NO_PROCESS.has(to)) d.chatTools?.drop(s.id)
    patch?.(s.rec)
    s.rec.updatedAt = now().toISOString()
    put(s, { kind: 'session.state', payload: { from, to, reason } })
    void persist(s)
    signal(s)
    return true
  }

  /** What an OpenCode chat's turn reported of its usage in its prompt result, added to its record by the model that answered
   *  (model profiles design 3.9, ruling 20), as a terminal's answers are (answerUsageKeyOf): the model its model option
   *  names now (`provider/model` split at the first `/`). Under the binding it was started on while that is the binding's
   *  model or the option names none; any other model on no profile, billing unknown; with neither, the unknown provider.
   *  A result with no `usage` adds nothing. Another agent's chat keeps none: the new fields are OpenCode's alone, and its
   *  option need not name a provider. */
  function keepTurnUsage(s: Live, reported: unknown): void {
    if (reported === undefined || s.rec.agent.id !== OPENCODE_CATALOG_ID) return
    // Tokens only, never a cost: the cost OpenCode reports (usage_update) is the session's running total, not the turn's,
    // so adding it at each turn would count it again; the prompt result carries none
    const tokens = tokensOf(reported)
    // The option is the agent's own text: kept redacted, as every agent text shown is, so each reader serves the same
    const seen = observedModelOfOptions(s.rec.configOptions)
    const observed = seen && { modelProviderId: redactAgentText(seen.modelProviderId, MODEL_MAX), modelId: redactAgentText(seen.modelId, MODEL_MAX) }
    const key = answerUsageKeyOf(s.rec.agent.instanceId, modelBindingOf(s.rec.modelBinding), observed)
    s.rec.usage = addModelUsage(modelUsageRowsOf(s.rec.usage), key, tokens ? { tokens } : {})
    void persist(s)
  }

  /** Ends the running turn in the journal: every message it carried completed, then its end. */
  function finishTurn(s: Live, stopReason: string): void {
    const t = s.turn
    if (t === null) return
    s.turn = null
    for (const m of t.messages.values()) put(s, { kind: 'message.completed', payload: { ...m, final: true }, turnId: t.id })
    put(s, { kind: 'turn.finished', payload: { turnId: t.id, stopReason }, turnId: t.id })
  }

  /** The agent process ended, or broke the protocol, outside a cancel and a stop. Its lines are written before the
   *  lifecycle (and the `ended` signal) says so: whoever reacts to the end reads the whole of it. Meanwhile `ending` refuses
   *  a send, and a cancel or a stop waits for it. */
  function ended(s: Live, e: EndReport, midTurn: boolean): Promise<void> {
    if (s.ending) return s.ending
    // Set first: the cards closed below leave the lifecycle to this end (awaitingApproval goes straight to it)
    let over: () => void = () => {}
    const ending = new Promise<void>((r) => (over = r))
    s.ending = ending
    if (e.stderrTail) log(foreignLine(`acp session ${s.id}`, lastWords(e.stderrTail, LAST_WORDS_MAX)))
    const turnId = s.turn?.id
    if (e.kind === 'violation') {
      put(s, { kind: 'error', payload: { code: 'PROTOCOL_ERROR', message: redactAgentText(e.detail ?? 'the agent broke the protocol', TOOL_TEXT_MAX) }, ...(turnId ? { turnId } : {}) })
    } else {
      put(s, { kind: 'transport.disconnected', payload: { generation: s.rec.generation, exitCode: e.exitCode, ...(midTurn ? { uncertain: true } : {}) } })
    }
    // The connection answered the agent's open requests cancelled as it ended; the cards close with the turn
    gate.closeAll(s.id, 'cancel')
    finishTurn(s, 'unknown')
    void (async () => {
      await flushed(s)
      if (e.kind === 'violation') transition(s, 'failed', 'violation')
      else
        transition(s, 'disconnected', 'exited', (r) => {
          if (midTurn) r.uncertain = true
          else delete r.uncertain
        })
    })()
      .catch((x: unknown) => log(`acp session ${s.id}: the agent's end could not be recorded: ${messageOf(x)}`))
      .finally(() => {
        s.ending = null
        over()
      })
    return ending
  }

  function onEnd(s: Live, e: EndReport): void {
    const l = s.rec.lifecycle
    if (l === 'canceling') {
      s.pendingEnd = e
      return
    }
    if (l === 'closing') {
      if (e.kind === 'exited') put(s, { kind: 'transport.disconnected', payload: { generation: s.rec.generation, exitCode: e.exitCode } })
      return
    }
    // Opened, and ended before the resume read it ready: the resume fails with it
    if (l === 'recovering') {
      s.pendingEnd = e
      return
    }
    // Mid-turn only while a turn is open: one whose end is being written is over
    if (l === 'ready' || l === 'running' || l === 'awaitingApproval') {
      void ended(s, e, l !== 'ready' && s.turn !== null)
      return
    }
    log(`acp session ${s.id}: the agent ${e.kind === 'exited' ? 'exited' : 'broke the protocol'} while ${l}`)
  }

  function onUpdate(s: Live, upd: AcpUpdate): void {
    // A session/load's replay is the agent's history again, which the journal holds as it happened: it is counted for the
    // reconnect line and kept nowhere (fix round 1 ruling). Journaled line by line, each load added the whole history
    // again and pushed the real turns out of the journal's two segments; nothing reads replayed lines but to skip them.
    // A start on a past conversation is the exception (round 3, R10): no journal holds it yet, so its replay is journaled
    // as the conversation itself, once
    if (upd.replaying) s.replayed += 1
    if (upd.update.sessionUpdate === 'available_commands_update') s.commandsRev += 1
    if (upd.replaying && !s.keepsReplay) return
    const u = upd.replaying ? { ...upd, replaying: false } : upd
    const turnId = s.turn?.id
    for (const draft of normalizeUpdate(u, turnId)) {
      if (draft.kind === 'notice') {
        // Once per name per session: an agent that repeats an update this build does not know is not a flood
        const p = draft.payload as { cause?: string; update?: string }
        const key = `${p.cause ?? ''}\n${p.update ?? ''}`
        if (s.noticed.has(key)) continue
        if (s.noticed.size >= NOTICED_MAX) continue
        s.noticed.add(key)
      }
      put(s, draft)
    }
    // The live options, as the connection holds them; never the journal's redacted copy
    if ((u.update.sessionUpdate === 'config_option_update' || u.update.sessionUpdate === 'current_mode_update') && s.conn !== null) {
      s.rec.configOptions = s.conn.configOptions()
      void persist(s)
    }
  }

  /** What was said before in a past conversation its agent opened by session/resume, which replays nothing (DeepSeek
   *  Harness): read from the agent's own record of it in its folder (core/agentHistory), and journaled as a session/load's
   *  replay is, each message a turn of its own (two asks in a row are two bubbles, round 3 fix round H9). An agent that
   *  keeps no such record, a record not there and one that cannot be read leave the conversation as the agent opened it:
   *  never a reason to refuse it. */
  async function putRecorded(s: Live, p: Prepared, conversationId: string): Promise<void> {
    const preset = presetOf(p.registration)
    if (!isHomePreset(preset)) return
    const home = homeOf(preset, p.env, osHomedir(), accountDirOf(p.registration))
    const said = await HOME_STORES[preset].messages(home, conversationId, { log: (l) => log(`acp session ${s.id}: ${l}`) }).catch((e: unknown) => {
      log(`acp session ${s.id}: what was said before in ${conversationId} could not be read: ${messageOf(e)}`)
      return []
    })
    said.forEach((m, i) => {
      const update = { sessionUpdate: m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', messageId: `recorded-${i}`, content: { type: 'text', text: m.text } }
      for (const draft of normalizeUpdate({ update, replaying: false }, undefined)) put(s, draft)
    })
  }

  /** A permission request of the agent, routed by what the session is doing when it is read (after the mode, which may
   *  outlast a cancel): within a turn to the gate's policy and cards; during a cancel, a close or the end answered
   *  cancelled; outside a turn refused, yolo or not (a cancelled turn's tool asking late is never allowed). Never throws. */
  async function permission(s: Live, ask: AcpPermissionAsk, current: () => boolean): Promise<AcpPermissionOutcome> {
    // The session's own choice (release step 5, Task 7a), which needs no settings file; else the app-wide mode, read now
    const own = typeof s.rec.bypass === 'boolean' ? s.rec.bypass : undefined
    let mode: 'yolo' | 'manual' = 'manual'
    if (own !== undefined) mode = own ? 'yolo' : 'manual'
    else {
      try {
        mode = await d.permissionMode()
      } catch (e) {
        log(`acp session ${s.id}: the permission mode could not be read (${messageOf(e)}); answered as manual`)
      }
    }
    if (!current()) return { outcome: 'cancelled' }
    const l = s.rec.lifecycle
    if (l === 'canceling' || l === 'closing' || s.stopAsked || s.ending !== null || NO_PROCESS.has(l)) return gate.refuse(s.id, ask, 'cancel')
    if ((l === 'running' || l === 'awaitingApproval') && s.turn !== null)
      return gate.ask(s.id, ask, { mode, unattended: s.rec.unattended ?? 'hold', ...(own === true ? { onceOnly: true } : {}) })
    // Starting, recovering, ready, or a turn's end being written: no turn asked for it, and none holds a card
    return gate.refuse(s.id, ask, 'no-turn')
  }

  /** The gate opened the session's first card (`waiting`) or closed its last. Within a turn the lifecycle follows it; a
   *  card closed by a cancel (canceling) or the agent's end (ending) leaves the lifecycle to them. */
  function cardsChanged(s: Live, waiting: boolean): void {
    const l = s.rec.lifecycle
    if (waiting) {
      if (l === 'running' && s.turn !== null) transition(s, 'awaitingApproval', 'permission')
    } else if (l === 'awaitingApproval' && s.ending === null) transition(s, 'running', 'permission-answered')
  }

  // ---- starting an agent ----

  interface Prepared {
    registration: ExternalReviewer
    file: string
    args: string[]
    env: Record<string, string | undefined>
    /** The model profile the agent is started on, which the new session's record keeps; absent for none. */
    modelBinding?: ModelBinding
  }

  /** What the launch gate let through: the registration's env, which every start of it is given. */
  type Admitted = Extract<LaunchCheck, { ok: true }>

  /** The launch gate's answer for `registration` (launchGate.ts), or its refusal thrown (launchRefusalError). A gate that
   *  throws stops the start as well: a failure is never read as an answer. */
  async function admit(registration: ExternalReviewer, ctx: LaunchContext): Promise<Admitted> {
    const gate = await d.launch.check(registration, ctx)
    if (!gate.ok) throw launchRefusalError(gate.refusal)
    return gate
  }

  /** What a start on a model profile runs on (model profiles design 3.3): the profile read, with no request made
   *  (modelProfileStart refuses otherwise); `startable` checks its Ollama. Absent `modelProfile`, nothing. */
  const modelOf = async (registration: ExternalReviewer, modelProfile: string | undefined): Promise<ModelProfileStart | undefined> =>
    modelProfile === undefined ? undefined : modelProfileStart(d.modelProfiles, modelProfile, { name: registration.name, opencode: presetOf(registration) === 'opencode' })

  /** A conversation reopened on the profile its session started on (model profiles design 3.5): that session's binding, and
   *  whether the person accepted a change of it. */
  interface Reopen {
    binding: ModelBinding
    accept: boolean
  }

  /** The session of this manager started last on a conversation (its `startedAt`, else its `createdAt`; of two at the same
   *  time the one listed later), with or without a profile: its binding (none for one an edit spoiled) and its last start.
   *  A chat keeps no earlier models: it takes the config's model at each open (measured). */
  function ownLastOn(conversationId: string): ConversationModel | undefined {
    const startOf = (r: AcpSessionRecord): string => (typeof r.startedAt === 'string' ? r.startedAt : r.createdAt)
    let latest: AcpSessionRecord | undefined
    for (const s of sessions.values()) {
      if (s.rec.binding.providerSessionId !== conversationId) continue
      if (latest === undefined || startOf(s.rec) >= startOf(latest)) latest = s.rec
    }
    if (latest === undefined) return undefined
    const binding = modelBindingOf(latest.modelBinding)
    return { ...(binding !== undefined ? { binding } : {}), at: startOf(latest) }
  }

  /** The last session on a conversation of either kind: this manager's, or the terminals' when that one was started later. */
  function lastOnConversation(conversationId: string): ConversationModel | undefined {
    const own = ownLastOn(conversationId)
    const terminal = d.conversationBinding?.(conversationId)
    return terminal !== undefined && (own === undefined || terminal.at > own.at) ? terminal : own
  }

  /** ACP is no OS sandbox (spec 4.4, UA-18): an Enforce profile, or a caller in its CLI's sandbox, starts no agent, for a
   *  create, a native resume and a checkpoint restart alike. */
  async function refuseUnsandboxed(callerBoxed: boolean): Promise<void> {
    if ((await d.policyMode()) === 'enforce') throw enforceUnavailable('acp-agent')
    if (callerBoxed) throw sandboxUnavailable('acp-agent')
  }

  const registrationOf = async (agentId: string): Promise<ExternalReviewer | undefined> =>
    EXTERNAL_AGENT_ID.test(agentId) ? (await d.agents()).find((a) => a.id === agentId) : undefined

  /** Everything that can refuse a spawn, before anything is written or started: create's and a checkpoint restart's.
   *  `modelProfile`: the one a create names, refused here after the registration. `reopen`: a checkpoint restart's, the
   *  binding of the session it is made from (startable). `ctx`: what the launch gate is asked with, the id the new session
   *  will have (ruling R16). */
  async function prepare(agentId: string, cwd: string, callerBoxed: boolean, o: { modelProfile?: string; reopen?: Reopen; ctx?: LaunchContext; bypass?: boolean } = {}): Promise<Prepared> {
    await refuseUnsandboxed(callerBoxed)
    const registration = await registrationOf(agentId)
    if (registration === undefined) throw coded(`no agent is registered as ${agentId}`, 'NOT_FOUND')
    const model = await modelOf(registration, o.modelProfile)
    return startable(registration, cwd, {
      ...(model !== undefined ? { model } : {}),
      ...(o.reopen !== undefined ? { reopen: o.reopen } : {}),
      ...(o.ctx !== undefined ? { ctx: o.ctx } : {}),
      ...(o.bypass !== undefined ? { bypass: o.bypass } : {})
    })
  }

  /** The id a new session will have, made before its start is checked so the launch gate is asked with it (ruling R16), as
   *  a create on a past conversation makes its own. Only made: nothing holds it until startNew writes its record. */
  function freshSessionId(): string {
    let id = newAcpSessionId()
    while (sessions.has(id)) id = newAcpSessionId()
    return id
  }

  const checkVersion =
    d.checkVersion ?? ((agent: ExternalReviewer, env: NodeJS.ProcessEnv, o?: { fresh?: boolean; timeoutMs?: number }) => checkAgentVersion(agent, { platform: d.platform, env, ...o }))

  /** The folder, the launch gate, the version gate and the command of `registration`: the rest of the spawn path. The
   *  launch gate is asked with `ctx` (the session's id where the start knows it), unless the start was `admitted` already
   *  (a native resume asks before its binding check); its env goes over agentChildEnv's, for the version gate too, and
   *  under the model profile's. `store`: the store of the past conversation a create opens (round 3, R10), checked
   *  against the agent and its settled version as an agent terminal's start checks it (agentConversation.ts), after the
   *  version gate and before the command. `model`: the model profile it starts on, its Ollama checked after every other
   *  refusal here, whose inline config goes into the environment over the person's own (both majors read it, measured);
   *  an ACP child gets no permission map there. `reopen`: the binding of a conversation reopened (a native resume, a
   *  checkpoint restart, a new chat on it), held to the profile as it is now after the version gate (modelProfileReopen):
   *  an ACP session takes the config's model at its open (measured), so no last model is kept and none is added. A change
   *  not accepted is refused MODEL_PROFILE_CHANGED here, before anything is written or spawned. */
  async function startable(
    registration: ExternalReviewer,
    cwd: string,
    o: { store?: AgentHistoryStore; model?: ModelProfileStart; reopen?: Reopen; ctx?: LaunchContext; admitted?: Admitted; bypass?: boolean } = {}
  ): Promise<Prepared> {
    const { store } = o
    // A declared agent its plugin cannot run now (provider plugin SDK §7) is refused in the list's words before anything
    if (registration.plugin !== undefined) {
      const start = declaredStartOf(registration, 'acp')
      if (!start.ok) throw coded(start.error, start.code, registration.name, registration.plugin)
    }
    await checkCwd(cwd, undefined, `CWD_MISSING: ${cwd} does not exist`)
    // A person confirmed this exact command, args and env, and every secret it needs is stored: before anything of the
    // agent runs, its version included
    const allowed = o.admitted ?? (await admit(registration, o.ctx ?? {}))
    const baseEnv = d.env(cwd)
    // The version gate runs the program too: with the registration's env, as the agent gets it
    const versionEnv = applyRegistrationEnv({ ...baseEnv }, allowed.env, d.platform)
    // Every start, so an agent downgraded since its Test is caught before it runs
    let versionGate = await checkVersion(registration, versionEnv)
    // OpenCode's major says which store it opens: one not read (its first read after an update can time out) is read once
    // more, afresh and with more time, as an agent terminal's start reads it
    if (store !== undefined && presetOf(registration) === 'opencode' && versionGate !== null && versionGate.version === null) {
      const again = await checkVersion(registration, versionEnv, { fresh: true, timeoutMs: 15_000 })
      if (again?.version != null) versionGate = again
    }
    if (versionGate?.refusal) throw coded(versionGate.refusal, agentErrorOf({ kind: 'too-old' }).code, registration.name)
    if (store !== undefined) checkConversationStore(registration, store, versionGate?.version ?? null)
    let model = o.model
    let modelBinding = o.model?.binding
    if (o.reopen !== undefined) {
      const reopened = await modelProfileReopen(d.modelProfiles, o.reopen.binding, { name: registration.name, opencode: presetOf(registration) === 'opencode' }, { accept: o.reopen.accept, keepsLast: false })
      model = reopened.start
      modelBinding = reopened.binding
    }
    // An agent that decides at its start whether it asks: the chat's own choice, else Astera's mode as it is now (read
    // for no other agent, whose asking `permission` decides at each request)
    const skips = !decidesAskingAtStart(registration) ? undefined : typeof o.bypass === 'boolean' ? o.bypass : (await appMode()) === 'yolo'
    const resolved = await resolveAgentCommand(registration, d.platform, skips === undefined ? {} : { permission: skips ? 'skip' : 'ask' })
    if (!resolved.ok) throw coded(`${registration.name} cannot be started: ${resolved.error}`, 'COMMAND_REFUSED', registration.name)
    // The registration's env over agentChildEnv's, before the model profile's inline config
    const env = { ...applyRegistrationEnv(agentChildEnv(baseEnv, d.platform), allowed.env, d.platform), ...resolved.env }
    // Hermes asks before a dangerous command only as its profile says: one whose approvals are off is not opened in a chat
    // that asks (spec 2026-12-19), read from the profile the chat runs on
    if (presetOf(registration) === 'hermes') {
      const asks = o.bypass === false || (o.bypass === undefined && (await appMode()) !== 'yolo')
      if (asks && (await hermesAsksNever(homeOf('hermes', env, osHomedir(), accountDirOf(registration), d.platform))))
        throw coded(`${registration.name}'s profile never asks before a dangerous command (approvals.mode: off), so it does not open in a chat that asks`, 'HERMES_ASKS_NEVER', registration.name, catalogIdOf(registration))
    }
    if (model === undefined) return { registration, file: resolved.file, args: resolved.args, env }
    // The model profile's Ollama, a request: after the folder, the version gate and the command
    await model.check()
    env.OPENCODE_CONFIG_CONTENT = mergeOpencodeContent(baseEnv.OPENCODE_CONFIG_CONTENT, { profile: model.config })
    return { registration, file: resolved.file, args: resolved.args, env, ...(modelBinding !== undefined ? { modelBinding } : {}) }
  }

  /** Spawns generation `s.rec.generation` and opens its connection. `onHandshake` runs once initialize has answered,
   *  before any session/* request: whatever it journals comes before every update of the session, those the agent sends
   *  with its open answer included (they reach onUpdate before openAcpConnection resolves). */
  async function launch(
    s: Live,
    p: Prepared,
    how: {
      open: AcpOpen
      /** A resume's binding check (handshakeMismatch): anything but null refuses the agent before any session/* request. */
      check?(h: HandshakeFacts): BindingMismatch | null
      /** The open's deadline when it is not the connection's own (a session/load's replay). */
      openMs?: number
      onHandshake(h: HandshakeFacts): void
    }
  ): Promise<AcpConnection> {
    const gen = s.rec.generation
    s.gen = gen
    s.conn = null
    s.proc = null
    s.procExit = null
    const current = (): boolean => !disposed && s.gen === gen
    // Nothing is spawned once the Host disposes: dispose would not know of it
    if (disposed) throw new Error('the Host is shutting down')
    // A new token for this generation: the one before it was dropped with its process
    const servers = d.chatTools?.hand(s.id, s.rec.cwd) ?? []
    // An agent that gives them only seconds to answer has them warmed as it starts (dialect mcpConnectMs)
    if (servers.length > 0 && agentDialectOf(p.registration)?.mcpConnectMs !== undefined) d.chatTools?.warm?.()
    let proc: ProcLike
    try {
      // Its end seen here too: after an open that failed there is no connection to ask
      const watched = watchExit(d.spawn(p.file, p.args, { cwd: s.rec.cwd, env: p.env, group: true, maxLineChars: JSONRPC_LINE_MAX_CHARS }))
      proc = watched.proc
      s.procExit = watched
    } catch (e) {
      throw new AcpFailure('exited', `the agent could not be started: ${messageOf(e)}`)
    }
    s.proc = proc
    const dialect = agentDialectOf(p.registration)
    s.dialect = dialect
    const conn = await openAcpConnection({
      ...(dialect !== undefined ? { dialect } : {}),
      mcpServers: servers,
      proc,
      cwd: s.rec.cwd,
      clientVersion: d.clientVersion,
      open: how.open,
      log: (l) => log(`acp session ${s.id}: ${l}`),
      onUpdate: (u) => {
        if (current()) onUpdate(s, u)
      },
      onPermission: (a) => (current() ? permission(s, a, current) : Promise.resolve({ outcome: 'cancelled' })),
      onEnd: (e) => {
        if (current()) onEnd(s, e)
      },
      checkHandshake: (h) => {
        // The binding check is synchronous (carried from Task 3: a promise returned here would not refuse), and fails
        // closed: whatever is not null refuses the agent, and the connection kills its tree
        const field = how.check ? how.check(h) : null
        if (field !== null) throw new BindingRefused(field)
        // Journaling must never refuse the agent: only the binding check may
        try {
          how.onHandshake(h)
        } catch (e) {
          log(`acp session ${s.id}: the handshake could not be journaled: ${messageOf(e)}`)
        }
      },
      ...(how.openMs !== undefined ? { timeouts: { ...d.timeouts, openMs: how.openMs } } : d.timeouts ? { timeouts: d.timeouts } : {})
    })
    if (!current()) {
      conn.dispose()
      throw new AcpFailure('protocol', 'the Host is shutting down')
    }
    s.conn = conn
    s.tools = conn.tools
    if (conn.tools === 'refused') d.chatTools?.drop(s.id)
    return conn
  }

  /** A start that failed: the error journaled and written, then the session `failed`, and the error the command layer
   *  answers. */
  async function failStart(s: Live, e: unknown, agent: string): Promise<CodedError> {
    const { code, message } = startFailureOf(s, e)
    put(s, { kind: 'error', payload: { code, message, agent } })
    s.lastError = message
    s.signInNeeded = code === 'AUTH_REQUIRED'
    await flushed(s)
    transition(s, 'failed', code === 'AUTH_REQUIRED' ? 'sign-in' : 'open-failed')
    return coded(message, code, agent, s.rec.agent.id)
  }

  /** What a start that failed failed of: its code and its words, redacted and cut. */
  function startFailureOf(s: Live, e: unknown): { code: AgentErrorCode; message: string } {
    let code: AgentErrorCode
    let message: string
    if (disposed) {
      code = 'CANCELED'
      message = 'the Host is shutting down'
    } else if (s.stopAsked) {
      code = 'CANCELED'
      message = 'the session was stopped while it started'
    } else if (e instanceof AcpFailure) {
      // A process that never had a pid was not started at all: its program is not there (as the reviewer probe reads it)
      code = e.kind === 'exited' && (s.proc === null || s.proc.pid === 0) ? 'NOT_INSTALLED' : agentErrorOf(e).code
      message = e.message
    } else {
      code = 'UNKNOWN'
      message = messageOf(e)
    }
    // The connection redacted the agent's words; redacted again and cut in the middle, since an exit's message ends with
    // the stderr tail that says why
    return { code, message: bothEnds(message, TOOL_TEXT_MAX) }
  }

  /** A start on a past conversation that did not open (round 3, R10), taken back whole: nothing is left of it, no row, no
   *  record, no journal folder, and whoever heard it start hears it end. Never a new session in its place. The connection
   *  ended the agent when the open failed. */
  async function forget(s: Live): Promise<void> {
    s.forgotten = true
    // A late callback of its connection is no one's now
    s.gen = 0
    sessions.delete(s.id)
    gate.closeAll(s.id, 'cancel')
    s.rec.lifecycle = 'failed'
    d.chatTools?.drop(s.id)
    signal(s)
    s.drafts.length = 0
    const journal = s.journal ?? (s.journalOpening ? await s.journalOpening.catch(() => null) : null)
    s.journal = null
    await journal?.close().catch(() => {})
    // After every write of its record queued so far
    const removal = writes.then(async () => {
      await updateAcpRegistry(d.profileDir, (records) => records.filter((r) => r.id !== s.id))
    })
    writes = removal.catch((e: unknown) => log(`acp session ${s.id}: its record could not be taken back: ${messageOf(e)}`))
    await writes
    await rm(dirOf(s.id), { recursive: true, force: true, maxRetries: 3 }).catch((e: unknown) => log(`acp session ${s.id}: its folder could not be removed: ${messageOf(e)}`))
  }

  /** Claims of a past conversation by a create under way (round 3, R10), by the id its session will have, until the session
   *  is held or its start failed: two creates at once would each pass the other's check. */
  const claims = new Map<string, string>()

  /** The session of this manager that holds a conversation: one whose agent runs on it, one starting or resuming on it, or
   *  a create's claim. `except` is the session asking, for its own resume. */
  function ownHolderOf(conversationId: string, except?: string): string | undefined {
    for (const s of sessions.values())
      if (s.id !== except && s.rec.binding.providerSessionId === conversationId && (s.opening !== null || aliveOf(s))) return s.id
    return claims.get(conversationId)
  }

  /** A second agent process on a conversation another session holds is refused as CONVERSATION_OPEN, naming it: a chat
   *  session of this manager or an agent terminal (`d.conversationHolder`). Synchronous, so the asker's claim (its opening,
   *  a create's claim) is taken in the same turn and two at once never both pass. */
  function refuseHeldConversation(conversationId: string, except?: string): void {
    const holder = ownHolderOf(conversationId, except) ?? d.conversationHolder?.(conversationId)
    if (holder !== undefined) throw conversationOpen(conversationId, holder)
  }

  /** A create on a past conversation (round 3, R10), in an agent terminal's order: Enforce and a sandboxed caller, the
   *  registration, a session of either manager that holds the conversation (claimed from then on), then the spawn path's
   *  own refusals with the store's checks, and the start, which opens the conversation (`past`). A conversation whose last
   *  session of either kind was on a model profile is held to that profile as it is now (design 3.5), unless the create
   *  names a profile itself. */
  async function createOnConversation(o: AcpSessionCreate, conversation: { id: string; store: AgentHistoryStore }, callerBoxed: boolean): Promise<HostSession> {
    await refuseUnsandboxed(callerBoxed)
    const registration = await registrationOf(o.agentId)
    if (registration === undefined) throw coded(`no agent is registered as ${o.agentId}`, 'NOT_FOUND')
    // An agent that keeps no such conversations, where the terminal refuses one it opens no terminal for (round 3 fix
    // round, H6): before the holder, the folder and any read of its version
    checkConversationAgent(registration, conversation.store)
    refuseHeldConversation(conversation.id)
    const id = freshSessionId()
    claims.set(conversation.id, id)
    try {
      const model = await modelOf(registration, o.modelProfile)
      // The conversation's last session of either kind: one on OpenCode's own settings leaves nothing to compare
      const last = model === undefined ? lastOnConversation(conversation.id) : undefined
      const p = await startable(registration, o.cwd, {
        ctx: { sessionId: id },
        store: conversation.store,
        ...(o.bypassPermissions !== undefined ? { bypass: o.bypassPermissions } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(last?.binding !== undefined ? { reopen: { binding: last.binding, accept: o.acceptModelChange === true } } : {})
      })
      return await startNew(o, p, undefined, { id, conversationId: conversation.id })
    } finally {
      if (claims.get(conversation.id) === id) claims.delete(conversation.id)
    }
  }

  /** A native resume that failed once the session was recovering: the error journaled (a binding mismatch with its
   *  field), the agent ended when it had opened (the connection ended it when the open failed), then `unknown`, and the
   *  error the command layer answers. */
  async function failResume(s: Live, e: unknown, agent: string): Promise<Error> {
    let code: string
    let message: string
    let field: BindingMismatch | undefined
    if (disposed) {
      code = 'CANCELED'
      message = 'the Host is shutting down'
    } else if (s.stopAsked) {
      code = 'CANCELED'
      message = 'the session was stopped while it resumed'
    } else if (e instanceof BindingRefused) {
      code = e.code
      message = e.message
      field = e.field
    } else if (e instanceof AcpFailure) {
      code = e.kind === 'exited' && (s.proc === null || s.proc.pid === 0) ? 'NOT_INSTALLED' : agentErrorOf(e).code
      message = e.message
    } else {
      const own = (e as { code?: unknown } | null)?.code
      code = typeof own === 'string' ? own : 'UNKNOWN'
      message = messageOf(e)
    }
    message = bothEnds(message, TOOL_TEXT_MAX)
    put(s, { kind: 'error', payload: { code, message, agent, ...(field !== undefined ? { field } : {}) } })
    s.lastError = message
    s.signInNeeded = code === 'AUTH_REQUIRED'
    // Waited for, so a resume right after never runs a second agent beside it (spec 12.1). Not killed again here: the
    // connection killed its tree when the open failed, and dispose does now (each kill of a tree is a taskkill on
    // Windows); one not seen to end is recorded so, and the next resume kills it before it starts another
    s.conn?.dispose()
    const seen = await lastAgentEnded(s, { kill: false })
    s.pendingEnd = null
    await flushed(s)
    transition(s, 'unknown', field !== undefined ? 'binding-mismatch' : 'resume-failed', (r) => {
      r.exitObserved = seen
    })
    return field !== undefined && e instanceof BindingRefused ? e : coded(message, code, agent, s.rec.agent.id)
  }

  /** Options the agent confirmed (a set, `sessions option`'s or a reopen's, ruling 29): the record's from now on, written,
   *  and journaled shaped and redacted as an update of them would be. */
  function tookOptions(s: Live, options: AcpConfigOption[]): void {
    s.rec.configOptions = options
    s.rec.updatedAt = now().toISOString()
    void persist(s)
    for (const draft of normalizeUpdate({ update: { sessionUpdate: 'config_option_update', configOptions: options }, replaying: false }, s.turn?.id)) put(s, draft)
  }

  /** Ruling 29: a chat reopened on a model profile (a native resume, a new chat on its conversation) is set to the
   *  profile's model once its conversation is open and before anything is sent to it, through the call `sessions option`
   *  makes: OpenCode 2.x goes on with the conversation's last model at a load whatever its config says (Run 3), and a
   *  model picked in the chat before is not kept. Set even when the agent says it is on it already (1.x takes the config's
   *  model). An agent that offers no model option, does not offer the profile's model, refuses it (its error answer, though
   *  it ends right after; no answer in time; an answer that is no answer) or confirms another rejects
   *  MODEL_PROFILE_NOT_SELECTABLE with that reason. Its end before it answered rejects as it is, an agent's end. */
  async function putProfileModel(s: Live, conn: AcpConnection, binding: ModelBinding): Promise<void> {
    const agent = { name: s.rec.agent.name }
    const pick = profileModelPick(conn.configOptions(), binding)
    if (!pick.ok) throw modelNotSelectable(agent, binding, pick.reason)
    let options: AcpConfigOption[]
    try {
      options = await conn.setConfigOption(pick.configId, pick.value)
    } catch (e) {
      // It answered: a refusal, whatever happens to it next (the connection reports an end it saw first as that end)
      const answered = e instanceof RangeError || (e instanceof AcpFailure && e.kind === 'agent-error')
      if (!answered && (conn.hasExited() || (e instanceof AcpFailure && e.kind === 'exited'))) throw e
      throw modelNotSelectable(agent, binding, 'refused', bothEnds(messageOf(e), LAST_WORDS_MAX))
    }
    if (modelOptionOf(options)?.currentValue !== pick.value) throw modelNotSelectable(agent, binding, 'refused', 'it confirmed another model')
    tookOptions(s, options)
  }

  /** A native resume whose chat could not be put on its profile's model (ruling 29, putProfileModel): the refusal
   *  journaled, the agent it started ended and waited for, and the session as it was before the resume, `from` (disconnected
   *  or unknown) with the options it had (`options`) and the binding it had (a change accepted is not kept); the refusal
   *  is what the command layer answers. */
  async function refuseReopen(s: Live, e: Error & { code: string }, from: AcpLifecycle, options: AcpConfigOption[], agent: string): Promise<Error> {
    const message = bothEnds(e.message, TOOL_TEXT_MAX)
    put(s, { kind: 'error', payload: { code: e.code, message, agent } })
    s.lastError = message
    s.signInNeeded = false
    // Ended, and waited for, so a resume right after never runs a second agent beside it (spec 12.1)
    s.conn?.dispose()
    const seen = await lastAgentEnded(s, { kill: false })
    s.pendingEnd = null
    put(s, { kind: 'transport.disconnected', payload: { generation: s.rec.generation } })
    await flushed(s)
    transition(s, from, 'model-not-selectable', (r) => {
      r.configOptions = options
      // One not seen to end is recorded so, and the next resume kills it before it starts another
      if (!seen) r.exitObserved = false
      else if (r.exitObserved === false) delete r.exitObserved
    })
    return e
  }

  /** Waits at most EXIT_WAIT_MS for the end of the session's last agent process, killed first with `kill` when it is
   *  not seen to have ended. True once it is seen to end, or when this Host started none (a record left by an earlier
   *  Host: this one holds no handle on its processes). */
  async function lastAgentEnded(s: Live, o: { kill: boolean }): Promise<boolean> {
    const last = s.procExit
    if (last === null || last.hasExited()) return true
    if (o.kill) s.proc?.kill()
    return settledWithin(last.exited, EXIT_WAIT_MS)
  }

  /** How the agent is asked for the session again, as the record last knew the agent: session/resume, else
   *  session/load. Neither offered (or no session id of the agent's kept) is UNSUPPORTED_CAPABILITY, before any spawn. */
  function reopenOf(r: AcpSessionRecord): Extract<AcpOpen, { kind: 'load' | 'resume' }> {
    const providerSessionId = r.binding.providerSessionId
    if (providerSessionId !== null && r.capabilities?.sessionCapabilities.resume === true) return { kind: 'resume', providerSessionId }
    if (providerSessionId !== null && r.capabilities?.loadSession === true) return { kind: 'load', providerSessionId }
    throw coded(UNSUPPORTED_RESUME, 'UNSUPPORTED_CAPABILITY')
  }

  /** Why `s` cannot be resumed or restarted now, as the lifecycle and what runs on it say. */
  function busyNow(s: Live): string | null {
    if (s.restarting) return 'being restarted from its record'
    // A stop that closed the session is over (a closed session is restarted from its record)
    if (s.stopping !== null || (s.stopAsked && s.rec.lifecycle !== 'closed')) return 'being stopped'
    if (s.opening !== null) return s.rec.lifecycle === 'recovering' ? 'being resumed' : 'starting'
    return null
  }

  // ---- the cancel, shared by cancel and stop ----

  function cancelTurn(s: Live): Promise<CancelOutcome> {
    if (s.canceling) return s.canceling
    const l = s.rec.lifecycle
    const conn = s.conn
    // The agent's end being written: nothing to cancel, answered once the lifecycle says what it was
    if (s.ending !== null) return s.ending.then(() => ({ outcome: 'not-running' as const }))
    // A turn that has ended and is being written: nothing to cancel, answered once it is ready
    if (l === 'running' && s.turn === null && s.settling !== null) return s.settling.then(() => ({ outcome: 'not-running' as const }))
    if ((l !== 'running' && l !== 'awaitingApproval') || conn === null) return Promise.resolve({ outcome: 'not-running' })
    const turn = s.turn
    transition(s, 'canceling', 'cancel')
    // UA-19: the cards close and are journaled; the connection's cancel answers the agent's requests cancelled
    gate.closeAll(s.id, 'cancel')
    const run = (async (): Promise<CancelOutcome> => {
      // Asked, then confirmed only when the prompt's answer is seen (spec 3.3, the S2 cancelTask pattern)
      const how = await conn.cancel()
      if (how === 'confirmed') {
        await turn?.done
        transition(s, 'ready', 'cancel-confirmed')
        // The agent answered, then went: an end between turns
        const end = s.pendingEnd
        s.pendingEnd = null
        if (end !== null) await ended(s, end, false)
        return { outcome: 'confirmed' }
      }
      // Not seen to stop: the tree is ended, so nothing the turn started runs on (spec 12.1), and its end is awaited
      conn.dispose()
      await turn?.done
      const seen = await exitWithin(conn, EXIT_WAIT_MS)
      const end = s.pendingEnd
      s.pendingEnd = null
      if (end?.kind === 'exited') put(s, { kind: 'transport.disconnected', payload: { generation: s.rec.generation, exitCode: end.exitCode, uncertain: true } })
      else if (end?.kind === 'violation') put(s, { kind: 'error', payload: { code: 'PROTOCOL_ERROR', message: redactAgentText(end.detail ?? 'the agent broke the protocol', TOOL_TEXT_MAX) } })
      // Written before the lifecycle says unknown (and the ended signal goes out)
      await flushed(s)
      transition(s, 'unknown', 'cancel-unconfirmed', (r) => {
        r.exitObserved = seen
      })
      return { outcome: 'unconfirmed' }
    })()
    // Answered once what it did is on the disk; a second cancel meanwhile gets the same answer
    const answered = run
      .finally(() => {
        s.canceling = null
      })
      .then(async (r) => {
        await flushed(s)
        await writes
        return r
      })
    s.canceling = answered
    return answered
  }

  const need = (id: string): Live => {
    const s = sessions.get(id)
    if (s === undefined) throw coded(`no ACP session ${id}`, 'NOT_FOUND')
    return s
  }

  const aliveOf = (s: Live): boolean => s.conn !== null && !s.conn.hasExited()
  const lifecycleOf = (s: Live): AcpLifecycle => s.rec.lifecycle

  /** Astera's permission mode as `permission` reads it: an unreadable file is manual. */
  async function appMode(): Promise<'yolo' | 'manual'> {
    try {
      return await d.permissionMode()
    } catch {
      return 'manual'
    }
  }

  /** A row. `mode` is Astera's permission mode, which a chat with no choice of its own follows (as `permission` does);
   *  without it (`rows`, and the row a create or a resume answers, which read no setting) only a chat's own bypass is
   *  marked; `listRows` settles the rest. */
  function rowOf(s: Live, mode?: 'yolo' | 'manual'): HostSession {
    const r = s.rec
    const skips = r.bypass === true || (typeof r.bypass !== 'boolean' && mode === 'yolo')
    const custom = customTitleOf(r)
    const model = modelBindingOf(r.modelBinding)
    return {
      id: r.id,
      kind: 'chat',
      // The name a person gave it, while it has one (release step 7)
      title: custom ?? r.title,
      ...(custom !== undefined ? { customTitle: custom } : {}),
      ...(skips ? { skipsChecks: true as const } : {}),
      accountId: null,
      cwd: r.cwd,
      alive: aliveOf(s),
      state: stateOf(r.lifecycle),
      agent: { ...r.agent },
      ...(model !== undefined ? { model } : {}),
      lifecycle: r.lifecycle,
      sources: { ...ROW_SOURCES },
      ...(r.restartOf !== undefined ? { restartOf: r.restartOf } : {}),
      ...(r.slack !== undefined ? { slack: r.slack } : {}),
      ...(r.slackThread !== undefined ? { slackThread: r.slackThread } : {})
    }
  }

  /** A new session of `p`'s agent: create's, and a checkpoint restart's (`restart`: the session it is made from, and how
   *  many of that one's turns its briefing carries). `past` (round 3, R10): the past conversation it opens instead of a new
   *  one, and the id its create claimed it under; a start of it that fails is forgotten, not left failed. `madeId`: the id
   *  a create or a restart made before its launch gate was asked (freshSessionId, ruling R16). */
  async function startNew(
    o: AcpSessionCreate,
    p: Prepared,
    restart?: { from: string; turns: number; customTitle?: string; beforePrompt?: () => Promise<void> },
    past?: { id: string; conversationId: string },
    madeId?: string
  ): Promise<HostSession> {
    const shuttingDown = (): CodedError => coded('the Host is shutting down: no ACP session is started', 'CANCELED')
    // Each wait may outlast the Host: a create it disposed under writes and spawns nothing more
    if (disposed) throw shuttingDown()
    const reg = p.registration
    const runtimeId = await localRuntimeId(d.profileDir)
    if (disposed) throw shuttingDown()
    let id = past?.id ?? madeId ?? newAcpSessionId()
    while (sessions.has(id)) id = newAcpSessionId()
    const at = now().toISOString()
    const rec: AcpSessionRecord = {
      schemaVersion: 1,
      id,
      title: o.title ?? null,
      // A checkpoint restart goes on under the name a person gave the session it replaces (release step 7)
      ...(restart?.customTitle !== undefined ? { customTitle: restart.customTitle } : {}),
      cwd: o.cwd,
      agent: { id: catalogIdOf(reg), instanceId: reg.id, name: reg.name, adapter: 'acp' },
      // The registration's own command and args, never the resolved spawn (a Windows shim would read as changed)
      // A past conversation is the agent's session from the start: its holder is found by it while it opens
      binding: { instanceId: reg.id, command: reg.command, args: [...reg.args], agentName: null, agentVersion: null, runtimeId, cwd: o.cwd, providerSessionId: past?.conversationId ?? null },
      lifecycle: 'created',
      generation: 1,
      capabilities: null,
      configOptions: [],
      ...(o.unattended !== undefined ? { unattended: o.unattended } : {}),
      ...(o.startedBy !== undefined ? { startedBy: o.startedBy } : {}),
      ...(o.createdBy !== undefined ? { createdBy: o.createdBy } : {}),
      ...(o.slack === true ? { slack: true } : {}),
      ...(o.slackThread !== undefined ? { slackThread: o.slackThread } : {}),
      ...(o.bypassPermissions !== undefined ? { bypass: o.bypassPermissions } : {}),
      ...(p.modelBinding !== undefined ? { modelBinding: p.modelBinding } : {}),
      ...(o.restartOf !== undefined ? { restartOf: o.restartOf } : {}),
      createdAt: at,
      updatedAt: at,
      startedAt: at
    }
    // The record first: a Host that dies before the spawn leaves one its next start fails (Created→Failed)
    await updateAcpRegistry(d.profileDir, (records) => [...records.filter((r) => r.id !== id), structuredClone(rec)])
    // The record stays `created`: the next Host start fails it (Created→Failed)
    if (disposed) throw shuttingDown()
    const s = liveOf(rec, true)
    sessions.set(id, s)
    let settle: () => void = () => {}
    s.opening = new Promise<void>((r) => (settle = r))
    try {
      await openJournal(s).catch(() => null)
      transition(s, 'starting', 'spawn')
      let conn: AcpConnection
      // Initialize answered: after it, the one request an agent can refuse with its own error is the open
      let handshaken = false
      // The open answered: a failure from then on (the model set, ruling 29) is never the conversation's refusal
      let opened = false
      try {
        if (s.stopAsked) throw new Error('stopped')
        s.keepsReplay = past !== undefined
        // A past conversation the agent opens by session/resume, which replays nothing (pastOpenOf)
        let resumed = false
        conn = await launch(s, p, {
          open: past !== undefined ? { kind: 'past', providerSessionId: past.conversationId } : { kind: 'new' },
          // A replay of any length is one request, as a native resume's (carried from Task 3)
          ...(past !== undefined ? { openMs: d.timeouts?.openMs ?? ACP_LOAD_OPEN_MS } : {}),
          onHandshake: (h) => {
            handshaken = true
            resumed = past !== undefined && !h.loadSession
            put(s, {
              kind: 'session.started',
              payload: { agent: { id: rec.agent.id, instanceId: rec.agent.instanceId, name: rec.agent.name }, generation: s.rec.generation, handshake: shownHandshake(h) }
            })
          }
        })
        opened = true
        if (resumed && past !== undefined) await putRecorded(s, p, past.conversationId)
        // A past conversation opened on a model profile answers on the profile's model (ruling 29): set before the session
        // reads ready, so before its first prompt. A new conversation starts on the config's model already
        if (past !== undefined && p.modelBinding !== undefined) await putProfileModel(s, conn, p.modelBinding)
      } catch (e) {
        if (past !== undefined && notSelectable(e) && !disposed && !s.stopAsked) {
          // The agent it opened is ended and waited for first: nothing of the start is left, its process included
          s.conn?.dispose()
          await lastAgentEnded(s, { kill: false })
          await forget(s)
          log(`acp session ${id}: the past conversation ${past.conversationId} opened, but its agent did not take the model profile's model; nothing is kept`)
          throw e
        }
        // An agent the open left running (its model set failed some other way) is ended before anything is said
        if (s.conn !== null) {
          s.conn.dispose()
          await lastAgentEnded(s, { kill: false })
        }
        if (past !== undefined) {
          const failure = startFailureOf(s, e)
          // The agent started and answered its session/load or session/resume with an error (round 3 fix round, H2): it
          // refused the conversation, which no retry changes, so not a start that failed (UNKNOWN). A sign-in it asked for
          // is AUTH_REQUIRED, as a start's is (the connection says it apart)
          const refused = handshaken && !opened && failure.code !== 'CANCELED' && e instanceof AcpFailure && e.kind === 'agent-error'
          const code = refused ? 'CONVERSATION_REFUSED' : failure.code
          const message = failure.message
          await forget(s)
          log(`acp session ${id}: the past conversation ${past.conversationId} did not open (${code}); nothing is kept`)
          throw coded(message, code, reg.name, catalogIdOf(reg))
        }
        const failure = await failStart(s, e, reg.name)
        // Answered once the failed record is on the disk too, for whoever reads it next
        await writes
        throw failure
      } finally {
        s.keepsReplay = false
      }
      if (past !== undefined) log(`acp session ${id}: opened the past conversation ${past.conversationId} by session/${pastOpenOf(conn.handshake, past.conversationId).kind}, ${s.replayed} update(s) replayed`)
      // Persisted as journaled, redacted and capped; Task 10's binding check compares shownHandshake of the next one
      const shown = shownHandshake(conn.handshake)
      s.rec.binding = { ...s.rec.binding, agentName: shown.agent.name ?? null, agentVersion: shown.agent.version ?? null, providerSessionId: conn.providerSessionId }
      s.rec.capabilities = shown
      s.rec.configOptions = conn.configOptions()
      transition(s, 'ready', 'opened')
      put(s, { kind: 'session.ready', payload: { generation: s.rec.generation } })
      // A checkpoint restart says what it was made from before its briefing is sent
      if (restart !== undefined) put(s, { kind: 'checkpoint.created', payload: { basis: 'journal', from: restart.from, turns: restart.turns } })
    } finally {
      settle()
      s.opening = null
    }
    // The first prompt goes only to a ready session, and not to one a stop is ending
    const first = o.prompt ?? o.briefing
    // A coordinator chat's slot names this session before its first prompt, so the tool call the brief asks for is accepted
    if (first !== undefined && restart?.beforePrompt !== undefined && !s.stopAsked && s.rec.lifecycle === 'ready') await restart.beforePrompt()
    if (first !== undefined && !s.stopAsked && s.rec.lifecycle === 'ready') await manager.send(id, first)
    // Answered once its start is on the disk: the record and the journal's lines up to the open
    await flushed(s)
    await writes
    return rowOf(s)
  }

  /** Ends the session through the table: its turn cancelled, the agent asked to close it when it offers that from ready,
   *  its process ended. `reason`: a person's (or an agent's) stop, or a checkpoint restart closing the session it is made
   *  from. */
  async function stopSession(s: Live, reason: 'stopped' | 'checkpoint'): Promise<StopOutcome> {
    const id = s.id
    if (s.stopping) return s.stopping
    if (s.rec.lifecycle === 'closed') return { via: 'already-closed' }
    const run = (async (): Promise<StopOutcome> => {
      s.stopAsked = true
      // A start in flight: its process is ended so a hung start does not hold the stop, and its end awaited
      if (s.opening) {
        s.proc?.kill()
        await s.opening
      }
      if (s.canceling) await s.canceling
      if (s.ending) await s.ending
      for (const step of stopPath(s.rec.lifecycle)) {
        if (step === 'canceling') await cancelTurn(s)
        else transition(s, step, 'stop')
      }
      const from = s.rec.lifecycle
      if (from === 'closed') return { via: 'already-closed' }
      if (!transition(s, 'closing', 'stop')) throw coded(`session ${id} is ${from}: it cannot be stopped now`, 'BUSY')
      const conn = s.conn
      let via: 'session/close' | 'kill' = 'kill'
      if (from === 'ready' && conn !== null && !conn.hasExited() && conn.handshake.sessionCapabilities.close) {
        try {
          if ((await conn.closeSession()) === 'closed') via = 'session/close'
        } catch (e) {
          log(`acp session ${id}: session/close failed (${messageOf(e)}); the agent is ended`)
        }
      }
      if (conn !== null) {
        conn.dispose()
        await exitWithin(conn, EXIT_WAIT_MS)
      }
      transition(s, 'closed', reason)
      put(s, { kind: 'session.closed', payload: { reason, via } })
      await flushed(s)
      await writes
      return { via }
    })()
    s.stopping = run
    try {
      return await run
    } catch (e) {
      // A stop that could not end the session leaves it taking prompts again
      // (read through a call: the narrowing above does not hold across the awaits)
      if (!['closed', 'closing'].includes(lifecycleOf(s))) s.stopAsked = false
      throw e
    } finally {
      s.stopping = null
    }
  }

  /** A native resume (Task 10): the binding checked before anything is spawned, then recovering, the next generation,
   *  the agent spawned and checked again once it answers initialize, session/resume (else session/load), and ready. A
   *  refusal before recovering changes nothing; a failure after it leaves the session unknown with the error. A session of
   *  a model profile is held to the profile as it is now (`accept`: the person accepted a change of it); its record keeps
   *  what it runs on once it is ready again. Once its conversation is open it is set to the profile's model, before it
   *  reads ready and so before any prompt (ruling 29, putProfileModel); an agent that offers no model option, does not
   *  offer that model or does not take it is refused MODEL_PROFILE_NOT_SELECTABLE, closed, and the session left as it was
   *  before the resume, its lifecycle, options and binding (refuseReopen). */
  async function resumeNatively(s: Live, callerBoxed: boolean, accept: boolean): Promise<HostSession> {
    const id = s.id
    const l = s.rec.lifecycle
    const busy = busyNow(s)
    if (busy !== null) throw coded(`session ${id} is ${busy}: it is resumed once that is over`, 'BUSY')
    if (!NATIVE_RESUME_FROM.includes(l))
      throw coded(
        `session ${id} is ${l}: only a disconnected or unknown session is resumed${CHECKPOINT_FROM.includes(l) ? "; use sessions resume --checkpoint for a new session from this one's record" : ''}`,
        'BUSY'
      )
    // A second agent process on its conversation while another session holds it (round 3 fix round, H1), as an agent
    // terminal's resume refuses one: after BUSY, before Enforce, and held from here on by its opening
    if (s.rec.binding.providerSessionId) refuseHeldConversation(s.rec.binding.providerSessionId, id)
    const shuttingDown = (): CodedError => coded('the Host is shutting down: the session is not resumed', 'CANCELED')
    const stopped = (): CodedError => coded(`session ${id} was stopped while it resumed`, 'CANCELED')
    let settle: () => void = () => {}
    s.opening = new Promise<void>((r) => (settle = r))
    try {
      // The spawn path's refusals, then the launch gate, then the binding, before anything is written or spawned (UA-18,
      // UA-23): a registration changed and not confirmed is refused as such, never compared first
      await refuseUnsandboxed(callerBoxed)
      const registration = await registrationOf(s.rec.agent.instanceId)
      if (disposed) throw shuttingDown()
      if (s.stopAsked) throw stopped()
      // Asked once: startable takes this answer rather than asking again (each answer that hands a secret is a use)
      const admitted = registration !== undefined ? await admit(registration, { sessionId: id }) : undefined
      if (disposed) throw shuttingDown()
      if (s.stopAsked) throw stopped()
      const runtimeId = await localRuntimeId(d.profileDir)
      const field = bindingMismatch(s.rec.binding, { registration, runtimeId })
      if (field !== null || registration === undefined || admitted === undefined) throw new BindingRefused(field ?? 'instance')
      const open = reopenOf(s.rec)
      // A record without one (or with one an edit spoiled) resumes as it always has, on OpenCode's own settings
      const binding = modelBindingOf(s.rec.modelBinding)
      const p = await startable(registration, s.rec.cwd, { admitted, ...(typeof s.rec.bypass === 'boolean' ? { bypass: s.rec.bypass } : {}), ...(binding !== undefined ? { reopen: { binding, accept } } : {}) })
      if (disposed) throw shuttingDown()
      if (s.stopAsked) throw stopped()
      // No second agent on the agent's session while the last one may still run it (spec 12.1): a cancel that did not
      // land left it unseen to end (exitObserved false). Ended now, and waited for; still not seen to end, nothing starts
      if (!(await lastAgentEnded(s, { kill: true })))
        throw coded(
          `session ${id}'s last agent was not seen to end, so no second one is started on its session; try again, or use sessions resume --checkpoint for a new session from this one's record`,
          'BUSY'
        )
      if (disposed) throw shuttingDown()
      if (s.stopAsked) throw stopped()
      // What a reopen refused for its model (ruling 29) leaves the session as
      const optionsBefore = structuredClone(s.rec.configOptions)
      transition(s, 'recovering', 'resume')
      let conn: AcpConnection
      try {
        await nextGeneration(s)
        if (disposed) throw shuttingDown()
        if (s.stopAsked) throw stopped()
        const agent = { id: s.rec.agent.id, instanceId: s.rec.agent.instanceId, name: s.rec.agent.name }
        s.replayed = 0
        conn = await launch(s, p, {
          open,
          // A replay of any length is one request: it gets its own deadline (carried from Task 3)
          ...(open.kind === 'load' ? { openMs: d.timeouts?.openMs ?? ACP_LOAD_OPEN_MS } : {}),
          check: (h) => handshakeMismatch(s.rec.binding, h),
          // The same agent: what it offers now is the record's (UA-06), and the generation's start is journaled first
          onHandshake: (h) => {
            const shown = shownHandshake(h)
            s.rec.capabilities = shown
            put(s, { kind: 'session.started', payload: { agent, generation: s.rec.generation, handshake: shown } })
          }
        })
        // The live options, as the agent answered the open; never the journal's redacted copy (carried from Task 4)
        s.rec.configOptions = conn.configOptions()
        put(s, {
          kind: 'transport.reconnected',
          payload: { generation: s.rec.generation, via: `session/${open.kind}`, ...(open.kind === 'load' ? { replayed: s.replayed } : {}) }
        })
        // A chat on a model profile answers on the profile's model (ruling 29): set before it reads ready, so before
        // anything is sent to it, and the options it answers with are the ones the app reads from then on
        if (p.modelBinding !== undefined) await putProfileModel(s, conn, p.modelBinding)
        // The replay is written before the session reads ready
        await flushed(s)
        if (disposed) throw shuttingDown()
        if (s.stopAsked) throw stopped()
        if (s.pendingEnd !== null || conn.hasExited()) throw new AcpFailure('exited', 'the agent ended while the session resumed')
      } catch (e) {
        // A model the agent did not take leaves the session as it was; any other failure (a stop, the Host leaving
        // included) leaves it unknown
        const failure = notSelectable(e) && !disposed && !s.stopAsked ? await refuseReopen(s, e, l, optionsBefore, registration.name) : await failResume(s, e, registration.name)
        await writes
        throw failure
      }
      s.lastError = null
      s.signInNeeded = false
      // What the record said of the last end is over now
      const startedAt = now().toISOString()
      transition(s, 'ready', 'resumed', (r) => {
        delete r.uncertain
        delete r.exitObserved
        // Started again: a new session on its conversation is compared against the one started last
        r.startedAt = startedAt
        // The profile it runs on now: the same, the changed one accepted, or none for one gone and accepted
        if (binding !== undefined) {
          if (p.modelBinding !== undefined) r.modelBinding = p.modelBinding
          else delete r.modelBinding
        }
      })
      put(s, { kind: 'session.ready', payload: { generation: s.rec.generation } })
    } finally {
      settle()
      s.opening = null
    }
    await flushed(s)
    await writes
    return rowOf(s)
  }

  /** A checkpoint restart (Task 10, UA-22): every refusal of the spawn path first, then the briefing made from this
   *  session's journal, then this session closed through the table (when it is not), then a new session restartOf it
   *  whose only prompt is the briefing. The interrupted prompt is never sent again on its own. A session of a model profile
   *  is restarted on the profile as it is now (`accept`: the person accepted a change of it), which the new record keeps. */
  async function restart(s: Live, callerBoxed: boolean, accept: boolean): Promise<HostSession> {
    const l = s.rec.lifecycle
    const busy = busyNow(s)
    if (busy !== null) throw coded(`session ${s.id} is ${busy}: it is restarted once that is over`, 'BUSY')
    if (!CHECKPOINT_FROM.includes(l))
      throw coded(`session ${s.id} is ${l}: a checkpoint restart is made from a disconnected, unknown, failed or closed session`, 'BUSY')
    s.restarting = true
    s.restartStopped = false
    // After every wait: the Host leaving, or a stop of this session that is not the restart's own close, cancels it
    // before anything more is done, and no new session is started
    const goOn = (): void => {
      if (disposed) throw coded('the Host is shutting down: no ACP session is started', 'CANCELED')
      if (s.restartStopped) throw coded(`session ${s.id} was stopped while it was restarted: no new session is started`, 'CANCELED')
    }
    try {
      const old = s.rec
      const binding = modelBindingOf(old.modelBinding)
      const nextId = freshSessionId()
      const p = await prepare(old.agent.instanceId, old.cwd, callerBoxed, { ...(binding !== undefined ? { reopen: { binding, accept } } : {}), ...(typeof old.bypass === 'boolean' ? { bypass: old.bypass } : {}), ctx: { sessionId: nextId } })
      goOn()
      const turns = await turnsOf(s)
      goOn()
      const git = await readGitSummary(old.cwd)
      goOn()
      // A chat that holds a Run's coordinator slot is briefed to go on coordinating it, from the brief as the Run stands now
      // (a lookup that fails is logged, and the restart goes on with the ordinary briefing)
      let coordinatorBrief: string | null = null
      if (d.coordinatorBrief !== undefined) {
        try {
          coordinatorBrief = await d.coordinatorBrief(s.id)
        } catch (e) {
          log(`acp session ${s.id}: the coordinator brief could not be read for the checkpoint restart: ${String(e)}`)
        }
        goOn()
      }
      const briefing =
        coordinatorBrief !== null ? coordinatorRestartPrompt(coordinatorBrief, turns, { cwd: old.cwd, title: old.title, git }) : checkpointBriefing(turns, { cwd: old.cwd, title: old.title, git })
      if (s.rec.lifecycle !== 'closed') {
        try {
          await stopSession(s, 'checkpoint')
        } catch (e) {
          goOn()
          throw e
        }
      }
      goOn()
      return await startNew(
        {
          agentId: old.agent.instanceId,
          cwd: old.cwd,
          ...(old.title !== null ? { title: old.title } : {}),
          briefing,
          restartOf: s.id,
          ...(old.unattended !== undefined ? { unattended: old.unattended } : {}),
          ...(old.startedBy !== undefined ? { startedBy: old.startedBy } : {}),
          ...(old.createdBy !== undefined ? { createdBy: old.createdBy } : {}),
          ...(old.slack === true ? { slack: true } : {}),
          ...(old.slackThread !== undefined ? { slackThread: old.slackThread } : {}),
          ...(typeof old.bypass === 'boolean' ? { bypassPermissions: old.bypass } : {})
        },
        p,
        {
          from: s.id,
          turns: turns.length,
          customTitle: customTitleOf(s.rec),
          ...(coordinatorBrief !== null && d.rekeyCoordinator !== undefined
            ? {
                beforePrompt: async (): Promise<void> => {
                  try {
                    if (await d.rekeyCoordinator!({ oldSessionId: s.id, newSessionId: nextId })) log(`acp session ${s.id}: its Run slot moved to the restart ${nextId} before the brief was sent`)
                  } catch (e) {
                    log(`acp session ${s.id}: the Run slot could not move to ${nextId} before the brief: ${String(e)}`)
                  }
                }
              }
            : {})
        },
        undefined,
        nextId
      )
    } finally {
      s.restarting = false
      s.restartStopped = false
    }
  }

  const manager: AcpSessionManager = {
    async start() {
      let records: AcpSessionRecord[]
      try {
        records = await readAcpRegistry(d.profileDir)
      } catch (e) {
        log(`acp sessions: the registry could not be read (${messageOf(e)}); no ACP session is listed`)
        return
      }
      const at = now().toISOString()
      const moved = new Map<string, AcpLifecycle>()
      /** A record as a Host start leaves it: nothing runs, so nothing stays live (the plan's ruling: no re-attach). */
      const mapped = (r: AcpSessionRecord): AcpSessionRecord => {
        const to = restartMapping(r.lifecycle)
        if (to === r.lifecycle) return r
        nextLifecycle(r.lifecycle, to)
        moved.set(r.id, r.lifecycle)
        return { ...r, lifecycle: to, updatedAt: at, ...(r.lifecycle === 'running' || r.lifecycle === 'awaitingApproval' ? { uncertain: true as const } : {}) }
      }
      // A session this manager already runs is live, not left by an earlier Host: it keeps its record
      const left = (r: AcpSessionRecord): AcpSessionRecord => (sessions.has(r.id) ? r : mapped(r))
      // Written too when an older version left options unredacted in it: every write redacts them
      if (records.some((r) => (!sessions.has(r.id) && restartMapping(r.lifecycle) !== r.lifecycle) || optionsUnredacted(r))) {
        try {
          records = await updateAcpRegistry(d.profileDir, (recs) => {
            moved.clear()
            return recs.map(left)
          })
        } catch (e) {
          log(`acp sessions: the registry could not be written at start (${messageOf(e)}); mapped in memory`)
          moved.clear()
          records = records.map(left)
        }
      }
      const journaled: Live[] = []
      for (const r of records) {
        if (sessions.has(r.id)) continue
        const s = liveOf(r, false)
        sessions.set(r.id, s)
        const from = moved.get(r.id)
        if (from === undefined) continue
        // Only a record that moved opens its journal now: the others wait for their first read
        put(s, { kind: 'session.state', payload: { from, to: r.lifecycle, reason: 'host-restart' } })
        if (r.lifecycle === 'disconnected')
          put(s, { kind: 'transport.disconnected', payload: { generation: r.generation, ...(r.uncertain === true ? { uncertain: true } : {}) } })
        journaled.push(s)
      }
      for (const s of sessions.values()) signal(s, true)
      await Promise.all(journaled.map(async (s) => (await openJournal(s).catch(() => null))?.flush()))
    },

    async create(o, c) {
      if (disposed) throw new Error('the ACP session manager has been disposed')
      if (o.conversation !== undefined) return createOnConversation(o, o.conversation, c.callerBoxed)
      const id = freshSessionId()
      const p = await prepare(o.agentId, o.cwd, c.callerBoxed, { ...(o.modelProfile !== undefined ? { modelProfile: o.modelProfile } : {}), ...(o.bypassPermissions !== undefined ? { bypass: o.bypassPermissions } : {}), ctx: { sessionId: id } })
      return startNew(o, p, undefined, undefined, id)
    },

    conversationHolder: (conversationId) => ownHolderOf(conversationId),
    conversationBinding: (conversationId) => ownLastOn(conversationId),

    rows: () => [...sessions.values()].map((s) => rowOf(s)),
    listRows: async () => {
      const mode = await appMode()
      return [...sessions.values()].map((s) => rowOf(s, mode))
    },
    live: () => [...sessions.values()].filter(aliveOf).map((s) => ({ id: s.rec.id, cwd: s.rec.cwd, title: customTitleOf(s.rec) || s.rec.title || defaultSessionTitle(s.rec.cwd) })),
    has: (id) => sessions.has(id),
    pidOf: (id) => {
      const s = sessions.get(id)
      return s !== undefined && aliveOf(s) ? (s.proc?.pid ?? null) : null
    },
    record: (id) => {
      const s = sessions.get(id)
      return s === undefined ? undefined : structuredClone(s.rec)
    },

    facts(id) {
      const s = sessions.get(id)
      if (s === undefined) return undefined
      const r = s.rec
      return {
        lifecycle: r.lifecycle,
        uncertain: r.uncertain === true,
        agentName: r.agent.name,
        resume: r.capabilities?.sessionCapabilities.resume === true,
        load: r.capabilities?.loadSession === true,
        ...(r.restartOf !== undefined ? { restartOf: r.restartOf } : {}),
        trimmed: s.conv.trimmed,
        incomplete: r.journalIncomplete === true || s.journal?.incomplete === true,
        ...(r.exitObserved !== undefined ? { exitObserved: r.exitObserved } : {}),
        prompt: r.capabilities === null ? null : { image: r.capabilities.prompt?.image === true, embeddedContext: r.capabilities.prompt?.embeddedContext === true },
        configOptions: structuredClone(r.configOptions),
        commandsRev: s.commandsRev,
        ...(s.tools !== undefined ? { tools: s.tools } : {}),
        ...(s.signInNeeded ? { signInNeeded: true as const } : {})
      }
    },

    commands(id) {
      const s = sessions.get(id)
      return s === undefined ? undefined : (s.conn?.commands() ?? [])
    },

    promptCapabilities(id) {
      return manager.facts(id)?.prompt
    },

    async send(id, text, _by, attachments) {
      const s = need(id)
      // A session that cannot take a prompt is refused before any file is read; the checks below run again after the
      // read, synchronously up to the prompt (Review Focus 2)
      const withheld = withheldCommandIn(s.dialect, text)
      if (withheld !== null) throw coded(`${withheld} would let ${s.rec.agent.name} act without asking, so a chat does not send it`, 'COMMAND_WITHHELD', s.rec.agent.name)
      if (attachments !== undefined && attachments.length > 0 && s.rec.lifecycle !== 'ready')
        throw coded(`session ${id} is ${s.rec.lifecycle}: a prompt is sent only when it is ready`, 'BUSY')
      // Read before the checks below, which run synchronously up to the prompt (Review Focus 2)
      const blocks = attachments !== undefined && attachments.length > 0 ? await promptBlocksOf(attachments) : undefined
      const conn = s.conn
      // Synchronous up to the prompt: a second send in the same instant finds the session running (Review Focus 2)
      if (disposed || s.rec.lifecycle !== 'ready' || conn === null || conn.hasExited())
        throw coded(`session ${id} is ${s.rec.lifecycle}: a prompt is sent only when it is ready`, 'BUSY')
      // Ready for a moment inside a stop (its cancel has landed), or with its agent's end being written: no new turn
      if (s.stopAsked) throw coded(`session ${id} is being stopped: a prompt is sent only when it is ready`, 'BUSY')
      if (s.ending !== null) throw coded(`session ${id} has lost its agent: a prompt is sent only when it is ready`, 'BUSY')
      const turnId = `turn_${randomBytes(4).toString('hex')}`
      let finished: () => void = () => {}
      const t: Turn = { id: turnId, messages: new Map(), done: new Promise<void>((r) => (finished = r)) }
      transition(s, 'running', 'prompt')
      s.turn = t
      s.lastError = null
      s.signInNeeded = false
      put(s, { kind: 'turn.started', payload: { turnId }, turnId })
      // The person's words are the conversation's questions: the agent does not echo them outside a load
      put(s, { kind: 'message.delta', payload: { messageId: turnId, role: 'user', text: attachments !== undefined && attachments.length > 0 ? [text, ...attachments.map(placeholderOf)].join('\n') : text }, turnId })
      // A turn reads as over (ready, idle) only once its lines are written: whoever waits for idle then reads the
      // conversation finds the whole turn there (it is kept from what the journal wrote, and deltas are held 100 ms)
      const settled = async (reason: string): Promise<void> => {
        await flushed(s)
        if (s.rec.lifecycle === 'running') transition(s, 'ready', reason)
      }
      conn
        .prompt(text, blocks)
        .then(
          async (r) => {
            if (s.turn !== t) return
            // A card the agent did not wait for closes with its turn (awaitingApproval goes back to running, then ready)
            gate.closeAll(s.id, 'cancel')
            finishTurn(s, redactAgentText(r.stopReason, NAME_MAX))
            keepTurnUsage(s, r.usage)
            await settled('turn-finished')
          },
          async (e: unknown) => {
            if (s.turn !== t) return
            // The turn is over whatever failed: its cards close first, so awaitingApproval is running again and the
            // failure below reaches a state the table has (Task 7 handled running only)
            gate.closeAll(s.id, 'cancel')
            const answered = e instanceof AcpFailure && e.kind === 'agent-error'
            // A failure on a connection that is still there (a write that failed, a refused request): the turn is over
            // and the session can take the next. An end the connection reported finished the turn already (onEnd runs
            // before the prompt rejects); one on purpose (a cancel not seen to land, a stop, a dispose) says what it means.
            const live = !disposed && s.rec.lifecycle === 'running' && s.ending === null && s.conn === conn && !conn.hasExited()
            if (!answered && !live) {
              finishTurn(s, 'unknown')
              return
            }
            const code: AgentErrorCode = e instanceof AcpFailure ? agentErrorOf(e).code : 'UNKNOWN'
            const message = redactAgentText(messageOf(e), TOOL_TEXT_MAX)
            const agentCode = e instanceof AcpFailure && e.agentCode !== undefined ? { agentCode: e.agentCode } : {}
            put(s, { kind: 'error', payload: { code, message, ...agentCode }, turnId })
            s.lastError = message
            s.signInNeeded = code === 'AUTH_REQUIRED'
            finishTurn(s, 'error')
            await settled('turn-failed')
          }
        )
        .catch((e: unknown) => log(`acp session ${id}: the end of a turn could not be recorded: ${messageOf(e)}`))
        .finally(() => {
          finished()
          if (s.settling === t.done) s.settling = null
        })
      s.settling = t.done
      return { sent: true }
    },

    turnOf(id) {
      const s = sessions.get(id)
      if (s === undefined) return undefined
      return { alive: aliveOf(s), status: chatStatusOf(s.rec.lifecycle), error: s.lastError, prompt: gate.prompts(id)[0] ?? null }
    },

    async cancel(id) {
      return cancelTurn(need(id))
    },

    stop: (id) => {
      const s = need(id)
      // A person's (or an agent's) stop during a checkpoint restart cancels the restart
      if (s.restarting) s.restartStopped = true
      return stopSession(s, 'stopped')
    },

    async resume(id, o, c) {
      const s = need(id)
      if (disposed) throw coded('the Host is shutting down: the session is not resumed', 'CANCELED')
      const accept = o.acceptModelChange === true
      return o.checkpoint ? restart(s, c.callerBoxed, accept) : resumeNatively(s, c.callerBoxed, accept)
    },

    async setOption(id, configId, value) {
      const s = need(id)
      const conn = s.conn
      if (conn === null || conn.hasExited() || s.rec.lifecycle !== 'ready' || s.stopAsked || s.ending !== null)
        throw coded(`session ${id} is ${s.stopAsked ? 'being stopped' : s.rec.lifecycle}: an option is set only when it is ready`, 'BUSY')
      // The connection checks the id and the value against the agent's live options, never the journal's copy
      const options = await conn.setConfigOption(configId, value)
      // What the agent confirmed: the record's, journaled shaped and redacted as an update of it would be
      tookOptions(s, options)
      return structuredClone(options)
    },

    async conversation(id, before) {
      const s = sessions.get(id)
      if (s === undefined) return null
      const turns = await turnsOf(s)
      const end = before === undefined ? turns.length : Math.max(0, Math.min(Math.floor(before), turns.length))
      const from = Math.max(0, end - CONVERSATION_PAGE_TURNS)
      return { turns: turns.slice(from, end), from, more: from > 0, available: true, version: versionOf(s) }
    },

    async chatTurns(id, last) {
      const s = sessions.get(id)
      if (s === undefined) return []
      return chatTurnsOf(await turnsOf(s), last)
    },

    setSlackThread(id, t) {
      const s = sessions.get(id)
      if (s === undefined) return
      s.rec.slackThread = t
      s.rec.updatedAt = now().toISOString()
      void persist(s)
    },

    async rename(id, title) {
      const s = sessions.get(id)
      if (s === undefined) return false
      const name = agentSessionTitle(title)
      if (name === null) delete s.rec.customTitle
      else s.rec.customTitle = name
      s.rec.updatedAt = now().toISOString()
      // Written once (a write that fails is logged by persist, and the name holds until the Host restarts), then told
      await persist(s)
      // A session whose agent runs is told the status it stands in again, which the app's push carries the name on; an
      // ended one is told nothing, since its end is told once
      const next = signalOf(s.rec.lifecycle)
      if (!disposed && next.type === 'status') {
        s.told = next
        tellAll(s, next)
      }
      return true
    },

    subscribe(cb) {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },

    gate: {
      open: (id) => gate.open(id),
      prompts: (id) => gate.prompts(id),
      answer: (id, requestId, a, by) => gate.answer(id, requestId, a, by)
    },

    dispose() {
      if (disposing) return disposing
      disposed = true
      // Every open card settles cancelled; the connections' ends answer the agents
      gate.dispose()
      disposing = (async () => {
        const conns: AcpConnection[] = []
        for (const s of sessions.values()) {
          s.gen = 0
          if (s.conn !== null) conns.push(s.conn)
          else s.proc?.kill()
        }
        for (const conn of conns) conn.dispose()
        // A start in flight ends with its killed process: waited for, so nothing it spawned outlives the dispose
        const starts = [...sessions.values()].flatMap((s) => (s.opening ? [s.opening] : []))
        await Promise.all([...conns.map((conn) => exitWithin(conn, EXIT_WAIT_MS)), ...starts.map((p) => settledWithin(p, EXIT_WAIT_MS))])
        const journals = [...sessions.values()].map((s) => s.journal ?? s.journalOpening)
        const closings = [...sessions.values()].flatMap((s) => (s.journalClosing ? [s.journalClosing] : []))
        await Promise.all([...journals.map(async (j) => (await Promise.resolve(j).catch(() => null))?.close()), ...closings])
        await writes
        listeners.clear()
      })()
      return disposing
    }
  }
  return manager
}
