import type { Attention, RateLimitWindow } from '../types'
import type { AskForm, Answer } from '../prompts/askUserQuestion'
import type { SlashRow } from '../commands/slashFilter'
import type { ToolRequestSummary } from '../prompts/toolRequest'
import type { ModelDescriptor } from '../models/types'
import type { Provider } from '../providers/meta'
import type { Message } from '../i18n'

/** The same three words the attention state uses, on purpose: a chat session's status IS its attention. */
export type ChatStatus = Attention
export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline'

export type ChatRequest =
  | { id: string; kind: 'approval'; about: ToolRequestSummary; decisions: ApprovalDecision[] }
  | { id: string; kind: 'question'; form: AskForm }

export type ChatAnswer =
  /** `message`: for a decline, what the CLI is told instead of its encoder's "a person declined"
   *  (claude only; codex's answer carries no text). The unattended deny passes its own. */
  | { kind: 'approval'; decision: ApprovalDecision; message?: string }
  | { kind: 'question'; answers: Answer[] }

/** How much the CLI may do without asking. Claude calls it a permission mode and codex a
 *  collaboration mode; the three here are the ones both the composer's control offers and this app
 *  knows how to ask for. Claude's own `bypassPermissions` is deliberately not among them — it is
 *  chosen when the session is made, and a live switch into it belongs to that decision, not to a
 *  menu beside the composer. A session already running in it is shown as such (ShownPermissionMode).
 *
 *  `auto` (Claude only) is among them because it can be a session's starting mode without anyone
 *  picking it here: Claude Code 2.1.288 starts in `permissions.defaultMode`, and `auto` is a value of
 *  it. Folded onto `default`, the button read 기본 while the CLI acted without asking. */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto'

/** The mode a session is in, as the composer names it: one of the above, or `bypassPermissions`, which a session is
 *  started in, or gets from the person's own Claude settings (`permissions.defaultMode`) with nobody choosing it here.
 *  Folded onto `default`, the button read 기본 while the CLI ran commands without asking. */
export type ShownPermissionMode = PermissionMode | 'bypassPermissions'

/** One row of the composer's mode menu.
 *
 *  `label` is the CLI's own word for the mode — codex answers `name` on its list — and **empty when
 *  it has none**, which is Claude's case: its set is fixed and unnamed on the wire. An empty label is
 *  the cue to use this app's translated word instead, so the button never shows `acceptEdits` to
 *  someone reading Korean. */
export interface PermissionModeChoice {
  key: PermissionMode
  label: string
}

export function isPermissionMode(v: unknown): v is PermissionMode {
  return v === 'default' || v === 'acceptEdits' || v === 'plan' || v === 'auto'
}

/** The wire's mode as it is shown; one this build does not know reads as `default`. */
export function shownPermissionModeOf(v: unknown): ShownPermissionMode {
  return isPermissionMode(v) || v === 'bypassPermissions' ? v : 'default'
}

/** What a chat session does with a permission prompt while the Host is its writer and nobody answers
 *  (chat takeover C3). 'hold' waits; 'deny-after-60s' answers deny once 60 s have passed. */
export type UnattendedPermission = 'hold' | 'deny-after-60s'

export function isUnattendedPermission(v: unknown): v is UnattendedPermission {
  return v === 'hold' || v === 'deny-after-60s'
}

export interface ChatModel {
  model: string | null
  effort: string | null
  permissionMode: ShownPermissionMode
}

export interface ChatState {
  status: ChatStatus
  request: ChatRequest | null
  model: ChatModel
  /** The last turn's failure, cleared by the next turn. */
  error: string | null
  /** The exit code, once the process has gone. Null while it is alive. The pane shows it beside the
   *  exit notice — the terminal has always shown one and the chat pane never did (design D2). */
  exitCode: number | null
  /** The process's last words on stderr. `error` above is the one line a person reads; this is the
   *  whole tail, which the pane folds away. Kept apart rather than concatenated: joining them would
   *  make the screen split the string again to draw either one. */
  errorDetail: string | null
  /** Whether the process survives the app quitting (Host-owned) — the fallback's tab says it does not. */
  outlivesApp: boolean
  /** design F5: the person's confirmed toolchain-skip retry succeeded, which may have started a
   *  version other than the one the person pinned for this folder — never silent about that. Optional,
   *  not required-and-null, so the many `ChatState` literals a test builds for something else stay as
   *  they are; absent reads the same as null. Not folded into `error`: the exit banner (T4) would
   *  mistake it for the reason the session died, and this is the opposite of a failure. */
  notice?: 'bypassed' | ChatRollRefusedNotice | null
  /** design F5: this death can be retried past a version manager's refusal, if the person chooses to.
   *  True only when **both** the death looked like a refusal (no protocol line, immediate — S7's own
   *  test, `looksLikeRefusal`) *and* main found positive evidence a bypassable manager is actually in
   *  the way — never a guess. The exit banner renders a button only when this is set; when the death
   *  looks like a refusal but no manager was found, F1/F2's explanation stands on its own and no button
   *  appears. Optional for the same reason `notice` above is: absent reads the same as false. */
  bypassOffer?: boolean
  /** design F5 fix round 1 (Important 4): *which* detection signal backs `bypassOffer` — present only
   *  when `bypassOffer` is `true`. `'path'` is confident (the resolved executable is itself under a
   *  Volta directory); `'voltaHome'` is weaker (Volta is installed and active on this machine, not
   *  proven to have gated *this* launch), and the confirm dialog has to soften what it says when this
   *  is the only signal it has, rather than stating as fact that Volta refused the launch. */
  bypassSignal?: 'path' | 'voltaHome'
  /** design F5 fix round 1 (Critical 2): durable, unlike `notice` — set the moment a bypassed process
   *  is spawned and never cleared by anything afterward (not a fresh turn, not a remount), so someone
   *  reading this session's results later can still see that it did not run on the version pinned for
   *  this folder. `notice` alone is not enough: both main and the renderer clear it on the first
   *  `status: 'working'`, which for a retry carrying an `initialPrompt` can be within a second of the
   *  fact it announces. Optional for the same reason every other flag here is: absent reads as `false`. */
  bypassed?: boolean
  /** chat takeover C3: what this session does with a permission prompt nobody answers while the Host
   *  is its writer. The manager overlays it from its own record (the note carries it across a
   *  restart); an adapter's own state has none. Optional for the same reason every flag above is:
   *  absent reads the same as 'hold'. */
  unattendedPermission?: UnattendedPermission
  /** The replay this state was rebuilt from had lost its head, so `status` is a guess until the next event. */
  truncated: boolean
  /** Which CLI this session is — set once at construction (adapterCore.ts), never patched. */
  provider: Provider
}

/** A Claude rate-limit signal, however it arrived — the dedicated event, a rejected turn's result
 *  text, or an assistant frame's error. Consumed by rolling and Slack, and by the status bar's two
 *  limit chips through `windows`; the pane itself draws none of it. */
export interface RateLimitInfo {
  /** 'allowed' | 'allowed_warning' | 'rejected' as the CLI says it; anything else is passed through for the log. */
  status: string
  /** Epoch milliseconds (the wire carries seconds); null when the CLI gave none. */
  resetsAt: number | null
  /** 0..1 as the wire carries it; null when absent. */
  utilization: number | null
  /** The wire's rateLimitType; null when absent. */
  window: string | null
  /** Where the signal came from — the event itself, a rejected turn's result text, or an assistant frame's error. */
  source: 'event' | 'result' | 'assistant'
  /** Both limit windows as the event's `unifiedWindows` gives them, already turned into percentages.
   *  `window` and `utilization` above name only the one that fired, which is a warning, not a reading:
   *  the status bar draws both chips and a signal about the weekly one says nothing about the 5-hour.
   *  null when the signal was inferred rather than received (a rejected turn, an assistant error),
   *  because those carry no figures at all. Optional so the many places that build this value for a
   *  test of something else stay as they are: every consumer treats absent and null alike. */
  windows?: { session: RateLimitWindow | null; weekly: RateLimitWindow | null } | null
}

/** What a finished turn left sitting in the context, off the CLI's own accounting for that turn.
 *  `windowByModel` holds every model the turn accounted for, the sub-agent's included: the frame does
 *  not say which one the conversation is on, and the reader of this does. */
export interface ChatContextUsage {
  usedTokens: number
  windowByModel: Record<string, number>
}

export type ChatEvent =
  | { type: 'ready'; threadId: string; rolloutPath: string | null }
  /** `truncated` rides along on the status event because the two move together: the first thing a
   *  rebuilt session hears that is definite about its turn both settles the status and ends the guess
   *  (see codexAdapter.ts). Optional so a sender that has nothing to say about it says nothing — a
   *  fold that sees it absent leaves the flag as it was. */
  | { type: 'status'; status: ChatStatus; truncated?: boolean }
  | { type: 'request'; request: ChatRequest | null }
  | { type: 'model'; model: ChatModel }
  | { type: 'error'; message: string }
  /** Claude only, for now. */
  | { type: 'rateLimit'; info: RateLimitInfo }
  /** Claude only: what the turn that just finished left in the context. A pty session reads the same
   *  figure off its statusLine; a chat session has no statusLine, so it is reported here. */
  | { type: 'usage'; context: ChatContextUsage }
  /** The process's last words ride with the code, not only in main's `ChatState` — this app folds
   *  renderer state out of events (see `foldChatEvent`), so a pane already open when the process dies
   *  hears only what this carries; a value left solely on `ChatState` never reaches it. `errorDetail`
   *  is always here, the tail or null: an absent tail is itself the fact "we do not know", which is
   *  different from `truncated` above having nothing to say. `error` is optional — present only when
   *  the tail gave a reason a person should read — so the fold can leave whatever `error` already
   *  held rather than inventing one. */
  /** `bypassOffer` mirrors `ChatState.bypassOffer` (design F5) — present and `true` only when the
   *  manager decided this exit may be retried past the toolchain manager that refused it. It has to
   *  ride the event, not just sit in `ChatState`: a pane already open when the process dies never
   *  re-reads main's state, it only ever hears this. `bypassSignal` (fix round 1 / Important 4) rides
   *  alongside it, present under the same condition, mirroring `ChatState.bypassSignal`. */
  | {
      type: 'exit'
      code: number
      errorDetail: string | null
      error?: string
      bypassOffer?: boolean
      bypassSignal?: 'path' | 'voltaHome'
    }
  /** design F5: the person's confirmed retry started the CLI. Its own event, not a value folded onto
   *  `exit` or `error` — it is not a failure, and routing it through either would have some reader
   *  mistake it for one. `key` names which notice, the same shape `chat.notice.*` i18n keys use, so a
   *  second cause (a different toolchain manager's bypass) is a second key rather than a new field. */
  | { type: 'notice'; key: 'bypassed' }
  /** A roll of this chat's chain was refused before its kill (sandbox design §6, Task 6 fix round 1), and the chain waits:
   *  why, in the words a terminal tab's line has (`reason`, a catalog message the pane words in its own language). */
  | ({ type: 'notice' } & ChatRollRefusedNotice)

/** `ChatState.notice` for a refused roll: the session is the same one and still running, so unlike the bypass notice it
 *  retires nothing the session last said. Cleared, like any notice, when the next turn starts. */
export interface ChatRollRefusedNotice {
  key: 'rollRefused'
  reason: Message
}

export interface ChatAdapter {
  /** `sandbox`: Codex only, the process runs with the Astera permission profile's `-c` arguments, and the thread names
   *  it (sandbox design §6). Claude's adapter has nothing to name: its sandbox is its settings file. */
  start(a: { cwd: string; resumeThreadId?: string; bypass: boolean; sandbox?: true }): Promise<void>
  send(text: string): Promise<void>
  interrupt(): Promise<void>
  answer(requestId: string, answer: ChatAnswer): Promise<void>
  setModel(model: string, effort: string | null): Promise<void>
  /** Asks the CLI which model and effort its next request goes out on, into `state()`. Claude's alone: Codex says its at
   *  the thread's start. Never rejects: what is known stays. */
  readModel?(): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  /** The rows the composer's mode menu draws. Claude answers a fixed three without a round trip;
   *  codex answers what it listed at startup, which may be empty when that list was refused. */
  listPermissionModes(): Promise<PermissionModeChoice[]>
  listModels(): Promise<ModelDescriptor[]>
  /** The rows a `/` list offers, from the agent's own command list; `[]` when it has none. Optional: an adapter
   *  with no list (and a test's hand-built one) says nothing. */
  listCommands?(): Promise<SlashRow[]>
  state(): ChatState
  /** Every open server request, oldest (the one on screen) first. `state().request` is only the head;
   *  a takeover and `astera chats pending` need the whole queue. Optional so a test's hand-built
   *  adapter need not have it: the manager falls back to `state().request` alone. */
  pending?(): ChatRequest[]
  on(fn: (e: ChatEvent) => void): () => void
  kill(): void
}
