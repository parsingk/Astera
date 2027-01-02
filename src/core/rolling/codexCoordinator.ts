// The codex account rolling coordinator. Limit detection → rollout copy → kill → `codex resume <id>
// "<prompt>"` on the next account. The skeleton is the same as the claude coordinator (claudeCoordinator.ts) but
// it is far shorter because none of the statusLine-specific problems (a stale snapshot, readiness
// polling, auto-accepting trust) apply. Every side effect is injected through deps — it does not depend
// on electron, so it is verified with vitest. The app's wiring is in src/main/index.ts; the Host's in
// src/host/rolling.ts (S6).
import type {
  Account,
  Attention,
  ResumeStrategy,
  RollStateEvent,
  SessionInfo,
  SessionKind
} from '../types'
import type { RollConfig } from './config'
import { RollCycle } from './cycle'
import {
  laterBlock,
  pickAvailable,
  planRetry,
  type BlockRecord,
  type RetryState
} from './retry'
import { BlockRegistry } from './blockRegistry'
import { sanitizeResumePrompt } from '../sessions/commands'
import { sessionKindOf } from '../sessions/kind'
import { copyTranscript } from './transcript'
import { codexHistoryStrategy } from '../history/strategies/codex'
import { findRollout } from './codexLocate'
import { hasOwnerReader, rolloutOwnerCheck, type RolloutOwnerCheck, type RolloutOwnerSource, type RolloutOwnership } from './rolloutOwner'
import {
  CodexLimitScanner,
  CodexModelChoiceScanner,
  CodexRolloutTail,
  limitReached,
  maxedOut,
  priorBlockAt,
  priorLimitVerdict,
  rolloutSize,
  worstResetAt,
  type CodexLimitState
} from './codexSignal'
import { t, type Lang, type Message } from '../i18n'
import { rollRefusalMessage } from '../sandbox/unavailable'
import { ROLL_SNAPSHOT_VERSION, snapshotKey, type RollSnapshot, type RollRespawnExtra } from './snapshot'
import { untilEnter, type Asks } from '../sessions/sessionDriver'

const TICK_MS = 15_000 // how often state is refreshed and the fallback trigger checked (mirrors claudeCoordinator.ts)
const LOCATE_POLL_MS = 1_000 // how often we poll to map the rollout
const LOCATE_TIMEOUT_MS = 60_000 // the deadline for giving up on mapping — after this the chain has rolling disabled
const FALLBACK_SILENCE_MS = 30_000 // the fallback verdict ③: 100% plus this long with no output
const ENTER_DELAY_MS = 150 // the gap between the choice number and Enter (same as claudeCoordinator.ts)
const HEALTHY_MS = 60_000 // no limit detected for this long after a switch → reset the consecutive block count

/** Which grounds the limit verdict fired on — a log label. `errorInfo` is the one that actually fires
 *  on codex 0.14x (usage_limit_exceeded); `reachedType` has never been observed non-null, so seeing it
 *  in the log would itself be news. `priorBlock` is the reopened-conversation case: the session has no
 *  snapshot of its own and the block came out of the rollout it attached to (measured 2026-08-27, three
 *  resumes of one conversation). Recording it separately is what keeps the next person from reading a
 *  structured hit as the file's own record. */
type LimitReason =
  | 'reachedType'
  | 'errorInfo'
  | 'maxed+silent'
  | 'priorBlock'
  | 'force'

export interface CodexRollingDeps {
  spawn(opts: {
    account: Account
    cwd: string
    /** Which kind of session to respawn — the chain's own kind, unchanged by the roll. The wiring
     *  routes a `'chat'` spawn to the chat manager and everything else to the pty one (index.ts), so
     *  this coordinator never has to know either manager. Absent means the pty spawn, which is what
     *  every caller that predates chat chains means. */
    kind?: SessionKind
    resumeSessionId?: string
    resumePrompt?: string
    /** 백지 재개(Smart Resume)로 새 세션을 띄울 때 실을 첫 프롬프트. `resumePrompt` 와 달리
     *  `resumeSessionId` 없이도 CLI 인자로 실린다 — `resumePrompt` 는 `codex resume <id>` 뒤에만
     *  붙는 인자라서(core/sessions/commands.ts 의 buildCodexCommand) resumeSessionId 가 없으면
     *  조용히 버려진다. orchestration 이 새 Job 워커를 띄울 때 첫 프롬프트를 싣는 것과 같은 경로
     *  (initialPrompt)를 백지 재개에도 그대로 쓴다. */
    initialPrompt?: string
    /** The user's carry-on prompt as they typed it (empty/undefined means the default). Carried onto
     *  every roll so the respawned session's note keeps it — without it a restart re-registers the
     *  chain with the UI-language default. This is `liveInfo.rollPrompt`, not `chain.prompt`: the
     *  latter has the default already resolved, and writing a resolved default into the note pins the
     *  language it was resolved in. */
    rollPrompt?: string
    rollAccountIds?: string[]
    slackNotify?: boolean
    bypassPermissions?: boolean
    /** 탭 이름. 롤은 같은 작업이 계정만 바꿔 이어지는 것이라 사람이 붙인 이름을 넘겨준다 —
     *  넘기지 않으면 spawn 이 폴더 이름으로 되돌린다 */
    title?: string
    /** Chat only: the model the person picked and how hard it thinks (claudeCoordinator.ts's own fields). A thread that is
     *  resumed keeps its model by itself; the new one of a Smart Resume has only this. */
    model?: string | null
    effort?: string | null
    /** astera CLI 환경. 배선이 넘긴다 — 없으면 세션은 CLI 없이 뜬다 */
    orchEnv?: { cliPath: string; skillsPath: string; profileDir: string }
    /** design F5 fix round 1 (Important 3, the roll-inheritance fix): start the respawned process
     *  with the toolchain bypass already applied, because the chain being rolled had already been
     *  granted it (claudeCoordinator.ts's own field, same contract). `bypassSignal` is not threaded through
     *  here either, for the same reason claudeCoordinator.ts's own comment gives: the wiring's `spawn` callback
     *  computes it itself from `core.bypassSignalFor`. */
    startWithBypass?: boolean
    /** Who started the chain (SessionInfo.startedBy), kept by every roll: the respawned session is the same work, so an
     *  agent's stays an agent's and its tab still closes when it ends. */
    startedBy?: 'agent'
    /** The agent profile the chain was started from (SessionInfo.agentProfileId), kept by every roll
     *  (claudeCoordinator.ts's own field, same contract). */
    agentProfileId?: string
    /** The chain runs in its CLI's sandbox (SessionInfo.sandboxed), kept by every roll (claudeCoordinator.ts's own field,
     *  same contract). */
    sandbox?: boolean
    /** Extra keys for the new pty's note (S6 R6) — `rolledFrom` and the chain's snapshot on its new
     *  account. The manager merges them into `meta.restore` under its own keys. */
    restoreExtra?: RollRespawnExtra
  }): SessionInfo
  /** Everything a respawn needs that can wait or refuse, done while the old session still lives (S6 R5).
   *  A rejection aborts the roll before the kill and reschedules it. Absent: nothing to prepare.
   *  `agentProfileId` and `sandbox` are the chain's own (claudeCoordinator.ts's own dep, same contract). `kind` is
   *  `'chat'` for a chat chain, whose respawn is an app-server (its sandbox needs no `--no-daemon`), and absent otherwise. */
  prepareSpawn?(account: Account, cwd: string, agentProfileId?: string, sandbox?: boolean, kind?: 'chat'): Promise<void>
  kill(sessionId: string): void
  /** Writes into a live session's PTY. Used only to dismiss the model-switch prompt (answerModelChoice). */
  write(sessionId: string, data: string): void
  /** Whether that session asks a person something now (sessions/sessionDriver.ts Asks): a carry-on line is not typed into
   *  it, and the resume is looked at again in a tick. Absent: the line is typed. */
  asks?: Asks
  /** Tells the person, in the live session's tab, why a roll is waiting when its respawn would start without the sandbox
   *  the chain runs in (sandbox design §6, E5), such as an account whose Windows sandbox is not set up: `reason` is the
   *  catalog message, and the wiring words it for the session's kind (a terminal's `[Astera]` line as output, never as
   *  the person's input; a chat's notice). Absent: the reason is only logged. */
  tell?(sessionId: string, reason: Message): void
  getAccount(id: string): Account | null
  send(channel: 'session:rolled' | 'session:rollState', payload: unknown): void
  log(message: string): void
  lang: () => Lang // taken as a getter rather than a value so the latest language is used even after setLang
  /** Block records shared with every other rolling chain, in both coordinators (SPEC §11.2/6).
   *
   *  **The wiring passes one instance to both.** That is the whole point: three workers rolling through
   *  the same accounts used to each rediscover every block themselves, wasting a kill+respawn per
   *  worker per account. It is **required, not optional**, because an optional field can be dropped
   *  from the wiring without a single test failing — and the failure mode is this feature silently
   *  reverting to per-chain isolation. The same reasoning made rollAccountIds required. */
  blocks: BlockRegistry
  persistConfig?: (codexSessionId: string, config: RollConfig) => void
  /** Job Continuity: the provider's own session id, the moment it is first learned for a live session
   *  and again when it changes (a respawn). Optional — without the feature nothing listens. */
  onNativeSession?: (sessionId: string, nativeSessionId: string) => void
  copy?: (src: string, dest: string) => Promise<void> // for test injection — defaults to copyTranscript
  /** The rollout's byte size, `null` when it cannot be read. Injected the same way `copy` is, and for
   *  the same reason: the default is the real thing (rolloutSize). The in-place resume deadline is the
   *  only caller — see settleInPlace. */
  rolloutSize?: (filePath: string) => Promise<number | null>
  now?: () => number
  /** 롤로 띄우는 세션에 실을 astera CLI 환경.
   *
   *  **왜 dep 이고 왜 getter 인가.** 롤링 코디네이터는 `ipc.ts` 의 `spawnSession` 을 우회해
   *  `core.sessions.spawn` 을 직접 부른다(index.ts 의 배선). 그 우회로에는 `ASTERA_CLI`·`ASTERA_PROFILE_DIR`·
   *  `ASTERA_SKILLS` 와 PATH 주입이 붙지 않아서, **롤 뒤의 워커는 `astera` 로 아무것도 보고할 수
   *  없었다** — 조용히 끝나지 않는 Task 가 된다. `ipc.ts` 의 그 함수를 그대로 넘길 수는 없다: 그것이
   *  롤링 등록까지 하므로 재귀한다. 그래서 값만 따로 받는다.
   *
   *  getter 인 이유는 값이 앱 수명 중간에 생기기 때문이다 — 오케스트레이션 서버는 앱이 뜬 뒤에
   *  서고, 롤링 코디네이터는 그보다 먼저 만들어진다.
   *
   *  주입되지 않으면 아무것도 실리지 않는다(기존 동작) — now?/log? 와 같은 관례다. */
  orchEnv?(): { cliPath: string; skillsPath: string; profileDir: string } | undefined
  /** 재개 직전에 쓸 프롬프트를 물어본다. claudeCoordinator.ts 의 같은 필드와 동일한 계약 — `chain.prompt` 가
   *  register 시점에 고정되는 정적 값이라서 필요하다.
   *
   *  **sessionId 로 열린 Job Dispatch 를 찾으면 그 packet 을 돌린다. 못 찾으면(사용자 탭 세션)
   *  `tabFallback` 이 참일 때만 탭 브리핑으로 저하하고, 거짓이면 곧바로 `null` 이다.** `null` 이면
   *  `chain.prompt` 를 그대로 쓴다. codex 는 이 프롬프트를 spawn 인자로 넘기므로 **kill·spawn
   *  전에** 물어야 한다(roll() 의 호출 자리 참고). 구현은 `core/orchestration/exec/resumePacket.ts`.
   *
   *  **이 코디네이터는 두 모양을 다 묻는다.** 계정이 바뀌는 재개는 kill 하고 `--resume` 으로 다시
   *  띄우므로 'handover' 이고(roll), 같은 계정으로 이어가는 재개는 세션을 살려 두므로 'update' 다
   *  (resumeInPlace). 가르는 기준은 `SPEC §11.5` 하나 — 그 경로가 `--resume` 을 부르는가다.
   *
   *  **`tabFallback` 은 `resumeStrategy() === 'smart'` 를 그대로 옮긴 값이다(roll() 의 호출 자리,
   *  F3).** codex 쪽은 이 dep 을 롤당 한 번만 묻고 그 결과를 백지 여부 판정과 `--resume` 프롬프트
   *  양쪽에 그대로 쓴다 — claude 쪽처럼 두 자리에서 따로 묻지 않는다. 강도가 'smart' 가 아니면
   *  애초에 백지 재개 후보가 될 수 없으므로 탭 브리핑을 시도할 이유가 없고, 시도했다가는 그 결과가
   *  고스란히 `--resume` 프롬프트 자리로 흘러가 탭 세션의 `chain.prompt` 를 지운다. */
  resumeText?(sessionId: string, form: 'handover' | 'update', tabFallback: boolean): Promise<string | null>
  /** 한도에 걸린 세션을 어떻게 이어갈지 — Task 1 의 설정값. **getter 로 받는다** — `orchEnv?` 와
   *  같은 이유다: 값이 설정 화면에서 앱 수명 중간에 바뀌고, 이 코디네이터는 그 값이 존재하기 전에
   *  만들어진다. 주입되지 않으면 `'original'`(기존 동작)로 본다.
   *
   *  `'smart'` 라고 곧바로 백지 재개가 되는 것은 아니다 — `resumeText` 가 브리핑을 만들어 줄 때만
   *  적용된다(계획의 지배 제약: 브리핑을 못 만들면 백지 재개를 하지 않는다). `roll()` 을 보라. */
  resumeStrategy?(): ResumeStrategy
  /** Is this account logged in right now. Optional: without it a chain behaves exactly as it did before
   *  this was added — every account is treated as usable and only block records steer the choice. The
   *  wiring passes `core.accounts.loginStatus`, the same verdict the account panel and the resume dialog
   *  show (spec §15.2). It is asked on the tick rather than on the limit path: it is a file read per
   *  account, and a filter that is one tick stale is worth more than a file read inside a limit verdict. */
  loginStatus?: (accountId: string) => Promise<boolean>
  /** design F5 fix round 1 (Important 3): whether the session being rolled away from had already
   *  been granted the toolchain bypass — claudeCoordinator.ts's own dep, same contract ("read before the kill,
   *  not after": the manager drops the session together with its process). Optional so a wiring that
   *  predates this behaves exactly as before (no bypass ever inherited). */
  bypassedOf?(sessionId: string): boolean
  /** The model the person picked in this chat and how hard it thinks, or null: claudeCoordinator.ts's own deps, same
   *  contract, read before the kill. */
  chosenModelOf?(sessionId: string): string | null
  chosenEffortOf?(sessionId: string): string | null
  /** Where a chain's snapshot goes (S6 R4, design §3A.2) — the claude side's dep of the same name, same
   *  contract: written into the session's pty note so another process can `restore` the chain rather
   *  than start it from zero, and only when something a restore reads changed. Optional. */
  snapshot?(sessionId: string, snap: RollSnapshot): void
  /** Whether this process may act on this session's chain right now (S6 R1) — the claude side's dep of
   *  the same name, same contract: a quiet chain still reads its rollout and learns identity (R27), and
   *  takes no action (no roll, gated inside roll() at entry and right before the kill, R26; no wait
   *  resume; no typing; no recorded block). A roll already past its kill finishes. Absent: always true. */
  mayAct?(sessionId: string): boolean
  /** Whose codex holds a rollout open (rolloutOwner.ts, Task D): the session's pty process (`pidOf`, null for a chat
   *  session) and this platform's reader. Given, the locate maps a rollout only when that process
   *  or one under it holds it, as the rollout watcher does. Absent, or no pid, folder and time decide as before. */
  rolloutOwner?: RolloutOwnerSource
}

interface Chain {
  accountIds: string[]
  prompt: string
  cycle: RollCycle
  /** Whether this chain's session is a pty or a chat session. Read at registration (sessionKindOf)
   *  and carried for the chain's whole life: a roll respawns the same kind, so the field is never
   *  recomputed from the session the roll just created. */
  kind: SessionKind
  liveId: string
  liveInfo: SessionInfo
  cwd: string
  codexSessionId: string | null // the rollout's session_id — the same throughout the relay
  rolloutPath: string | null
  tail: CodexRolloutTail | null
  state: CodexLimitState | null // the last rate_limits read
  /** The block this conversation already had on record when we attached, or null when it records none.
   *  Only consulted while `state` is still null — see priorLimitVerdict. `undefined` means the answer
   *  has not arrived yet, and is deliberately distinct from null: reading "not yet known" as "no block
   *  on record" would let a phrase fire without the evidence that decides whether it is a replay.
   *  Only register()'s resume branch ever fills it — attachRollout clears it back to undefined for all
   *  three of its callers, and that comment is where the reasons are. */
  priorReset: { at: number; weekly: boolean } | null | undefined
  /** Whether the file has been asked at all. It exists for the log: "the answer has not arrived yet"
   *  and "there was never a question" both leave priorReset undefined, and the first is the line the
   *  incident log of 2026-08-27 was full of, indistinguishable from an ordinary missing snapshot (why). */
  priorAsked: boolean
  /** Whether this chain was adopted from the Host and therefore never asked the file what block the
   *  conversation was already under — the state behind the 'adopted' banner. It is exactly the window
   *  in which a chain that came back blocked cannot roll, and it closes on the first rate_limits
   *  record this session writes for itself, which is the same moment `state` stops being null and the
   *  ordinary verdicts take over. */
  adoptedUnjudged: boolean
  scanner: CodexLimitScanner // detects the limit phrase in PTY output (corrects for chunk boundaries)
  modelChoice: CodexModelChoiceScanner // detects codex's approaching-limit model-switch prompt in the same stream
  textHit: boolean // whether the limit phrase was seen in this window — read only by judgedByPriorBlock and the ignored-phrase log now that the phrase-only verdict is retired
  unmappedWarned: boolean // whether the rollout-unmapped skip has already been logged (suppresses repeats of the same line)
  preemptWarned: boolean // whether the preemption has already been logged — keeps it from piling up on every 1-second poll
  /** The sandbox refusal last written into the tab (tellSandboxRefusal), cleared once a roll gets through. */
  sandboxRefusalTold?: string
  lastOutputAt: number
  rolling: boolean
  /** Between the roll's own kill and the re-key: an exit then is the roll's (audit RL-1). */
  killing?: boolean
  /** The session exited while a roll ran, not by the roll's kill: the roll ends the chain (audit RL-1). */
  exitedMidRoll?: boolean
  locateTimer: ReturnType<typeof setTimeout> | null
  /** When a spawn that has to look for its rollout started (a fresh spawn or a blank-slate roll), until
   *  that rollout is found (S6 Task 12 carry C-b, LP-4): written into the snapshot while rolloutPath is
   *  null, so a restore can look for that file. */
  locateSince: number | null
  waitTimer: ReturnType<typeof setTimeout> | null
  healthyTimer: ReturnType<typeof setTimeout> | null
  disposed: boolean
  recovery: (BlockRecord | null)[]
  /** Accounts of this chain that answered "not logged in" on the most recent refresh. Per-chain on
   *  purpose — a login is a fact about this machine's account folder, not a usage verdict to broadcast
   *  through the shared BlockRegistry, and every chain learns it from the same source on its own tick. */
  loggedOut: Set<string>
  /** The in-flight latch of refreshLoginState. One round at a time per chain: the probes are I/O and the
   *  tick is 15 seconds, so two overlapping rounds could resolve out of order and leave the older
   *  verdict standing. */
  loginRefreshing: boolean
  // Whether an in-place resume was already used for this blocked episode. The health declaration
  // releases it — the 60-second post-switch timer for a pty chain, a clean completed turn consumed on
  // the tick for a chat chain (spec §14.6) — as does a successful in-place settle (settleInPlace).
  inPlaceUsed: boolean
  // The state-publication generation counter, incremented on every pushState. The deferred 'none' of
  // resumeInPlace (after its Enter wait) captures the generation at scheduling time; on firing it
  // publishes only if the generation is unchanged, and skips as stale if a 'waiting' or 'switching'
  // has published something more recent in the meantime. Same mechanism and same reason as the claude
  // side (claudeCoordinator.ts) — codex got its first deferred publish with the in-place resume.
  stateSeq: number
  // The last lasting rollState payload pushState published — null once it was 'none' (or nothing has
  // published yet). Read back by stateOf for a renderer that mounts after the push already happened.
  lastState: RollStateEvent | null
  // A chat chain's health evidence (spec §14.6) — the pair of flags onChatStatus keeps and the tick
  // consumes. chatTurnDone: a turn ended and no limit landed during it, so the account took the work;
  // the tick clears it and declares health once its own limit verdicts have come up empty.
  // chatLimitInTurn: a limit was judged inside the turn that is running now, which disqualifies its
  // completion as evidence. Both are meaningless for a pty chain, which still declares health off the
  // 60-second timer roll() arms.
  chatTurnDone: boolean
  chatLimitInTurn: boolean
  // The previous status onChatStatus saw, so chatLimitInTurn is cleared on the idle→non-idle **edge**
  // rather than on every non-idle status (Ruling 4d-6). A permission card opening mid-turn reports
  // 'waiting' and then 'working' again without the turn ever having ended (adapterCore.ts's
  // dropRequest); clearing on each of those wiped a disqualification the rollout tail had already
  // recorded, and the 'idle' that closed that same turn then counted as health.
  chatPrevStatus: Attention
  // Whether this chain has already spent its **shared** registry clear on the account it is sitting on
  // (Ruling 4d-7). A chat chain declares health off every clean turn, so without a latch the valve
  // blockRegistry.clear documents as "armed once per arrival" would fire for the chain's whole life and
  // erase every record another chain ever wrote about the account. It is reset at every arrival — a
  // roll, and an in-place resume — and read only at the tick's chat consumption site, so the pty timer
  // path is untouched. The per-chain half of a health declaration still runs on every clean turn.
  chatValveSpent: boolean
  // The wait armWait armed, for the snapshot (S6 R4) — null whenever no wait is armed.
  waitPlan: RollSnapshot['wait']
  // A roll held while another process holds the pty (S6 R26, requeueRoll). Its own timer, not waitTimer:
  // the tick skips a waiting chain, and a held one must go on reading its tails (R27).
  heldTimer: ReturnType<typeof setTimeout> | null
  // snapshotKey of the last snapshot written, so an unchanged chain is not written again on every tick.
  snapKey: string
}

/** Extracts just the part of a Chain the retry verdict needs (the input of core/rolling/retry.ts).
 *
 *  The recovery array is the chain's own record **merged with what other chains found** — a block on
 *  an account is a fact about the account, so a chain that has not hit it yet should still skip it
 *  (SPEC §11.2/6). laterBlock keeps whichever side justifies the longer block. `chain.recovery` is left
 *  untouched: it still answers the per-chain question this coordinator asks it.
 *
 *  **This feeds planRetry as well as pickAvailable, and that is the expensive half.** planRetry walks
 *  every index including currentIndex, so a record another chain wrote about the account this chain is
 *  sitting on does not only steer this chain away from an account — it can extend and relabel this
 *  chain's own wait on the account it currently holds (measured on the claude side, same merge: a
 *  single-account chain whose own evidence said "session window resets in 2 minutes" published
 *  t0+3min/session alone and t0+61min/weekly once another chain had recorded that account
 *  weekly-exhausted first; a real weekly reset is days). That is correct when the record is right — a
 *  weekly-exhausted account is unusable whatever its session window says — and it is where a wrong
 *  record costs the most: the chain is now waiting rather than arriving, and only an arrival arms the
 *  healthy timer that would tear the record up (blockRegistry.clear).
 *
 *  The merge also carries login state: a logged-out account (chain.loggedOut) is folded in as a
 *  BlockRecord with `at: null` — unusable now, reset time unknown — exactly like a block record whose
 *  reset could not be parsed (spec §15.2). */
const retryState = (chain: Chain, blocks: BlockRegistry, now: number): RetryState => ({
  accountIds: chain.accountIds,
  currentIndex: chain.cycle.currentIndex,
  recovery: chain.accountIds.map((id, i) =>
    laterBlock(
      laterBlock(chain.recovery[i] ?? null, blocks.get(id, now)),
      // A logged-out account is unusable now with no known reset — exactly what an `at: null` record
      // means to this layer, so `retry.ts` needs no new concept (spec §15.2). `pickAvailable` skips it;
      // `planRetry` reads it as now + RETRY_FALLBACK_MS, which is the re-check cadence we want: if the
      // person logs back in, the next tick drops the id and the account is a candidate again — the next
      // tick **including while this chain is waiting**, since tick() refreshes login state before it
      // skips a chain whose wait is armed (ruling 4e-3). Were that not so, this sentence would be false
      // for exactly the chain that most needs it: one sitting in the logged-out reschedule loop.
      chain.loggedOut.has(id) ? { at: null, weekly: false, since: now } : null
    )
  )
})

export class CodexRollingCoordinator {
  private chains = new Map<string, Chain>() // liveId → chain
  private ticker: ReturnType<typeof setInterval> | null = null
  private readonly copy: (src: string, dest: string) => Promise<void>
  private readonly rolloutSize: (filePath: string) => Promise<number | null>
  private readonly now: () => number
  private readonly resumeStrategy: () => ResumeStrategy
  private readonly owner: RolloutOwnerCheck | null

  constructor(private deps: CodexRollingDeps) {
    this.copy = deps.copy ?? copyTranscript
    this.rolloutSize = deps.rolloutSize ?? rolloutSize
    this.now = deps.now ?? Date.now
    this.resumeStrategy = deps.resumeStrategy ?? (() => 'original')
    this.owner = deps.rolloutOwner ? rolloutOwnerCheck({ read: deps.rolloutOwner.read, log: deps.log, now: this.now }) : null
    // Review Minor 5: a wiring that dropped its owner source went back to folder and time without a word
    if (!deps.rolloutOwner && hasOwnerReader(process.platform))
      deps.log('codex rollout owner is not wired: this coordinator locates a rollout by folder and time alone')
  }

  /** The owner question for a session, when its process is known; undefined keeps folder and time alone. */
  private ownerFor(sessionId: string): ((file: string) => Promise<RolloutOwnership>) | undefined {
    const check = this.owner
    const pid = check ? this.deps.rolloutOwner?.pidOf(sessionId) : null
    return check && pid ? (file) => check(file, pid, sessionId) : undefined
  }

  /** Called by ipc right after spawning a codex session that has rollAccountIds. One id means single-account auto-resume.
   *
   *  rolloutPath is the file the resumed codex will write to — ipc knows it because it is the target of
   *  the transcript copy it just made. Passing it skips the locate poll entirely, which is not an
   *  optimisation but the only way a resumed session gets mapped at all: see attachRollout. It is
   *  ignored unless the session really is a resume (info.resumeSessionId), because a fresh spawn's
   *  rollout does not exist yet and has to be found.
   *
   *  `sameAccount` says whether that file was written by the account this session is spawning under.
   *  ipc is the only side that can answer it — it holds both ends of the copy, and the target it built
   *  from the target account's own configDir equals the source exactly when the resume did not cross
   *  accounts. It gates one thing, the recovery read below; everything else here is account-independent.
   *  The default is the conservative answer, so a caller that cannot tell gets the behaviour this
   *  coordinator had before the recovery existed. */
  /** The tab was renamed. Updates the chain's copy so the next roll respawns under the new name.
   *
   *  `liveInfo` is a snapshot from spawn, and the respawn passes `liveInfo.title` — without this the
   *  name a person gave the tab would quietly become the folder name again the moment a usage limit
   *  moved the work to another account. */
  rename(sessionId: string, title: string): void {
    const chain = this.chains.get(sessionId)
    if (chain) chain.liveInfo = { ...chain.liveInfo, title }
  }

  /** `locate` is false for exactly one caller: adopting a session the Host was already running after
   *  an app restart. `since` for the locate poll below would have to be that session's real spawn
   *  time, long before this registration — and between then and whenever the poll actually finds a
   *  match, another session opening in the same cwd/account is an ordinary occurrence, not a
   *  coincidence, so findRollout's "newest wins" rule would as happily claim *that* session's file as
   *  this one's own, via the same `since` lower bound that admits both. The result is not merely a
   *  failure to map: `onNativeSession` binds the wrong native id to this chain, `persistConfig` writes
   *  under it, and `claimed()`'s excludePaths then locks the rightful chain out of its own file for
   *  good. `false` skips the scan and the hazard both. The model-switch prompt is answered either way:
   *  handleData's modelChoice branch does not gate on either field.
   *
   *  **That caller now usually brings the mapping with it instead.** The Host's note carries the
   *  rollout the codex rollout watcher established while the session ran — in the one moment the
   *  discovery rule holds — so the adopter hands over the path and `codexSessionId` and the chain is
   *  mapped from registration, with nothing to scan for and nothing to steal. A note without one
   *  (the watcher never mapped it before the restart) still lands unmapped and rolling stays off for
   *  that session, which is what onLimit's own guard reports.
   *
   *  `codexSessionId` is that adopter's argument. Everyone else leaves it out: a resuming caller holds
   *  the same value in `info.resumeSessionId`, and an adopted session need never have been a resume. */
  register(
    info: SessionInfo,
    rolloutPath?: string,
    sameAccount = false,
    locate = true,
    codexSessionId?: string
  ): void {
    const ids = info.rollAccountIds ?? []
    if (ids.length < 1) return
    const chain: Chain = {
      accountIds: ids,
      prompt: info.rollPrompt?.trim() || t(this.deps.lang(), 'rolling.continuePrompt'),
      cycle: new RollCycle(ids.length),
      kind: sessionKindOf(info),
      liveId: info.id,
      liveInfo: info,
      cwd: info.cwd,
      codexSessionId: null,
      rolloutPath: null,
      tail: null,
      state: null,
      priorReset: undefined,
      priorAsked: false,
      adoptedUnjudged: false,
      scanner: new CodexLimitScanner(),
      modelChoice: new CodexModelChoiceScanner(),
      textHit: false,
      unmappedWarned: false,
      preemptWarned: false,
      lastOutputAt: this.now(),
      rolling: false,
      locateTimer: null,
      locateSince: null,
      waitTimer: null,
      healthyTimer: null,
      disposed: false,
      recovery: ids.map(() => null),
      loggedOut: new Set(),
      loginRefreshing: false,
      inPlaceUsed: false,
      stateSeq: 0,
      lastState: null,
      chatTurnDone: false,
      chatLimitInTurn: false,
      chatPrevStatus: 'idle',
      chatValveSpent: false,
      waitPlan: null,
      heldTimer: null,
      snapKey: ''
    }
    this.chains.set(info.id, chain)
    // **Where in the chain this session already is** — the same rule, and the same reasoning, as
    // `RollingCoordinator.register` on the claude side, which has the same cycle and had the same
    // defect. The cycle starts at 0, which is right for every caller that spawns a session and then
    // registers it, because all of them put the account they spawned on at the head of the chain.
    // Adoption is the caller that does not: a session taken back from the Host may have rolled onto a
    // later account before the restart. Left at 0, its first limit records the block against the
    // account at index 0, broadcasts that to every other chain through `blocks.record`, and rolls to
    // index 1 — the exhausted account it is already sitting on.
    //
    // Not gated on `locate`, because for every other caller this is the identity: their account is
    // `ids[0]`, so it reads 0 and nothing moves. `indexOf` cannot answer -1 — see the claude side's
    // comment for why the two fields cannot disagree.
    const at = ids.indexOf(info.accountId)
    if (at > 0) chain.cycle.advanceTo(at)
    // A resuming caller knows the conversation id as `info.resumeSessionId`; the adopter is handed it,
    // because the session it takes back need never have been a resume at all.
    const attachSessionId = codexSessionId ?? info.resumeSessionId
    if (attachSessionId && rolloutPath) {
      this.attachRollout(chain, attachSessionId, rolloutPath)
      // **This is the one attach site that gets to recover the reset from the file — and only when the
      // account matches.** The user reopened a conversation, so whatever block it ended on is still the
      // block it is under, and the tail starts at the end — so the file's own record is the only
      // evidence this session will ever have.
      //
      // **Why the account has to match.** The resume picker offers every logged-in account of the same
      // provider and picking a different one is an ordinary thing to do. The wiring then copies the
      // rollout into *that* account's folder and this chain starts on it, while the records inside the
      // copy belong to the account that was refused. Recovering them would attribute the block to an
      // account that is perfectly healthy, and onLimit broadcasts whatever it finds in chain.recovery to
      // the shared registry — so every other chain is steered off that account too, until a reset that
      // can be a week away. A two-account chain also kills the fresh session and respawns on the
      // exhausted one. None of it needs a limit phrase, and none of it happened before the recovery
      // existed. So for a cross-account reopen nothing is asked and the verdict is never consulted.
      //
      // **An adoption does not ask either**, and it arrives here with `sameAccount` false for that
      // reason rather than by omission. The file is usually this session's own and this account's, but
      // one shape is not: a chain that rolled shortly before the restart is running on the copy the
      // roll made, which holds the *previous* account's records — and nothing here can tell that copy
      // from an ordinary file. So an adopted session that was already blocked while the app was away
      // will not roll until codex writes a record of its own, which a blocked turn never does. That is
      // the residue this stops short of, and it is the safe side of it.
      if (sameAccount) this.askPriorReset(chain)
      // The locate path persists the config on success; the resume path knows the id up front, so it
      // does the same here — otherwise resuming a chain would never refresh its stored roll config.
      // An adoption re-persists what the pre-restart locate already wrote under the same key, which
      // costs one write and keeps the two attach paths one branch instead of two.
      this.deps.persistConfig?.(attachSessionId, {
        accountIds: chain.accountIds,
        prompt: chain.prompt
      })
      this.deps.log(
        `codex rollout attached ${locate ? 'on resume' : 'from the note'} session=${info.id} id=${attachSessionId}`
      )
      // Said out loud, because what this costs looks from outside like a session that quietly never
      // resumes, and a decision that only exists in a comment is one nobody can find at 3am.
      //
      // **And said on screen, not only in the log.** Nobody opens rolling.log until something has
      // already gone wrong, and the thing that goes wrong here is a session that simply stops. The
      // banner state is its own ('adopted') rather than a 'waiting': nothing is scheduled and there
      // is no reset time to name, so 'waiting' would print a sentence about a resume that no timer
      // is going to perform. `refresh` takes it down on the record it says it is waiting for.
      if (!locate) {
        this.deps.log(
          `codex chain adopted without reading the block on record — if this session was already blocked ` +
            `while the app was away it waits for its next rate_limits record instead of rolling now ` +
            `session=${info.id}`
        )
        chain.adoptedUnjudged = true
        this.pushState(chain, 'adopted')
      }
    } else if (locate) {
      this.startLocate(chain, this.deps.getAccount(ids[this.cycleIndexOf(chain)]))
    } else {
      this.deps.log(`codex chain registered unmapped — rolling disabled session=${info.id}`)
    }
    this.ensureTicker()
    this.deps.log(`codex chain registered session=${info.id} accounts=${ids.join(',')}`)
    this.snap(chain)
  }

  /** Carries on a chain another process wrote down (S6 R4, design §3A.2) — the claude side's `restore`,
   *  same contract: false with nothing registered when the snapshot does not describe this session,
   *  **false when a chain for this session already exists** (left untouched — registering over it would
   *  orphan its timers), and nothing already done is done again (a restored wait is a re-publish, preflight R5).
   *
   *  **It registers unmapped and maps from the snapshot itself (preflight R6).** `register(info,
   *  undefined, false, false)` takes the branch that starts no `findRollout` poll — a scan here could
   *  claim another session's newer file, which is the hazard `locate = false` exists for — and publishes
   *  no 'adopted' banner. The attach branch would publish one, and attach at the file's end besides; the
   *  snapshot knows better on both counts: the byte the writer had reached and the state it last read
   *  there, so the limit verdicts carry on as if the tail had never stopped. The unmapped register writes
   *  a from-zero snapshot a moment before the real one, in the same turn; the last write wins.
   *
   *  **`report` is the Host's takeover (Task 12, carry C-a)** — the claude side's option, same contract: a
   *  thread id the snapshot names is told to onNativeSession and the roll config is persisted under it, as
   *  the attach and locate paths do. A snapshot still waiting for its rollout reports nothing here; the
   *  locate below does both when it finds the file. */
  restore(info: SessionInfo, snap: RollSnapshot, opts: { report?: boolean } = {}): boolean {
    const ids = info.rollAccountIds ?? []
    if (this.chains.has(info.id)) {
      this.deps.log(`codex chain restore refused — a chain already exists session=${info.id}`)
      return false
    }
    if (snap.provider !== 'codex') return false
    if (ids.length !== snap.accountIds.length || ids.some((id, i) => id !== snap.accountIds[i])) return false
    if (ids[snap.currentIndex] !== info.accountId) return false
    this.register(info, undefined, false, false)
    const chain = this.chains.get(info.id)
    if (!chain) return false
    const now = this.now()
    chain.cycle.restore(snap.currentIndex, snap.streak)
    chain.recovery = ids.map((_, i) => snap.recovery[i] ?? null)
    for (const [id, rec] of Object.entries(snap.blocks)) if (ids.includes(id)) this.deps.blocks.record(id, rec, now)
    chain.inPlaceUsed = snap.inPlaceUsed
    const c = snap.codex
    if (c) {
      chain.codexSessionId = c.sessionId
      chain.rolloutPath = c.rolloutPath
      chain.state = c.state
      if (opts.report && c.sessionId) {
        this.deps.persistConfig?.(c.sessionId, { accountIds: chain.accountIds, prompt: chain.prompt })
        this.deps.onNativeSession?.(chain.liveId, c.sessionId)
      }
      if (c.rolloutPath)
        chain.tail =
          c.tailOffset !== null
            ? new CodexRolloutTail(c.rolloutPath, this.now, { offset: c.tailOffset, initial: c.state })
            : this.newTail(chain, c.rolloutPath, { startAtEnd: true, initial: c.state })
      else if (typeof c.locateSince === 'number') {
        // **Carry C-b: a blank-slate roll's respawn, written down before its rollout was found.** Without
        // this the chain stays unmapped for good and never rolls again. What made R6 refuse a locate is
        // a scan that could claim another session's newer file; this one is bounded to the files born in
        // the window the respawn's own locate searched — from its spawn to that locate's deadline — so a
        // rollout older than the respawn, or a session started in the folder later, is never taken for it.
        // A snapshot with no rolloutPath and no locateSince stays unmapped, as R6 has it.
        chain.locateSince = c.locateSince
        this.startLocate(chain, this.deps.getAccount(ids[snap.currentIndex]), {
          since: c.locateSince,
          bornBefore: c.locateSince + LOCATE_TIMEOUT_MS
        })
      }
    }
    this.deps.log(
      `codex chain restored session=${info.id} index=${snap.currentIndex} ` +
        `wait=${snap.wait ? new Date(snap.wait.retryAt).toISOString() : '-'} ` +
        `mapped=${chain.rolloutPath ? 'yes' : 'no'} age=${now - snap.writtenAt}ms`
    )
    if (snap.wait) this.armWait(chain, snap.wait, { reattach: true })
    this.snap(chain)
    return true
  }

  /** A chat session's `ready` event: the thread id codex gave this conversation and, when it named
   *  the file, the rollout it writes to. ipc's chat subscriber is the caller.
   *
   *  **A pty chain learns the same two facts, from somewhere else.** It is either handed them on a
   *  resume (register's attach branch) or it scans the filesystem for a matching rollout
   *  (startLocate/findRollout). A chat session is told them by the protocol, which is both earlier
   *  and exact — so a path arriving here stops the poll register armed. Leaving it running is not
   *  harmless: startLocate builds its tail **without** `startAtEnd`, so a poll that finds the same
   *  file a second later re-anchors at the file's start and reads the records this conversation
   *  ended on as this session's own verdict — the misjudgement attachRollout's `startAtEnd` exists
   *  to prevent. A poll already awaiting findRollout when this lands still finishes; what it then
   *  re-attaches is this same session's own new file, so it costs a re-read, not a wrong account.
   *
   *  **A null path is the ready event that only knows the thread id.** The id is recorded anyway —
   *  it is what findLiveByCodexSession answers with and what the roll resumes — and the poll is left
   *  to map the file, exactly as it does for a fresh pty session. Until it does, the chain is
   *  unmapped and onLimit's own guard says so.
   *
   *  Unregistered or disposed ids do nothing: the subscriber calls this for every chat session, and
   *  only those that were given a roll chain have a chain here. */
  attachChat(sessionId: string, codexSessionId: string, rolloutPath: string | null): void {
    const chain = this.chains.get(sessionId)
    if (!chain || chain.disposed) return
    if (!rolloutPath) {
      // Reported the moment it is learned, like both mapping paths do — Job Continuity binds the
      // native id here, and the locate that maps the file later sees the same id and stays quiet.
      if (chain.codexSessionId !== codexSessionId)
        this.deps.onNativeSession?.(chain.liveId, codexSessionId)
      chain.codexSessionId = codexSessionId
      this.deps.log(`codex chat thread id learned session=${sessionId} id=${codexSessionId}`)
      return
    }
    if (chain.locateTimer) {
      clearTimeout(chain.locateTimer)
      chain.locateTimer = null
    }
    this.attachRollout(chain, codexSessionId, rolloutPath)
    // The same write the other two mapping paths make on success (register's attach branch and
    // startLocate): without it a chat conversation's roll config would live only as long as the
    // session, and the next resume of it could not be prefilled.
    this.deps.persistConfig?.(codexSessionId, {
      accountIds: chain.accountIds,
      prompt: chain.prompt
    })
    this.deps.log(`codex rollout attached from chat ready session=${sessionId} id=${codexSessionId}`)
  }

  /** ipc's chat subscriber: the adapter's turn status (`idle → working|waiting → idle`). A chat chain
   *  declares its health off a turn that ended without a limit rather than off the pty's
   *  60-seconds-with-no-limit timer — the protocol says outright when a turn ran, which a screen can
   *  only infer (spec §14.6). Unregistered ids do nothing; the wiring calls both coordinators.
   *
   *  **Nothing is declared here.** This only sets the flag; the tick consumes it, after its own limit
   *  verdicts have come up empty. That ordering matters more on this side than on claude's: codex has no
   *  limit *event* at all — the refusal is a record in the rollout, read by the tick — so the status can
   *  perfectly well flip back to idle before the tick reads the record that says the turn was refused. */
  onChatStatus(sessionId: string, status: Attention): void {
    const chain = this.chains.get(sessionId)
    if (!chain || chain.disposed) return
    // Harmless today — the wiring only emits this for a chat session — but it keeps the two flags'
    // scope on the face of the code: they are a chat chain's health evidence and nothing else reads them.
    if (chain.kind !== 'chat') return
    if (status !== 'idle') {
      // Only the idle→non-idle edge is a new turn beginning. A status change inside a turn — a
      // permission card opening ('waiting') and closing again ('working') — is not, and treating it as
      // one would clear a limit this turn has already been disqualified by.
      if (chain.chatPrevStatus === 'idle') chain.chatLimitInTurn = false
      chain.chatPrevStatus = status
      return
    }
    chain.chatPrevStatus = 'idle'
    if (!chain.chatLimitInTurn) chain.chatTurnDone = true
  }

  /** Whether this conversation belongs to an active rolling chain — the history resume guard (mirrors findLiveByClaudeSession in claudeCoordinator.ts) */
  findLiveByCodexSession(codexSessionId: string): SessionInfo | null {
    for (const chain of this.chains.values())
      if (!chain.disposed && chain.codexSessionId === codexSessionId) return chain.liveInfo
    return null
  }

  /** R12: a fresh session's rollout found by someone else's scan (the Host spawner's locate). Attaches
   *  the tail from the start of the file (it is this session's own new file) and persists the config.
   *  Ignored for an unknown or already-mapped chain. */
  attachFresh(sessionId: string, codexSessionId: string, rolloutPath: string): void {
    const chain = this.chains.get(sessionId)
    if (!chain || chain.disposed || chain.rolloutPath) return
    chain.rolloutPath = rolloutPath
    if (chain.codexSessionId !== codexSessionId) this.deps.onNativeSession?.(chain.liveId, codexSessionId)
    chain.codexSessionId = codexSessionId
    chain.tail = new CodexRolloutTail(rolloutPath, this.now) // a fresh file: from its start, as startLocate's hit
    chain.unmappedWarned = false
    this.deps.persistConfig?.(codexSessionId, { accountIds: chain.accountIds, prompt: chain.prompt })
    this.deps.log(`codex rollout attached from the Host's locate session=${sessionId} id=${codexSessionId}`)
    this.snap(chain)
  }

  /** The rollout file this live session is currently tailing, or null when it is not part of an active
   *  chain, or the chain has not mapped one yet (unmapped / mid-locate).
   *
   *  **Why this exists.** codex has no statusLine, so ipc.ts's tab-resume fallback (tabResumeTextFor) —
   *  which reads a claude session's conversation path from the statusLine capture file — has nothing to
   *  read for codex. This coordinator is the only side that ever learns the path at all (it finds it by
   *  scanning the filesystem: findRollout/attachRollout), so it is the only side that can answer. */
  rolloutPathFor(sessionId: string): string | null {
    const chain = this.chains.get(sessionId)
    return chain && !chain.disposed ? chain.rolloutPath : null
  }

  handleData(e: { sessionId: string; data: string }): void {
    const chain = this.chains.get(e.sessionId)
    if (!chain || chain.disposed) return
    chain.lastOutputAt = this.now()
    // The model-switch prompt is a *warning*, not a limit — it has its own scanner and its own answer,
    // and it must be handled even when no limit ever arrives (an unanswered prompt stops the session)
    const keep = chain.modelChoice.push(e.data)
    // Quiet (S6 R1): the process that holds this pty sees the same bytes and answers them itself.
    if (keep !== null && this.acts(chain)) this.answerModelChoice(chain, keep)
    if (chain.scanner.push(e.data)) {
      chain.textHit = true
      if (this.acts(chain)) void this.evaluate(chain)
    }
  }

  /** Presses "keep current model" on codex's approaching-limit prompt, so the session does not sit at an
   *  input prompt forever. Which item and why: see the comment above findKeepModelChoice. */
  private answerModelChoice(chain: Chain, n: number): void {
    const liveId = chain.liveId // captured so a roll finishing within the delay cannot redirect the Enter
    this.deps.log(`codex model-switch prompt → keep(${n}) session=${liveId}`)
    this.deps.write(liveId, String(n))
    setTimeout(() => {
      if (!chain.disposed) this.deps.write(liveId, '\r')
    }, ENTER_DELAY_MS)
  }

  handleExit(e: { sessionId: string }): void {
    const chain = this.chains.get(e.sessionId)
    if (!chain) return
    if (!chain.rolling) return this.disposeChain(chain)
    // During a roll (audit RL-1): the roll's own kill is ignored, as before. Any other exit (the tab closed, the CLI
    // died during the copy) is kept, and the roll ends the chain at its next check instead of respawning it.
    if (!chain.killing) chain.exitedMidRoll = true
  }

  /** 세션은 살려 둔 채 그 세션의 체인만 버린다 — **kill 하지 않는다.** claudeCoordinator.ts 의 같은 이름과
   *  같은 계약이다(그 JSDoc 이 이유를 적고 있다). codex 쪽 위험은 더 넓다: 여기서 닫힌 Dispatch 의
   *  세션을 집어 가는 것은 유휴 알림이 필요 없는 tick 의 폴백 판정(maxed+silent — 100% 로 굳은
   *  스냅숏과 30초 침묵만으로 충분하다)이고, 그 끝은 프롬프트 한 줄이 아니라 kill + 재spawn 이다.
   *
   *  등록되지 않은 id 는 아무 일도 하지 않는다 — 배선은 두 코디네이터 모두에게 부른다. */
  unregister(sessionId: string): void {
    const chain = this.chains.get(sessionId)
    if (chain) this.disposeChain(chain)
  }

  /** A dev hook — forces a roll as if a real limit had hit, bypassing the gates (mirrors forceRoll in claudeCoordinator.ts) */
  async forceRoll(sessionId?: string): Promise<boolean> {
    const chain = sessionId ? this.chains.get(sessionId) : [...this.chains.values()][0]
    if (!chain || chain.disposed) throw new Error('no active codex rolling chain')
    await this.refresh(chain)
    // Whether the chain acted (S6 final review M1), as on the claude side.
    return this.onLimit(chain, 'force')
  }

  /** The roll banner's snapshot, read once as the renderer adopts a session — session:rollState is
   *  pushed on changes only, so a renderer that mounted after the state was published (a reload) would
   *  wear no banner. The payload is re-stamped with the chain's current liveId: the recorded one was
   *  right when it was sent, but a later reattach moved the chain to a new id. */
  stateOf(sessionId: string): RollStateEvent | null {
    const chain = this.chains.get(sessionId)
    if (!chain || chain.disposed || !chain.lastState) return null
    return { ...chain.lastState, sessionId: chain.liveId }
  }

  /** Whether a live chain answers to this session id (S6: the Host asks before it restores or forces). */
  has(sessionId: string): boolean {
    const chain = this.chains.get(sessionId)
    return chain !== undefined && !chain.disposed
  }

  /** App shutdown and test cleanup — clears every timer */
  stop(): void {
    for (const chain of [...this.chains.values()]) this.disposeChain(chain)
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }

  // ---- internals -------------------------------------------------------

  /** S6 R1: whether this process may act on the chain now, asked by the live id. */
  private acts(chain: Chain): boolean {
    return this.deps.mayAct?.(chain.liveId) ?? true
  }

  private cycleIndexOf(chain: Chain): number {
    return chain.cycle.currentIndex
  }

  /** The rollout paths other active chains have already claimed. Open two rolling tabs on the same folder
   *  with the same account and both chains see the same rollout as a legitimate candidate; if two of them
   *  bite on one conversation, both of them roll. */
  private claimedRollouts(self: Chain): string[] {
    const out: string[] = []
    for (const c of this.chains.values())
      if (c !== self && !c.disposed && c.rolloutPath) out.push(c.rolloutPath)
    return out
  }

  /** Attaches the tail to a rollout path we already know, instead of searching for one.
   *
   *  **Why the search cannot find a resumed session's rollout.** findRollout only accepts a file
   *  *created* after the spawn, because mtime would let a different session that is already running in
   *  the same folder become a candidate. That rule holds for a fresh spawn, where codex really does
   *  create the file. But `codex resume <id>` creates nothing — it appends to the existing rollout
   *  (measured on 0.149.1), whose creation time is by definition older than the spawn. So every resumed
   *  session — the user reopening a conversation, and the respawn at the end of a roll — searched until
   *  the 60-second deadline and then had rolling disabled. The measured log reads: `limit-text ignored
   *  (rollout unmapped)` … `rollout not found within 60000ms — rolling disabled`.
   *
   *  Both resume paths know the file up front (ipc: the transcript copy target; roll: the copy it just
   *  made), so there is nothing to search for. startAtEnd is what keeps the file's existing content —
   *  the previous conversation's rate_limits, and after a roll the *other account's* — from being read
   *  as this session's verdict. */
  private attachRollout(chain: Chain, codexSessionId: string, rolloutPath: string): void {
    chain.rolloutPath = rolloutPath
    if (chain.codexSessionId !== codexSessionId) this.deps.onNativeSession?.(chain.liveId, codexSessionId)
    chain.codexSessionId = codexSessionId
    chain.tail = this.newTail(chain, rolloutPath, { startAtEnd: true })
    chain.unmappedWarned = false // it is mapped now — a future unmapped state gets to report itself again
    // **Attaching never recovers the block; only register()'s resume branch asks for it.** The other
    // two callers attach to a file whose limit record must not be believed. resumeInPlace re-anchors on
    // the very file whose record produced the wait we have just served, so recovering it would judge
    // the session limited again the instant it resumes; roll() attaches to the copy, which holds the
    // *previous account's* record — the reason the tail starts at the end in the first place.
    //
    // **It clears to `undefined`, not to null, and the difference is the whole point.** null is a value
    // in this design — "no block on record" — and that is precisely the input that makes a phrase alone
    // sufficient (see priorLimitVerdict's last branch). Clearing to null would therefore mean that one
    // redrawn phrase after a roll calls a person about the freshly switched, perfectly healthy account
    // (it once produced a wait *and* a shared block there — judgedByPriorBlock).
    // `undefined` leaves the verdict unconsulted, which is exactly the previous behaviour of both paths.
    chain.priorReset = undefined
    chain.priorAsked = false
    this.snap(chain)
  }

  /** A rollout tail, and a snapshot once its offset is known — null until a startAtEnd stat lands, and
   *  writing again then records the real byte rather than leaving the null for the next read to turn
   *  into a number (S6 R4). */
  private newTail(
    chain: Chain,
    rolloutPath: string,
    opts: { startAtEnd?: boolean; initial?: CodexLimitState | null } = {}
  ): CodexRolloutTail {
    const tail = new CodexRolloutTail(rolloutPath, this.now, opts)
    void tail.positioned.then(() => {
      if (chain.tail === tail) this.snap(chain)
    })
    return tail
  }

  /** Asks the rollout what block this conversation already ended on, and hands the answer to the chain.
   *  Called from the history-resume path alone, and there only when the file's records were written by
   *  the account we are resuming under (see register for that gate, and attachRollout for why the other
   *  two attach sites must not ask at all).
   *
   *  priorBlockAt, not the looser readPriorReset the tail seeds itself with: deciding *whether* the
   *  file records a block needs the structured limit signal, because a reset on its own is reported for
   *  any window at or above 90% — a merely busy conversation. The reasoning is on priorBlockAt.
   *
   *  Fire-and-forget: a failed read leaves it null, which reads as "no block on record" — the
   *  conservative side, since the verdict then needs a confirmed phrase before it acts. Until the answer
   *  lands the field stays undefined and the verdict is not consulted at all (judgedByPriorBlock).
   *
   *  Both callbacks are gated on the tail still being this chain's tail, the same across-await guard as
   *  `chain.liveId !== liveId` elsewhere in this file. Without it a read still in flight when the chain
   *  rolls or re-anchors would write the old file's block over the value attachRollout had just
   *  cleared — the trap above, arriving by race. Every re-attach builds a new tail, so identity of the
   *  object is identity of the attachment. */
  private askPriorReset(chain: Chain): void {
    const tail = chain.tail
    const rolloutPath = chain.rolloutPath
    if (!tail || !rolloutPath) return
    chain.priorReset = undefined
    chain.priorAsked = true
    void priorBlockAt(rolloutPath)
      .then((r) => {
        if (chain.tail === tail) chain.priorReset = r
      })
      .catch(() => {
        if (chain.tail === tail) chain.priorReset = null
      })
  }

  /** Polls until the rollout file appears. On finding it, tailing starts; past the deadline rolling is
   *  disabled. This used to be the fresh-spawn path only — a resume knows its file already
   *  (attachRollout) — but a blank-slate roll (Smart Resume) also lands here now: that respawn is a
   *  fresh `codex` with no `--resume`, so it has no known rollout either, and roll() calls this the
   *  same way register() does for a brand-new chain. The exclude list the re-locate after an ordinary
   *  (non-blank-slate) roll used to need went away with that roll's `attachRollout` call instead. */
  private startLocate(chain: Chain, account: Account | null, bound?: { since: number; bornBefore?: number }): void {
    // LP-4: every locate writes down when to look from, not only a blank-slate respawn's: a fresh spawn
    // (register) that dies before its file is found is then restored mapped instead of unmapped. The
    // snapshot carries it only while rolloutPath is null, and a hit clears it.
    chain.locateSince = bound?.since ?? this.now()
    if (!account) {
      this.deps.log(`codex locate aborted — no such account session=${chain.liveId}`)
      return
    }
    // The deadline runs from now; the files looked at are born from `since` on — the same moment for a
    // live spawn, the spawn's own time for a restore (carry C-b), which may be long past.
    const startedAt = this.now()
    const since = bound?.since ?? startedAt
    const bornBefore = bound?.bornBefore
    const liveId = chain.liveId
    const tick = async (): Promise<void> => {
      if (chain.disposed || chain.liveId !== liveId) return
      const found = await findRollout({
        configDir: account.configDir,
        cwd: chain.cwd,
        since,
        ...(bornBefore !== undefined ? { bornBefore } : {}),
        now: this.now,
        excludePaths: this.claimedRollouts(chain),
        sessionId: chain.codexSessionId ?? undefined,
        owner: this.ownerFor(liveId)
      })
      // `rolloutPath` joins the guard here and not above: an `attachChat` that lands while findRollout is
      // in flight clears the locate timer, and clearing a timer cannot stop a tick already running. Left
      // out, that tick would attach again — and it builds its tail *without* startAtEnd, which is the
      // re-anchoring attachChat's timer-clearing exists to prevent (see attachChat).
      if (chain.disposed || chain.liveId !== liveId || chain.rolloutPath) return
      // When two chains poll side by side, the other one can bite first while the findRollout above is in
      // flight — re-checking after the await keeps one rollout to one chain. Both paths were produced by
      // findRollout, so the strings are identical.
      if (found && this.claimedRollouts(chain).includes(found.path)) {
        // Logged once per chain so the same line does not pile up on every 1-second poll
        if (!chain.preemptWarned) {
          chain.preemptWarned = true
          this.deps.log(
            `codex rollout preempted — waiting for the next candidate session=${liveId} path=${found.path}`
          )
        }
      } else if (found) {
        chain.rolloutPath = found.path
        if (chain.codexSessionId !== found.sessionId) this.deps.onNativeSession?.(chain.liveId, found.sessionId)
        chain.codexSessionId = found.sessionId
        chain.tail = new CodexRolloutTail(found.path, this.now)
        chain.locateSince = null
        chain.unmappedWarned = false
        chain.preemptWarned = false
        this.deps.persistConfig?.(found.sessionId, {
          accountIds: chain.accountIds,
          prompt: chain.prompt
        })
        this.deps.log(`codex rollout located session=${liveId} id=${found.sessionId}`)
        this.snap(chain)
        return
      }
      if (this.now() - startedAt >= LOCATE_TIMEOUT_MS) {
        this.deps.log(
          `codex rollout not found within ${LOCATE_TIMEOUT_MS}ms — rolling disabled session=${liveId}`
        )
        return
      }
      chain.locateTimer = setTimeout(() => void tick(), LOCATE_POLL_MS)
    }
    chain.locateTimer = setTimeout(() => void tick(), LOCATE_POLL_MS)
  }

  private async refresh(chain: Chain): Promise<void> {
    if (!chain.tail) return
    const s = await chain.tail.read()
    if (!s) return
    chain.state = s
    // The record the 'adopted' banner said it was waiting for has arrived: from here the chain judges
    // limits from its own snapshot like every other, so the doubt the banner reports is resolved and
    // leaving it up would be reporting a doubt that no longer exists.
    //
    // Safe to publish 'none' from here in all three callers. `evaluate` and the tick are guarded on
    // the chain being neither rolling nor waiting, so neither has a banner of its own for this to
    // erase. `forceRoll`, the dev hook, is not guarded — but it calls `onLimit` on the next line, so
    // whatever banner that raises is published after this one and supersedes it.
    if (!chain.adoptedUnjudged) return
    chain.adoptedUnjudged = false
    this.pushState(chain, 'none')
  }

  /** Refreshes the state and applies the verdict `limitReached` sees from the structured signal — or,
   *  while this session has no snapshot of its own, priorLimitVerdict's reading of what the rollout
   *  already recorded (judgedByPriorBlock) */
  private async evaluate(chain: Chain): Promise<void> {
    if (chain.rolling || chain.waitTimer || chain.disposed) return
    await this.refresh(chain)
    if (chain.rolling || chain.waitTimer || chain.disposed) return // the across-await state guard
    if (!this.acts(chain)) return // the read is an await; another process may hold the pty now (S6 R1)
    if (this.judgedByPriorBlock(chain)) return
    if (!limitReached(chain.state)) {
      // Record exactly why it was ignored — logging an unmapped rollout as "usage below the gate" (the old
      // log printed undefined%) destroys the evidence for calibrating the phrase regex on the first real
      // limit hit
      if (chain.textHit)
        this.deps.log(`codex limit-text ignored (${this.why(chain)}) session=${chain.liveId}`)
      return
    }
    this.recordRecovery(chain)
    this.onLimit(chain, this.reasonOf(chain))
  }

  /** Which of the two structured signals carried the verdict.
   *
   *  **It no longer takes a fallback.** Both callers reach it only after `limitReached` has returned
   *  true, and that now requires `reachedType` or `error` — the same two this function tests. So the
   *  third branch was unreachable, and a parameter that can never be used is a parameter the next
   *  reader has to disprove. `reachedType` is checked first because it is the more specific claim; in
   *  practice it has never been observed non-null (see limitErrorOf), so the last line is what runs. */
  private reasonOf(chain: Chain): LimitReason {
    if (chain.state?.reachedType) return 'reachedType'
    return 'errorInfo'
  }

  /** Why the phrase failed to carry a verdict — distinguishes four branches: rollout unmapped, the
   *  file's own record not read yet, no snapshot received, and the snapshot's usage numbers when neither
   *  structured signal fired.
   *
   *  The in-flight case gets its own name because it is a different situation with the same symptom: on
   *  a history resume the verdict is waiting on the file's own record (askPriorReset), and the phrase
   *  that arrives before that read lands is not being ignored for lack of a snapshot — it will be judged
   *  a moment later. Reporting both as "rate_limits not received" is what made the 2026-08-27 log
   *  unreadable. Once the answer is in, priorReset is null or a value and this falls through. */
  private why(chain: Chain): string {
    if (!chain.tail) return 'rollout unmapped'
    if (!chain.state && chain.priorAsked && chain.priorReset === undefined)
      return 'prior block not read yet'
    if (!chain.state) return 'rate_limits not received'
    const { primary, secondary } = chain.state
    return `primary=${primary?.usedPercent ?? 'n/a'}%, secondary=${secondary?.usedPercent ?? 'n/a'}%`
  }

  /** The block record for the current account — the latest reset among the windows at or above the gate (mirrors recordRecovery in claudeCoordinator.ts) */
  private recordRecovery(chain: Chain): void {
    const worst = worstResetAt(chain.state)
    chain.recovery[chain.cycle.currentIndex] = {
      at: worst.at,
      weekly: worst.weekly,
      since: this.now()
    }
  }

  /** The verdict for a session that has not written a rate_limits record of its own yet. Returns true
   *  when it has handled the chain and the caller must stop.
   *
   *  The state is still null: no rate_limits record has been written since we attached. That is the
   *  normal shape right after a resume, and a session already at its limit can never leave it — those
   *  records ride on turn completion, and a blocked turn never completes. So the file's own record is
   *  the only evidence available, and both directions matter: it lets a limit fire with no phrase at
   *  all, and it lets a phrase be dismissed as the redraw of a block that has already cleared. See
   *  priorLimitVerdict for the reasoning; the moment the session writes its own record this stops
   *  answering and the ordinary verdicts take over unchanged.
   *
   *  Called from both the phrase path (evaluate) and the tick — the firing-without-a-phrase case can
   *  only arrive on the tick, so one copy per caller would drift. */
  private judgedByPriorBlock(chain: Chain): boolean {
    if (chain.state !== null || chain.priorReset === undefined) return false
    const now = this.now()
    const v = priorLimitVerdict(chain.priorReset, { textHit: chain.textHit }, now)
    if (v.kind === 'limited' && v.at === null) {
      // priorLimitVerdict's phrase-only branch — the weakest evidence in the design: no record in the
      // file, so the screen text is all there is, and the scanner reads the whole redraw, so an agent's
      // own output, a quoted log or a pasted document carrying a limit-shaped sentence reaches it too. It
      // is not a detected limit (2026-10-19, the person's decision): nothing waits, rolls or types, and
      // nothing goes into the shared registry — a person is called. A real limit writes its refused turn
      // into the file on the next turn, and the ordinary path takes it from there.
      chain.textHit = false // spent — the next tick must not call again on the same phrase
      this.deps.log(`codex limit-text with no block on record — a person is called, nothing waits session=${chain.liveId}`)
      if (this.acts(chain)) this.pushState(chain, 'stalled')
      return true
    }
    if (v.kind === 'limited') {
      // recordRecovery cannot be reused here — it reads worstResetAt(chain.state) and that state is
      // null. The verdict already carries the reset, so it is recorded as it stands. Writing it into
      // chain.recovery *before* onLimit is what hands it to the shared registry too (SPEC §11.2/6):
      // onLimit re-reads this slot and broadcasts it, but only once its own guards have passed.
      //
      // **Known imprecision, and nothing tears it up.** register only asks the file when the reopen
      // stays on the account that wrote it, so the slot (currentIndex) is that account. That slot is 0
      // here, and it is 0 for a reason worth writing down: the only caller that can register a chain
      // part-way round is adoption, and **adoption deliberately never asks** (register's attach branch
      // leaves `sameAccount` false for it, and says why). Anyone making adoption ask has to come back
      // here first — the slot would then be the adopted account, and the reasoning below about which
      // account wrote the records has to be redone for a file this chain did not open. The shape that
      // still slips through is a rollout a *roll* copied into this
      // account's folder: the copy carries the previous account's records, yet reopening it here is a
      // same-account resume by every test we have — not because the two cases cannot be told apart,
      // but because nothing here currently tries. RollConfigStore is already keyed by the codex
      // session id and written on every attach, so recording which account last ran that session would
      // answer it, and would survive a restart; the copy's own file creation time is the roll instant,
      // so a record predating it was written elsewhere — with the caveat this repo already knows, that
      // creation time is unreliable on some filesystems. Neither is wired up, which is why this stays
      // documented rather than restructured. Do not expect the healthy timer to cover it: that timer
      // is armed by an *arrival* on an account (blockRegistry.clear), and this session is already
      // sitting on it, going straight into a wait — so a wrong reset here holds for its full length,
      // for every chain.
      //
      // The phrase-only branch (at === null) never reaches here — it calls a person above.
      if (v.at !== null)
        chain.recovery[chain.cycle.currentIndex] = { at: v.at, weekly: v.weekly, since: now }
      chain.textHit = false // spent — the next tick must not fire on the same phrase again
      this.onLimit(chain, 'priorBlock')
      return true
    }
    if (v.kind === 'replay') {
      chain.textHit = false
      this.deps.log(
        `codex limit-text ignored (replay of a block that already cleared) session=${chain.liveId}`
      )
      return true
    }
    return false
  }

  /** What a switch's 60-seconds-with-no-limit window declares, made callable so a chat chain can declare
   *  the same thing off a completed turn instead (spec §14.6, the tick). It is one function so the two
   *  evidences cannot drift: what it clears is shared state — the cycle's streak, this chain's record,
   *  the registry every other chain reads, and the in-place latch.
   *
   *  **What the evidence is worth differs by caller.** The timer says only that no limit was detected for
   *  60 seconds; a chat chain's completed turn says the account actually took the work. The shared record
   *  goes either way, because a false one keeps every other chain off the account until its recorded
   *  reset time passes — the price being that a *true* record another chain wrote inside a pty chain's
   *  window is erased by a session that has not produced any work of its own yet (blockRegistry.clear).
   *
   *  **`clearShared`** is how the once-per-arrival valve is kept (Ruling 4d-7). The pty callers leave it
   *  at true: each of them fires once per arrival, so they are their own latch. The chat consumption
   *  site in the tick fires on every clean turn, so it passes false after the first one — the two
   *  per-chain statements below still run each time, only the registry every other chain reads is
   *  spared. */
  private declareHealthy(chain: Chain, clearShared = true): void {
    chain.cycle.onHealthy()
    chain.recovery[chain.cycle.currentIndex] = null
    if (clearShared) this.deps.blocks.clear(chain.accountIds[chain.cycle.currentIndex], this.now())
    chain.inPlaceUsed = false
    this.snap(chain)
  }

  /** True when the chain acted on the limit (a roll or a wait), false when a guard below declined it. */
  private onLimit(chain: Chain, reason: LimitReason): boolean {
    if (chain.rolling || chain.waitTimer || chain.disposed) return false
    // Quiet (S6 R1): no verdict, no shared record, no roll or wait. forceRoll reaches here too.
    if (!this.acts(chain)) return false
    if (!chain.codexSessionId || !chain.rolloutPath) {
      // An unmapped state does not resolve itself — logging on every repeat detection fills the log with the same line
      if (!chain.unmappedWarned) {
        chain.unmappedWarned = true
        this.deps.log(`codex roll skipped — rollout unmapped session=${chain.liveId} reason=${reason}`)
      }
      return false
    }
    if (chain.healthyTimer) {
      clearTimeout(chain.healthyTimer)
      chain.healthyTimer = null
    }
    // The chat chain's health evidence (spec §14.6). Both halves are set here rather than in an event
    // handler because codex has no chat limit event: the refusal arrives from the rollout tail on the
    // tick, so this is the one place that knows a limit landed. The turn that is running now is
    // disqualified, and a turn that completed *before* this limit says nothing about the account we are
    // about to leave or wait on, so it stops being evidence too.
    if (chain.kind === 'chat') chain.chatLimitInTurn = true
    chain.chatTurnDone = false
    chain.textHit = false
    const action = chain.cycle.onLimit()
    // One clock reading for the whole verdict. pickAvailable and planRetry below have to judge the same
    // instant — if time moves between them, an account pickAvailable called unusable can look usable to
    // planRetry microseconds later, and the wait would target an account it had just refused.
    const now = this.now()
    // The shared write is here rather than in recordRecovery because recordRecovery runs at three call
    // sites and every one of them is ahead of the guards above (the rollout-unmapped one especially) —
    // writing there would broadcast to every other chain a verdict this coordinator has just declined to
    // act on. It re-reads the record recordRecovery stored instead of building a second one, so the two
    // stores hold the same object and cannot drift (SPEC §11.2/6). forceRoll reaches here without a
    // record; there is then nothing to say.
    const record = chain.recovery[chain.cycle.currentIndex]
    if (record) this.deps.blocks.record(chain.accountIds[chain.cycle.currentIndex], record, now)
    const target =
      action.type === 'roll'
        ? pickAvailable(retryState(chain, this.deps.blocks, now), action.toIndex, now)
        : null
    // The detour, in the same shape as the claude side. 'shared' marks a skip around an account **this
    // chain never touched** — the block came from another chain's record. Without it the log cannot answer
    // "why did this worker skip an account it had no history with", which is the first question an
    // incident asks now that a block can arrive from elsewhere (SPEC §11.2/6).
    const skipShared =
      action.type === 'roll' &&
      !chain.recovery[action.toIndex] &&
      this.deps.blocks.get(chain.accountIds[action.toIndex], now) !== null
    const skipLoggedOut =
      action.type === 'roll' && chain.loggedOut.has(chain.accountIds[action.toIndex])
    const detour =
      action.type === 'roll' && target !== action.toIndex
        ? ` blocked(${action.toIndex}${skipShared ? ',shared' : ''}${skipLoggedOut ? ',loggedOut' : ''})→${target === null ? 'wait' : target}`
        : ''
    // reason and the raw reachedType are the only evidence for calibrating the assumptions we have not
    // measured yet (the limit phrase, the reachedType values, replay behaviour) on the first real hit — so
    // what fired and the raw value are recorded together
    this.deps.log(
      `codex limit detected session=${chain.liveId} reason=${reason} ` +
        `reachedType=${chain.state?.reachedType ?? 'null'} ${this.why(chain)} ` +
        `action=${JSON.stringify(action)}${detour}`
    )
    if (target === null) {
      this.armWait(chain, planRetry(retryState(chain, this.deps.blocks, now), now))
    } else {
      void this.roll(chain, target)
    }
    this.snap(chain)
    return true
  }

  /** Arms a planned wait: the banner, the timer, and the plan a snapshot carries (S6 R4). The claude
   *  side's function of the same name, same shape. */
  private armWait(
    chain: Chain,
    plan: ReturnType<typeof planRetry>,
    opts: { reattach?: boolean } = {}
  ): void {
    const retryOnly = plan.retryOnly ? { retryOnly: true as const } : {}
    chain.waitPlan = { retryAt: plan.retryAt, target: plan.target, weekly: plan.weekly, ...retryOnly }
    this.pushState(chain, 'waiting', {
      nextRetryAt: new Date(plan.retryAt).toISOString(),
      scope: plan.weekly ? 'weekly' : 'session',
      ...retryOnly,
      // A restored wait is the same stop another process already published (preflight R5): marked as a
      // re-publish, so the roll tap (it skips reattach) and Slack do not record it a second time.
      ...(opts.reattach ? { reattach: true } : {})
    })
    chain.waitTimer = setTimeout(() => this.fireWait(chain, plan), Math.max(0, plan.retryAt - this.now()))
    this.snap(chain)
  }

  /** A planned wait's end — the claude side's `fireWait`, same shape: quiet (S6 R1), it keeps the plan
   *  and looks again in a tick rather than resume under another process that holds this pty. */
  private fireWait(chain: Chain, plan: { target: number; retryAt: number; weekly: boolean }): void {
    chain.waitTimer = null
    if (chain.disposed) return
    if (!this.acts(chain)) {
      chain.waitTimer = setTimeout(() => this.fireWait(chain, plan), TICK_MS)
      return
    }
    chain.waitPlan = null
    // Written now for what the resume changed synchronously, and again when it settles (the claude
    // side's armWait says why); the key dedup drops whichever says nothing new.
    const resumed = this.resumeAfterWait(chain, plan.target)
    this.snap(chain)
    void resumed.finally(() => this.snap(chain))
  }

  /** A same-account resume the chain may not make now (S6 R26), or one whose session asks a person something — the claude
   *  side's `requeueResume`: no banner, no typing, the episode's one in-place resume not spent, looked at again in a tick. */
  private requeueResume(chain: Chain, why: string): void {
    if (chain.waitTimer || chain.disposed) return
    this.deps.log(`codex resume in place held — ${why} session=${chain.liveId}`)
    const plan = { target: chain.cycle.currentIndex, retryAt: this.now() + TICK_MS, weekly: false }
    chain.waitPlan = plan
    chain.waitTimer = setTimeout(() => this.fireWait(chain, plan), TICK_MS)
    this.snap(chain)
  }

  /** 재개 자리에 실을 텍스트를 정한다. **어느 모양을 물을지는 이 함수를 부르는 자리가 정한다** —
   *  가르는 기준은 `SPEC §11.5` 하나다: 그 경로가 `--resume` 을 부르는가(또는 백지 재개로 그 자리를
   *  대신하는가).
   *   - 'handover'(전체 인계): `roll()` 하나뿐이지만, 그 결과가 두 가지 자리로 갈라져 쓰인다 —
   *     `resumeStrategy() === 'smart'` 이고 브리핑을 실제로 얻었으면(`briefed`) 새 프로세스는
   *     `--resume` 없이 빈 대화로 뜨고 이 문자열이 첫 프롬프트가 된다; 그렇지 않으면 kill 뒤
   *     `codex resume` 으로 다시 띄우고 이 문자열이 그 재개 프롬프트가 된다. `tabFallback` 은
   *     `resumeStrategy() === 'smart'` 를 그대로 옮긴 값이다(roll() — F3): 강도가 'smart' 가
   *     아니면 백지 재개 후보 자체가 될 수 없으니 탭 브리핑을 시도할 이유가 없고, 시도하면 그
   *     결과가 그대로 `--resume` 프롬프트 자리로 흘러 탭 세션의 `chain.prompt` 를 지운다.
   *   - 'update'(덧붙일 한 줄): `resumeInPlace`. **세션이 살아 있다** — 떨어뜨린 것이 없으니 인계할
   *     것도 없고, 대화가 온전한 에이전트에게 Task 지시문을 다시 읽히는 것은 방금 리셋된 할당량을
   *     이미 아는 것에 쓰는 일이다. 그래서 기다리는 동안 무엇이 바뀌었는지만 덧붙인다.
   *     `tabFallback: true` — 대체가 아니라 덧붙임이라 사용자 문구를 잃을 위험이 없다.
   *
   *  'update' 를 **덧붙이는** 이유: 이 경로에서 `chain.prompt` 는 잃을 것이 없는 값이고, 사용자가
   *  직접 지정한 문구일 수도 있다(register 의 prompt). 대체하면 그것을 버린다.
   *
   *  **try/catch 가 여기 있는 이유는 `roll()` 의 catch 가 있는 자리다.** 그 호출은 roll() 바깥 try
   *  안에 있고 그 catch 는 kill·respawn **앞에서** 돈다 — 즉 깨진 packet 계약이 인계 문장을 얇게
   *  만드는 것이 아니라 **롤 자체를 중단시킨다.** 그 catch 는 이제 'none' 으로 끝내지 않고 다음
   *  시도를 예약하므로(rescheduleAbortedRoll) 워커가 영구히 멈추지는 않는다. 그래도 이 가드는
   *  그대로 필요하다: 깨진 packet 계약이 **이번 롤이 일어나는지를 결정해서는 안 된다.** 그것이
   *  결정해도 되는 것은 인계 문장의 내용까지고, 가드가 없으면 대신 소진된 계정에 앉은 채 재시도
   *  간격(리셋 시각, 모르면 15분)을 한 번 더 기다린다 — 그것이 이 함수가 막는 실제 대가다.
   *  resumeText 는 던지지 않는다는 계약이지만(resumePacket.ts) 그 계약이 깨질 때 잃는 것이 이만큼
   *  크므로 로그를 남기고 기존 고정 문장으로 저하한다. claudeCoordinator.ts 의 같은 이름 함수와 같은 모양이다.
   *
   *  **`briefed` 를 함께 돌려주는 이유.** `text` 가 `null`/`undefined` 면 이 함수는 `chain.prompt` 로
   *  저하하므로, 돌려주는 문자열 하나만으로는 호출한 쪽이 "브리핑이 있었는가"를 알 수 없다 — 실패해서
   *  고정 문장이 된 것과 원래 고정 문장을 쓰려 한 것이 같은 모양이 되어 버린다. `roll()` 은 바로 그
   *  사실로 백지 재개 여부를 가른다(계획의 지배 제약: 브리핑을 못 만들면 백지 재개를 하지 않는다).
   *
   *  **빈 문자열도 같은 저하를 탄다.** 오늘 어떤 producer 도 `''`를 돌리지 않지만, 돌린다면 백지
   *  재개가 빈 프롬프트로 새 프로세스를 띄우는 꼴이 된다 — 그것은 저하보다 더 나쁘다(빈 화면으로
   *  시작하는 것과 기존 고정 문장으로 시작하는 것 중 후자가 항상 낫다). 그래서 `null`/`undefined`
   *  와 같은 취급이다: `briefed: false`. */
  private async resumePromptFor(
    chain: Chain,
    liveId: string,
    form: 'handover' | 'update',
    tabFallback: boolean
  ): Promise<{ prompt: string; briefed: boolean }> {
    try {
      const text = await this.deps.resumeText?.(liveId, form, tabFallback)
      if (text === null || text === undefined || text === '') return { prompt: chain.prompt, briefed: false }
      return { prompt: form === 'update' ? `${chain.prompt} ${text}` : text, briefed: true }
    } catch (err) {
      this.deps.log(
        `resume packet hook failed session=${liveId}: ${err instanceof Error ? err.message : String(err)}`
      )
      return { prompt: chain.prompt, briefed: false }
    }
  }

  /** What to resume with once the wait ends — the codex counterpart of the claude side's
   *  `resumeAfterWait` (claudeCoordinator.ts).
   *
   *  If the account changes, a new process is unavoidable. If it does not change, there is no reason
   *  to kill — the session id is kept, so moving the schedule, Slack, turn notifications and
   *  orchestration Dispatch onto a new id all become unnecessary, and no rollout copy is needed
   *  either.
   *
   *  **It deliberately does not ask "is the session working right now".** This wait only happens
   *  once the limit verdict has passed, so at this moment the session is necessarily halted, and
   *  codex does not carry on by itself once the limit lifts (the measured screen tells it to retry
   *  at that point — docs/codex_usage_limit2.png). This is the spot where the claude-side design
   *  tried to stack that verdict three ways and produced a fresh defect every time. */
  private resumeAfterWait(chain: Chain, toIndex: number): Promise<void> {
    if (chain.disposed || chain.rolling) return Promise.resolve()
    // The wait was planned minutes ago; the target may have been logged out since. Rolling onto it
    // would copy the transcript and respawn into a CLI that cannot authenticate, so the chain
    // reschedules instead — the same path every other aborted roll takes (spec §15.3).
    if (toIndex !== chain.cycle.currentIndex && chain.loggedOut.has(chain.accountIds[toIndex])) {
      this.rescheduleAbortedRoll(chain, 'target logged out')
      return Promise.resolve()
    }
    if (toIndex !== chain.cycle.currentIndex) return this.roll(chain, toIndex) // the account changes
    if (chain.inPlaceUsed) {
      // The last in-place resume never reached the healthy window — that means the reset input line
      // did not actually recover the session, so this time a fresh process is spawned instead. This
      // guards the one premise in this plan that has never been measured: whether codex's composer
      // really accepts a new turn after the reset. onLimit clears healthyTimer before it decides, so
      // this flag survives a second limit that lands inside the healthy window. The case where the
      // composer swallows the line and *no* second limit ever arrives cannot reach this branch at all
      // — settleInPlace is what covers that one.
      this.deps.log(
        `codex resume in place did not recover — falling back to respawn session=${chain.liveId}`
      )
      return this.roll(chain, toIndex)
    }
    if (chain.modelChoice.pending()) {
      // If the list is still open, Enter would approve the highlighted item. kill wipes the whole
      // screen, so that path is safe — the same judgment as the claude side's choicePending.
      this.deps.log(
        `codex resume in place skipped — model prompt still on screen session=${chain.liveId}`
      )
      return this.roll(chain, toIndex)
    }
    return this.resumeInPlace(chain)
  }

  /** Continuing on the same account — no kill, no spawn, no copy; only one line plus Enter go into
   *  the live PTY. This is the same channel `answerModelChoice` already uses; the Enter waits the way every
   *  pty delivery does (untilEnter in core/sessions/sessionDriver.ts).
   *
   *  What this function actually does is undo three things.
   *   ① **Re-attach the tail at the end of the file.** Through the wait, tick skipped this chain
   *      (the waitTimer guard), so the tail still holds the position it last read from, and the
   *      first tick after the resume would **read that very record that caused this wait again**
   *      and raise the same limit immediately. Same reason roll() uses startAtEnd on the copy, and
   *      it writes the same function (attachRollout) to the same file again.
   *   ② **Clear state.** The last snapshot is 100% — leaving it would fire the maxed+silent fallback
   *      again right after the resume. roll() does the same thing at the respawn point.
   *   ③ **Reset the textHit latch and the phrase scanner.** Once the same reason as ①·②; since the
   *      phrase-only verdict was retired the latch can no longer re-raise a verdict, so clearing it now
   *      only keeps the ignored-phrase log honest about which episode a phrase belongs to.
   *
   *  The timer it arms last is not a plain healthy timer — it is a deadline that has to decide whether
   *  the typed line started a turn at all. See settleInPlace.
   *
   *  **The try/catch is here for the same reason roll() has one.** This function is void-called (the
   *  wait timer in onLimit), so a rejection escaping it would be an unhandled rejection and the chain
   *  would be left published as 'nudged' with the scheduler's suppression still on. The realistic case
   *  is deps.write throwing on a PTY that died during the wait. */
  private async resumeInPlace(chain: Chain): Promise<void> {
    if (!this.acts(chain)) return this.requeueResume(chain, 'another process holds this pty (quiet at entry)')
    try {
      if (chain.rolloutPath && chain.codexSessionId)
        this.attachRollout(chain, chain.codexSessionId, chain.rolloutPath) // ①
      chain.state = null // ②
      chain.textHit = false // ③
      chain.scanner = new CodexLimitScanner()
      chain.lastOutputAt = this.now()
      chain.inPlaceUsed = true
      // A resume in place is an arrival too — on the account the chain already holds — so the
      // shared-clear valve re-opens here exactly as it does on a roll (Ruling 4d-7). Without this the
      // chain would sit on a reset account for the rest of its life unable to tear up a false record
      // another chain wrote about it.
      chain.chatValveSpent = false
      const liveId = chain.liveId
      this.deps.log(`codex limit reset → resume in place session=${liveId}`)
      // The baseline the deadline compares against, read **before** anything is submitted. An earlier
      // version only *started* this read here and let settleInPlace await it, to keep a file-system
      // round trip out of the way of the Enter. That is not safe: if the stat resolved after
      // codex had already appended the record for the line we submitted, the baseline would contain
      // that record, the deadline would see no growth against it — and a swallowed line would look
      // like a session that is working, which is exactly the eternal stall settleInPlace exists to
      // end. One late append is enough. So it is awaited, and it is read before the prompt build so
      // that the single across-await guard below covers both awaits. Delaying the submission costs
      // nothing here: the line above already awaits resumePromptFor, which reads git.
      const sizeBefore = chain.rolloutPath
        ? await this.rolloutSize(chain.rolloutPath).catch(() => null)
        : null
      const { prompt } = await this.resumePromptFor(chain, liveId, 'update', true)
      const asks = this.deps.asks ? await this.deps.asks(liveId) : false
      if (chain.disposed || chain.liveId !== liveId) return // the across-await state guard
      // The reads are awaits, and another process may have attached this pty inside them (S6 R26).
      // Nothing was typed, so the episode's one in-place resume is given back.
      if (!this.acts(chain)) {
        chain.inPlaceUsed = false
        this.requeueResume(chain, 'another process holds this pty (quiet before the write)')
        return
      }
      if (asks) {
        chain.inPlaceUsed = false
        this.requeueResume(chain, 'the session asks a person something')
        return
      }
      // Said once the line is about to be typed: a resume held above is looked at every tick, and Slack posts each one.
      // 'nudged' is the right state — this is a reset resume, not an account switch, the renderer
      // treats it as a momentary event, and the Slack mapping (slack.limitReset) already exists. Same
      // choice as the claude-side resumeInPlace.
      this.pushState(chain, 'nudged')
      const stateSeq = chain.stateSeq // captures the generation at scheduling time — the same convention as the claude side
      // Enter waits for codex to have drawn the line and gone quiet (untilEnter): it swallows an Enter that comes
      // right after a paste (openai/codex#56982), and a fixed 150 ms could leave the line in its composer. Output
      // counts once it is newer than the last output before the line (the resume itself stamped that one above).
      const wroteAt = this.now()
      const outputBefore = chain.lastOutputAt
      this.deps.write(liveId, prompt)
      this.snap(chain)
      void untilEnter({
        wroteAt,
        outputAfter: () => (chain.lastOutputAt > outputBefore ? chain.lastOutputAt : null),
        now: this.now
      })
        .then(async () => {
          const opened = this.deps.asks ? await this.deps.asks(liveId) : false
          if (chain.disposed || chain.liveId !== liveId) return
          if (opened) {
            // A menu opened over the line: its Enter would pick the menu's first choice. Nothing was sent, so there is no
            // turn for settleInPlace to judge, and the resume is asked for again.
            if (chain.healthyTimer) clearTimeout(chain.healthyTimer)
            chain.healthyTimer = null
            chain.inPlaceUsed = false
            this.requeueResume(chain, 'the session asks a person something, the line is in its input')
            return
          }
          this.deps.write(liveId, '\r')
          // 'none' has to be published after Enter for the scheduler's suppression to lift (same order
          // as the claude side). If a more recent state was published in between, ours is stale and is
          // skipped — publishing it anyway would lift the suppression and clear the orchestration stop
          // marker while the chain is in fact waiting or switching again.
          if (chain.stateSeq === stateSeq) this.pushState(chain, 'none')
        })
        .catch((err) => this.deps.log(`codex resume in place Enter failed: ${String(err)} session=${liveId}`))
      chain.healthyTimer = setTimeout(() => {
        void this.settleInPlace(chain, liveId, sizeBefore)
      }, HEALTHY_MS)
    } catch (err) {
      this.deps.log(
        `codex resume in place failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.pushState(chain, 'none')
    }
  }

  /** The deadline of an in-place resume: HEALTHY_MS after the line went in, did a turn actually run?
   *
   *  **Why this exists.** If the composer ignores the line we typed, the session prints nothing and
   *  writes nothing. Nothing printed means no limit is ever detected again, so onLimit and therefore
   *  resumeAfterWait are never reached again, and nothing respawns: the worker sits idle forever with
   *  no notification. The 15-second tick cannot catch it either — resumeInPlace just nulled the state,
   *  so both limitReached and maxedOut are false and there is no idle detector on this side. So the
   *  timer that used to only reset the block count now also has to answer the question, and roll when
   *  the answer is no. That respawn is the one this chain should have had.
   *
   *  **Why the rollout file and not PTY output.** The TUI echoes our own keystrokes back through
   *  handleData, so chain.lastOutputAt advances even when the input was swallowed — output cannot tell
   *  the two apart. The rollout can: codex appends a record for the submitted message as soon as it
   *  accepts it (see rolloutSize).
   *
   *  **A size we cannot read counts as no growth.** A spurious respawn is recoverable — `codex resume`
   *  reconstructs the conversation — while an eternal stall is not. rolloutSize swallows its own errors
   *  for that reason, and the `.catch(() => null)` on both reads (the baseline resumeInPlace awaits and
   *  the one here) covers an injected implementation that does not — nothing here may throw out of the
   *  timer callback. */
  private async settleInPlace(
    chain: Chain,
    liveId: string,
    sizeBefore: number | null
  ): Promise<void> {
    chain.healthyTimer = null
    if (chain.disposed || chain.liveId !== liveId) return
    // A chat chain gets no verdict here (Ruling 4d-8, mirroring the claude side's Ruling 4c-6 gate).
    // The size question is the wrong one for it: a refused turn appends to the rollout just as an
    // accepted one does, so "it grew" would declare health on an account that has just said no — and
    // that declaration resets the cycle's streak, drops this chain's record, releases inPlaceUsed and
    // clears the **shared** registry entry every other chain reads. It has a better answer already: a
    // turn that completes with no limit in it, consumed on the tick (spec §14.6). Nothing is scheduled
    // in its place and nothing needs to be — the block record ages out at its own reset, the tick has
    // the chain back now the wait timer is gone, and the next rollout record re-plans from scratch.
    if (chain.kind === 'chat') {
      this.deps.log(
        `codex in-place resume on a chat chain: no verdict — health comes from a clean completed turn ` +
          `session=${liveId}`
      )
      return
    }
    const sizeAfter = chain.rolloutPath
      ? await this.rolloutSize(chain.rolloutPath).catch(() => null)
      : null
    if (chain.disposed || chain.liveId !== liveId) return
    if (sizeBefore === null || sizeAfter === null || sizeAfter <= sizeBefore) {
      // roll() arms the healthy timer itself and has its own `rolling` guard, so there is nothing to
      // clear or coordinate here beyond having nulled healthyTimer above.
      this.deps.log(
        `codex resume in place produced no turn (rollout ${sizeBefore ?? 'unreadable'} → ` +
          `${sizeAfter ?? 'unreadable'} bytes) — respawning session=${liveId}`
      )
      await this.roll(chain, chain.cycle.currentIndex)
      return
    }
    // A turn ran — what the plain healthy timer always did. Without this, recovery[current] stays set
    // and the next limit is misread as a whole lap being blocked. The rollout grew, so a turn actually
    // ran on this account — of the pty clear sites this is the only one holding evidence of work rather
    // than 60 seconds of silence — so the shared record goes too: otherwise one bad reading keeps every
    // other chain off the account until its recorded reset time passes (blockRegistry.clear). Those are
    // exactly declareHealthy's four statements, and writing them out again here is how the two drift
    // (Ruling 4d-8). A pty-only site, so clearShared keeps its default.
    // Quiet (S6 R1): a health verdict clears shared state, so it is the holding process's to make.
    if (!this.acts(chain)) return
    this.declareHealthy(chain)
  }

  /** A roll gave up. Schedule the next attempt instead of leaving the chain idle.
   *
   *  **Why this exists.** These abort paths used to publish 'none' and return, which schedules nothing:
   *  the session is still blocked by its limit, nothing else will detect it (the limit was already
   *  consumed), and the worker sits idle until a human notices. It surfaced twice — an account removed
   *  from the chain while it ran (pickAvailable sees ids only, so it hands roll() an account that cannot
   *  be resolved), and a conversation reopened from history whose session metadata was never learned
   *  because the limit stops the statusLine from being called at all.
   *
   *  **Why the wait machinery and not a new timer.** onLimit's "no usable account" branch already
   *  publishes 'waiting' with a retry time and arms waitTimer. Reusing it means the renderer's waiting
   *  row, the scheduler's suppression and the Slack mapping all keep working here — a new state or a
   *  private timer would have to be taught to each of them.
   *
   *  **Why 'waiting' replaces the 'none' rather than following it.** Publishing 'none' first lifts the
   *  scheduler's suppression and clears the banner, and then puts it straight back.
   *
   *  **Why retrying an abort that will abort again is right, and what the loop costs.** If the account
   *  is gone for good this repeats at the interval planRetry computes — the recorded reset plus the
   *  margin, or the 15-minute fallback when no reset is known. (The 60-second floor only applies when
   *  that time has already passed, so it is not the loop's normal period.) Each round logs. And a round
   *  is not always only a log line: when planRetry's target resolves to the account this chain is
   *  already on, resumeAfterWait resumes in place, which types the prompt and Enter into the live PTY.
   *  That is the same loop shape the ordinary wait path has always had, so none of it is new behaviour
   *  — and it is still better than silence, because the log is the only thing that can tell someone to
   *  re-add the account or close the session.
   *
   *  This is a second copy of the claude side's function of the same name, deliberately — lifting timer
   *  lifetimes into a common parent is the axis of this app that has produced the most bugs
   *  (core/rolling/retry.ts's header records that decision). */
  private rescheduleAbortedRoll(chain: Chain, why: string): void {
    // Defensive. No caller can actually reach here with a wait already armed — onLimit's wait branch
    // does not call roll() — but it is checked because being wrong once costs a second timer on the
    // same chain: one of the two leaks with nothing left holding its handle, and the session resumes
    // twice.
    if (chain.waitTimer || chain.disposed) return
    // One clock reading, for the same reason onLimit takes one: the block records retryState merges and
    // the instant planRetry judges them against have to be the same moment.
    const now = this.now()
    const plan = planRetry(retryState(chain, this.deps.blocks, now), now)
    this.deps.log(
      `codex roll retry scheduled after abort (${why}) at=${new Date(plan.retryAt).toISOString()} session=${chain.liveId}`
    )
    this.armWait(chain, plan)
  }

  /** A respawn the sandbox refused (sandbox design §6, the person's decision in Task 6): the session it would replace is
   *  still running, so the reason goes into its tab, where the person will look; the roll waits as any refused one does.
   *  An account that is not set up is named by its display name, with where to set it up (Settings › Agent profiles).
   *  Said once per reason for as long as the chain keeps being refused for it: the wait retries every round, and a night
   *  of rounds would otherwise fill the tab with the same line. Any other refusal is only logged, as before. */
  private tellSandboxRefusal(chain: Chain, why: string): void {
    const reason = rollRefusalMessage(why, (id) => this.deps.getAccount(id)?.label ?? null)
    if (!reason || !this.deps.tell || chain.sandboxRefusalTold === why) return
    chain.sandboxRefusalTold = why
    try {
      this.deps.tell(chain.liveId, reason)
    } catch (err) {
      this.deps.log(`codex roll: the refusal could not be written into the tab: ${String(err)} session=${chain.liveId}`)
    }
  }

  /** Runs the roll: copy the rollout → kill → respawn in the same slot with codex resume. When Smart
   *  Resume is on and a briefing was built, the copy and the `--resume` are skipped instead — the new
   *  session starts blank, carrying only the briefing (see the `smart` branch below). */
  private async roll(chain: Chain, toIndex: number): Promise<void> {
    if (chain.rolling || chain.disposed) return
    // S6 R26: settleInPlace, resumeAfterWait and forceRoll reach here without passing onLimit.
    if (!this.acts(chain)) return this.requeueRoll(chain, toIndex, 'quiet at entry')
    // A roll that goes ahead supersedes one held earlier (a fresh limit verdict, or the hold's own fire).
    if (chain.heldTimer) {
      clearTimeout(chain.heldTimer)
      chain.heldTimer = null
    }
    chain.rolling = true
    try {
      const target = this.deps.getAccount(chain.accountIds[toIndex])
      if (!target) {
        this.deps.log(`codex roll aborted — no such account id=${chain.accountIds[toIndex]}`)
        this.rescheduleAbortedRoll(chain, 'no such account')
        return
      }
      if (!chain.codexSessionId || !chain.rolloutPath) {
        this.deps.log(`codex roll aborted — rollout unmapped session=${chain.liveId}`)
        chain.unmappedWarned = false // let a still-unmapped state report itself again on the next retry round
        this.rescheduleAbortedRoll(chain, 'rollout unmapped')
        return
      }
      const codexSessionId = chain.codexSessionId // pinned before the awaits below — attachRollout needs it non-null
      const srcRolloutPath = chain.rolloutPath // pinned for the same reason — a blank-slate roll clears chain.rolloutPath before this function reads it again
      this.pushState(chain, 'switching', { accountLabel: target.label })
      // resumeText 는 spec 파일에 쓰는 부수 효과가 있는 await 이므로, kill 과 재키잉 사이에는 두지
      // 않는다 — 그 구간에 await 를 두지 않는다는 것이 아래 kill/spawn 의 불변이다(exit 가 옛 id 로
      // 도착해도 disposeChain 이 오작동하지 않는 이유). 그래서 kill 앞에서, 세션이 아직 살아 있을
      // 때 물어 둔다. **그리고 이제 복사보다도 앞에 있다** — 복사할지 말지(백지 재개인지)를 정하려면
      // 브리핑이 있는지를 먼저 알아야 하기 때문이다.
      //
      // **`tabFallback` 은 `resumeStrategy() === 'smart'` 를 그대로 옮긴다(F3).** codex 는 이 dep 을
      // 롤당 한 번만 묻고 그 결과를 백지 판정과 `--resume` 프롬프트 양쪽에 그대로 쓴다(아래) —
      // claude 쪽처럼 두 자리에서 따로 묻지 않는다. 강도가 'smart' 가 아니면 애초에 백지 재개 후보가
      // 될 수 없으므로 탭 브리핑을 시도할 이유가 없고, 시도하면 그 결과가 그대로 `--resume` 프롬프트
      // 자리로 흘러 탭 세션의 `chain.prompt`(New Session 대화상자에서 사용자가 직접 지정했을 수
      // 있는 문구)를 지운다.
      const strategy = this.resumeStrategy()
      const { prompt, briefed } = await this.resumePromptFor(
        chain,
        chain.liveId,
        'handover',
        strategy === 'smart'
      )
      if (chain.disposed) {
        this.deps.log(
          `codex roll aborted — chain disposed while building the resume prompt session=${chain.liveId}`
        )
        return
      }
      // Smart Resume: 설정이 켜져 있고 브리핑이 실제로 있을 때만 백지 재개다. 브리핑을 못 만들면
      // (!briefed) 이 스위치가 켜져 있어도 적용하지 않는다 — 계획의 지배 제약이고, 그 경우 아래는
      // 오늘과 같은 경로(복사 + `--resume`)를 그대로 지난다.
      //
      // fix wave 7, finding 2 (HIGH): the third conjunct is what stops a mangled pointer from being
      // handed to a session with nothing else to fall back on. `prompt` here is not conversation
      // prose — since Task 7 it is a short line that names a filesystem path (buildTabResumeText's
      // 'handover'/resumeLine, exec/resumePacket.ts). codex's argv sanitizer
      // (sanitizeResumePrompt, core/sessions/commands.ts) blanks `["&|<>^%]` and folds runs of
      // whitespace to one space, so a path carrying any of those characters — or two consecutive
      // spaces, plausible in a Windows folder name — comes back pointing at a file that does not
      // exist, and a blank-slate session has no transcript to fall back on either. Checking the
      // sanitizer's identity here, before the blank-slate branch is chosen, is what keeps that from
      // happening: it does not make the pointer any safer once it does cross the sanitizer — the
      // ordinary path's resumePrompt goes through this exact same function inside buildCodexCommand,
      // so a mangled path is mangled either way. What refusing the blank slate buys is that the
      // mangled hint then arrives alongside the full copied conversation and `--resume`, so it is a
      // minor loss instead of a session starting from nothing.
      //
      // **It is a pty concern, so a chat chain is not asked.** That whole argument is about an argv:
      // a chat spawn has no command line, its briefing rides as `initialPrompt` and is sent unsanitized
      // as the session's first turn (see the spawn below). So a briefing the sanitizer would alter is
      // still a valid first turn, and refusing the blank slate over it would cost a chat chain a rollout
      // copy and a `thread/resume` it did not need — and log a line naming a sanitizer that never ran.
      const sanitizedPrompt = sanitizeResumePrompt(prompt)
      const mangled =
        chain.kind !== 'chat' && strategy === 'smart' && briefed && sanitizedPrompt !== prompt
      if (mangled) {
        // fix wave 최종, F6: 이 거부는 로그가 없으면 조용히 영구화된다 — userData 경로 하나에
        // `["&|<>^%]` 나 연속된 공백이 있으면 이 설치본의 codex Smart Resume 은 롤마다 여기서
        // 거부되지만, 그때까지 rolling.log 에는 그 사실이 한 줄도 남지 않았다. "폐기된 브리핑은
        // 로그로 남긴다"는 이 branch 자신의 규칙을 이 자리만 어기고 있었다.
        this.deps.log(
          `codex smart resume refused — the briefing pointer would be mangled by the argv sanitizer, falling back to --resume session=${chain.liveId}`
        )
      }
      const smart = strategy === 'smart' && briefed && !mangled
      // 거부된 포인터를 그대로 재개 프롬프트로 쓰지 않는다. F3 이 "설정이 꺼진 롤은 탭 브리핑을 아예
      // 만들지 않는다"로 사용자 문구(chain.prompt, NewSessionDialog 의 rollPrompt)를 지켰지만, 그
      // 규칙은 `tabFallback = strategy === 'smart'` 를 통해 걸린다 — 즉 **설정이 켜져 있고 위에서
      // 뭉개짐으로 거부된 경우**에는 탭 포인터가 만들어진 채 원래 경로로 내려오고, 그 포인터가
      // 사용자 문구를 덮었다. 이때 옳은 값은 chain.prompt 다: 뭉개짐 거부는 **탭 포인터에서만**
      // 일어난다(Job 포인터는 id 만 담아 이 함수가 항등이다 — 상위에서 금지 문자 검사를 이미
      // 통과했다), 그래서 여기서 다시 물을 필요 없이 그 사실만으로 판단할 수 있다.
      let dest: string | undefined
      if (!smart) {
        // ① The copy — a codex blocked by a limit is idle, so there is no write contention
        dest = codexHistoryStrategy.mapTargetPath(srcRolloutPath, target.configDir)
        await this.copy(srcRolloutPath, dest)
        // If the app shut down (stop) or the tab was closed (handleExit) while we waited on the copy, stop
        // here — what follows is kill+spawn, and going on with a disposed chain leaves a zombie codex process
        // and resurrected timers behind
        if (chain.disposed) {
          this.deps.log(`codex roll aborted — chain disposed during the copy session=${chain.liveId}`)
          return
        }
      }
      // S6 R5: what a respawn can wait for or be refused over happens while the old session lives —
      // the kill below starts the await-free stretch (the claude side's roll() has the same block).
      if (this.deps.prepareSpawn) {
        try {
          // A chat chain's respawn is prepared as a chat (its app-server needs no --no-daemon); a terminal one's is asked as
          // it always was
          const asChat: ['chat'] | [] = chain.kind === 'chat' ? ['chat'] : []
          await this.deps.prepareSpawn(target, chain.cwd, chain.liveInfo.agentProfileId, chain.liveInfo.sandboxed === true, ...asChat)
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err)
          this.deps.log(`codex roll aborted — the respawn would be refused: ${why} session=${chain.liveId}`)
          this.tellSandboxRefusal(chain, why)
          this.rescheduleAbortedRoll(chain, `spawn refused: ${why}`)
          return
        }
        if (chain.disposed) {
          this.deps.log(`codex roll aborted — chain disposed while preparing the respawn session=${chain.liveId}`)
          return
        }
      }
      // ── The last await before the kill is behind us. Anything that must be re-checked after it goes
      // here, in this one place — from the next line on there is no await. ──
      // The prompt, the copy and prepareSpawn were awaited, and an older app may have attached the pty in
      // between (S6 R26): the roll is looked at again in a tick instead of killing a pty another holds.
      // The 'switching' published above is taken down: nothing switches now, and a 'waiting' would promise
      // a retry time that nothing has planned.
      if (!this.acts(chain)) {
        this.pushState(chain, 'none')
        this.requeueRoll(chain, toIndex, 'quiet before the kill')
        return
      }
      // ② kill → ③ respawn in the same slot. The prompt is a CLI argument, so there is no PTY typing.
      // A blank-slate roll passes neither resumeSessionId nor resumePrompt — the new process is a fresh
      // `codex`, not a `codex resume`, and the briefing rides as initialPrompt instead (see the spawn dep's
      // JSDoc for why resumePrompt alone would be silently dropped here).
      //
      // **Sanitized here, not left to buildCodexCommand.** buildCodexCommand deliberately leaves
      // initialPrompt unsanitized (see that field's JSDoc) because its other caller — the
      // orchestration coordinator launching a Job worker — checks the same forbidden characters up
      // front and refuses to launch rather than risk silently mangling the spec-file pointer it
      // built. This call site takes the sanitizer instead of a refusal, but the refusal already
      // happened one step earlier: `smart` above required this exact string to survive
      // sanitizeResumePrompt unchanged, so by the time this line runs it is a defensive no-op, not a
      // lossy transform (fix wave 7, finding 2 (HIGH) — an earlier version of this comment called the
      // loss "a little fidelity" on the theory that this was conversation prose; that stopped being
      // true once the packet moved behind a pointer line (Task 7, resumePacket.ts) — folding a
      // mangled path through the sanitizer would have pointed it at a file that no longer exists,
      // not merely lost a character).
      //
      // **A chat chain carries the same prompt as its first turn.** A chat session is not started
      // from a command line: the prompt is a message its manager sends once the handshake is done,
      // so it rides as `initialPrompt` — the field the wiring routes into the chat spawn — and
      // `resumePrompt`, which only ever exists as the argument behind `codex resume <id>`, is not
      // passed at all. It is passed unsanitized for the same reason: sanitizeResumePrompt blanks
      // the characters a Windows command line would eat, and there is no command line here. That
      // makes `mangled` a pty concern from end to end, which is why the branch above does not ask it
      // of a chat chain at all — neither the text nor the blank slate is decided by a sanitizer that
      // never runs on this path.
      // design F5 fix round 1 (Important 3): same "read before the kill" rule claudeCoordinator.ts's own
      // comment gives — the manager drops the session together with its process.
      // The session ended during the awaits above (audit RL-1): nothing to carry on, and nobody to carry it on for.
      if (chain.exitedMidRoll) {
        this.deps.log(`codex roll dropped — the session exited during the roll session=${chain.liveId}`)
        this.disposeChain(chain)
        return
      }
      const wasBypassed = this.deps.bypassedOf?.(chain.liveId) ?? false
      const chosenModel = this.deps.chosenModelOf?.(chain.liveId) ?? null
      const chosenEffort = this.deps.chosenEffortOf?.(chain.liveId) ?? null
      chain.killing = true
      this.deps.kill(chain.liveId)
      const oldId = chain.liveId
      const chat = chain.kind === 'chat'
      // A blank-slate respawn's rollout is born after this; its locate (below, and a restore's, carry C-b)
      // looks from here.
      const spawnAt = this.now()
      const info = this.deps.spawn({
        account: target,
        cwd: chain.cwd,
        kind: chain.kind,
        resumeSessionId: smart ? undefined : codexSessionId,
        ...(chat
          ? { initialPrompt: prompt }
          : {
              resumePrompt: smart ? undefined : mangled ? chain.prompt : prompt,
              initialPrompt: smart ? sanitizeResumePrompt(prompt) : undefined
            }),
        rollAccountIds: chain.accountIds,
        slackNotify: chain.liveInfo.slackNotify, // the Slack notification is kept per chain (mirrors claudeCoordinator.ts)
        bypassPermissions: chain.liveInfo.bypassPermissions,
        // Kept per chain, like the two above: a roll is the same work on another account, so a
        // name the person gave the tab survives it.
        title: chain.liveInfo.title,
        orchEnv: this.deps.orchEnv?.(),
        rollPrompt: chain.liveInfo.rollPrompt,
        startWithBypass: wasBypassed,
        ...(chosenModel === null ? {} : { model: chosenModel, effort: chosenEffort }),
        ...(chain.liveInfo.startedBy ? { startedBy: chain.liveInfo.startedBy } : {}),
        ...(chain.liveInfo.agentProfileId ? { agentProfileId: chain.liveInfo.agentProfileId } : {}),
        // The sandbox rides the chain as the bypass does (claudeCoordinator.ts's own comment says why)
        ...(chain.liveInfo.sandboxed ? { sandbox: true } : {}),
        // S6 R6: the new pty is born with what a takeover needs if this process dies before the rekey
        // commits — the claude side's field, same contract. awaitingPrompt is false: the carry-on
        // prompt rides this spawn (argv or first chat turn), so nothing is left to type. The tail starts
        // over on the new rollout (attachRollout starts it at the end), so no offset or state carries.
        restoreExtra: {
          rolledFrom: chain.liveId,
          roll: {
            ...this.snapshotOf(chain),
            currentIndex: toIndex,
            wait: null,
            awaitingPrompt: false,
            codex: {
              sessionId: smart ? null : codexSessionId,
              rolloutPath: dest ?? null,
              tailOffset: null,
              state: null,
              // Carry C-b: the blank slate has no rollout to name yet, so it names when to look from.
              ...(smart ? { locateSince: spawnAt } : {})
            }
          } satisfies RollSnapshot
        }
      })
      this.chains.delete(oldId)
      chain.killing = false
      chain.liveId = info.id
      chain.liveInfo = info
      chain.sandboxRefusalTold = undefined
      chain.lastOutputAt = this.now()
      chain.state = null
      chain.textHit = false
      chain.scanner = new CodexLimitScanner() // so the dead session's tail does not get glued onto the new session's output
      chain.modelChoice = new CodexModelChoiceScanner() // same reason — a half-drawn prompt must not join the new session's output
      chain.cycle.advanceTo(toIndex)
      this.chains.set(info.id, chain)
      if (dest !== undefined) {
        // The respawned codex resumes, so it appends to dest rather than creating a new rollout — there is
        // nothing to search for, and searching was exactly what broke here (see attachRollout). dest holds
        // the old account's rate_limits, which is why attachRollout starts the tail at the end.
        this.attachRollout(chain, codexSessionId, dest)
      } else {
        // 백지 재개 — 새 세션은 다른 대화다. 신원 필드를 비운다: 비우지 않으면 다음 롤이 지금 일부러
        // 두고 온 이 rollout 을 복사한다("백지 재개에서 반드시 지워야 하는 것"). priorReset·
        // priorAsked 도 함께 비운다 — attachRollout 이 정상 롤에서 같은 이유로 같은 일을 한다: 남겨
        // 두면 이 세션이 자기 rate_limits 를 한 번도 쓰기 전에 judgedByPriorBlock 이 지금 버린
        // 대화의 기록으로 판정해 버린다. unmappedWarned·preemptWarned 도 새 unmapped 에피소드가
        // 자기 로그를 낼 수 있도록 되돌린다. 새 rollout 은 아직 존재하지 않는 파일이므로 register()
        // 의 fresh-spawn 경로와 같은 방법으로 다시 찾는다 — 그 전까지는 unmapped 상태이므로 onLimit
        // 은 복사 없이 스스로 멈추고(대기를 예약하고) 재-locate 가 끝나야 다음 한도를 판정할 수 있다.
        chain.codexSessionId = null
        chain.rolloutPath = null
        chain.tail = null
        chain.priorReset = undefined
        chain.priorAsked = false
        chain.unmappedWarned = false
        chain.preemptWarned = false
        chain.locateSince = spawnAt
        this.startLocate(chain, target, { since: spawnAt })
        this.deps.log(
          `codex smart resume — rolled ${oldId} into a blank-slate session ${info.id} account=${target.label}`
        )
      }
      // Written once the new session's identity is settled, not before (carry C-b): written right after
      // the re-key it still named the old conversation's rollout and thread — a takeover in that window
      // would have tailed a file this chain had just left, and a blank slate would never have been found.
      this.snap(chain)
      // dest is sent along too, so the CodexRolloutWatcher re-registration (index.ts) can drop this copy from
      // its candidates. CoreEvents['session:rolled'] does not declare this field, but send()'s payload is
      // unknown so the extra field rides along safely — the renderer just ignores it. On a blank-slate roll
      // dest is undefined — there is no known rollout yet, and the watcher's own registration already
      // falls back to searching for one, the same as it does for any ordinary fresh spawn.
      this.deps.send('session:rolled', { oldSessionId: oldId, info, dest })
      this.pushState(chain, 'switching', { accountLabel: target.label, reattach: true })
      this.deps.log(`codex rolled ${oldId} → ${info.id} account=${target.label}`)
      if (!chat) {
        // No limit detected for 60 seconds after the switch → reset the consecutive block count.
        // What this timer observes is 60 seconds with **no limit detected** — not that a turn actually
        // ran (settleInPlace is the only site with that evidence). A chat chain is not given it at all:
        // it waits for the first turn that completes with no limit in it, which is the direct claim the
        // timer can only approximate (spec §14.6, `onChatStatus` and the tick).
        chain.healthyTimer = setTimeout(() => {
          chain.healthyTimer = null
          this.declareHealthy(chain)
        }, HEALTHY_MS)
      } else {
        // The evidence starts clean on every arrival — no turn of the old session's, and no limit of
        // its own, may be read as this account's. So does the status the edge is measured from (Ruling
        // 4d-6): the new session has run no turn yet, so its first non-idle status is a turn beginning.
        // And so does the shared-clear valve (Ruling 4d-7) — this is an arrival, which is what re-opens
        // it.
        chain.chatTurnDone = false
        chain.chatLimitInTurn = false
        chain.chatPrevStatus = 'idle'
        chain.chatValveSpent = false
      }
      this.pushState(chain, 'none')
    } catch (err) {
      this.deps.log(`codex roll failed: ${err instanceof Error ? err.message : String(err)}`)
      // **The state published here can be optimistic.** If the throw landed between the kill and the
      // re-key, this 'waiting' — and the resume the timer eventually fires — is addressed to a session
      // id that no longer exists; 'none' was the more honest state for that one window. The session was
      // already lost at that point and that fatality is pre-existing, not something the reschedule adds.
      // It is deliberately not distinguished: a flag saying "the kill already happened" would have to be
      // threaded through the whole kill→spawn→re-key sequence to be correct, and a wrong flag would
      // silence the reschedule on the aborts that need it.
      this.rescheduleAbortedRoll(chain, 'roll failed')
    } finally {
      chain.rolling = false
      chain.killing = false
      // An abort above (a wait armed, a hold queued) is for a session that is gone (audit RL-1): the chain goes.
      if (chain.exitedMidRoll && !chain.disposed) {
        this.deps.log(`codex roll dropped — the session exited during the roll session=${chain.liveId}`)
        this.disposeChain(chain)
      }
    }
  }

  /** A roll the chain may not make now (S6 R26) — the claude side's `requeueRoll`, same contract: its own
   *  timer so the tick keeps reading (R27), and dropped rather than made when the session printed output
   *  while held, because someone resumed it. Called from inside roll(), whose finally clears `rolling`. */
  private requeueRoll(chain: Chain, toIndex: number, why: string): void {
    if (chain.heldTimer || chain.disposed) return
    this.deps.log(`codex roll held — another process holds this pty (${why}) session=${chain.liveId}`)
    const outputAt = chain.lastOutputAt
    const fire = (): void => {
      chain.heldTimer = null
      if (chain.disposed) return
      if (!this.acts(chain)) {
        chain.heldTimer = setTimeout(fire, TICK_MS)
        return
      }
      if (chain.lastOutputAt > outputAt) {
        this.deps.log(`codex held roll dropped — the session printed output while held session=${chain.liveId}`)
        return
      }
      void this.roll(chain, toIndex).catch((err) => this.deps.log(`codex requeued roll failed: ${String(err)}`))
    }
    chain.heldTimer = setTimeout(fire, TICK_MS)
  }

  /** Refreshes `chain.loggedOut` from the login probe. Fire-and-forget from the tick: the verdict is a
   *  filter, not a gate, so a refresh that lands a tick late costs one attempt at most — the same
   *  attempt the chain made before this existed. Guarded across the await like every other tick worker:
   *  a chain disposed or re-keyed while the probes were in flight must not have a stale set written back.
   *
   *  **It runs for a waiting chain too** (ruling 4e-3) — see tick(), which calls it above the waitTimer
   *  guard. That is the only reason resumeAfterWait's check is worth anything: it reads a set refreshed
   *  within the last tick rather than one frozen when the wait was planned, and it is what lets the
   *  reschedule loop end when the person logs back in.
   *
   *  `loginRefreshing` latches one round at a time. The probes are I/O and the tick is 15 seconds; two
   *  slow rounds overlapping could otherwise resolve out of order and write an older verdict last. */
  private async refreshLoginState(chain: Chain): Promise<void> {
    const probe = this.deps.loginStatus
    if (!probe || chain.loginRefreshing) return
    chain.loginRefreshing = true
    const liveId = chain.liveId
    try {
      const pairs = await Promise.all(
        chain.accountIds.map(async (id) => [id, await probe(id).catch(() => true)] as const)
      )
      if (chain.disposed || chain.liveId !== liveId) return
      const out = new Set(pairs.filter(([, ok]) => !ok).map(([id]) => id))
      if (out.size !== chain.loggedOut.size || [...out].some((id) => !chain.loggedOut.has(id)))
        this.deps.log(
          out.size === 0
            ? `all accounts logged in session=${chain.liveId}`
            : `logged-out accounts session=${chain.liveId} ids=${[...out].join(',')}`
        )
      chain.loggedOut = out
    } finally {
      chain.loginRefreshing = false
    }
  }

  /** The 15-second tick — refreshes the state, applies verdict ① (reachedType with no phrase), the
   *  recovered block of a session that has no snapshot yet (judgedByPriorBlock — the only place that
   *  verdict can fire without a phrase) and fallback ③ (100% plus 30 seconds of no output) */
  private tick(): void {
    for (const chain of this.chains.values()) {
      if (chain.disposed) continue
      // Above the rolling/waitTimer guard, and above the tail check (ruling 4e-3). A waiting chain
      // still relearns login state, because the wait's target is re-checked at fire time against
      // **this** set: frozen for the wait's duration it would miss a target that logged out during the
      // wait — the exact failure §15 exists to stop — and a chain already in the logged-out reschedule
      // loop would never see the account come back, since rescheduleAbortedRoll re-arms waitTimer
      // inside its own fire callback. An unmapped chain (no tail) learns its accounts' login state for
      // the same reason. Nothing else may move up here: this call touches only chain.loggedOut, which
      // no roll in flight reads.
      void this.refreshLoginState(chain)
      if (chain.rolling || chain.waitTimer) continue
      if (!chain.tail) continue
      void this.refresh(chain).then(() => {
        if (chain.disposed || chain.rolling || chain.waitTimer) return
        if (!this.acts(chain)) {
          // Quiet (S6 R27, preflight R2): the rollout was read, and the event half of what it said is
          // dropped — in the tail's cache too, which hands a record back on every read that finds no new
          // line — so a limit the process holding the pty already handled is not acted on at wake. The
          // windows stay: they are facts about the account, not events.
          chain.tail?.forgetEvent()
          chain.state = chain.state ? { ...chain.state, error: null, reachedType: null } : null
          this.snap(chain)
          return
        }
        if (this.judgedByPriorBlock(chain)) return
        if (limitReached(chain.state)) {
          this.recordRecovery(chain)
          this.onLimit(chain, this.reasonOf(chain))
          return
        }
        if (maxedOut(chain.state) && this.now() - chain.lastOutputAt > FALLBACK_SILENCE_MS) {
          this.recordRecovery(chain)
          this.onLimit(chain, 'maxed+silent')
          return
        }
        // A chat chain's health evidence, consumed once every verdict above has come up empty (spec
        // §14.6). Reading the rollout first is the point of the ordering: codex has no limit event, so
        // the refusal that ended a turn is only known after `refresh` above has read the record, and a
        // turn that ended in a limit must not be counted. The outer loop skips a chain with no tail, so
        // an unmapped chat chain never declares health — correctly: nothing was read.
        //
        // The **shared** clear is passed only on the first clean turn after an arrival (Ruling 4d-7).
        // It is latched here rather than inside declareHealthy so the pty timer path stays exactly what
        // it was — that path arms its timer once per arrival and so is its own latch already.
        if (chain.kind === 'chat' && chain.chatTurnDone) {
          chain.chatTurnDone = false
          this.declareHealthy(chain, !chain.chatValveSpent)
          chain.chatValveSpent = true
        }
        this.snap(chain)
      })
    }
  }

  /** What this chain is, for another process to carry on (S6 R4). */
  private snapshotOf(chain: Chain): RollSnapshot {
    const now = this.now()
    const blocks: Record<string, BlockRecord> = {}
    for (const id of chain.accountIds) {
      const b = this.deps.blocks.get(id, now)
      if (b) blocks[id] = { ...b }
    }
    return {
      v: ROLL_SNAPSHOT_VERSION,
      provider: 'codex',
      // Copies, not the chain's own arrays and objects (review M3) — the claude side's snapshotOf says why.
      accountIds: [...chain.accountIds],
      currentIndex: chain.cycle.currentIndex,
      streak: chain.cycle.streakCount,
      recovery: chain.recovery.map((r) => (r ? { ...r } : null)),
      blocks,
      wait: chain.waitPlan ? { ...chain.waitPlan } : null,
      inPlaceUsed: chain.inPlaceUsed,
      rolledAt: null,
      awaitingPrompt: false,
      codex: {
        sessionId: chain.codexSessionId,
        rolloutPath: chain.rolloutPath,
        tailOffset: chain.tail?.offset ?? null,
        state: chain.state ? structuredClone(chain.state) : null,
        ...(chain.rolloutPath === null && chain.locateSince !== null ? { locateSince: chain.locateSince } : {})
      },
      writtenAt: now
    }
  }

  /** Writes the snapshot when something a restore reads changed. Never throws: a note that could not be
   *  written costs a takeover its freshness, never a roll. */
  private snap(chain: Chain): void {
    const write = this.deps.snapshot
    if (!write || chain.disposed) return
    const s = this.snapshotOf(chain)
    const key = snapshotKey(s)
    if (key === chain.snapKey) return
    chain.snapKey = key
    try {
      write(chain.liveId, s)
    } catch (err) {
      this.deps.log(`codex snapshot write failed session=${chain.liveId}: ${String(err)}`)
    }
  }

  private pushState(
    chain: Chain,
    state: RollStateEvent['state'],
    extra?: Partial<RollStateEvent>
  ): void {
    chain.stateSeq++ // the generation advances on every publication — the basis for deciding whether a deferred publication is stale
    const payload: RollStateEvent = { sessionId: chain.liveId, state, ...extra }
    // The lasting states are what a late-mounting renderer has to be able to read back; the momentary
    // ones (nudged/stalled) the renderer never keeps as a banner, so they must not overwrite the last
    // lasting one either. 'none' clears it.
    if (state === 'none') chain.lastState = null
    else if (state !== 'nudged' && state !== 'stalled') chain.lastState = payload
    this.deps.send('session:rollState', payload)
  }

  private disposeChain(chain: Chain): void {
    if (chain.disposed) return
    chain.disposed = true
    for (const t of [chain.locateTimer, chain.waitTimer, chain.healthyTimer, chain.heldTimer]) if (t) clearTimeout(t)
    this.chains.delete(chain.liveId)
    this.pushState(chain, 'none')
    this.deps.log(`codex chain disposed session=${chain.liveId}`)
    if (this.chains.size === 0 && this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }

  private ensureTicker(): void {
    if (!this.ticker) this.ticker = setInterval(() => this.tick(), TICK_MS)
  }
}
