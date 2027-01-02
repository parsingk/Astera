// What the app and the Host say to each other (Astera Host slice 1 design §6). Shared so both sides
// compile against one definition rather than two that drift.
//
// Newline-delimited JSON, one object per line. Terminal data is not here yet — slice 2 adds it, and
// JSON string escaping is what will carry it, the same way the app already ships PTY output to the
// renderer.
import type { AgentHistoryKind } from '../agentHistory/types'
import type { GatewayState } from '../remote/gatewayState'
import type { OrchState } from '../orchestration/state'
import type { HostDriverReport, RollStateEvent, SessionInfo, WorktreeInfo } from '../types'
import type { SlackForwardedEvent } from '../slack/forwarded'
import type { SessionSignal } from '../sessions/sessionSignal'
import type { McpHttpUrl } from '../mcp/httpUrls'
import type { LspFileDiagnostics, LspOpenFile, LspServerStatus } from '../lsp/model'
import type { ChatRollRefusedNotice } from '../chat/types'
import type { ModelBinding } from '../modelProfiles/types'
import {
  HOST_FEATURE_EVENTS,
  HOST_FEATURE_ORCH,
  HOST_FEATURE_REQUESTS,
  HOST_FEATURE_REQUEST_RETRY,
  HOST_PROTOCOL,
  type ClientHelloMessage,
  type HostHelloMessage,
  type OrchCallMessage,
  type OrchResultMessage,
  type ProtocolMismatchMessage
} from '../publicProtocol'

// The connect and command messages, the protocol number and the orch, receipts and events features are the SDK
// package's (packages/client/src/protocol.ts), reached through publicProtocol.ts, the door the renderer may use too;
// the unions below name them.
export { HOST_FEATURE_EVENTS, HOST_FEATURE_ORCH, HOST_FEATURE_REQUESTS, HOST_FEATURE_REQUEST_RETRY, HOST_PROTOCOL }
export type { ClientHelloMessage, HostHelloMessage, OrchCallMessage, OrchResultMessage, ProtocolMismatchMessage }

/** The proc-* family (line processes). Announced in `hello.features` by a Host that has it; a Host
 *  from before it sends no `features` at all. */
export const HOST_FEATURE_PROC = 'proc'

/** The heartbeat — `ping` answered with `pong`
 *  (docs/2026-09-22-host-unresponsive-recovery-design.md F2). Announced the same way and for the same
 *  reason as the feature above: a Host from before it treats a ping as an unknown message, logs it
 *  and says nothing, and an app that pinged one anyway would read that silence as a Host that has
 *  stopped answering — and end a Host that is running perfectly well. */
export const HOST_FEATURE_PING = 'ping'

/** `pty-data` with the event's `seq` (remote runtime design §3.7, N1), for a client whose hello lists it in `features`.
 *  A client that does not see `pty-data` frames as today, so an older app is unchanged. */
export const HOST_FEATURE_PTY_SEQ = 'pty-seq'

/** The Host tells an MCP caller apart (MCP design M1): it records its rows as surface `mcp` and admits
 *  its commands only through the `mcpAccess` allowlist (core/host/mcpGate.ts). A Host without it reads
 *  `role: 'mcp'` as a CLI and gates nothing, so `astera mcp serve` refuses to serve against one. */
export const HOST_FEATURE_MCP = 'mcp'

/** The Host spawns orchestration sessions itself: `worker-start`, `worker-stop`, `worker-release`,
 *  `worker-read` and a coordinator's start are carried out in its own pty registry when no app can
 *  (host S2 design §2). Announced only by a Host that was started with all three CLI paths
 *  (`hostCliPaths`), because without them it cannot build a worker's shuttle and does not guess one.
 *
 *  **What an app does with it.** It stops sweeping stale spec files at its own boot, because the Host
 *  sweeps them on its load and a sweep in the app would delete the spec of a worker the Host has
 *  just started; and it answers `pty-opened` by adopting that session. An app that sees no `spawn`
 *  keeps doing both as it always has. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_SPAWN = 'spawn'

/** The Host records session events (plugin Phase 3, events and notifications design N3) and takes the app's
 *  `session-signal`. Rides a spawner: without one there is no rolling and no hook tap to record from. */
export const HOST_FEATURE_SESSION_SIGNALS = 'session-signals'

/** The Host owns worktrees.json and runs the worktree git itself (host S3 design §3): the app writes
 *  its registry through `worktree-*` orch-calls and mirrors `worktrees-state`. Only a Host that also
 *  announces `spawn` (ruling R5). Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_WORKTREES = 'worktrees'

/** The Host drives Jobs (S4+S5, design §4): it places workers, runs checks, reviews and repairs. Only a
 *  Host that also announces `spawn` (ruling R7). Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_DISPATCH = 'dispatch'

/** The Host tells an attached app who drives Jobs (limits pass L3): a `driver` message on every change
 *  of its driver or of the settings gate it read, and once to an app right after its hello. The app's
 *  Jobs sidebar reads it to say why a parked Host starts nothing (design A38). Announced with
 *  `dispatch`, because the driving that computes it exists exactly then. An app reads no `driver`
 *  from a Host without it. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_DRIVER = 'driver'

/** The Host rolls the sessions it owns at their usage limit (S6): the ones it spawned, and the ones
 *  it took over from an app that is gone. Only a Host that also announces `spawn` (R17). Additive, so
 *  HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_ROLLING = 'rolling'

/** The Host and the app exchange their usage-limit block records (S6 D3, D4): the Host pushes `blocks`
 *  on every change of its registry and once, whole, after an app's hello; the app sends `blocks` for
 *  its own changes and, whole, after each handshake. Each side absorbs what it receives and never sends
 *  it back. Announced with `rolling` (the registry is the rolling's). An app sends nothing to a Host
 *  without it. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_BLOCKS = 'blocks'

/** A `blocks` message's body, both directions: records to merge and clears to apply, by account. The
 *  record is core/rolling/retry.ts's BlockRecord, written out here because the renderer's project
 *  compiles this file and not core/rolling; the two are the same shape, so BlockRegistry's
 *  BlocksPayload is assignable to this. The receiver still validates every field (blockWire.ts). */
export interface BlocksBody {
  records: Record<string, { at: number | null; weekly: boolean; since: number }>
  cleared: Array<{ accountId: string; at: number }>
}

/** The Host keeps a journal of the roll events that happen while no app is attached (S6 limits D5), in
 *  `<profile>/host/roll-journal.json`, and answers the app-only orch-call `roll-journal { ack? }` with
 *  the entries after `ack`, pruning the acknowledged ones. Announced with `rolling`. An app sends
 *  nothing to a Host without it. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_ROLL_JOURNAL = 'roll-journal'

/** The Host answers the app-only orch-call `coordinator-idle { runId, sessionId }` with `{ idle }`:
 *  whether that coordinator session has a `check --wait` for that Run in flight on this Host (final
 *  round 3, I-A). Every CLI call reaches the Host, so only the Host sees those waits; an app that drives
 *  asks it before a fire replaces a Run that has only its coordinator left. Announced by every Host that
 *  has it, with or without a spawner. An app asks nothing of a Host without it and reads the answer as
 *  unknown. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_COORDINATOR_IDLE = 'coordinator-idle'

/** The Host takes over an app's chat sessions once that app is gone and rolls them (chat takeover).
 *  Announced with `rolling`. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_CHAT_TAKEOVER = 'chat-takeover'

/** The Host owns Slack (Slack in the Host S1): the socket-mode inbox and every post, while no attached app
 *  keeps Slack (HOST_YIELD_SLACK). Announced with `spawn`, and only by a Host whose SDK loaded (P1).
 *  Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_SLACK_OWNER = 'slack-owner'

/** The Host writes the Job Journal (Host journal J1, J2) and answers the app-only `journal-append` and
 *  `journal-reload`. Announced by every Host (plan ruling P6). */
export const HOST_FEATURE_JOURNAL = 'journal'

/** The Host writes How It Works records (understanding.json) itself (E1 §2, §3): a finished Run's record at
 *  its commits, a closed session unit and a regenerate the app hands it, and it pushes
 *  `understanding-state` after every write. Announced by every Host, as `journal`: every Host commits.
 *  Additive, so HOST_PROTOCOL stays 4. */
export const HOST_FEATURE_UNDERSTANDING = 'understanding'

/** The Host detects session work units itself (E2 §3, §4): it runs the work unit collector over the
 *  sessions in its registry, writes workUnits.json while no attached app keeps the duty
 *  (HOST_YIELD_WORK_UNITS), hands closed units to its How It Works records, and pushes
 *  `work-units-state` after every write and `work-units-goal-ignored` for the notice. Announced only with
 *  `spawn`: a Host that cannot start sessions has none to watch. Additive, so HOST_PROTOCOL stays 4. */
export const HOST_FEATURE_WORK_UNITS = 'work-units'

/** The Host runs agent app workspaces (agent workspace design): it answers `app-js` and the app only
 *  orch-calls `workspace-list`, `workspace-stop` and `workspace-close`, and pushes `workspace` to the
 *  apps that yield `workspace`. Announced by a win32, linux or darwin Host (workspaceSupported). An app
 *  sends none of the three calls to a Host without it. Additive, so HOST_PROTOCOL stays 3. */
export const HOST_FEATURE_WORKSPACE = 'workspace'

/** The Host sizes a workspace's app window to its mirror tab: the app orch-calls `workspace-size` with
 *  `{ sessionId, size: { width, height } | null }`, the tab's CSS pixels (src/core/workspace/size.ts).
 *  Announced beside HOST_FEATURE_WORKSPACE by a Host that has it; an app sends no `workspace-size` to a
 *  Host without it (an older Host answers an unknown call). Additive, so HOST_PROTOCOL stays as it is. */
export const HOST_FEATURE_WORKSPACE_SIZE = 'workspace-size'

/** The Host supervises the MCP HTTP entrance (MCP HTTP design §3): it answers the app-only orch-calls
 *  `mcp-http-reload` and `mcp-http-status` and pushes `mcp-http-state`. Announced by every Host: one without
 *  the CLI paths answers its state as failed. An app sends neither call to a Host without it. Additive, so
 *  HOST_PROTOCOL stays 4. */
export const HOST_FEATURE_MCP_HTTP = 'mcp-http'
/** Remote Runtime (remote runtime design §2.3, §2.9): this Host answers `runtime-reload` and `runtime-status`, supervises
 *  the Remote Gateway while `remote-runtime.json` enables it, and pushes `gateway-state`. Announced by every Host that
 *  has it, like `mcp-http`: one without the CLI paths reports the Gateway failed. */
export const HOST_FEATURE_REMOTE = 'remote-runtime'
/** Plugins (plugin runtime design P5): this Host keeps `<profile>/plugins` and answers the `plugins-*` commands to this
 *  machine's app and CLI. Announced by every Host, like `remote-runtime`: the manager needs nothing a Host may lack. */
export const HOST_FEATURE_PLUGINS = 'plugins'
/** Language servers (Phase 3 Part 3): this Host takes `lsp-sync` and `lsp-saved` from its app, runs the servers for the
 *  open files, pushes `lsp-diagnostics` and `lsp-state`, and answers the `lsp-*` commands to this machine's app and CLI.
 *  Announced by every Host, like `plugins`. An app sends no `lsp-sync` to a Host without it. */
export const HOST_FEATURE_LSP = 'lsp'
/** External agent workers (Phase 5 A1): this Host's `task-create` takes `externalAgent`, and an external agent works such
 *  a Task. Announced by every Host, like `lsp`. A client checks for it first: an older Host ignores the argument and
 *  runs the Task on accounts (final review M10). */
export const HOST_FEATURE_EXTERNAL_AGENTS = 'external-agents'
/** A Task's own reviewer at its making (universal agents Task 18): this Host's `task-create` takes `reviewer`, checks it
 *  against `agents eligible --role reviewer` and keeps it as Task.reviewer. Announced by every Host, like
 *  `external-agents`. A client checks for it first: an older Host ignores the argument and makes the Task without it. */
export const HOST_FEATURE_TASK_REVIEWER = 'task-reviewer'
/** ACP agent sessions (S5 Task 9): this Host holds multi-turn conversations with registered ACP agents (`acp_` ids) and
 *  answers `sessions create --agent`, `sessions cancel`, `sessions option`, `sessions stop` and `sessions resume`
 *  (`--checkpoint` too, S5 Task 10), and the sessions and chats commands of an `acp_` id. Announced by every Host, like `task-reviewer`: its own process factory starts them. A
 *  client checks for it first: an older Host ignores `--agent` and answers `--account is required`. */
export const HOST_FEATURE_ACP_SESSIONS = 'acp-sessions'
/** Antigravity accounts (2026-12-16): this Host starts an account's terminal on that account's own folder. Announced by
 *  every Host, like `acp-sessions`. The app checks for it before it adds such an account: an older Host ignores the folder
 *  and runs the session on the PC's own sign-in. */
export const HOST_FEATURE_AGY_ACCOUNTS = 'agy-accounts'
/** Copilot (2026-12-17): this Host opens a Copilot as a terminal session, keeps a chat's approvals off, and starts an
 *  account's on that account's own sign-in. Announced by every Host. The app checks for it before it adds a Copilot
 *  account: an older Host opens no terminal for one, and its chat runs a folder nobody signed in to as the GitHub CLI's user. */
export const HOST_FEATURE_COPILOT = 'copilot'
/** Grok Build, Kimi Code, Qwen Code and Pi (2026-12-17): this Host opens them as terminal sessions, speaks with each in a
 *  chat as it does, and starts an account's on that account's own folder. Announced by every Host. The app checks for it
 *  before it adds one: an older Host opens no terminal for them and has no way to speak with Pi. */
export const HOST_FEATURE_MORE_AGENTS = 'more-agents'
/** DeepSeek Harness (2026-12-18): this Host starts its chat in the permission mode Astera chose, opens it in dsh-tui where
 *  the person installed that beside dsh, and starts an account's on that account's own folder. Announced by every Host.
 *  The app checks for it before it adds a DeepSeek account: an older Host starts its chat in DeepSeek's own default and
 *  opens no terminal for it. */
export const HOST_FEATURE_DEEPSEEK = 'deepseek'
/** Hermes Agent (2026-12-19): this Host opens it as a terminal session in its own TUI, hands its shell none of Astera's
 *  session (only ASTERA_AGENT_SHELL), refuses its chat on a profile that never asks, and starts an account's on that
 *  account's profile. Announced by every Host. The app checks for it before it adds a Hermes account: an older Host would
 *  hand Hermes's shell Astera's session and token, and opens no terminal for it. */
export const HOST_FEATURE_HERMES = 'hermes'
/** An agent coordinator (release step 2): this Host's `run-create`, `jobs create` and the Job-making commands beside them
 *  take `coordinatorAgent` (a registered agent coordinates the Job instead of an account) and
 *  `workerAccount` (the one Claude or Codex account its work starts on). Announced only by a Host that can start an agent
 *  coordinator (`canStartAgentCoordinator`), not by every Host. A
 *  client checks for it first: an older Host ignores both and makes a Job with no coordinator. */
export const HOST_FEATURE_AGENT_COORDINATOR = 'agent-coordinator'
/** A chat coordinator: this Host's `run-create` and the Job-making commands beside them take `coordinatorKind: 'chat'`, so
 *  the registered agent coordinates from an ACP chat session this Host opens, not from a terminal. Announced only by a Host
 *  that can start one (a spawner, as the agent coordinator is). A client checks for it first: an older Host ignores it. */
export const HOST_FEATURE_CHAT_COORDINATOR = 'chat-coordinator'
/** Host-owned recovery (remote runtime design §2.6, DC-3): this Host decides and carries out the recovery of lost
 *  workers itself, while it drives, writes the Job Journal and no attached app keeps HOST_YIELD_RECOVERY. An app in
 *  front of a Host that announces it runs no reconciler of its own. Announced with `spawn`: recovery starts workers. */
export const HOST_FEATURE_RECOVERY = 'recovery'

/** The MCP HTTP entrance as the Host runs it (MCP HTTP design §3): answered by the app-only orch-call
 *  `mcp-http-status` (and `mcp-http-reload`, after it re-read the setting) and pushed as `mcp-http-state` on
 *  every change. `url` only while `running`; `error` only while `failed`. `lan` and `port` are the setting
 *  being applied. */
export interface McpHttpState {
  state: 'off' | 'starting' | 'running' | 'failed'
  url?: string
  /** While other devices are allowed and it runs: the URLs they can use, from the hosts the running process
   *  answers to (core/mcp/httpUrls.ts). Absent otherwise, and from a process that did not say. */
  urls?: McpHttpUrl[]
  error?: string
  lan: boolean
  port: number
}

/** One entry of the roll journal (D5). `seq` rises across the Host's restarts; `at` is ISO. A `rolled`
 *  entry names the new session in `sessionId` and the one it rolled from in `oldSessionId`, which is how
 *  a reader folds a chain onto its live id. A `state` entry carries the roll state and its fields. */
export interface RollJournalEntry {
  seq: number
  at: string
  kind: 'rolled' | 'state'
  sessionId: string
  oldSessionId?: string
  state?: 'waiting' | 'switching' | 'nudged' | 'stalled'
  accountLabel?: string
  nextRetryAt?: string
  scope?: 'session' | 'weekly'
}

/** worktrees.json as the Host holds it, stamped with where it stands in this Host's changes. The
 *  `worktrees-state` push carries it, and so does the body of **every** `worktree-*` orch-call reply
 *  (`worktree-add`, `worktree-remove`, `worktree-root`, `worktree-list`), so a receiver can order a
 *  push against a reply as well as against another push (review of Tasks 4-5, I1).
 *
 *  **The contract.**
 *  - The Host keeps **one counter per Host life**, bumped on every change to its registry, and puts
 *    its current value on each push and each reply. It restarts with the Host, so a value means
 *    nothing across Hosts.
 *  - The receiver keeps the last `seq` it applied, **per connection**. It resets it whenever it
 *    refills from `worktree-list`, which it does on every new handshake, and takes that fill's `seq`.
 *    A replaced or restarted Host is therefore never judged by the old Host's numbers.
 *  - A push or a reply whose `seq` is lower than the last one applied is ignored: it is an older file
 *    than the one the receiver already holds. */
export interface WorktreesSnapshot {
  seq: number
  file: { root?: string; items: WorktreeInfo[] }
}

/** What an app hands the Host in `hello.yields`: "you do this, not me" (§7.2). S3: worktrees. S4 adds dispatch. */
export const HOST_YIELD_WORKTREES = 'worktrees'
/** `hello.yields` value: this app does not dispatch while its Host announces `dispatch`. */
export const HOST_YIELD_DISPATCH = 'dispatch'
/** `hello.yields` value: this app does not roll a session whose note says `rolledBy: 'host'` while its
 *  Host announces `rolling`, and it leaves the Host's chains alone for every pty it holds. */
export const HOST_YIELD_ROLLING = 'rolling'
/** `hello.yields` value: this app knows chat takeover. It defers a chat proc the Host is still starting,
 *  leaves a Host-marked chat chain to the Host, and answers chatPrompts and chatAnswer. */
export const HOST_YIELD_CHAT_TAKEOVER = 'chat-takeover'
/** `hello.yields` value: this app opens no Slack socket and posts nothing while its Host announces
 *  `slack-owner`, forwards the events only it sees, and answers slackChatAnswer (P4). */
export const HOST_YIELD_SLACK = 'slack'
/** `hello.yields` value: this app writes no journal row while its Host announces `journal`; it reads the
 *  file read-only and sends its reconciler's rows through `journal-append` (J2, J3). */
export const HOST_YIELD_JOURNAL = 'journal'
/** `hello.yields` value: this app writes no How It Works record while its Host announces `understanding`; it
 *  reads understanding.json read-only and hands its closed session units and its regenerates to the Host
 *  (E1 §2). An app that keeps the duty keeps writing, and the Host then writes nothing. */
export const HOST_YIELD_UNDERSTANDING = 'understanding'
/** `hello.yields` value: this app runs no work unit collector while its Host announces `work-units`; it
 *  reads workUnits.json read-only and forwards a person's button presses and its history-resume forks to
 *  the Host (E2 §3, §6). An app that keeps the duty runs its own collector, and the Host writes nothing. */
export const HOST_YIELD_WORK_UNITS = 'work-units'
/** `hello.yields` value: this app shows the Host's agent app workspaces in a mirror tab, so the Host
 *  may push `workspace` to it and captures frames only while one such app is attached. An older app
 *  sends none and is pushed nothing. */
export const HOST_YIELD_WORKSPACE = 'workspace'
/** `hello.yields` value: this app reads `orch-state` as "the latest state", so the Host may hold a push
 *  for up to ORCH_STATE_PUSH_MS and send only the newest of several commits (stage 3 T4). The Host
 *  still sends a held push before any other message to that app except terminal output, so a reply,
 *  an `orch-act` or a `pty-opened` never arrives ahead of the state it follows. An older app sends
 *  none and is pushed every commit, as before: it may still diff consecutive pushes for its journal. */
export const HOST_YIELD_ORCH_STATE_LATEST = 'orch-state-latest'
/** `hello.yields` value: this app leaves the recovery of lost workers to a Host that announces HOST_FEATURE_RECOVERY
 *  (remote runtime design §2.6, DC-3). An older app sends none and keeps recovering, and the Host then recovers
 *  nothing while it is attached. */
export const HOST_YIELD_RECOVERY = 'recovery'
/** `hello.yields` value: this app marks a person's turn line in `proc-write` (`typed`), so the Host tells a chat's turns
 *  by them. An older app sends none and marks nothing: the Host reads the turns of a chat it writes to as unknown, so
 *  two minutes after a Run's or Dispatch's end stand in for them, as before the marks. */
export const HOST_YIELD_PERSON_WRITES = 'person-writes'
/** `hello.yields` value: this app holds the Host's agent terminal sessions (S5b, note kind `agent`): it adopts their ptys
 *  into its terminal manager and reads `agent-terminal-state`. Only such an app hears of them at all: the Host leaves them
 *  out of its `pty-listed`, announces them with `pty-opened`, and pushes their state, to it alone, because an older app's
 *  sweep kills every live pty whose note it cannot read. */
export const HOST_YIELD_AGENT_TERMINALS = 'agent-terminals'
/** `hello.yields` value: this app reads `acp-session-state`, where each of the Host's agent chat sessions (`acp_`) stands, for
 *  its scheduler (release step 5). An older app has no reader for it and is sent none. */
export const HOST_YIELD_ACP_SESSIONS = 'acp-sessions'
/** The shortest gap between two `orch-state` pushes to one client that reads the latest (above): about
 *  ten a second. The first push after a quiet spell goes out at once. */
export const ORCH_STATE_PUSH_MS = 100

/** The latest picture of a workspace's app: a scaled JPEG, base64 (plan ruling P12). */
export interface WorkspaceFrame {
  jpeg: string
  width: number
  height: number
  at: number
}

/** What the mirror tab hears. `open: false` means the desktop is gone. `launching`, present only while
 *  the running script's `launch` or `relaunch` waits for the app's port or page, is how many whole
 *  seconds it has waited so far (stage 4, task 2); the Host says it again every second. */
export type WorkspaceEvent =
  | { kind: 'state'; sessionId: string; open: boolean; running: boolean; helper: string | null; launching?: number }
  | { kind: 'frame'; sessionId: string; frame: WorkspaceFrame }

/** One open workspace, as `workspace-list` answers it for an app that attaches later. */
export interface WorkspaceSummary {
  sessionId: string
  running: boolean
  helper: string | null
  frame: WorkspaceFrame | null
}

/** The `orch-act` a Host sends an attached app before it removes a worktree folder (S3, the ruling
 *  on plan risk 3). Args `[path]`. The app answers the tag of anything **it runs itself, not
 *  through this Host,** in or below `path` (a fallback session it started while the Host was not
 *  answering), or null. The Host cannot see those, and this in-use check (with the Host's own, R8) is
 *  what keeps a removal from touching a folder a live process is using, on every OS this runs on. Not
 *  an `OrchServerDeps` name: the app answers it beside `answerOrchAct`. An app that does not answer, or
 *  answers anything but a string or null, costs the removal: the Host keeps the folder. */
export const HOST_ACT_PATH_IN_USE = 'worktreePathInUse'

/** The orch-act a Slack-owning Host sends an app for a card answer on a chat the app writes. Args
 *  `[sessionId, requestId, ChatAnswer]`, answered `{ answered: true } | { answered: false, reason }`.
 *  Not an OrchServerDeps name: the app answers it beside HOST_ACT_PATH_IN_USE (P10). */
export const HOST_ACT_SLACK_ANSWER = 'slackChatAnswer'

/** The orch-act a Host sends an app to stop the turn of a chat the app writes (`sessions-cancel`). Args `[sessionId]`,
 *  answered `{ outcome: 'confirmed' | 'not-running' } | { reason }`. Not an OrchServerDeps name, like the two above. */
export const HOST_ACT_CHAT_INTERRUPT = 'chatInterrupt'

/** The orch-acts a Host reads and picks the model of a chat the app writes with (`sessions-models`, `sessions-model`). Args
 *  `[sessionId]` and `[sessionId, model, effort | null]`, each answered with the chat's SessionModels
 *  (core/models/sessionModels.ts) or `{ reason, unlisted? }`. Not OrchServerDeps names either. */
export const HOST_ACT_CHAT_MODELS = 'chatModels'
export const HOST_ACT_CHAT_SET_MODEL = 'chatSetModel'

/** What the app needs to rebuild its own record for a session after a restart. The Host stores it
 *  and hands it back untouched — only the manager that wrote it knows how to read it (slice 2
 *  design §4).
 *
 *  Written at spawn and **patched afterwards** through `pty-note`, key by key: some of what the app
 *  would want back is not known yet at spawn (a codex session's rollout file) or changes later (a
 *  session's title). The Host merges the keys it is given into `restore` without reading any of
 *  them. */
export interface PtyMeta {
  /** `agent`: an Antigravity or OpenCode terminal session the Host itself started (S5b, host/agentTerminals.ts): `id` is
   *  its `agt_` session id and `restore` is `{ agentId, cwd, title }`.
   *  `shell`: a shell a paired computer opened on this machine (server terminal design 1.1, host/serverShells.ts): `id` is
   *  its `sh_` id and `restore` is `{ owner, projectId, title }`, `owner` the pairing's clientId. No local app is told of
   *  one or reaches it (host/ptyHost.ts).
   *  `server-run`: a run a paired computer started on this machine (server runs design §5.2, host/runs/serverRuns.ts):
   *  `id` is its run id and `restore` is a run's note plus `{ projectId, by, launchId? }`, `by` the starting pairing's
   *  clientId. Hidden from a local app as a shell is; every paired person may watch it (host/gatewayLink.ts). */
  kind: 'session' | 'run' | 'terminal' | 'chat' | 'agent' | 'shell' | 'server-run'
  /** The app's own id for this thing, not the Host's id for the pty. */
  id: string
  restore: Record<string, unknown>
}

/** The same four fields PtySpawnOptions has always had; repeated here so the protocol does not
 *  depend on the sessions module. */
export interface PtyOpenOptions {
  cwd: string
  cols: number
  rows: number
  env: Record<string, string | undefined>
}

/** What a line process is spawned with. No size: it has no terminal. */
export interface ProcOpenOptions {
  cwd: string
  env: Record<string, string | undefined>
}

export interface PtyEntry {
  id: string
  pid: number
  meta: PtyMeta | null
  alive: boolean
  /** Line processes only: the replay buffer has dropped lines since the process started, so a replay
   *  is not the whole story. Absent for ptys (a scrollback is always a tail) and when nothing was dropped. */
  truncated?: boolean
}

export type ClientMessage =
  | ClientHelloMessage
  /** Leave. Sent when the app finds a Host on another protocol; in slice 1 the Host holds nothing,
   *  so leaving costs nothing. This message's meaning is revisited in slice 2.
   *
   *  **`reason` decides whether the Host may refuse (host control plane design §12).** `'user'` is
   *  `astera host stop` asking on a person's behalf, and is refused while a session or a Job is live.
   *  The default, `'protocol'`, is what the app already sends on finding a Host it cannot talk to
   *  (`main/host/client.ts`'s protocol-mismatch handling, and `retireOlderHosts`) — that Host's
   *  sessions are already unreachable to the app that is asking, so refusing would strand it there
   *  forever instead of letting a Host it can talk to take the address. `'shutdown'` is `astera runtime
   *  shutdown` (remote status design §7.10), which asked what runs before it sent this and was told to go
   *  on: never refused either. */
  | { t: 'retire'; reason?: 'user' | 'protocol' | 'shutdown' }
  /** The heartbeat. Sent only to a Host whose `hello` named HOST_FEATURE_PING, and answered with a
   *  `pong` carrying the same `seq`. What it asks is not "are you there" — the socket answers that —
   *  but "is your event loop still turning", which is the one thing a stuck pty spawn takes away. */
  | { t: 'ping'; seq: number }
  /** The app's answer to its hello's `challenge` (sandbox follow-ups, item 1): `appProof(appKey, challenge)`
   *  (core/host/hostKey.ts). Sent once, right after the Host's hello proved the Host, and before anything else, so the
   *  socket is the app by the time its next message is read. Answered with `app-proven`. */
  | { t: 'app-proof'; proof: string }
  | OrchCallMessage
  /** The app's answer to one `orch-act` (design §5), carrying back the `call` the Host asked with.
   *  `ok: false` is the action's own failure and `error` is what the command layer puts in its reply,
   *  so a refusal reads to the caller exactly as it did when the action ran inside the app. */
  | { t: 'orch-acted'; call: string; ok: boolean; value?: unknown; error?: string }
  /** node-pty's two argument forms are not interchangeable on win32: a string is a verbatim command
   *  line that skips argv quoting, while an array goes through it. The protocol carries whichever
   *  one the caller had rather than converting between them (see PtyFactory in core/sessions/pty.ts,
   *  and shellSpawn in core/run/shell.ts for the win32 case that produces a string). */
  | { t: 'pty-spawn'; id: string; file: string; args: string[] | string; opts: PtyOpenOptions; meta?: PtyMeta }
  /** `typed`: a person typed this in the tab (not the app's own write: a schedule, a Slack reply, a roll's prompt), which
   *  gives this machine the pty's size when a controller had it (registry `sizeOwner`). `person`: a person's words sent
   *  from elsewhere (a Slack reply), which do not take the size. Either makes an Enter in it a person's prompt (observe
   *  deferred fix round 2, Important a); with neither it is the app's own delivery. An older app sends neither. */
  | { t: 'pty-write'; id: string; data: string; typed?: true; person?: true }
  | { t: 'pty-resize'; id: string; cols: number; rows: number }
  | { t: 'pty-kill'; id: string }
  | { t: 'pty-pause'; id: string }
  | { t: 'pty-resume'; id: string }
  /** Merge these keys into the note this pty was spawned with. A patch and not a whole note: the two
   *  senders each know one field — the session's title, a codex session's rollout file — and either
   *  one sending a whole `restore` would erase what the other wrote. */
  | { t: 'pty-note'; id: string; patch: Record<string, unknown> }
  | { t: 'pty-list' }
  | { t: 'pty-attach'; id: string }
  /** A stdio child that speaks lines — a chat session's `codex app-server` or `claude` (chat-sessions
   *  design §6.5). `args` is always an array: nothing here goes through a shell. */
  | { t: 'proc-spawn'; id: string; file: string; args: string[]; opts: ProcOpenOptions; meta?: PtyMeta }
  /** One line to the process's stdin; the Host appends the newline. `typed`: the turn a person sent (the chat composer,
   *  a Slack reply), never a handshake, control or the app's own turn: the Host tells a person's prompt by it (observe
   *  deferred fix round 2, Important a). An older app sends none and says so by leaving HOST_YIELD_PERSON_WRITES out of
   *  its hello: the turns of a chat it writes to are then not known. */
  | { t: 'proc-write'; id: string; line: string; typed?: true }
  | { t: 'proc-kill'; id: string }
  /** Same contract as pty-note, for a line process. */
  | { t: 'proc-note'; id: string; patch: Record<string, unknown> }
  | { t: 'proc-list' }
  /** Replays the buffered lines to the client that asked, as one proc-attached. */
  | { t: 'proc-attach'; id: string }
  /** The app's block records (HOST_FEATURE_BLOCKS): one change, or its whole registry after a
   *  handshake. Taken only from a greeted app; the Host absorbs it and does not broadcast it back. */
  | ({ t: 'blocks' } & BlocksBody)
  /** An event only the app sees, for a Host that announced HOST_FEATURE_SLACK_OWNER to post (Slack in the
   *  Host §3.3). Fire and forget: nothing answers it. Taken only from a greeted app, and dropped for a
   *  session the Host sources itself, so no notice is posted twice. A Host without the feature is sent none. */
  | { t: 'slack-event'; event: SlackForwardedEvent }
  /** What only an app sees of its sessions, for a Host that announced HOST_FEATURE_SESSION_SIGNALS to record as session
   *  events (plugin Phase 3). Fire and forget, sent whoever owns Slack. Taken only from a greeted app, and dropped for a
   *  session the Host sources itself. A Host without the feature is sent none. */
  | { t: 'session-signal'; signal: SessionSignal }
  /** The files open in the app's editor, whole each time, with the Python interpreter for each root that has a Python file
   *  open (null for none), for a Host that announced HOST_FEATURE_LSP. `refresh` after a settings change: the Host starts
   *  again what the change may have changed. Fire and forget; taken only from a greeted app. */
  | { t: 'lsp-sync'; open: LspOpenFile[]; interpreters: Record<string, string | null>; refresh?: true }
  /** Files saved in the editor or changed on disk, and files deleted on disk: the Host reads the open ones again and tells
   *  a server that watches nothing itself of the rest. Fire and forget; taken only from a greeted app. */
  | { t: 'lsp-saved'; paths: string[]; deleted?: string[] }

export type HostMessage =
  | HostHelloMessage
  | ProtocolMismatchMessage
  /** Answered instead of leaving, to a `{ t: 'retire', reason: 'user' }` while something is holding
   *  the Host (design §12) — `astera host stop` reports these counts and exits CONFLICT rather than
   *  quietly doing nothing. Additive: a Host old enough not to send it never refuses at all, which is
   *  the same "silently does less" an older Host already does for any message it does not know. */
  | {
      t: 'retire-refused'
      sessions: number
      /** **Runs with work in flight, and the word is `runs` because that is what is counted**
       *  (ruling F57/e). It said `jobs` while counting Runs, so one Job with two concurrent Runs
       *  reported 2 — and `astera host status` has a `jobs` of its own meaning a third thing (how
       *  many Jobs the file holds). One unit, one word. */
      runs: number
    }
  | { t: 'pong'; seq: number }
  /** Whether an `app-proof` held (sandbox follow-ups, item 1). `ok: false` keeps the socket open as a CLI, and
   *  `reason` says why: the app is told rather than cut off, so it can say what is wrong. */
  | { t: 'app-proven'; ok: boolean; reason?: string }
  | OrchResultMessage
  /** Asks the app to do one thing the Host cannot do itself — spawn a session, touch a worktree
   *  (design §5). Sent only to a client whose `hello` said `role: 'app'`, and answered with
   *  `orch-acted` carrying the same `call`. */
  | { t: 'orch-act'; call: string; act: string; args: unknown }
  /** A plugin's Host code posting to its panels (`ctx.panels.post`, PE-B part 1): the app hands `message` to that
   *  plugin's open panels, or to the one named. An older app ignores it. */
  | { t: 'plugin-panel-post'; plugin: string; panel?: string; message: unknown }
  /** A plugin's Host code changing one of its status bar items (`ctx.statusBar.set`, batch C design §1a): the app shows
   *  `text` there, or the manifest's text again when it is empty. */
  | { t: 'plugin-status-text'; plugin: string; item: string; text: string }
  /** An agent's call of a plugin's change tool waits for the person (plugin agent tools design §3): the app says so and
   *  marks the plugin until the matching `plugin-attention-end`. An older app ignores both. */
  | { t: 'plugin-attention'; plugin: string; displayName: string; panel: string | null; callId: string; project: string | null }
  | { t: 'plugin-attention-end'; plugin: string; callId: string }
  /** The whole orchestration state, pushed after every commit so the app can swap its mirror and
   *  derive its snapshot the way it does today (design §5). The whole state and not a patch because
   *  deriving a snapshot needs all of it anyway. To a client that reads the latest
   *  (HOST_YIELD_ORCH_STATE_LATEST), at most one per ORCH_STATE_PUSH_MS, the newest, and never behind
   *  a later message other than terminal output. */
  | {
      t: 'orch-state'
      state: OrchState
      /** How many commits this Host has made, counting this one. **The app quotes it back on
       *  `state-put`, and a Host that has moved on refuses the write** (ruling F56) — without it a
       *  whole-state write silently overwrites a commit made during the app's own await, which is
       *  how a click could erase a worker's finished report.
       *
       *  Optional because it is additive and the protocol stays 3: a Host from before this sends
       *  none, and an app that holds no version sends none, which the Host reads as "do not check"
       *  rather than as a mismatch. */
      version?: number
    }
  | { t: 'pty-spawned'; id: string; pid: number }
  | { t: 'pty-failed'; id: string; error: string }
  | { t: 'pty-data'; id: string; data: string; /** Only to a client with the `pty-seq` feature. */ seq?: number }
  | { t: 'pty-exit'; id: string; exitCode: number }
  /** The size the pty now has (a resize from any side), or, in reply to a `pty-resize` the Host kept but did not apply,
   *  the size it has: another computer typed last and owns it (registry `sizeOwner`). `session` is its meta's id. An
   *  older app ignores it. */
  | { t: 'pty-size'; id: string; session?: string; cols: number; rows: number; /** Whether this machine's apps own the size. */ owned: boolean }
  /** Every pty the Host holds, live or ended, but an agent terminal's (note kind `agent`) to an app whose hello did not
   *  yield HOST_YIELD_AGENT_TERMINALS. */
  | { t: 'pty-listed'; entries: PtyEntry[] }
  /** A pty the Host opened **itself** — a worker or coordinator it spawned for a CLI call — broadcast
   *  to every greeted client so an attached app can adopt it the way it adopts sessions after a
   *  restart. Never sent in reply to a `pty-spawn`: the client that asked already has `pty-spawned`,
   *  and the session is its own. An older app ignores it, and adopts the session at its next boot.
   *  An agent terminal's pty (note kind `agent`, at its start and at each resume) is announced only to the apps that
   *  yield HOST_YIELD_AGENT_TERMINALS. */
  | { t: 'pty-opened'; entry: PtyEntry }
  /** An agent terminal session's state (S5b), to the apps that yield HOST_YIELD_AGENT_TERMINALS: each change its manager
   *  tells (host/agentTerminals.ts `subscribe`), and, right after such an app's hello, where every session it lists
   *  stands, with `notify` false. `alive` is false once, at its pty's end, and true again from a resume. `notify` is the
   *  Host's rule for telling a person (the desktop notification): never the first state after a start, a move from
   *  working to waiting, a move into a waiting with a prompt; the public fields of two pushes in a row can be the same.
   *  `title` is the agent's own, when the record that moved the state carried one. An older app is sent none. */
  | {
      t: 'agent-terminal-state'
      id: string
      /** core/hooks/sessionState.ts `SessionState`, spelled out: this file is in the web project, which that one is not. */
      state: 'working' | 'waiting' | 'unknown'
      prompt: 'permission' | 'question' | null
      alive: boolean
      title?: string
      /** The agent's name, the session's folder, and its own choice of a Slack thread (release step 5), as its record says. */
      name?: string
      cwd?: string
      slack?: boolean
      /** The agent's own conversation, once it has one, and whose history it is in (release step 6): the app's own Slack
       *  reads a terminal's last answer from it. */
      conversationId?: string
      agentKind?: AgentHistoryKind
      /** The name a person gave the session (release step 7, `agent-rename`), from its record; null for none, so a clear is
       *  told too. A rename is told as the state the session is in again, `notify` false. An older Host says nothing of it,
       *  and has none to say. */
      customTitle?: string | null
      /** An OpenCode session's model profile as its row says it now (its record's binding, `HostSession.model`), null for
       *  none, so the app's tab follows a resume made anywhere that put on a changed profile or dropped a gone one (Task 12
       *  real run). Absent for any other agent, and from an older Host. */
      model?: ModelBinding | null
      notify: boolean
    }
  /** An agent chat session's (`acp_`) state, to the apps that yield HOST_YIELD_ACP_SESSIONS: each change its manager tells
   *  (`ended` once, at its end), and, right after such an app's hello, where every live session stands. `title` is the
   *  record's, or the agent's name when it has none; `slack` is the record's own choice of a Slack thread. `restartOf` is
   *  the session this one is a checkpoint restart of, so the app moves that session's schedule to this id. */
  | {
      t: 'acp-session-state'
      id: string
      status: 'idle' | 'working' | 'waiting' | 'ended'
      prompt: 'permission' | null
      title: string
      /** The name a person gave the session (release step 7, `agent-rename`), from its record; null for none. `title` stays
       *  the record's own, which an older app reads. A rename is told as the status the session is in again. */
      customTitle?: string | null
      name: string
      cwd: string
      slack: boolean
      restartOf?: string
    }
  /** Whether a terminal session of an account waits on a person (host/sessionAttentionPush.ts), for what the app cannot
   *  see itself: a Codex terminal, a screen no hook tells of, and which sessions wait as the app attaches. `answered` ends
   *  a wait and changes nothing else. `notify`: it just began, and the person is to be told. `watched`: the question is on
   *  the screen the Host reads, which says so when it is gone, so nothing else ends it. An older app ignores it. */
  | {
      t: 'session-attention'
      id: string
      state: 'working' | 'waiting' | 'idle' | 'answered'
      prompt: 'permission' | 'question' | null
      notify: boolean
      watched: boolean
    }
  /** A chat session's line process the Host started **itself** for `sessions create` (CLI spec §14),
   *  sent once its start has settled (`hostStarting` cleared), to the apps that yield chat takeover, so
   *  an attached app takes it back the way it takes a rolled chat proc. The pty twin is `pty-opened`.
   *  An older app ignores it, and adopts the session at its next sweep. Additive. */
  | { t: 'proc-opened'; procId: string }
  /** A merge the Host runs in a repository the app may be watching (host S3 ruling R7, §3.3):
   *  `begin` right before `git merge` into `cwd`, `end` in the `finally` after it. `op` is the Host's
   *  own id and pairs the two. The app registers it as its own git operation, so its Work Unit screen
   *  does not record the HEAD move as a change from outside, and ends every open one when the socket
   *  drops. An older app ignores it (subscribers filter on `m.t`, §7.1). */
  | { t: 'git-op'; op: string; phase: 'begin' | 'end'; kind: 'job-merge'; cwd: string }
  /** The whole worktrees.json as the Host just wrote it, pushed after every Host write so the app's
   *  registry mirror learns an entry it did not make (host S3 ruling R1). An older app ignores it.
   *  `seq` follows WorktreesSnapshot's contract (Task 1 re-review N2, review of Tasks 4-5 I1): one
   *  counter per Host life, shared with the `worktree-*` replies, reset by the receiver at each
   *  handshake's `worktree-list` fill, and a lower value than the last applied is ignored. */
  | ({ t: 'worktrees-state' } & WorktreesSnapshot)
  /** The Host just wrote How It Works records for this project root (E1 §4), the folded key it stores under.
   *  The app forwards it to its renderer as `understanding:changed`, which reads again rather than compares.
   *  An older app ignores it. */
  | { t: 'understanding-state'; root: string }
  /** The Host just wrote workUnits.json for this project (E2 §4), the raw session cwd it stores under. The
   *  app forwards it to its renderer as `sessionTasks:changed`, which reads again. An older app ignores it. */
  | { t: 'work-units-state'; root: string }
  /** The MCP HTTP entrance's state changed (MCP HTTP design §3; host/mcpHttp.ts): the same value the app-only
   *  `mcp-http-status` answers. An older app ignores it. */
  | { t: 'mcp-http-state'; state: McpHttpState }
  /** The Remote Gateway's state changed (remote runtime design §2.3): the value `runtime-status` answers. An older app
   *  ignores it. */
  | { t: 'gateway-state'; state: GatewayState }
  /** A goal a session declared opened nothing, because a unit was already open there (the collector's
   *  onGoalIgnored): the app shows the notice its renderer shows today. An older app ignores it. */
  | { t: 'work-units-goal-ignored'; projectPath: string; objective: string; blockingUnitId: string }
  | { t: 'proc-spawned'; id: string; pid: number }
  | { t: 'proc-failed'; id: string; error: string }
  /** One stdout line, live. `seq` counts from 1 per process and is never reused; a client that has
   *  seen a seq drops the line — the replay below repeats seqs on purpose. */
  | { t: 'proc-line'; id: string; seq: number; line: string }
  /** The answer to proc-attach: every buffered line, oldest first, with the seq each was sent with.
   *  One message, so the receiver knows where the replay ends; empty for an unknown or ended id. */
  | { t: 'proc-attached'; id: string; lines: Array<{ seq: number; line: string }> }
  /** `stderrTail` is absent from an older Host — the app treats that as "nobody collected it", not as
   *  "the process said nothing". Added to this message rather than as a new one so the protocol version
   *  does not have to move: bumping it retires a Host that is running perfectly well (design S4). */
  | { t: 'proc-exit'; id: string; exitCode: number; stderrTail?: string }
  | { t: 'proc-listed'; entries: PtyEntry[] }
  /** A Host chain's banner state (S6 §3.4). An app forwards it to its renderer, scheduler, Slack and
   *  desktop notices, and keeps the last lasting one per session. Additive. */
  | { t: 'roll-state'; event: RollStateEvent }
  /** A Host roll of a chat chain was refused before its kill (the sandbox, Task 6 fix round 1): its reason, for the chat's
   *  pane, which the app shows as the chat's notice. Only to the apps that yield chat takeover. Additive: an older app
   *  ignores it, and the reason stays in the Host's rolling log. */
  | { t: 'chat-notice'; sessionId: string; notice: ChatRollRefusedNotice }
  /** A Host roll re-keyed a session (S6 §3.4). `ptyId` is the new session's pty, for the app to adopt
   *  before it forwards the rekey. `dest` is the codex copy the respawn appends to. Additive. */
  | {
      t: 'session-rolled'
      oldSessionId: string
      info: SessionInfo
      ptyId: string | null
      dest?: string
      /** The new chat session's proc (chat takeover), for the app to adopt before it forwards the rekey. */
      procId?: string
    }
  /** The Host's block records (HOST_FEATURE_BLOCKS): one change of its registry, broadcast, or the whole
   *  registry, sent once to an app right after its hello. The app absorbs it. Additive. */
  | ({ t: 'blocks' } & BlocksBody)
  /** Who drives Jobs and the gate it was computed from (HOST_FEATURE_DRIVER): on every change, to the
   *  greeted apps that yield dispatch, and once to an app right after its hello. Additive. */
  | ({ t: 'driver' } & HostDriverReport)
  /** An agent app workspace changed (HOST_FEATURE_WORKSPACE): to the greeted apps that yield
   *  `workspace` only. Additive. */
  | { t: 'workspace'; event: WorkspaceEvent }
  /** Files whose language-server problems changed (HOST_FEATURE_LSP), each with its whole list (empty when cleared).
   *  Additive. */
  | { t: 'lsp-diagnostics'; files: LspFileDiagnostics[] }
  /** Every language server's state, whole, on each change (HOST_FEATURE_LSP). Additive. */
  | { t: 'lsp-state'; servers: LspServerStatus[] }
