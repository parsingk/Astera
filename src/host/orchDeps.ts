// The Host's OrchServerDeps: the members it owns, and the actions it forwards to the app.
//
// **The command layer never learns which is which.** That is the whole point of the split (host
// control plane design §5) — S2 made startWorker local (HOST_LOCAL), and this file changed while
// `handleCommand` did not.
import type { AgentInputBy } from '../core/sessions/agentInput'
import type { CheckWaits } from '../core/orchestration/checkWaits'
import { keptBecause, keptPhrase, type CoordinatorStart, type OrchAccount, type OrchRunConfig, type OrchServerDeps } from '../core/orchestration/command'
import type { JobEvent, Provider } from '../core/types'
import type { OrchState } from '../core/orchestration/state'
import { AppUnreachable, leftNothingBehind, wasRefusedBeforeActing } from '../core/host/orchProtocol'
import { RepairNeeded } from '../core/settings/repairNeeded'
import { HostRetiring } from '../core/host/hostRetiring'
import type { HostChecks } from './checks'
import type { HostSessions } from './sessions'
import type { HostLocal, HostLocalName } from './spawner'
import type { HostRolling } from './rolling'
import type { HostChats } from './hostChats'
import type { HostWorkUnits } from './hostWorkUnits'
import { chatPendingOf, type ChatPrompt, type ChatPromptList } from '../core/sessions/chatRead'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import { startAgentCoordinator } from './agentCoordinator'
import { startChatCoordinator } from './chatCoordinator'
import type { AcpSessionManager } from './acpSessions'
import { isAcpSessionId } from '../core/acpSessions/ids'
import type { McpAccess } from '../core/types'

/** What the Host answers out of itself. `runningSessions` and `appVersion` look like app questions
 *  and are not: the Host knows its own version and its own session registry, and `status` and
 *  `version` have to answer with no app attached — which is the first thing anyone will try.
 *
 *  **`backup` joined them when the CLI stopped going through the app.** It copies
 *  `orchestration.json` aside before `reset` wipes it, and that file is the Host's — forwarding it
 *  had the app copy a file another process owns. That was harmless while the app was the only writer;
 *  with the CLI writing straight to the Host, a copy taken in the app can be a state one commit old,
 *  which is the one thing a safety net must not be. Here it goes through the store's own write queue,
 *  so the copy is of the state the command that asked for it just saw. */
// `resumeStopWaitMs` is a number, not a call: the Host leaves it unset (RESUME_STOP_WAIT_MS) and only
// tests set it, so it is never forwarded. `cancelWaitMs` (universal agents Task 14) is the same, for CANCEL_SEEN_WAIT_MS.
const OWNED = ['getState', 'setState', 'now', 'log', 'runningSessions', 'appVersion', 'backup', 'resumeStopWaitMs', 'cancelWaitMs', 'canStartAgentCoordinator', 'canStartChatCoordinator', 'attachmentsDir'] as const

/**
 * **Forwarded, and a refusal reaches the caller.** `handleCommand` either awaits these and lets the
 * rejection out, or turns it into its own error reply — either way the command's outcome is decided
 * by the refusal, so the call is answered CONFLICT (`orch.ts`'s `appRefused` mark).
 */
const PROPAGATES = [
  'browserRun',
  // **The three toggles the app owns.** Each is read as the first thing its command does, before any
  // state is read and before anything has been committed, so a refusal costs nothing but the answer
  // "not now" — which is the truth, and better than telling a person the feature is off when it is
  // their app that is missing. (`lang` is the fourth of this shape and is *not* here: see HOST_DRIVES.
  // `trackingEnabled` was the third until E2: see HOST_TRACKS.)
  'browserEnabled', 'handoffEnabled'
] as const

/**
 * **Forwarded one method at a time, under a dotted name.** `handoffs` and `sessionTasks` are objects
 * of methods rather than functions, so there is nothing to put on the wire under the bare name — the
 * app's answer table resolves `handoffs.save` and the three `sessionTasks.*` the same way it resolves
 * every other entry, by looking the name up in the dependency object it already had.
 *
 * All four are async and every one of their results is used by the command that called them, so all
 * four are **PROPAGATES**: a refusal decides that command's outcome and reaches the caller.
 *
 * **The three `sessionTasks.*` are the Host's own while it writes workUnits.json** (HOST_TRACKS), and
 * take this route only while it does not.
 */
const NESTED = {
  handoffs: ['save'],
  sessionTasks: ['start', 'complete', 'cancel']
} as const

/**
 * **Forwarded, and when it cannot be asked it answers the value its own contract already has.**
 *
 * A refusal here would cost more than the stand-in, because the command has something to give
 * without this answer. The value is a function of the reason, so what a caller is handed says why.
 * **Cannot-be-asked is one condition**: no app attached and an app that will not answer are the same
 * fact here, and both are logged.
 *
 * `repairTargetFor`, `repairOnce` and `lang` took this route until S5, and still do whenever the
 * Host does not drive: they are HOST_DRIVES now, and their fallbacks are `HOST_DRIVES_FALLBACK`.
 */
const DEGRADES = {
  // **`chatPending` joined in CLI phase D4.** The card a chat session holds open is in the app's
  // adapter and nowhere the Host can read. `undefined` is this dependency's own word for "could not
  // be asked" (command.ts): `sessions read` then leaves `pending` out, rather than answering `null`,
  // which would claim there is no card. Refusing would cost the whole read, and the conversation
  // itself is the Host's to give.
  chatPending: () => undefined,
  // **`chatTurn` joined for `sessions send --wait`** (CLI spec §15): the status of the adapter that
  // decodes a chat session. Asked of the Host's own adapter first (`hostTurn`), and of the app for a
  // session only it holds; `undefined` is "nobody can say", and the command keeps asking or refuses.
  chatTurn: () => undefined
} as const

/**
 * **Forwarded, and the command layer deliberately swallows a failure.** `probeLimit` (logs and
 * carries on with no limit detected) and `readReviewFile` (records the verdict file as malformed) were
 * here until S2; they are HOST_LOCAL now, and a call of theirs the Host does not own is still forwarded
 * this way. `resolveProjectRoot` (logs and keeps the path it was given) was here until the Host could
 * answer it; it is HOST_RESOLVES now, and takes this route whenever the Host does not answer it.
 *
 * **So these must not decide the status.** The command goes on to succeed or to fail for its own
 * reasons, and rewriting that later failure as CONFLICT tells a script "the app is missing" when the
 * truth was a bad id — the same lie the substring match used to tell, wearing a flag instead.
 */
const SWALLOWED = [] as const

/**
 * **Answered by the Host itself when no app is attached, or while the Host drives; forwarded to an
 * attached app that does not yield** (the project-root amendment to the S2–S6 design).
 *
 * `resolveProjectRoot` normalises a Job's `--cwd` to its project root before `run-create` stores it,
 * and the sidebar's ownership test is exact, so a Job made in a subfolder with the app closed used to
 * show in no project list: the Host forwarded, got APP_REQUIRED, and the command layer swallowed it
 * and kept the subfolder. The Host now answers with the app's own rule (`resolveProjectRootFrom`) over
 * its own worktree registry and the profile's accounts' transcripts (`host/projectRoots.ts`).
 *
 * **Why an attached app still answers when the Host does not drive.** Its HistoryIndex is watched and
 * knows accounts the Host does not (the ghost accounts it found on disk), so while it is there and in
 * charge its answer is the better one. An app that stops answering mid-question is the same fact as no
 * app, as in LOCAL_WHEN_ABSENT, and the Host answers.
 *
 * **Still swallowed, never `onAppRequired`.** A failure — the local one (a damaged accounts.json)
 * included — is logged by the command layer, which keeps the path it was given; it must not decide the
 * status, for SWALLOWED's reason. A Host built without the local resolver (`resolveProjectRoot`
 * absent) forwards exactly as before, by SWALLOWED's route.
 */
const HOST_RESOLVES = ['resolveProjectRoot'] as const

/**
 * **Answered by the Host's own work units while it is their writer; forwarded otherwise** (E2 §5).
 * `trackingEnabled` here, and NESTED's three `sessionTasks.*` by the same rule, so an agent session
 * declares its work with the app closed.
 *
 * **The writer, not "an app is attached".** While an attached app keeps the `work-units` duty its own
 * collector holds the units and the Host's is stopped (it would answer "work unit tracking is off"), so
 * the question goes to the app, as before E2, PROPAGATES' way: an app that cannot be asked answers
 * CONFLICT. The writer is asked once per dependency call, before anything is called (a session-task
 * command makes two: the toggle, then the declaration).
 *
 * **A settings file the Host cannot read** (`RepairNeeded`) is flagged with its file, as
 * LOCAL_WHEN_ABSENT flags one: only the app can repair it. A Host built without work units
 * (`workUnits` absent or null: no spawner) forwards exactly as before.
 */
const HOST_TRACKS = ['trackingEnabled'] as const

/**
 * **Called as a bare statement — nobody holds the result.**
 *
 * `unregisterRolling` is declared `(sessionId: string): void`, and `onDispatchLost` is the same shape
 * (so are `startValidation`, `startReview` and `startRepair`, which take this route whenever the
 * Host does not drive: HOST_DRIVES). An `async` wrapper on any of them hands Node
 * a rejected promise nobody holds, and there is no `unhandledRejection` handler in the Host — so the
 * default takes the whole process down, and every terminal it owns with it. `unregisterRolling` is
 * reached by `send worker_done`, the commonest worker path, in exactly the no-app case this design
 * exists to serve.
 *
 * Swallowing is what these call sites already expect of an absent dependency, but it is logged here,
 * never silent — and it does not decide the status either, for SWALLOWED's reason.
 */
// Empty since Phase 3R moved `onDispatchLost` to HOST_RECOVERS below; kept as the route the groups around it name.
const FIRE_AND_FORGET = [] as const

/**
 * **The Host's own recovery while it owns recovery, and FIRE_AND_FORGET's route to the app otherwise** (remote
 * runtime design §2.6, Phase 3R). A lost worker is the Host reconciler's to recover once this Host drives, writes the
 * journal and no attached app keeps `recovery` (`host/recovery.ts`); then it is **not** forwarded, since an app that
 * yields recovery recovers nothing in front of this Host and an app that keeps it is the case where this Host does
 * not own it. Asked per call, as `drive.owns()` is. Still `(a): void` and a bare statement at its call site, for
 * FIRE_AND_FORGET's reason: a throw from the Host's own recovery is logged, never thrown into the command.
 */
const HOST_RECOVERS = ['onDispatchLost'] as const

/**
 * **The Host's own chain first, synchronously and never throwing, then FIRE_AND_FORGET's route to an
 * attached app, which ignores an unknown id** (S6 R8). A worker the Host rolled is in the Host's own
 * rolling (`host/rolling.ts`), not the app's, so forwarding alone would leave that chain rolling a
 * session whose Dispatch has ended; an app-spawned worker's chain is the app's, so the forward stays.
 * Still `(sessionId): void` and still a bare statement at its call sites, for FIRE_AND_FORGET's reason:
 * a throw from the Host's own disposal is logged, never thrown into the command.
 */
const HOST_ROLLS = ['unregisterRolling'] as const

/**
 * **Answered by the Host's own checks while the Host drives, and by the app otherwise** (S4+S5
 * §1.4, R8). The six names validation, review and repair travel under: the Host runs the check in
 * its own pty registry, starts the reviewer and the repair itself, and reads the language itself
 * (`HostChecks`, `host/checks.ts`). **Per call, not once**: `drive.owns()` is asked at every call,
 * because the driver changes while the Host runs (an app that drives attaches, or leaves).
 *
 * While the Host does not drive, or has no checks (`drive` null or absent), each name takes the
 * route it had before S5 (`HOST_DRIVES_FALLBACK`): the three void starts are FIRE_AND_FORGET, and the
 * other three DEGRADE to the value their own contract already has:
 *
 * - `repairTargetFor` answers `null`: a refusal would make a review report answer CONFLICT, and then
 *   the reviewer's verdict is recorded **nowhere**. `null` is this dependency's own word for "no
 *   repair target", and the pure layer's answer to it (documented where the dependency is declared)
 *   is the `repairFailed` Gate, which a person sees. A Gate beats a lost verdict.
 * - `repairOnce` answers `{ ok: false, error }`: `gate-resolve` commits the Gate resolution
 *   **before** calling it, so a refusal would answer CONFLICT for a command whose main effect has
 *   already landed. The call site already carries this value to the caller as `retryOnceFailed` in a
 *   200 body.
 * - `lang` answers `'en'`: read one line below `repairTargetFor`, in the same review report, for the
 *   same reason. `'en'` is this dependency's own documented absent value ("주입되지 않으면 영어다").
 *
 * **Ruling F58, and why it still stands.** `startRepair` with nobody to run it is logged and
 * swallowed, and swallowed is what would leave a half-opened repair: a Dispatch committed with no
 * spec file and no worker, which nothing would ever finish. What stops that is `repairTargetFor`'s
 * `null` one layer up: the verdict never opens a repair Dispatch at all. Both ends are in this one
 * group now, and **both switch on one predicate in one turn**: the same `drive.owns()`, asked
 * synchronously by each wrapper when the command calls it. So the Host never answers a real repair
 * target while the start that must follow it is swallowed. The one case where the two ends take
 * different routes is safe and intended: an app answers the target and then leaves before the start
 * (the review report awaits `repairTargetFor`, `lang` and a commit in between). The driver becomes
 * the Host in the turn the app's socket closes, so the Host starts the repair the app's answer
 * opened, and it is not swallowed. **Split these two across groups, or give them different predicates, and that hole
 * opens**, silently, at a call site that says nothing about it.
 *
 * **Receipts** keep the rule the other local groups keep: a name that acts marks its effect before
 * it runs (`startValidation`, `startReview`, `startRepair`), and the two reads mark nothing.
 * **Except `repairOnce` and `recheck`, marked only once they opened the repair or began the checks**: their `{ ok: false }` answers all
 * come before its commit (`repair.ts`: an unknown Task, no implementation Dispatch, a Dispatch that
 * could not open), so marking one would keep a receipt over a refusal that did nothing, the case
 * `MARKS_AFTER_ACTING` exists for below. A throw is marked, since it may have come after the commit.
 * The three void calls are bare statements in `handleCommand`, so each runs inside a try/catch that
 * logs: it must never throw into the command.
 */
const HOST_DRIVES = ['startValidation', 'startReview', 'startRepair', 'startExternalWork', 'repairTargetFor', 'repairOnce', 'recheck', 'lang'] as const satisfies readonly (keyof HostChecks)[]
type HostDrivesName = (typeof HOST_DRIVES)[number]

/** The route each HOST_DRIVES name takes while the Host does not drive: the one it had before S5. */
const HOST_DRIVES_FALLBACK: Record<HostDrivesName, 'forgetful' | ((why: string) => unknown)> = {
  startValidation: 'forgetful',
  startReview: 'forgetful',
  startRepair: 'forgetful',
  // Phase 5 A1: as a repair's start, a void start the app runs while this Host does not drive
  startExternalWork: 'forgetful',
  repairTargetFor: () => null,
  repairOnce: (why: string) => ({ ok: false as const, error: why }),
  recheck: (why: string) => ({ ok: false as const, error: why }),
  lang: () => 'en'
}

/**
 * **Forwarded when the app is there, and answered from the profile when it is not** (CLI phase C).
 *
 * `listAccounts` was PROPAGATES, and that left a shell with Astera closed able to create a Job and
 * unable to put a task in it: `tasks add` checks every `--account`, and `accounts list` itself is
 * the list. The answer does not need the app, only the app's file — the profile's accounts.json,
 * which the app writes and nothing else does.
 *
 * **Not DEGRADES, and the difference is the point.** A degraded value is a stand-in the command
 * layer copes with (`null`, `'en'`). This fallback is the real answer: with no app attached there is
 * no writer, so the file is the last word the app wrote. When the app *is* attached its in-memory
 * list stays the authority, because it can lead the disk for a moment (a save that has not landed).
 *
 * Cannot-be-asked is one condition here as in DEGRADES: no app, or an app that stopped answering
 * mid-question, both read the file, and both are logged. `onAppRequired` is **not** called when the
 * read succeeds, so the call is not answered CONFLICT. When the read itself fails — a corrupt file,
 * which only the app may repair — it is called, and the caller gets 6 with the file's own reason.
 *
 * The local read is injected (`readAccounts`), so this file stays free of the filesystem.
 */
const LOCAL_WHEN_ABSENT = ['listAccounts', 'listRunConfigs'] as const

/** Which file each LOCAL_WHEN_ABSENT member reads, for the log line that says it answered from one.
 *
 *  **`listRunConfigs` joined in CLI phase D.** It was PROPAGATES, and never DEGRADES, for a reason
 *  that still holds: a coordinator told "there are no check configs" omits `--validate`, and that Run
 *  completes with verification silently off. That reason was against a *stand-in* `[]`. What the Host
 *  reads is the real list — the profile's run-configs.json, which only the app writes, merged with the
 *  seeds of the Job's folder by the same function the app uses (core/run/load.ts) — so there is no
 *  stand-in to mislead anyone, and a damaged file still refuses rather than answering `[]`.
 *
 *  With no Host at all the CLI still answers `run-configs` from the state file with `[]`
 *  (`core/orchestration/stateFile.ts`'s allowlist): nothing is coordinating anything then, and `[]`
 *  is true of that. */
const LOCAL_FILE: Record<(typeof LOCAL_WHEN_ABSENT)[number], string> = {
  listAccounts: 'accounts.json',
  listRunConfigs: 'run-configs.json'
}

/**
 * **Answered by the Host out of its own registries, with or without an app attached** (CLI phase C,
 * `astera sessions`).
 *
 * Not OWNED, and the difference is the one member that acts. OWNED is state and facts about the Host
 * itself, and its one effect, `setState`, is marked by the commit flag in `orch.ts`. These are the
 * sessions the Host holds — the ptys live in this process, so there is nothing to forward even when
 * the app is attached, and forwarding would only make `sessions list` fail when Astera is closed,
 * which is when a shell most wants it. But **`sendSession` types into a session**, and nothing about
 * that goes through `setState`: a retried `sessions send` would type the text a second time. So each
 * of these is wrapped to call `onEffect` when EFFECTFUL says it acts — the same mark the `act` funnel
 * leaves for a forwarded action, taken before the action for the same reason.
 *
 * Never refused, so never `onAppRequired`: nothing here needs the app.
 */
const HOST_SESSIONS = ['listSessions', 'readSession', 'sendSession', 'readChat', 'sessionTurn'] as const

/**
 * **Forwarded when the app is attached, and done by the Host itself when none is** (CLI phase D4).
 *
 * `chatSend` types a turn into a chat session. With the app there it must be the app's to deliver:
 * its session driver (the one the scheduler and Slack use) moves the adapter's turn state with the
 * write, and only the app can see a card the turn would land behind. With no app there is no turn
 * state to keep in step; the Host writes the adapter's own bytes to the process (`HostSessions.
 * sendChat`), and the app, when it comes back, replays the process's output into a fresh adapter
 * and re-reads the transcript, which is how it already rebuilds a turn run while it was closed.
 *
 * **Not LOCAL_WHEN_ABSENT, and the difference is an app that stops answering mid-question.** A read
 * can be asked again from the file; a send cannot: the app may already have delivered it, and a
 * second write from the Host is the same turn twice. So only "no app attached" falls to the Host.
 * An app that went away mid-flight, or held the question past its deadline, is `onAppRequired` and
 * a refusal, like PROPAGATES. A local write that cannot be made (a Codex session with no thread yet)
 * is the app being required after all, and is refused the same way.
 *
 * Both routes run inside `HostSessions.serial`, so sends to one session go one at a time and in call
 * order whichever route each takes, and both are effects.
 *
 * **A send that delivered nothing leaves no receipt** (D4 review I1): a keyed refusal kept as a
 * receipt would replay the refusal to a retry the world has since made valid, for an hour. So each
 * route marks the effect only once nothing can refuse any more:
 * - app route: the card is asked first, through `chatPending` (DEGRADES, not an effect). A card open,
 *   or an app that does not hold the session or cannot say, is refused before anything is marked.
 *   Only then is `chatSend` forwarded, and the funnel marks it. The app's own card check stays as
 *   the backstop; a card that opens between the two calls is refused there, with a receipt, and that
 *   rare race is accepted.
 * - Host route: `sendChat` calls the mark right before it writes, after its own checks (no Codex
 *   thread yet, an ended process).
 *
 * Chat takeover P10: a session the Host itself writes to (it holds an adapter and no app holds the proc)
 * goes through that adapter before either route, app attached or not (final review M5), the same order
 * `chatPending` reads it in.
 */
const HOST_WHEN_ABSENT = ['chatSend'] as const

/**
 * **The chat prompts, by whichever process is each session's writer** (chat takeover §3.5, C3).
 *
 * The one-writer rule (constraint 3) decides who can see and answer a session's prompt: the process
 * whose adapter may write to the proc. The Host answers the sessions it is the writer of out of its own
 * adapters (`HostChats`), and an attached app answers the rest, which is every session the app holds.
 * So `chatPrompts` is the Host's own list joined with the app's, less any app entry for a session the
 * Host writes to (a proc has one writer, so the two lists can overlap only across a writer change, and
 * the Host's view of its own session wins); `chatAnswer` goes to the Host adapter when the Host is the
 * writer and is forwarded otherwise.
 *
 * **An app that cannot be asked degrades the list and propagates the answer.** A list with the app's
 * half missing is still true of what it holds, so it is answered with `complete: false` (an older app's
 * `this app cannot do chatPrompts` included, and logged), and the command says the list may be short. An
 * answer cannot be degraded: nothing was answered, so a forwarded `chatAnswer` that fails is refused as
 * PROPAGATES is. With no app and no Host writer, it is `not-held`.
 *
 * **An app that holds the proc without the `chat-takeover` yield is not asked** (Task 8 fix round 1,
 * Minor 2). Such an app has no `chatAnswer` to answer with, so forwarding would only fail as the Host's
 * generic error after the funnel had marked an effect. It is `not-held` with a sentence that says to
 * answer in Astera, marked nothing, and the command answers 409 with that sentence.
 *
 * **The effect mark.** `chatAnswer` is an effect on either route. The Host adapter marks it once the
 * answer's line reached the proc (`HostChats.answer`'s `wrote`, after its own not-held, not-open and
 * question checks, so a refusal keeps no receipt), and the forward is marked by the funnel.
 * `chatPrompts` is a read.
 */
const HOST_CHATS = ['chatPrompts', 'chatAnswer'] as const

/** DEGRADES members whose fallback is not logged when **no app is attached**, only when an attached
 *  app failed to answer. `chatPending` with Astera closed is every chat read, and its fallback (the
 *  field left out) already tells the caller; a line per read would bury the degradations that are
 *  news (CLI phase D4 review M1). */
/**
 * **Answered by the Host's own spawner, with or without an app attached** (Host S2 design §1.4, §2.1;
 * Host S3 §3.1). The Host starts the worker or coordinator in its own pty registry, reads its output
 * there, and kills it there — so a coordinator's `worker-start`, `worker-stop`, `worker-release` and
 * `worker-read` work with no Astera window open. And it forks, merges and removes Job worktrees over
 * its own registry — so `--worktree new`, `makeRunWorktree`, `mergeWorktrees` and `removeWorktrees`
 * work the same way, with no app attached at all.
 *
 * **Per call, not per name (R1).** The spawner's `owns(name, args)` says whether this particular call
 * is the Host's. **The worktree names and `--worktree new` are the Host's unless an attached app still
 * keeps them itself (R4)** — an app old enough to have no S3 worktree module of its own still does
 * this work itself, and the Host asks *that app* for it, exactly as it did in S2, for as long as the
 * app stays attached. `owns` also says no to a read of a tail the app holds, and to a stop or a
 * `--terminal` reuse of a session the Host's registry never held (an app-local pty: the app started
 * it, so only the app can end it). A call the Host does not own goes the way its name went before S2
 * (`HOST_LOCAL_FALLBACK`): the seven that decide their command as PROPAGATES, `probeLimit` and
 * `readReviewFile` as SWALLOWED. So `worker-start --worktree new` with **no app at all** now succeeds,
 * started by the Host itself (`owns` has nobody to defer to) — the 409 `APP_REQUIRED` it used to
 * answer unconditionally is what a Host with no spawner at all still answers, below.
 *
 * **A Host started without the CLI paths has no spawner (`local: null`)**, and then every one of the
 * nine takes its old route — that Host behaves exactly as a Host before S2.
 *
 * A local call that acts calls `onEffect` before it runs, the rule the `act` funnel keeps — **except
 * `removeWorktrees` and `makeRunWorktree`, marked only once they are past their own up-front refusals**
 * (fix round 1, I2): both can refuse whole, before anything is closed, removed or created
 * (`worktrees.ts`'s `fresh()` and its detached-app check), and a refusal tagged `refusedBeforeActing`
 * marks no effect at all, so a keyed retry once the reason clears still has everything left to do.
 * `startCoordinator` is marked the same way since Host S3 follow-up A36 (see `MARKS_AFTER_ACTING`). A
 * local refusal only the app can clear (a profile file the Host cannot read: accounts.json,
 * app-settings.json) arrives as `RepairNeeded` and is flagged with its file, so the command answers
 * CONFLICT carrying `repair: <file>` and the refusal's own words — never the 400 a failed start
 * otherwise is.
 */
const HOST_LOCAL = [
  'startWorker', 'startCoordinator', 'releaseWorker', 'readWorker', 'probeLimit', 'readReviewFile',
  'makeRunWorktree', 'mergeWorktrees', 'removeWorktrees'
] as const satisfies readonly HostLocalName[]
type _hostLocalIsWhole = NothingLeft<Exclude<HostLocalName, (typeof HOST_LOCAL)[number]>>

/** When `local` does not own a call, it goes the way its group went before S2 (R1). */
const HOST_LOCAL_FALLBACK: Record<HostLocalName, 'propagates' | 'swallowed'> = {
  startWorker: 'propagates',
  startCoordinator: 'propagates',
  releaseWorker: 'propagates',
  readWorker: 'propagates',
  probeLimit: 'swallowed',
  readReviewFile: 'swallowed',
  makeRunWorktree: 'propagates',
  mergeWorktrees: 'propagates',
  removeWorktrees: 'propagates'
}

/**
 * **HOST_LOCAL names whose own body can refuse whole before it has done anything at all** (fix round
 * 1, I2): `removeWorktrees`'s detached-app check and `worktrees.ts`'s shared `fresh()` (a damaged
 * `worktrees.json`), which `makeRunWorktree`'s fork also runs through first. `mergeWorktrees` is not
 * here — its merge can partially land before any failure, so a failure of its might have half-acted
 * and is marked the ordinary way, before it runs.
 *
 * For the names in this set, `hostLocal` marks the effect only once it knows the call ran past that
 * up-front refusal: on success, or on any failure that is not tagged `refusedBeforeActing`. Marking
 * before running, as every other HOST_LOCAL name still does, would keep a receipt over a refusal that
 * closed, removed or created nothing — and a keyed retry once the reason clears (the app quits, the
 * file is repaired) would then replay the stale refusal instead of really doing the work.
 */
/* `startCoordinator` joined in Host S3 follow-up A36: the spawner tags every failure that came before
 * a pty was opened (the settings refusal, an unknown account, a spawn the registry refused, a
 * retiring Host), and leaves a failure after one untagged, since that coordinator is running. */
const MARKS_AFTER_ACTING = new Set<HostLocalName>(['removeWorktrees', 'makeRunWorktree', 'startCoordinator'])

const QUIET_ABSENT: ReadonlySet<string> = new Set(['chatPending', 'chatTurn'])

const DEGRADING = Object.keys(DEGRADES) as (keyof typeof DEGRADES)[]
const REMOTE = [...HOST_LOCAL, ...PROPAGATES, ...SWALLOWED, ...HOST_RESOLVES, ...HOST_TRACKS, ...FIRE_AND_FORGET, ...HOST_RECOVERS, ...HOST_ROLLS, ...HOST_DRIVES, ...DEGRADING, ...LOCAL_WHEN_ABSENT, ...HOST_WHEN_ABSENT, ...HOST_CHATS]

/** Not forwarded through the generic funnel at all (fix round 1, I1): `discardRunWorktree` is built by
 *  hand inside `hostOrchDeps` (its own `const discardRunWorktree`, further down, right before it is
 *  added to the returned object), so that its own failure can never reach `onAppRequired`. Declared
 *  here only for the compiler check below. */
const NOT_FORWARDED = [
  'discardRunWorktree',
  'stopCoordinator',
  'enterCheckWait',
  'coordinatorIdle',
  'dispatchTask',
  'startRemoteWork',
  'computers',
  'gateFigures',
  'shortNote',
  'createSession',
  'noteSessionStarter',
  'sessionSandboxed',
  'blockedSessions',
  'journalTimeline',
  'github',
  'readUnderstanding',
  'readAgentProfiles',
  'modelProfiles',
  'reviewerSettings',
  'appWideYolo',
  'changes',
  'files',
  'readExternalLog',
  'auditWrites',
  'resultFiles',
  'jobSources',
  'pluginTools',
  'completionChecks',
  'spentTokens',
  'agents',
  'acpSessions',
  'agentTerminals',
  'serverShells',
  'serverGit',
  'lspChanged',
  'agentInput',
  'mcpAccess'
] as const

/** Every name the groups above classify between them. Nothing is unsupplied any more: the four
 *  synchronous getters became `T | Promise<T>` in `command.ts` and are awaited at their one call site
 *  each, and the two objects of methods travel a method at a time (NESTED). */
type Classified =
  | (typeof OWNED)[number]
  | (typeof HOST_LOCAL)[number]
  | (typeof PROPAGATES)[number]
  | (typeof SWALLOWED)[number]
  | (typeof HOST_RESOLVES)[number]
  | (typeof HOST_TRACKS)[number]
  | (typeof FIRE_AND_FORGET)[number]
  | (typeof HOST_RECOVERS)[number]
  | (typeof HOST_ROLLS)[number]
  | HostDrivesName
  | keyof typeof NESTED
  | keyof typeof DEGRADES
  | (typeof LOCAL_WHEN_ABSENT)[number]
  | (typeof HOST_SESSIONS)[number]
  | (typeof HOST_WHEN_ABSENT)[number]
  | (typeof HOST_CHATS)[number]
  | (typeof NOT_FORWARDED)[number]

/**
 * **Whether calling this dependency changes something outside the state** (request receipts design
 * §3). A receipt is recorded when a command committed, or when it called one of the names below that
 * is `true` — and the second half is what a list of command names would have got wrong: `run-merge`
 * runs a git merge, `worker-release` kills a session, `handoff` writes a memo and `browser-js` runs a
 * script in a real browser, none of them through `setState`.
 *
 * **Keyed by `Classified`, so the existing check below covers this too**: a dependency added later
 * cannot compile until both its group and its effectfulness are declared. The entries for OWNED are
 * declarations rather than lookups — those members never cross `a.act`, and `setState`'s half of the
 * rule is the commit flag `orch.ts` sets in its own wrapper.
 *
 * The reading is "does a second call leave something a single call could not have left". So a probe,
 * a file read and every toggle are `false` although they touch the disk; `unregisterRolling` is
 * `true` although it returns nothing, because the rolling chain it drops does not come back.
 */
const EFFECTFUL: Record<Classified, boolean> = {
  // OWNED — never forwarded; here for the compiler check and to state the rule in one place.
  getState: false,
  setState: true,
  now: false,
  log: false,
  runningSessions: false,
  appVersion: false,
  backup: true,
  resumeStopWaitMs: false,
  cancelWaitMs: false,
  canStartAgentCoordinator: false,
  canStartChatCoordinator: false,
  attachmentsDir: false,
  // HOST_LOCAL — the same values these names had in PROPAGATES and SWALLOWED before S2 (the six), and
  // in PROPAGATES before S3 (the three worktree names).
  startWorker: true,
  startCoordinator: true,
  releaseWorker: true,
  readWorker: false,
  probeLimit: false,
  readReviewFile: false,
  mergeWorktrees: true,
  removeWorktrees: true,
  makeRunWorktree: true,
  // PROPAGATES.
  browserRun: true,
  browserEnabled: false,
  handoffEnabled: false,
  // HOST_TRACKS: a toggle, on either route (it was PROPAGATES before E2).
  trackingEnabled: false,
  // HOST_RESOLVES — a question about what is already there, on either route.
  resolveProjectRoot: false,
  // HOST_RECOVERS — it starts a recovery on either route. That the caller does not wait for it does not
  // make it free to do twice.
  onDispatchLost: true,
  // HOST_ROLLS — the chain it drops, on either side, does not come back.
  unregisterRolling: true,
  // HOST_DRIVES: the values these names had in FIRE_AND_FORGET and DEGRADES before S5, on either
  // route. The three starts and the retry act; the target and the language are reads.
  startValidation: true,
  startReview: true,
  startRepair: true,
  startExternalWork: true,
  repairTargetFor: false,
  repairOnce: true,
  recheck: true,
  lang: false,
  // NESTED, **by group and not by method**: `handoffs.save` writes the memo, and the three
  // `sessionTasks.*` each record a work unit. A method added to either object inherits its group's
  // flag with no compiler stop — the check below is over `OrchServerDeps`'s own keys, and these two
  // are objects. That is the safe direction of the two, because both groups are `true`: a new method
  // is over-marked, so a command that did nothing may leave a receipt, where the opposite would let a
  // command that acted leave none. Splitting the record per dotted method would buy the stop back and
  // is worth doing the day one of these groups gains a member that reads rather than writes.
  handoffs: true,
  sessionTasks: true,
  // DEGRADES.
  chatPending: false,
  chatTurn: false,
  // LOCAL_WHEN_ABSENT — a read either way, from the app or from its file.
  listAccounts: false,
  listRunConfigs: false,
  // HOST_SESSIONS. Reading a screen twice leaves it as it was; typing twice types twice.
  listSessions: false,
  readSession: false,
  sendSession: true,
  readChat: false,
  sessionTurn: false,
  // HOST_WHEN_ABSENT — a turn, on either route.
  chatSend: true,
  // HOST_CHATS: a list is a read; an answer lets a tool run or refuses it, on either route.
  chatPrompts: false,
  chatAnswer: true,
  // NOT_FORWARDED — never read: `discardRunWorktree` marks nothing itself (I1; since A36 it may take
  // back the mark its `makeRunWorktree` made), and it never reaches `REMOTE`, so this value is here
  // only to satisfy the `Record<Classified, boolean>` check.
  discardRunWorktree: false,
  // NOT_FORWARDED as well (Task 1 fix round 1, I2): built by hand below. It stops a session its own
  // command's `startCoordinator` just opened, which that call has already marked.
  stopCoordinator: false,
  // NOT_FORWARDED (final round 2, I-A): the Host's own in-memory record of the `check --wait` calls it
  // serves. A record in memory and a read of it; neither leaves anything outside the call.
  enterCheckWait: false,
  coordinatorIdle: false,
  // NOT_FORWARDED as well (CLI spec §18, `tasks dispatch`): built by hand below over the Host's own
  // dispatch loop, never the app's. It starts a worker, so it acts; the wrapper marks it once it has.
  dispatchTask: true,
  // NOT_FORWARDED as well (several-remotes design §11): this Host's own driver over its own links to other computers,
  // never the app's, which has neither. It acts, and the Dispatch it is called for has been committed by then.
  startRemoteWork: true,
  // NOT_FORWARDED as well (several-remotes design §9): the paired computers, read over this Host's own links. A read.
  computers: false,
  // NOT_FORWARDED as well (remote short resources design §5.2): this Host's own read of its own disk, memory and
  // limits, never the app's. A read; it leaves nothing outside the call.
  gateFigures: false,
  // NOT_FORWARDED as well (remote short resources design §5.7): this Host's own read of its own disk and memory for
  // the record of a work agent that ended, never the app's. A read; it leaves nothing outside the call.
  shortNote: false,
  // NOT_FORWARDED as well (CLI spec §14, `sessions create`): the Host's own spawner or chat manager,
  // never the app. It starts a session, so it acts; the wrapper marks it unless nothing started.
  createSession: true,
  // NOT_FORWARDED as well (remote status design §7.3.1): a note in this Host's memory of where a session it just
  // started was asked from. It leaves nothing outside the Host, and the session's own start is what is marked.
  noteSessionStarter: false,
  // NOT_FORWARDED as well (final fix pass, C3): a read of this Host's own registries, whose notes say which sessions run
  // in the sandbox, never the app's. It leaves nothing outside the call.
  sessionSandboxed: false,
  // NOT_FORWARDED as well (headless runtime design §4): the Host's own marks of the sessions that wait on a person's
  // screen, a map in its memory (blockedSessions.ts), never the app's. A read; it leaves nothing outside the call.
  blockedSessions: false,
  // NOT_FORWARDED as well (Host journal J7, P10): the Host's own journal read for `runs-follow`, never
  // the app's. A read of a file this Host holds; it leaves nothing outside the call.
  journalTimeline: false,
  // NOT_FORWARDED as well (MCP P2-B): the Host's own gh runner and worktree registry, passed through
  // whole, never the app's. This flag is never read for a name outside `REMOTE`: the writes through it
  // are marked member by member where `hostOrchDeps` builds it (its `const github`).
  github: false,
  // NOT_FORWARDED as well (MCP P2-C): a read of this Host's profile's understanding.json, never the
  // app's. It never writes the file and leaves nothing outside the call.
  readUnderstanding: false,
  // NOT_FORWARDED as well (Agent Profiles design §6): a read of this Host's agent-profiles.json, which only this Host
  // writes, never the app's. It leaves nothing outside the call.
  readAgentProfiles: false,
  // NOT_FORWARDED as well (model profiles design 3.3): a read of this Host's model-profiles.json and a check of a profile's
  // Ollama, never the app's. A check asks the Ollama for its model list and one model's facts, and leaves nothing outside
  // the call.
  modelProfiles: false,
  // NOT_FORWARDED as well (model profiles design 3.11): a read of this Host's app-settings.json for Settings › 검토자,
  // never the app's. It leaves nothing outside the call.
  reviewerSettings: false,
  // NOT_FORWARDED as well (Agent Profiles final review): a read of this Host's app-settings.json, the file its spawns
  // read the bypass from, never the app's. It leaves nothing outside the call.
  appWideYolo: false,
  // NOT_FORWARDED as well (remote runtime design Phase 10): git reads on this Host's machine, never the app's. It
  // runs `git diff` and leaves nothing outside the call.
  changes: false,
  // NOT_FORWARDED as well (remote files design): this Host's project files and git, never the app's. A write leaves a file
  // behind, marked once it was written (the wrapper in hostOrchDeps); list, read, search, changes and diff leave nothing.
  files: true,
  // NOT_FORWARDED as well (PoC-A finding 1): a read of a transcript file this Host's external drivers wrote, never the app's.
  // It leaves nothing outside the call.
  readExternalLog: false,
  // NOT_FORWARDED as well (Phase 3 Part 4): a read of this Host's observe audit, never the app's. It leaves nothing
  // outside the call.
  auditWrites: false,
  // NOT_FORWARDED as well (Mobile M3d): this machine's files, read where the Tasks ran, never the app's.
  resultFiles: false,
  // NOT_FORWARDED as well (plugin Phase 4 J10): this Host's job-source plugins, asked for their items, never the app's.
  // A question to a plugin leaves nothing outside the call; the Job a person makes from an item is a commit.
  jobSources: false,
  // NOT_FORWARDED as well (plugin agent tools design §2): this Host's agent-tool plugins, never the app's. A read tool
  // leaves nothing outside the call; a change tool's change is the plugin's, approved by the person in its panel.
  pluginTools: false,
  // NOT_FORWARDED as well (plugin Phase 5 C7, C8): this Host's completion check plugins, listed and asked to check,
  // never the app's. A check reads the work; its verdict is committed by the checks that asked.
  completionChecks: false,
  // NOT_FORWARDED as well (observe mode design §10): a read of this Host's token store, never the app's. It leaves
  // nothing outside the call.
  spentTokens: false,
  // NOT_FORWARDED as well (universal agents Task 6): this Host's agents, never the app's. list and inspect read; doctor
  // runs a program's version flag and its probe a session it ends, in a folder it removes. None leaves anything behind.
  agents: false,
  // NOT_FORWARDED as well (S5 Task 9): this Host's ACP agent sessions, never the app's. A create starts an agent, a send
  // a turn and an answer lets a tool run or not; each marks its own effect once it acted (the wrapper in hostOrchDeps),
  // and the reads (rows, a turn, the cards) leave nothing.
  acpSessions: true,
  // NOT_FORWARDED as well (S5b Task 7): this Host's agent terminal sessions, never the app's. A create starts an agent in a
  // pty, marked once it runs (the wrapper in hostOrchDeps); the list leaves nothing.
  agentTerminals: true,
  // NOT_FORWARDED as well (server terminal design 1.1): this Host's server shells, never the app's. An open starts a shell,
  // an input types into one and a close ends one, each marked once it acted (the wrapper in hostOrchDeps); the list and
  // a resize leave nothing a retry would repeat.
  serverShells: true,
  // NOT_FORWARDED as well (server Git writes, design Part 2): this Host's project Git, never the app's. A write that ran
  // is marked (the wrapper in hostOrchDeps); a refusal acted on nothing and the reads leave nothing.
  serverGit: true,
  // NOT_FORWARDED as well (server language servers design §5.1): this Host's language servers hear its own writes. Telling
  // them reads open files again and leaves nothing a retry would repeat.
  lspChanged: false,
  // NOT_FORWARDED as well (release step 5): this Host's one input path into agent sessions, never the app's. A delivery types
  // into a session, marked once it went (the wrapper in hostOrchDeps).
  agentInput: true,
  // NOT_FORWARDED as well (chat coordinator, Task 8): a read of this Host's app-settings.json for the MCP access setting, never
  // the app's. It leaves nothing outside the call.
  mcpAccess: false
}

/** The names an action really travels under, narrowed to the effectful ones — the NESTED groups
 *  expanded to the dotted names `a.act` is called with. Built once at module load: the funnel looks
 *  a name up here, and the answer cannot depend on which call is running. */
const EFFECTFUL_ACTS: ReadonlySet<string> = new Set<string>([
  ...REMOTE.filter((name) => EFFECTFUL[name]),
  ...Object.entries(NESTED).flatMap(([group, methods]) =>
    EFFECTFUL[group as keyof typeof NESTED] ? methods.map((m) => `${group}.${m}`) : []
  )
])

/** Whatever the groups above do not name between them lands here. */
type Unlisted<T, Listed extends PropertyKey> = Exclude<keyof T, Listed>
/** If anything is left, the compiler names it here and the build stops. An unused alias on purpose —
 *  what it produces is not a value but the check itself (the same pattern as
 *  `core/orchestration/cliPublic.ts`, for the same reason: the only way a list like this fails is by
 *  falling behind, and a dependency that quietly joins the unsupplied six is a Job that runs and
 *  never converges). */
type NothingLeft<T extends never> = T
type _everyDependencyIsClassified = NothingLeft<Unlisted<OrchServerDeps, Classified>>

/** The files port with a write's effect marked once it wrote. */
function filesMarked(files: NonNullable<OrchServerDeps['files']>, onEffect: () => void): NonNullable<OrchServerDeps['files']> {
  return {
    ...files,
    write: async (...args) => {
      const r = await files.write(...args)
      if (!('refused' in r)) onEffect()
      return r
    }
  }
}

export function hostOrchDeps(a: {
  getState: OrchServerDeps['getState']
  setState: OrchServerDeps['setState']
  now(): string
  /** The Host's own live session count — `status` must answer with no app attached. */
  runningSessions(): number
  /** The Host's own version, from `ASTERA_HOST_VERSION`. */
  appVersion(): string
  /** `reset`'s one safety net: the state file copied aside before it is wiped. The Host's own store
   *  does it — see OWNED for why it stopped being the app's. */
  backup(): Promise<void>
  act(name: string, args: unknown[]): Promise<unknown>
  hasApp(): boolean
  /** The `check --wait` long-polls this Host serves, one tracker for the Host's life (final round 2,
   *  I-A). Every CLI call reaches the Host, so this is where a coordinator's wait is seen. Optional:
   *  without it the two deps below are absent and a coordinator's idleness reads as unknown. */
  checkWaits?: CheckWaits
  /** The Host's log. Passed on as `OrchServerDeps.log` as well, so that every `deps.log?.()` the
   *  command layer already writes — the limit probe that could not run, a task-update that bypassed
   *  the transition table — lands somewhere a person can read it. Without it the Host's command layer
   *  degrades silently, which is the one thing a degradation must not do. */
  log(message: string): void
  /** Called when a **PROPAGATES** action (or a HOST_LOCAL one that falls back to that route) could not
   *  be put to the app — none attached, or the one that was did not answer — or when the Host itself
   *  refused for want of the app. That last case carries `detail` (so the log says the Host refused,
   *  not that the app was asked), and a profile file only the app can repair (`RepairNeeded`) rides
   *  in it as `repair`. `orch.ts` answers that call CONFLICT on the strength of this, rather than by
   *  matching text in the reply. Never called for SWALLOWED, HOST_RESOLVES, FIRE_AND_FORGET and
   *  DEGRADES: their refusal does not decide what the command answers. */
  onAppRequired(name: string, why: string, detail?: { repair?: string; retry?: string }): void
  /** Called when this command is about to ask the app for something that **changes something outside
   *  the state** — the other half of "did this call do anything", beside the commit flag (request
   *  receipts design §3). Optional: a caller that does not record receipts leaves it out, and the
   *  funnel below then costs one `Set` lookup on the acts that really go out.
   *
   *  **Before the action, not after it.** `a.act` rejects when the app goes away mid-question or
   *  holds it past the deadline, and neither says the app did not do it — a request that may have
   *  landed has to read as one that did.
   *
   *  **Counted, not a flag** (Host S3 follow-up A36): each call adds one, and `withdrawEffect` takes
   *  one back. A call has acted when the count it ends with is above zero. */
  onEffect?(): void
  /** Takes back one `onEffect` this same call made, once what it marked is known to be undone: a
   *  Run worktree `discardRunWorktree` removed again, or a start that says it left nothing behind
   *  (`leftNothingBehind`). Never called without a mark of its own to take back. */
  withdrawEffect?(): void
  /** `listAccounts` answered from the profile's accounts.json (LOCAL_WHEN_ABSENT). Rejects when the
   *  file cannot be read, with a message that says how to repair it. */
  readAccounts(provider?: Provider, opts?: { withDefault?: boolean }): Promise<OrchAccount[]>
  /** `listRunConfigs` answered from the profile's run-configs.json and the project folder
   *  (LOCAL_WHEN_ABSENT). Rejects when the file cannot be read, with a message that says how to repair it. */
  readRunConfigs(projectPath: string): Promise<OrchRunConfig[]>
  /** The Host's own sessions (HOST_SESSIONS), out of its two registries (`host/sessions.ts`), and
   *  the local half and the per-session order of `chatSend` (HOST_WHEN_ABSENT). */
  sessions: HostSessions
  /** The Host's own spawner (HOST_LOCAL), or null/absent for a Host started without the CLI paths —
   *  then the nine names take their pre-S2 routes. */
  local?: HostLocal | null
  /** The Host's own checks (HOST_DRIVES), and whether the Host drives right now, asked at every
   *  call. Null or absent: the six names take their pre-S5 routes. */
  drive?: { owns(): boolean; checks: HostChecks } | null
  /** The Host's own project-root resolver (HOST_RESOLVES, `host/projectRoots.ts`). Absent: the name
   *  is forwarded as before, by SWALLOWED's route. */
  resolveProjectRoot?: (cwd: string) => Promise<string>
  /** The Host's own rolling (HOST_ROLLS, `host/rolling.ts`). Null or absent: `unregisterRolling` only
   *  forwards, as before S6. */
  rolling?: Pick<HostRolling, 'unregister'> | null
  /** The Host's own recovery (HOST_RECOVERS, `host/recovery.ts`). Null or absent: `onDispatchLost` only forwards,
   *  as before Phase 3R. */
  recovery?: { owns(): boolean; lost(dispatchId: string): void } | null
  /** The Host's own chat sessions (HOST_CHATS, and P10's Host-writer routes of `chatPending` and
   *  `chatSend`). Null or absent: the Host writes to no chat session, so both HOST_CHATS names only
   *  forward, and `chatPending`/`chatSend` keep their D4 routes. */
  chats?: Pick<HostChats, 'prompts' | 'isWriter' | 'answer' | 'requests' | 'send'> &
    Partial<Pick<HostChats, 'turnOf'>> | null
  /** False when an app holds this session's chat proc without the `chat-takeover` yield, so it cannot
   *  answer a forwarded `chatAnswer` (HOST_CHATS). Absent: every app is asked. */
  chatAppAnswers?(sessionId: string): boolean
  /** The Host's own dispatch loop placing one ready Task (`tasks dispatch`, drivingWiring's
   *  `dispatchTask`). Absent: the command answers 409, as a caller that is not the Host. */
  dispatchTask?(taskId: string): Promise<{ status: number; body: unknown }>
  /** This Host's driver for the Tasks other computers work (exec/remoteWork.ts). Absent: the command answers 409. */
  startRemoteWork?: OrchServerDeps['startRemoteWork']
  /** The paired computers, over this Host's own links (host/remoteComputers.ts). Absent: the commands that name one answer 409. */
  computers?: OrchServerDeps['computers']
  /** What this Host's gate for a Job's work agent decides by (admission.ts): its limits and the disk and memory it
   *  measured, or null while the computer is not used as a remote. Absent: every start is admitted. */
  gateFigures?: OrchServerDeps['gateFigures']
  /** What this Host is short of right now, as one clause for the record of a work agent that just ended
   *  (admission.ts), or null. Absent: nothing is added to a record. */
  shortNote?: OrchServerDeps['shortNote']
  /** The Host's own session starter (`sessions create`, sessionCreate.ts). Absent: the command
   *  answers 409, as a caller that is not the Host. */
  createSession?: OrchServerDeps['createSession']
  /** The Host's note of where a started session was asked from (remote status design §7.3.1). Absent: nothing is noted. */
  noteSessionStarter?: OrchServerDeps['noteSessionStarter']
  /** Whether a session this Host holds runs in its CLI's sandbox (its note's `sandboxed`, final fix pass C3). Absent: no
   *  caller reads as sandboxed. */
  sessionSandboxed?: OrchServerDeps['sessionSandboxed']
  /** The sessions whose screen waits on a person now (blockedSessions.ts). Absent: no Run reads as blocked. */
  blockedSessions?: OrchServerDeps['blockedSessions']
  /** The Host journal's rows for one Run's timeline (J7, P10), `hostJournal.timeline`. Absent (a Host
   *  with no journal): `runs-follow` shows the state's events only. */
  journalTimeline?(runId: string, state: OrchState): JobEvent[]
  /** GitHub through the Host's gh (MCP P2-B): the runner and the Host's worktree registry. Absent: the
   *  `github-*` commands answer 409, as a caller that is not the Host. */
  github?: OrchServerDeps['github']
  /** How It Works records (MCP P2-C): this Host's profile's understanding.json, read per call. Absent:
   *  the `understanding-*` commands answer 409, as a caller that is not the Host. */
  readUnderstanding?: OrchServerDeps['readUnderstanding']
  /** The agent profile store (Agent Profiles design §6): this Host's agent-profiles.json, read per call; the app's own
   *  deps read the same file. Absent: a Job or Task named with a profile answers 409. */
  readAgentProfiles?: OrchServerDeps['readAgentProfiles']
  /** The model profile store and its Ollama check (model profiles design 3.3): this Host's model-profiles.json, read per
   *  call. Absent: a session named with a model profile is refused as MODEL_PROFILE_UNKNOWN. */
  modelProfiles?: OrchServerDeps['modelProfiles']
  /** Settings › 검토자 from this Host's app-settings.json, read per call by `tasks review` (model profiles design 3.11).
   *  Absent: only a Task's own ask for a different model is told in its answer. */
  reviewerSettings?: OrchServerDeps['reviewerSettings']
  /** Whether this Host's app-settings.json skips permission checks, read per call when an agent starts work as a profile
   *  that runs without them. Absent: such a caller is refused. */
  appWideYolo?: OrchServerDeps['appWideYolo']
  /** A Run's changed files and diffs from this Host's git (Phase 10). Absent: the two commands answer 409. */
  changes?: OrchServerDeps['changes']
  /** This Host's project files and git, for the `files` commands (remote files design). Absent: they answer 409. */
  files?: OrchServerDeps['files']
  /** An external attempt's turn log, for `tasks-output` (the file `exec/externalWork.ts` writes). Absent: such an attempt reads as recorded nothing. */
  readExternalLog?: OrchServerDeps['readExternalLog']
  /** The files this Host's observe audit saw a Task write (Phase 3 Part 4). Absent: no attribution is confirmed by it. */
  auditWrites?: OrchServerDeps['auditWrites']
  /** What this Host's Tasks made (Mobile M3d design). */
  resultFiles?: OrchServerDeps['resultFiles']
  /** This Host's job-source plugins (plugin Phase 4 J10). Absent: the sources are GitHub's alone. */
  jobSources?: OrchServerDeps['jobSources']
  /** This Host's plugins that offer agent tools (plugin agent tools design §2). Absent: both commands answer 409. */
  pluginTools?: OrchServerDeps['pluginTools']
  completionChecks?: OrchServerDeps['completionChecks']
  /** What this Host's sessions spent (observe mode design §10), its token store's. Absent: `runs-get` and `tasks-get`
   *  leave their token fields out. */
  spentTokens?: OrchServerDeps['spentTokens']
  /** This Host's agents (universal agents Task 6, host/agents.ts). Absent: the three `agents-*` commands answer 409. */
  agents?: OrchServerDeps['agents']
  /** This Host's ACP agent sessions and their permission gate (S5 Task 9, host/acpSessions.ts). Absent: `--agent`
   *  answers 409, and an `acp_` id goes the way any session id goes. */
  acpSessions?: OrchServerDeps['acpSessions']
  /** This Host's agent terminal sessions (S5b Task 7, host/agentTerminals.ts). Absent: `--agent --kind terminal` answers
   *  409, and no Antigravity or OpenCode coordinator is started. */
  agentTerminals?: OrchServerDeps['agentTerminals']
  /** This Host's server shells (server terminal design 1.1, host/serverShells.ts). Absent: every `terminals-*` answers 501. */
  serverShells?: OrchServerDeps['serverShells']
  /** This Host's server Git (server Git writes, design Part 2, host/serverGit.ts). Absent: every `git-*` answers 501. */
  serverGit?: OrchServerDeps['serverGit']
  /** This Host's language servers hear its own writes (server language servers design §5.1). Absent: nothing is told. */
  lspChanged?: OrchServerDeps['lspChanged']
  /** This Host's one input path into agent sessions (release step 5, host/agentInput.ts). Absent: `agent-send` answers 409. */
  agentInput?: OrchServerDeps['agentInput']
  /** This Host's ACP session manager, which opens a chat coordinator and closes it (chat coordinator, Task 8). Absent: no
   *  chat coordinator is started, and an `acp_` coordinator is not closed here. */
  acpSessionManager?: Pick<AcpSessionManager, 'create' | 'send' | 'subscribe' | 'record' | 'stop' | 'rows'>
  /** Whether this Host can start a chat coordinator: it has a spawner (index.ts passes `spawner !== null`). */
  chatCoordinators?: boolean
  /** Whether a chat can be handed the Astera tools at all (the shuttle path exists, chatTools.ts). Absent: not asked. False: a
   *  chat coordinator is refused before any process starts, as a terminal coordinator with no way to run `astera` is. */
  chatToolsAvailable?: () => boolean
  /** Called with the chat's id just before its brief is sent (`startChatCoordinator`'s afterAttach): the Host starts watching its
   *  first turn for a tool call. */
  onChatCoordinator?(sessionId: string): void
  /** The MCP access setting, read per call from this Host's app-settings.json (chat coordinator, Task 8): a chat coordinator
   *  works through the Astera tools, which only "control" allows. Absent: a chat coordinator is refused. */
  mcpAccess?: () => Promise<McpAccess>
  /** The spec folder this Host writes into (`<profile>/orch/specs`), given with its spawner as `createHostOrch`'s is: an
   *  agent coordinator's brief goes there (release step 2). Absent: no agent coordinator is started. */
  specsDir?: string
  /** `<profile>/attachments`: where the app keeps pasted images, the only place an image sent to an agent chat may lie. */
  attachmentsDir?: string
  /** The Host's own session work units (HOST_TRACKS, E2 §5), asked whether it is their writer at every
   *  call. Null or absent (no spawner): `trackingEnabled` and `sessionTasks.*` only forward, as before. */
  workUnits?: (Pick<HostWorkUnits, 'isWriter' | 'trackingEnabled'> & {
    sessionTasks: Pick<HostWorkUnits['sessionTasks'], 'start' | 'complete' | 'cancel'>
  }) | null
}): OrchServerDeps {
  const refusal = (name: string): AppUnreachable =>
    new AppUnreachable(`APP_REQUIRED: ${name} needs the Astera app running`)

  /** **The one funnel every app-side action goes through**, and the reason the receipt rule can be
   *  "did this call act" rather than a hand-kept list of command names: the three wrappers below all
   *  end here, so a dependency cannot be forwarded without passing this line. A name that never
   *  reaches it — the app is not attached, so `forward` throws first — really did not act. */
  const act = (name: string, args: unknown[]): Promise<unknown> => {
    if (EFFECTFUL_ACTS.has(name)) a.onEffect?.()
    return a.act(name, args)
  }

  // **Every argument travels, always, as the array it arrived in** (F21). Not "the one argument when
  // there is one": `removeWorktrees(paths)` takes a single argument that is itself an array, so a
  // conditional puts it on the wire byte-identically to a two-argument call and the far side cannot
  // tell them apart. One rule, no per-name table, and no room for a fourth argument shape to fall
  // off later — the app spreads what it is given. `backup()` travels as `[]`.
  const forward = (name: string, flags: boolean) =>
    async (...args: unknown[]): Promise<unknown> => {
      // **여기서 바로 거절한다.** 앱이 올 때까지 기다리게 두면 워커가 영영 멈춘다.
      if (!a.hasApp()) {
        const err = refusal(name)
        if (flags) a.onAppRequired(name, err.message)
        throw err
      }
      try {
        return await act(name, args)
      } catch (err) {
        // The app was there a moment ago and the question still could not be put to it — it went
        // away mid-flight, or held the question past the deadline (`HostServer.act`). That is the
        // same class of fact as "no app attached" and gets the same answer: not now. An `ok: false`
        // from an app that did answer is the action's own failure and is not this — it arrives as a
        // plain Error and passes straight through.
        if (flags && err instanceof AppUnreachable) a.onAppRequired(name, err.message)
        throw err
      }
    }

  /** Same forwarding, but a question that could not be put to the app answers `fallback` instead of
   *  rejecting — see DEGRADES for why that is this dependency's own contract and not a Host
   *  invention. One condition, not two: "no app attached" and "the app did not answer" are the same
   *  fact to the caller. An `ok: false` from an app that *did* answer is the action's own failure and
   *  still throws — that is not a question we could not ask. */
  const degrading = (name: string, fallback: (why: string) => unknown) =>
    async (...args: unknown[]): Promise<unknown> => {
      try {
        if (!a.hasApp()) throw refusal(name)
        return await act(name, args)
      } catch (err) {
        if (!(err instanceof AppUnreachable)) throw err
        const value = fallback(err.message)
        // Logged every time. A Gate that opened, or a retry that did not happen, because the app was
        // unreachable has to be traceable to that — otherwise it reads as a verdict about the work.
        // Except where no app is the ordinary state and the fallback says so by itself (QUIET_ABSENT).
        if (a.hasApp() || !QUIET_ABSENT.has(name))
          a.log(`${name} could not be asked (${err.message}) — answering ${JSON.stringify(value)}`)
        return value
      }
    }

  /** Same forwarding, but a question that could not be put to the app is answered by `local` — see
   *  LOCAL_WHEN_ABSENT. A failed local read is the app being required after all: it is flagged and
   *  thrown as `AppUnreachable`, carrying the reader's own reason — and, for a file only the app can
   *  repair, which file (`repair`). */
  const localWhenAbsent = (
    name: (typeof LOCAL_WHEN_ABSENT)[number],
    local: (...args: never[]) => Promise<unknown>
  ) =>
    async (...args: unknown[]): Promise<unknown> => {
      const fromFile = async (why: string): Promise<unknown> => {
        try {
          const value = await local(...(args as never[]))
          a.log(`${name} answered from ${LOCAL_FILE[name]} (${why})`)
          return value
        } catch (err) {
          const refused = new AppUnreachable(
            `APP_REQUIRED: ${name} could not be answered without the app: ${err instanceof Error ? err.message : String(err)}`
          )
          a.onAppRequired(name, refused.message, err instanceof RepairNeeded ? { repair: err.file } : {})
          throw refused
        }
      }
      if (!a.hasApp()) return fromFile('no app attached')
      try {
        return await act(name, args)
      } catch (err) {
        if (!(err instanceof AppUnreachable)) throw err
        return fromFile(err.message)
      }
    }

  /** Same forwarding, with the refusal caught and written down instead of thrown. Returns nothing:
   *  the declared signature is `void`, and handing back a promise is what made this dangerous. */
  const forgetful = (name: string) =>
    (...args: unknown[]): void => {
      if (!a.hasApp()) {
        a.log(`${name} was not forwarded: ${refusal(name).message}`)
        return
      }
      void act(name, args).catch((err) => a.log(`${name} failed in the app: ${String(err)}`))
    }

  /** HOST_DRIVES: the Host's own checks while it drives, else the name's pre-S5 route. `a.drive` and
   *  its `owns()` are read at each call, synchronously, so the six switch together (F58). */
  const hostDrives = (name: HostDrivesName) => {
    const old = HOST_DRIVES_FALLBACK[name]
    const driving = (): HostChecks | null => {
      const d = a.drive
      return d && d.owns() ? d.checks : null
    }
    if (old === 'forgetful') {
      const fallback = forgetful(name)
      return (...args: unknown[]): void => {
        const checks = driving()
        if (!checks) return fallback(...args)
        if (EFFECTFUL[name]) a.onEffect?.()
        try {
          ;(checks[name] as (...xs: unknown[]) => void)(...args)
        } catch (err) {
          a.log(`${name} failed in the Host: ${String(err)}`)
        }
      }
    }
    const fallback = degrading(name, old)
    return async (...args: unknown[]): Promise<unknown> => {
      const checks = driving()
      if (!checks) return fallback(...args)
      const call = checks[name] as (...xs: unknown[]) => unknown
      if (name !== 'repairOnce' && name !== 'recheck') return await call(...args)
      // Marked once it opened the repair or began the recheck, or once it threw (it may have been past its commit), and
      // never over a `{ ok: false }`, which it answers only before acting (see HOST_DRIVES).
      let result: unknown
      try {
        result = await call(...args)
      } catch (err) {
        if (EFFECTFUL[name]) a.onEffect?.()
        throw err
      }
      if (EFFECTFUL[name] && (result as { ok?: unknown } | null)?.ok !== false) a.onEffect?.()
      return result
    }
  }

  /**
   * **The Host's ACP agent sessions, with their effects marked** (S5 Task 9; NOT_FORWARDED). A create marks once a
   * session exists, a start that failed included (it leaves a failed session), and never for a refusal before any (Enforce,
   * a sandboxed caller, an unknown registration). A send marks once the prompt went, or when it failed for anything but
   * the manager's refusal (BUSY) or an unknown id, since it may have gone. An answer marks when the gate answered, and a
   * rename (release step 7) when the session was held. So a keyed retry replays what acted and runs again what was refused.
   */
  const acpSessions: OrchServerDeps['acpSessions'] = a.acpSessions && {
    rows: () => a.acpSessions!.rows(),
    listRows: async () => (await a.acpSessions!.listRows?.()) ?? a.acpSessions!.rows(),
    has: (id) => a.acpSessions!.has(id),
    record: (id) => a.acpSessions!.record(id),
    turnOf: (id) => a.acpSessions!.turnOf(id),
    chatTurns: (id, last) => a.acpSessions!.chatTurns(id, last),
    create: async (o, c) => {
      const before = new Set(a.acpSessions!.rows().map((r) => r.id))
      try {
        const row = await a.acpSessions!.create(o, c)
        a.onEffect?.()
        return row
      } catch (err) {
        if (a.acpSessions!.rows().some((r) => !before.has(r.id))) a.onEffect?.()
        throw err
      }
    },
    promptCapabilities: (id) => a.acpSessions!.promptCapabilities?.(id),
    send: async (id, text, by, attachments) => {
      try {
        const r = await (attachments ? a.acpSessions!.send(id, text, by, attachments) : a.acpSessions!.send(id, text, by))
        a.onEffect?.()
        return r
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code
        if (code !== 'BUSY' && code !== 'NOT_FOUND') a.onEffect?.()
        throw err
      }
    },
    // A chat coordinator's close (chat coordinator, Task 8); the Host's own stopCoordinator calls the manager directly
    ...(a.acpSessions.stop ? { stop: (id: string) => a.acpSessions!.stop!(id) } : {}),
    rename: async (id, title) => {
      const held = await a.acpSessions!.rename(id, title)
      if (held) a.onEffect?.()
      return held
    },
    gate: {
      open: (sid) => a.acpSessions!.gate.open(sid),
      prompts: (sid) => a.acpSessions!.gate.prompts(sid),
      answer: (sid, rid, answer, by) => {
        const r = a.acpSessions!.gate.answer(sid, rid, answer, by)
        if (r.answered) a.onEffect?.()
        return r
      }
    }
  }
  /**
   * **The Host's agent terminal sessions, a start marked** (S5b Task 7; NOT_FORWARDED): once a session runs. A refusal
   * before any (Enforce, a sandboxed caller, a registration that opens no terminal) marks none, and neither does a start
   * that failed, which leaves no session behind (no pty, or one ended with no record), so a keyed retry starts again.
   * A stop is not marked, as `stopCoordinator`, its one caller, is not: it ends a session a start already marked.
   */
  const agentTerminals: OrchServerDeps['agentTerminals'] = a.agentTerminals && {
    list: () => a.agentTerminals!.list(),
    create: async (o, c) => {
      const row = await a.agentTerminals!.create(o, c)
      a.onEffect?.()
      return row
    },
    stop: (id) => a.agentTerminals!.stop(id),
    // A name given is marked, as a delivery is (release step 7); an unknown id is not
    rename: async (id, title) => {
      const held = await a.agentTerminals!.rename(id, title)
      if (held) a.onEffect?.()
      return held
    },
    // An OpenCode terminal's usage by model, for `sessions read` (model profiles Task 9): a read, unmarked
    ...(a.agentTerminals.modelUsageOf ? { modelUsageOf: (id: string, o?: { fresh?: boolean }) => a.agentTerminals!.modelUsageOf!(id, o) } : {})
  }
  /** The server shells with each act marked once it acted (request receipts design §3): an open that started a shell, an
   *  input that was typed, a close that ended one. A keyed retry of any of them replays its answer instead of acting
   *  again; a refusal acted on nothing. */
  const serverShells: OrchServerDeps['serverShells'] = a.serverShells && {
    open: async (o) => {
      const r = await a.serverShells!.open(o)
      if (r.ok) a.onEffect?.()
      return r
    },
    list: (owner) => a.serverShells!.list(owner),
    input: (owner, id, data) => {
      const r = a.serverShells!.input(owner, id, data)
      if (r === 'ok') a.onEffect?.()
      return r
    },
    resize: (owner, id, cols, rows) => a.serverShells!.resize(owner, id, cols, rows),
    close: (owner, id) => {
      const closed = a.serverShells!.close(owner, id)
      if (closed) a.onEffect?.()
      return closed
    },
    endAllOf: (owner) => a.serverShells!.endAllOf(owner)
  }
  /** The server Git with each write marked once git ran (request receipts design §3): a keyed retry replays its answer
   *  instead of writing again. A refusal and no repository acted on nothing. */
  const serverGit: OrchServerDeps['serverGit'] =
    a.serverGit &&
    (() => {
      const g = a.serverGit!
      const marked =
        <A extends unknown[], R>(f: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          const r = await f(...args)
          if (typeof r === 'object' && r !== null && 'ok' in r) a.onEffect?.()
          return r
        }
      return {
        status: (root) => g.status(root),
        diff: (root, rel, side, o) => g.diff(root, rel, side, o),
        amendInfo: (root) => g.amendInfo(root),
        stage: marked(g.stage),
        unstage: marked(g.unstage),
        discard: marked(g.discard),
        commit: marked(g.commit),
        fetch: marked(g.fetch),
        pull: marked(g.pull),
        push: marked(g.push)
      }
    })()
  /** An `acp_` id the Host's ACP sessions hold: answered by them before any chat name forwards it to an app. */
  const acpHolds = (id: string | undefined): boolean => id !== undefined && acpSessions !== undefined && acpSessions.has(id)

  /** HOST_WHEN_ABSENT: to the app when one is attached, else the Host's own write — see that group
   *  for why an app that fails mid-flight is refused rather than written for. */
  const askPending = degrading('chatPending', DEGRADES.chatPending)
  /** P10: `chatPending` for a session the Host writes to is the Host adapter's own card; else DEGRADES. */
  const hostPending = (id: string): Promise<unknown> => {
    if (acpHolds(id)) return Promise.resolve(chatPendingOf(acpSessions!.gate.open(id)[0] ?? null))
    const chats = a.chats
    if (chats && chats.isWriter(id)) return Promise.resolve(chatPendingOf(chats.requests(id)[0] ?? null))
    return askPending(id)
  }
  // `by.person`: a person's `sessions send`, carried to whichever writes the line (observe deferred fix round 2, Minor b)
  const hostWhenAbsent = (name: (typeof HOST_WHEN_ABSENT)[number]) =>
    (id: string, text: string, by?: { person: true }): Promise<unknown> =>
      // An ACP session's turn is its manager's, which refuses a second one itself (BUSY)
      acpHolds(id) ? acpSessions!.send(id, text, by) : a.sessions.serial(id, async () => {
        // P10: a session the Host writes to goes through the Host adapter, so a turn never lands around
        // a card the adapter holds and the adapter's turn state moves with the write. An open card
        // refuses before anything is marked, as the app route does, and the mark is made only once a
        // line of the turn reached the proc (fix round 1: a send refused before the wire keeps no receipt).
        // Asked before the app route (final review M5), as hostPending is: with an app attached, a
        // session the app does not write (deferred under P5, or never adopted) is still the Host's.
        const chats = a.chats
        if (chats && chats.isWriter(id)) {
          const card = chats.requests(id)[0]
          if (card !== undefined) return { sent: false, pending: chatPendingOf(card) }
          try {
            await chats.send(
              id,
              text,
              () => {
                if (EFFECTFUL[name]) a.onEffect?.()
              },
              by
            )
          } catch (err) {
            const refused = new AppUnreachable(
              `APP_REQUIRED: ${name} could not be done by the Host: ${err instanceof Error ? err.message : String(err)}`
            )
            a.onAppRequired(name, refused.message, {})
            throw refused
          }
          a.log(`${name} sent through the Host's own adapter (it is the session's writer)`)
          return { sent: true }
        }
        if (a.hasApp()) {
          const pending = await askPending(id)
          if (pending === undefined) return { sent: false, reason: 'not-held' }
          if (pending !== null) return { sent: false, pending }
          return by ? forward(name, true)(id, text, by) : forward(name, true)(id, text)
        }
        try {
          await a.sessions.sendChat(
            id,
            text,
            () => {
              if (EFFECTFUL[name]) a.onEffect?.()
            },
            by
          )
        } catch (err) {
          const refused = new AppUnreachable(
            `APP_REQUIRED: ${name} could not be done without the app: ${err instanceof Error ? err.message : String(err)}`
          )
          a.onAppRequired(name, refused.message, {})
          throw refused
        }
        a.log(`${name} written by the Host (no app attached)`)
        return { sent: true }
      })

  /** HOST_CHATS: the Host's own writer sessions, then the app for the rest (see that group). */
  const chatPrompts = async (sessionId?: string): Promise<ChatPromptList> => {
    if (acpHolds(sessionId)) return { prompts: acpSessions!.gate.prompts(sessionId), complete: true }
    const chats = a.chats
    // Every session's: the Host's ACP cards beside its own chats' (S5 Task 9)
    const own: ChatPrompt[] = [...(chats?.prompts(sessionId) ?? []), ...(sessionId === undefined && acpSessions ? acpSessions.gate.prompts() : [])]
    if (!a.hasApp()) return { prompts: own, complete: true }
    try {
      const theirs = (await act('chatPrompts', [sessionId])) as Partial<ChatPromptList> | null
      const listed = Array.isArray(theirs?.prompts) ? theirs.prompts : []
      const rest = listed.filter((p) => !chats?.isWriter(p.sessionId))
      return { prompts: [...own, ...rest], complete: theirs?.complete !== false }
    } catch (err) {
      a.log(`chatPrompts could not be asked of the app (${err instanceof Error ? err.message : String(err)}): listing the Host's own sessions only`)
      return { prompts: own, complete: false }
    }
  }
  const forwardAnswer = forward('chatAnswer', true)
  const chatAnswer = async (sessionId: string, requestId: string, decision: 'allow' | 'deny'): Promise<unknown> => {
    // A shell's answer to an ACP card: the CLI allows once only (acpPermissions.ts)
    if (acpHolds(sessionId)) return acpSessions!.gate.answer(sessionId, requestId, { kind: 'approval', decision: decision === 'allow' ? 'accept' : 'decline' }, 'cli')
    const chats = a.chats
    if (chats && chats.isWriter(sessionId))
      return chats.answer(sessionId, requestId, decision, () => {
        if (EFFECTFUL.chatAnswer) a.onEffect?.()
      })
    if (!a.hasApp()) return { answered: false, reason: 'not-held' }
    if (a.chatAppAnswers && !a.chatAppAnswers(sessionId))
      return {
        answered: false,
        reason: 'not-held',
        detail: `${sessionId} is held by an Astera too old to be answered from the CLI; nothing was answered, answer it in Astera`
      }
    return forwardAnswer(sessionId, requestId, decision)
  }

  /** HOST_SESSIONS: the Host's own answer, marked as an effect before it runs when it is one. */
  /** `chatTurn`: the Host's own adapter **only while it is the session's writer**, else the app's by
   *  DEGRADES' route (review 3, I1). Only the writing adapter moves to `working` when a turn is sent; a
   *  reader stays `idle` until the turn's output arrives, and read then it would end a wait at once. */
  const askTurn = degrading('chatTurn', DEGRADES.chatTurn)
  const hostTurn = (id: string): Promise<unknown> => {
    if (acpHolds(id)) return Promise.resolve(acpSessions!.turnOf(id))
    const mine = a.chats?.isWriter(id) ? (a.chats.turnOf?.(id) ?? null) : null
    if (mine !== null) return Promise.resolve({ ...mine, prompt: a.chats?.prompts(id)[0] ?? null })
    // An app that answered and failed (one too old to know the name) is nobody able to say too, as
    // `chatPrompts` treats it: the wait keeps asking, or is refused before a send, and never fails whole.
    return askTurn(id).catch((err: unknown) => {
      a.log(`chatTurn could not be answered by the app (${err instanceof Error ? err.message : String(err)}) — reading it as not known`)
      return undefined
    })
  }

  const own = <K extends (typeof HOST_SESSIONS)[number]>(name: K): HostSessions[K] => {
    const fn = a.sessions[name] as (...args: unknown[]) => unknown
    return ((...args: unknown[]) => {
      if (EFFECTFUL[name]) a.onEffect?.()
      return fn(...args)
    }) as HostSessions[K]
  }

  /** A send with a guard (a phone's) acts only once the guard let it through: a refusal typed nothing and leaves no receipt. */
  const sendSession: HostSessions['sendSession'] = (...sent) => {
    const [id, text, enter, by, guard] = sent
    if (!guard) return own('sendSession')(...sent)
    return a.sessions.sendSession(id, text, enter, by, async (typed) => {
      const held = await guard(typed)
      if (!held) a.onEffect?.()
      return held
    })
  }

  /** HOST_LOCAL: the spawner's answer when it owns this call, otherwise the route the name had before
   *  S2. A local `RepairNeeded` is flagged with its file the way a propagating forward is flagged, a
   *  `HostRetiring` with `retry`, and a local `AppUnreachable` as it is — only for the names that
   *  propagate, since a swallowed failure must not decide the status.
   *
   *  **The effect is marked before the call runs, except for `MARKS_AFTER_ACTING` (fix round 1, I2).**
   *  Those two are marked only once the call is past its own up-front refusal — on success, or on any
   *  failure not tagged `refusedBeforeActing` — so a refusal that closed, removed or created nothing
   *  keeps no receipt. Every other HOST_LOCAL name keeps the general rule (`act` funnel's own
   *  reasoning): a call that might have half-acted before it threw is marked as if it had, **unless
   *  its error says it left nothing behind** (`leftNothingBehind`, A36), and then the mark it made is
   *  withdrawn. */
  const hostLocal = (name: HostLocalName) => {
    const propagates = HOST_LOCAL_FALLBACK[name] === 'propagates'
    const fallback = forward(name, propagates)
    const marksAfter = MARKS_AFTER_ACTING.has(name)
    return async (...args: unknown[]): Promise<unknown> => {
      const local = a.local
      if (!local || !local.owns(name, args)) return fallback(...args)
      if (EFFECTFUL[name] && !marksAfter) a.onEffect?.()
      try {
        const result = await (local[name] as (...xs: unknown[]) => Promise<unknown>)(...args)
        if (EFFECTFUL[name] && marksAfter) a.onEffect?.()
        return result
      } catch (err) {
        if (EFFECTFUL[name] && marksAfter && !wasRefusedBeforeActing(err)) a.onEffect?.()
        // Marked before it ran, and it says now that nothing it did is left (A36: a `--worktree new`
        // fork removed again after its spawn failed). The mark is taken back.
        if (EFFECTFUL[name] && !marksAfter && leftNothingBehind(err)) a.withdrawEffect?.()
        if (propagates && err instanceof RepairNeeded) a.onAppRequired(name, err.message, { repair: err.file })
        // A Host that is leaving refuses new starts; the caller retries once a Host is up (ruling a).
        if (propagates && err instanceof HostRetiring) a.onAppRequired(name, err.message, { retry: HostRetiring.RETRY })
        // The Host refused on its own for want of an app it could not ask (host/worktrees.ts: an
        // app running but not attached): the same conflict as an app that could not be reached.
        if (propagates && err instanceof AppUnreachable) a.onAppRequired(name, err.message, {})
        throw err
      }
    }
  }

  /**
   * **Risk-6's orphan cleanup (`command.ts`'s `run-start`), and never the app being required — fix
   * round 1, I1.** A Run worktree this same command just made is best-effort removed once starting
   * its coordinator has failed. Routed the way `removeWorktrees` itself would be (Host-local when the
   * Host owns worktree work, the app when it does not and is attached), but **outside `hostLocal` and
   * `forward`'s flagging entirely**: whatever happens here is logged, never handed to `onAppRequired`,
   * because this call is not the reason the command failed and must never decide its status. The
   * command already marked its own effect through the `makeRunWorktree` that made the folder, so this
   * one marks nothing either.
   *
   * **And a removal that worked takes that mark back** (Host S3 follow-up A36). The folder is gone,
   * and with it the one thing that call left, so a keyed run-start whose coordinator also started
   * nothing keeps no receipt, and the retry once the cause is fixed really starts. Only a path this
   * same call's `makeRunWorktree` returned is withdrawn for (`madeHere`), once: a folder left in
   * place (in use, or a removal that failed) keeps its mark, because it is still there.
   */
  /** The Run worktrees `makeRunWorktree` made in this call, each carrying one mark (A36). Either route
   *  marks it exactly once: `hostLocal` on success, or the `act` funnel before forwarding. */
  const madeHere = new Set<string>()
  const discardRunWorktree = async (path: string): Promise<{ removed: boolean; inUse: boolean }> => {
    const local = a.local
    const remove: NonNullable<OrchServerDeps['removeWorktrees']> =
      local && local.owns('removeWorktrees', [])
        ? (paths) => local.removeWorktrees(paths)
        : (forward('removeWorktrees', false) as NonNullable<OrchServerDeps['removeWorktrees']>)
    try {
      const r = await remove([path])
      // A folder kept for a reason (uncommitted changes, or it could not be checked) is not in use.
      const kept = keptBecause(r, path)
      if (kept !== null) {
        a.log(`orphaned run worktree ${path} ${keptPhrase(kept)} — left in place`)
        return { removed: false, inUse: false }
      }
      const inUse = r.failed.length > 0
      if (inUse) a.log(`orphaned run worktree ${path} is still in use — left in place`)
      else if (madeHere.delete(path)) a.withdrawEffect?.()
      return { removed: !inUse, inUse }
    } catch (err) {
      a.log(`orphaned run worktree ${path} could not be removed: ${err instanceof Error ? err.message : String(err)}`)
      return { removed: false, inUse: false }
    }
  }

  /**
   * **Stops a coordinator session this command's own start opened** (Task 1 fix round 1, I2): the
   * hand-over found another coordinator already in the Run's slot. The Host's own pty when its registry
   * holds the session (`local.stopSession`, which answers whether it did); otherwise the app, which
   * started it, is asked, best-effort. Never flagged as the app being required: the command has
   * already decided its answer (the slot it kept), and this only tidies up.
   */
  const stopCoordinator = async (sessionId: string, reason?: string): Promise<void> => {
    // An Antigravity or OpenCode coordinator is an agent terminal session: its manager ends it (release step 2). Its end
    // comes through the pty's exit, as any end does; a refusal (BUSY while it is being resumed, NOT_FOUND) is logged
    // A chat coordinator is an ACP chat: its manager closes it, and its end comes through the session's own close
    if (isAcpSessionId(sessionId) && a.acpSessionManager) {
      try {
        const { via } = await a.acpSessionManager.stop(sessionId)
        a.log(`coordinator ${sessionId} ${via === 'already-closed' ? 'had already been closed' : 'chat closed'}${reason === undefined ? '' : `: ${reason}`}`)
      } catch (err) {
        a.log(`coordinator ${sessionId} could not be stopped: ${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    if (isAgentTerminalId(sessionId) && a.agentTerminals) {
      try {
        const { via } = await a.agentTerminals.stop(sessionId)
        a.log(`coordinator ${sessionId} ${via === 'killed' ? 'stopped' : via === 'wait-ended' ? 'had ended, and its limit wait ended' : 'had already ended'}${reason === undefined ? '' : `: ${reason}`}`)
      } catch (err) {
        a.log(`coordinator ${sessionId} could not be stopped: ${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    if (a.local?.stopSession?.(sessionId, reason)) return
    if (!a.hasApp()) {
      a.log(`coordinator ${sessionId} could not be stopped: this Host does not hold it and no app is attached`)
      return
    }
    try {
      await a.act('stopCoordinator', [sessionId])
    } catch (err) {
      a.log(`coordinator ${sessionId} could not be stopped by the app: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * **`tasks dispatch`, by the Host's own dispatch loop** (CLI spec §18). The worker it starts is started
   * through `worker-start` under the loop's own caller, whose commits count for that call, not this one,
   * so this call's receipt would otherwise read "did nothing" and a keyed retry would place a second
   * worker. **Marked once it placed one (2xx), or once it threw** (it may have acted before the throw);
   * a refusal (a Task not ready, no usable account, a start that rolled back) placed nothing and leaves
   * no receipt, so the same id works once the cause is fixed.
   */
  const dispatchTask = async (taskId: string): Promise<{ status: number; body: unknown }> => {
    let reply: { status: number; body: unknown }
    try {
      reply = await a.dispatchTask!(taskId)
    } catch (err) {
      a.onEffect?.()
      throw err
    }
    if (reply.status >= 200 && reply.status < 300) a.onEffect?.()
    return reply
  }

  /**
   * **`sessions create`, by the Host's own spawner or chat manager** (CLI spec §14). Marked as an effect
   * once a session started, and on any failure that is not tagged `refusedBeforeActing` (a pty may be
   * running); a refusal before the spawn (an unknown account, a missing folder, a damaged settings
   * file, a leaving Host) starts nothing and keeps no receipt. A refusal only the app can clear is
   * flagged the way HOST_LOCAL flags it, so the command answers 6 carrying `repair` or `retry`.
   */
  const createSession = async (o: Parameters<NonNullable<OrchServerDeps['createSession']>>[0]) => {
    try {
      const row = await a.createSession!(o)
      a.onEffect?.()
      return row
    } catch (err) {
      if (!wasRefusedBeforeActing(err)) a.onEffect?.()
      if (err instanceof RepairNeeded) a.onAppRequired('createSession', err.message, { repair: err.file })
      if (err instanceof HostRetiring) a.onAppRequired('createSession', err.message, { retry: HostRetiring.RETRY })
      throw err
    }
  }

  /**
   * **The github dep, with its writes marked** (MCP P2-B). `github-pr-create` and `github-ci-rerun`
   * act on GitHub and commit nothing, so without a mark here their receipt is never kept and a keyed
   * retry opens a second pull request or reruns CI again. Marked **before** the call, as the `act`
   * funnel marks: a push or a gh call that failed part way may still have landed. The writes are
   * `createPr` (a push, then `gh pr create`) and a `gh run rerun` through the runner; every other
   * member and runner call only reads.
   */
  const github = a.github && {
    ...a.github,
    run: (args: string[], cwd: string) => {
      if (args[0] === 'run' && args[1] === 'rerun') a.onEffect?.()
      return a.github!.run(args, cwd)
    },
    createPr: (req: Parameters<NonNullable<OrchServerDeps['github']>['createPr']>[0]) => {
      a.onEffect?.()
      return a.github!.createPr(req)
    }
  }

  /** HOST_RESOLVES: the Host's own resolver when no app is attached or the Host drives, else the app,
   *  and the Host again when that app cannot be asked. A failure is thrown as it is, never flagged:
   *  the command layer swallows it (see HOST_RESOLVES). */
  const hostResolves = (name: (typeof HOST_RESOLVES)[number]) => {
    const fallback = forward(name, false)
    return async (cwd: string): Promise<unknown> => {
      const local = a.resolveProjectRoot
      if (!local) return fallback(cwd)
      if (!a.hasApp() || a.drive?.owns()) return local(cwd)
      try {
        return await act(name, [cwd])
      } catch (err) {
        if (!(err instanceof AppUnreachable)) throw err
        a.log(`${name} answered by the Host (${err.message})`)
        return local(cwd)
      }
    }
  }

  /** HOST_TRACKS: the Host's own work units while they are the writer, asked once per dependency call; null otherwise. */
  const writingUnits = () => {
    const w = a.workUnits
    return w && w.isWriter() ? w : null
  }
  const forwardTracking = forward('trackingEnabled', true)
  const trackingEnabled = async (): Promise<unknown> => {
    const w = writingUnits()
    if (!w) return forwardTracking()
    try {
      return await w.trackingEnabled()
    } catch (err) {
      if (err instanceof RepairNeeded) a.onAppRequired('trackingEnabled', err.message, { repair: err.file })
      throw err
    }
  }
  /** One `sessionTasks.*` method on HOST_TRACKS' route. Marked once it acted, or once it threw (it may
   *  have been past its write), and never over an `{ ok: false }`, which the collector answers before
   *  it changes anything — as `repairOnce` is marked. */
  const hostTracks = (method: 'start' | 'complete' | 'cancel') => {
    const fallback = forward(`sessionTasks.${method}`, true)
    return async (...args: unknown[]): Promise<unknown> => {
      const w = writingUnits()
      if (!w) return fallback(...args)
      let result: unknown
      try {
        result = await (w.sessionTasks[method] as (...xs: unknown[]) => Promise<unknown>)(...args)
      } catch (err) {
        if (EFFECTFUL.sessionTasks) a.onEffect?.()
        throw err
      }
      if (EFFECTFUL.sessionTasks && (result as { ok?: unknown } | null)?.ok !== false) a.onEffect?.()
      return result
    }
  }

  const remote = Object.fromEntries(
    REMOTE.map((name) => {
      if (name === 'trackingEnabled') return [name, trackingEnabled]
      if (name === 'makeRunWorktree') {
        const make = hostLocal(name)
        return [
          name,
          async (...args: unknown[]): Promise<unknown> => {
            const made = await make(...args)
            if (typeof made === 'string') madeHere.add(made)
            return made
          }
        ]
      }
      if ((HOST_LOCAL as readonly string[]).includes(name)) return [name, hostLocal(name as HostLocalName)]
      if ((HOST_RESOLVES as readonly string[]).includes(name))
        return [name, hostResolves(name as (typeof HOST_RESOLVES)[number])]
      if ((FIRE_AND_FORGET as readonly string[]).includes(name)) return [name, forgetful(name)]
      if ((HOST_RECOVERS as readonly string[]).includes(name)) {
        const forget = forgetful(name)
        return [
          name,
          (lost: { dispatchId: string }): void => {
            let mine = false
            try {
              mine = a.recovery?.owns() === true
              if (mine) a.recovery?.lost(lost.dispatchId)
            } catch (err) {
              a.log(`onDispatchLost: the Host's recovery failed: ${String(err)}`)
            }
            if (!mine) forget(lost)
          }
        ]
      }
      if ((HOST_ROLLS as readonly string[]).includes(name)) {
        const forget = forgetful(name)
        return [
          name,
          (sessionId: string): void => {
            try {
              a.rolling?.unregister(sessionId)
            } catch (err) {
              a.log(`unregisterRolling: the Host's chain could not be disposed: ${String(err)}`)
            }
            forget(sessionId)
          }
        ]
      }
      if ((HOST_DRIVES as readonly string[]).includes(name)) return [name, hostDrives(name as HostDrivesName)]
      if (name === 'chatPending') return [name, hostPending]
      if (name === 'chatTurn') return [name, hostTurn]
      if (name in DEGRADES) return [name, degrading(name, DEGRADES[name as keyof typeof DEGRADES])]
      if (name === 'chatPrompts') return [name, chatPrompts]
      if (name === 'chatAnswer') return [name, chatAnswer]
      if (name === 'listAccounts') return [name, localWhenAbsent(name, a.readAccounts)]
      if (name === 'listRunConfigs') return [name, localWhenAbsent(name, a.readRunConfigs)]
      if ((HOST_WHEN_ABSENT as readonly string[]).includes(name))
        return [name, hostWhenAbsent(name as (typeof HOST_WHEN_ABSENT)[number])]
      return [name, forward(name, (PROPAGATES as readonly string[]).includes(name))]
    })
  )
  // The dotted names (NESTED). Built as real objects because that is the shape the command layer
  // checks before it calls — `if (!deps.sessionTasks) return conflict(...)` — so an object whose
  // methods happen to travel is what keeps those guards reading the way they always did.
  const nested = Object.fromEntries(
    Object.entries(NESTED).map(([group, methods]) => [
      group,
      Object.fromEntries(
        (methods as readonly string[]).map((m) => [
          m,
          group === 'sessionTasks' ? hostTracks(m as 'start' | 'complete' | 'cancel') : forward(`${group}.${m}`, true)
        ])
      )
    ])
  )
  /** HOST_LOCAL's `startCoordinator`, built above with the rest: an account coordinator's start, as before. */
  const startAccountCoordinator = remote.startCoordinator as (s: CoordinatorStart) => Promise<{ sessionId: string }>
  /**
   * **A Run's coordinator** (release step 2): an account's goes the way it always did (HOST_LOCAL, the spawner, marked
   * once by `hostLocal`), and a registered Antigravity or OpenCode agent's is opened by this Host's agent terminals, never
   * asked of an app, which has none. Its start is marked once a session runs, by the `agentTerminals` wrapper above: one
   * mark per start, as the account's. A Host with no agent terminals, or no specs folder (one started without the astera
   * command, whose coordinator could run nothing), refuses it before anything is written.
   */
  const startCoordinator = async (s: CoordinatorStart): Promise<{ sessionId: string; afterAttach?: () => Promise<void> }> => {
    if (s.agentId === undefined) return startAccountCoordinator(s)
    // An agent runs outside any sandbox: a start that asks for one is refused, never run without it
    if ((s as { sandbox?: unknown }).sandbox !== undefined) throw new Error('an agent coordinator never starts in a sandbox')
    // A registered agent that coordinates from a chat (chat coordinator): the Host's ACP manager opens it, marked once it exists
    if (s.kind === 'chat') {
      const manager = a.acpSessionManager
      if (!manager || a.chatCoordinators !== true) throw new Error('this Astera Host cannot start a chat coordinator')
      // Hidden after its Job was made: refused as a terminal coordinator is (host/agentTerminals.ts), before any process starts
      if ((await a.agents?.registrationHidden?.(s.agentId)) === true) throw new Error(`${s.agentId} is hidden, so it cannot coordinate a Run`)
      // A chat with no tools coordinates nothing: refused as a terminal coordinator with no way to run `astera` is
      if (a.chatToolsAvailable?.() === false) throw new Error(`${s.agentId} cannot coordinate from a chat: Astera cannot hand its tools to a chat here`)
      // A create that leaves a session behind is marked even when it failed, as the acpSessions wrapper marks it
      const create: typeof manager.create = async (o, c) => {
        const before = new Set(manager.rows().map((r) => r.id))
        try {
          const row = await manager.create(o, c)
          a.onEffect?.()
          return row
        } catch (err) {
          if (manager.rows().some((r) => !before.has(r.id))) a.onEffect?.()
          throw err
        }
      }
      // The chat is opened here and briefed by `afterAttach`, which the command layer calls once the Run's slot holds it
      return await startChatCoordinator(
        { acp: { create, send: (id, text) => manager.send(id, text), subscribe: (cb) => manager.subscribe(cb), record: (id) => manager.record(id) }, log: a.log, arm: (id) => a.onChatCoordinator?.(id) },
        { runId: s.runId, cwd: s.cwd, agentId: s.agentId, brief: s.brief }
      )
    }
    if (!agentTerminals || a.specsDir === undefined)
      throw new Error('this Astera Host cannot start an agent coordinator: it was started without the astera command')
    return startAgentCoordinator({ specsDir: a.specsDir, terminals: agentTerminals, log: a.log }, { runId: s.runId, cwd: s.cwd, agentId: s.agentId, brief: s.brief, ...(s.limitResume !== undefined ? { limitResume: s.limitResume } : {}) })
  }

  return {
    getState: a.getState,
    setState: a.setState,
    now: a.now,
    log: a.log,
    runningSessions: a.runningSessions,
    appVersion: a.appVersion,
    backup: a.backup,
    listSessions: own('listSessions'),
    readSession: own('readSession'),
    sendSession,
    readChat: own('readChat'),
    ...(a.sessions.sessionTurn ? { sessionTurn: own('sessionTurn') } : {}),
    discardRunWorktree,
    stopCoordinator,
    ...(a.dispatchTask ? { dispatchTask } : {}),
    ...(a.startRemoteWork ? { startRemoteWork: a.startRemoteWork } : {}),
    ...(a.computers ? { computers: a.computers } : {}),
    ...(a.gateFigures ? { gateFigures: a.gateFigures } : {}),
    ...(a.shortNote ? { shortNote: a.shortNote } : {}),
    ...(a.createSession ? { createSession } : {}),
    ...(a.noteSessionStarter ? { noteSessionStarter: a.noteSessionStarter } : {}),
    ...(a.sessionSandboxed ? { sessionSandboxed: a.sessionSandboxed } : {}),
    ...(a.blockedSessions ? { blockedSessions: a.blockedSessions } : {}),
    ...(a.journalTimeline ? { journalTimeline: a.journalTimeline } : {}),
    ...(github ? { github } : {}),
    ...(a.readUnderstanding ? { readUnderstanding: a.readUnderstanding } : {}),
    ...(a.readAgentProfiles ? { readAgentProfiles: a.readAgentProfiles } : {}),
    ...(a.modelProfiles ? { modelProfiles: a.modelProfiles } : {}),
    ...(a.reviewerSettings ? { reviewerSettings: a.reviewerSettings } : {}),
    ...(a.appWideYolo ? { appWideYolo: a.appWideYolo } : {}),
    ...(a.changes ? { changes: a.changes } : {}),
    // A write marks its effect once the file is written, so a keyed retry replays it (request receipts design §3); a
    // refused write wrote nothing, and the reads leave nothing
    ...(a.files ? { files: filesMarked(a.files, () => a.onEffect?.()) } : {}),
    ...(a.readExternalLog ? { readExternalLog: a.readExternalLog } : {}),
    ...(a.auditWrites ? { auditWrites: a.auditWrites } : {}),
    ...(a.resultFiles ? { resultFiles: a.resultFiles } : {}),
    ...(a.jobSources ? { jobSources: a.jobSources } : {}),
    ...(a.pluginTools ? { pluginTools: a.pluginTools } : {}),
    ...(a.completionChecks ? { completionChecks: a.completionChecks } : {}),
    ...(a.spentTokens ? { spentTokens: a.spentTokens } : {}),
    ...(a.agents ? { agents: a.agents } : {}),
    ...(acpSessions ? { acpSessions } : {}),
    ...(agentTerminals ? { agentTerminals } : {}),
    ...(serverShells ? { serverShells } : {}),
    ...(serverGit ? { serverGit } : {}),
    ...(a.lspChanged ? { lspChanged: a.lspChanged } : {}),
    ...(a.agentInput
      ? {
          agentInput: {
            deliver: async (id: string, text: string, by: AgentInputBy) => {
              const r = await a.agentInput!.deliver(id, text, by)
              if (r.ok) a.onEffect?.()
              return r
            }
          }
        }
      : {}),
    ...(a.attachmentsDir ? { attachmentsDir: a.attachmentsDir } : {}),
    canStartAgentCoordinator: agentTerminals !== undefined && a.specsDir !== undefined,
    canStartChatCoordinator: a.chatCoordinators === true,
    ...(a.mcpAccess ? { mcpAccess: a.mcpAccess } : {}),
    ...(a.checkWaits
      ? {
          enterCheckWait: (runId: string, sessionId: string) => a.checkWaits!.enter(runId, sessionId),
          coordinatorIdle: (runId: string, sessionId: string) => a.checkWaits!.parked(runId, sessionId)
        }
      : {}),
    ...remote,
    startCoordinator,
    ...nested
  } as unknown as OrchServerDeps
}
