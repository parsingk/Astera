import { stripAnsi } from '../../rolling/detect'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../../sessions/pty'
import { CHECK_DETAIL_MAX, CHECK_PENDING_FIRST_WAIT_MS, CHECK_PENDING_MAX_WAIT_MS, CHECK_TIMEOUT_MS, type CheckDiagnostic, type CheckResult } from '../types'
import { CHECK_SUMMARY_MAX, pluginIdOfCheck, spokenLimit, unavailable, type CompletionCheckPrevious, type PluginCheckAnswer } from '../pluginChecks'
import { clip } from '../../sources/answers'
import { GITHUB_CI_CHECK } from '../../github/lifecycle'
import type { TestReportSpec } from '../../run/types'
import { t, type Lang } from '../../i18n'
import type { ReadReport } from '../../tests/read'

// Validation run sequencing. Knows neither RunManager nor OrchState — only a runner and two callbacks,
// which is what lets tests reach it (inside ipc.ts they could not).
//
// One at a time per cwd. RunManager runs any number of things in one project, so this is not a seat
// that has to be waited for — it is a policy: two validations in the same working tree share a build
// directory and compete for ports. Workers in their own worktrees do not collide; --worktree current
// workers share the project root, and those are the ones this queue keeps apart. The user's own runs
// are not part of it: a validation starts beside whatever they have running.
//
// **한 항목은 check 목록이다**(설계 §7). 순서대로 돌리고 첫 실패에서 멈춘다 — typecheck 가 깨졌는데 테스트를
// 돌리는 것은 분 단위 낭비이고 진단도 흐려진다. 뒤의 check 는 not-run 으로 기록한다. check 마다 타이머가
// 있고, 첫 timeout 은 그 check 를 한 번 다시 띄우며 두 번째는 onCannotRun 이다 — timeout 은 코드 실패가
// 아니다(명세 §19).
//
// **A `plugin:` entry is asked, not started** (plugin Phase 5 C8). It keeps its place in the order and the stop at
// the first failure; it has no terminal, so no exit, no timer here (the request carries the time limit, C2) and no
// early exit. An `error` answer is asked once more at once, as a first timeout is; a second settles the round with it,
// and the verdict (applyValidationResult) puts it to a person (C9).
//
// **A `pending` answer is not a result** (PE-B part 2). The entry keeps its place and its folder, waits, and asks the
// same check again with what it said (`previous`), each call within what is left of one budget, CHECK_TIMEOUT_MS from
// the round's first ask of that check. Still pending once less than a second of it is left, the check is recorded as
// unknown. An `unknown` answer is recorded at once: `status: 'error'` with `unknown: true`, which the verdict puts to a
// person in its own words. Every ask goes through the runner, which answers 'skip' once the Task has left validating.

/** Asks a completion check plugin for one `plugin:` entry (plugin Phase 5 C8). Its failure to answer is an `error`
 *  answer, not a rejection; it rejects only when it could not ask at all (the path guard refused, the Task is gone),
 *  which is a check that could not start (onCannotRun). `'skip'` as ValidatorRunner.start's. `timeoutMs` is the call's
 *  limit; `previous`, on an ask after a `pending` answer, what the check said (PE-B part 2). */
export interface ValidatorPluginRunner {
  run(a: { cwd: string; taskId: string; configId: string; timeoutMs: number; previous?: CompletionCheckPrevious; recheck?: string }): Promise<PluginCheckAnswer | 'skip'>
}

/** How long to wait before asking a pending check again (PE-B part 2): what it said, else 10 s doubling to 60 s. */
export const pendingWaitMs = (count: number, retryAfterSeconds?: number): number =>
  retryAfterSeconds !== undefined ? retryAfterSeconds * 1000 : Math.min(CHECK_PENDING_FIRST_WAIT_MS * 2 ** (count - 1), CHECK_PENDING_MAX_WAIT_MS)

/** Less than this left of a pending check's budget is no time for another call. */
const MIN_CALL_MS = 1000

export interface ValidatorRunner {
  /** Starts the run and returns its id. Throws when it cannot start — that reason becomes the Gate's
   *  question.
   *
   *  **'skip' is not a failure.** It means the entry is no longer work to do — while it waited in the
   *  queue the Task left validating (a person rescued it by hand through task-update) and there is no
   *  longer a place for the result. Throwing would open a Gate and undo the person's decision
   *  (ready/failed -> blocked is allowed by the transition table), so a quiet exit from the queue has
   *  to exist. The judgement sits on this interface because the runner is a closure in ipc.ts that tests
   *  do not reach — it reports the fact, and this class decides what to do with it.
   *
   *  **`unavailable` is not a failure either** (Task K, rule E5): the Task's workers ran in a sandbox this check cannot
   *  be put in (the account's Windows sandbox not set up, the sandbox runtime missing, a Docker check), and it was not
   *  run outside it. The round settles with it as a check that could not be made, which the verdict puts to a person.
   *  `outsideSandbox`: it runs outside any sandbox though its workers were sandboxed (Claude Code on Windows, which has
   *  none), recorded on its result. `hiddenEnv`: the variables the Credentials list kept from it, by name, recorded on
   *  its result too (fix round 2). `sandboxFailed`: it runs through Astera's check runner (core/sandbox/checkRunner.ts):
   *  asked with its exit code and output, it gives the words for a sandbox that stopped before the check started, as the
   *  runner says by its own exit code and mark, or null for the check's own result. Such an exit is a check that could not
   *  be made, not a failure (fix rounds 2 and 3, M1 and N1). */
  start(a: {
    cwd: string
    taskId: string
    configId: string
    /** The round's name, when it is a second look at a finished Task's checks (enqueue) */
    recheck?: string
  }): Promise<
    | {
        runId: string
        name: string
        outsideSandbox?: true
        hiddenEnv?: string[]
        sandboxFailed?: (exitCode: number, output: string) => string | null
        /** The configuration's test report (Phase 3 Part 2): a failed run's failures are read from it */
        testReport?: TestReportSpec
      }
    | { unavailable: string; name: string }
    | 'skip'
  >
  /** That run's recent output */
  output(runId: string): string
  /** timeout 이 부른다. 이어 오는 exit 는 timed-out 으로 읽힌다 */
  stop(runId: string): void
}

/** Why a recheck could not be run, where the app has words of its own for it; any other reason is given as it came. */
export type CannotRunCause = 'stopped' | { timedOut: string }

interface Pending {
  taskId: string
  cwd: string
  configIds: string[]
  /** What every call about this entry carries: the round's name, when it is a recheck */
  round: { recheck?: string }
  /** 지금 도는(또는 다음에 띄울) check 의 자리 */
  index: number
  results: CheckResult[]
  /** The run this entry started, once it has. Exits are matched against it — an exit naming no head is
   *  somebody else's run and is ignored. */
  runId: string | null
  /** 지금 도는 check 의 RunConfig.name — 결과와 사유 문구에 쓴다 */
  name: string | null
  /** The check running now runs outside any sandbox though its workers were sandboxed (Task K); set at each start */
  outsideSandbox: boolean
  /** The variables the Credentials list kept from the check running now, by name (fix round 2); set at each start */
  hiddenEnv: string[]
  /** The check running now runs through Astera's check runner: its exit read for a sandbox that stopped before the check
   *  started (fix rounds 2 to 4, M1, N1 and R1); null for any other run. Set at each start */
  sandboxFailed: ((exitCode: number, output: string) => string | null) | null
  /** The test report of the check running now, when its configuration names one (Phase 3 Part 2); set at each start */
  testReport: TestReportSpec | null
  startedAt: string | null
  /** Whether this entry's exit is already being settled. The same head's exit can arrive twice —
   *  settling is an await, and a second exit landing inside it still finds the head at the front. This
   *  flag is what makes that second exit a no-op; advance's identity check below is the layer beneath. */
  settling: boolean
  /** The user stopped this validation run (markStopped). Its exit is then not a result but "could not
   *  prove it", and goes to onCannotRun rather than onSettled. */
  stopped: boolean
  /** timeout 이 stop 을 불렀다. 다음 exit 는 결과가 아니라 timed-out 이다 */
  timedOut: boolean
  /** 한 번 timeout 을 낸 configId 들. 두 번째면 onCannotRun */
  timedOutOnce: Set<string>
  /** The plugin checks that answered `error` once this round: a second settles it (plugin Phase 5 C9) */
  erroredOnce: Set<string>
  /** The plugin check being asked now (PE-B part 2): when the round first asked it (its budget starts there), how many
   *  times it answered pending, the state it last gave and that answer, and whether a wait is what led to this ask.
   *  Cleared once the check has a result. */
  pending: { configId: string; count: number; since: string; sinceMs: number; state?: string; last?: PluginCheckAnswer; waiting: boolean } | null
  /** A run's time limit, or a pending plugin check's wait (cleared by advance) */
  timer: ReturnType<typeof setTimeout> | null
}

/** How many early exits (see TaskValidator.earlyExits) are kept at most. Only exits that land while a
 *  start is in flight are kept, and the map is emptied as soon as no start is, so this is a backstop
 *  against a burst of other runs' exits, not the working bound. */
const EARLY_EXIT_LIMIT = 64

export class TaskValidator {
  /** cwd -> queue. The head is the one running now */
  private queues = new Map<string, Pending[]>()
  /** **Exits that arrived before their run's id was known** (review I1). startCheck learns the runId only
   *  in the continuation after `await runner.start(...)`, but an exit can be queued as a microtask
   *  *inside* that start — the app's Host pty factory does exactly that when it spawns while the socket
   *  is down (src/main/host/ptyFactory.ts, startDead) — and so reach onRunExit first, naming no head.
   *  Dropping it was a stall: the timeout's stop is then a no-op on a run that has already gone, no
   *  second exit ever comes, and that cwd's queue waits until the app restarts.
   *
   *  So an exit naming no head is kept here, **but only while some start is in flight**
   *  (startsInFlight), and startCheck takes its own run's exit out as it records the runId and replays
   *  it. When the last in-flight start finishes the map is emptied — anything left was some other run's
   *  exit (the user's own, a settled validation's duplicate), which onRunExit ignores anyway. runIds are
   *  unique, so a kept exit can only ever be applied to the run that produced it. */
  private earlyExits = new Map<string, number>()
  /** runner.start calls not yet returned — the window in which earlyExits collects. */
  private startsInFlight = 0
  private readonly timeoutMs: number
  private readonly pendingWait: (count: number, retryAfterSeconds?: number) => number

  constructor(
    private deps: {
      runner: ValidatorRunner
      /** How a `plugin:` entry is asked (plugin Phase 5 C8). Absent: each is an `error` that says so. */
      plugins?: ValidatorPluginRunner
      onSettled: (a: { taskId: string; cwd: string; results: CheckResult[]; recheck?: string }) => Promise<void>
      /** `cause` is said of a recheck alone: a verdict's own round asks a person, in the reason's words */
      onCannotRun: (a: { taskId: string; reason: string; recheck?: string; cause?: CannotRunCause }) => Promise<void>
      /** A round that reaches `github:ci` (GitHub lifecycle §4): its results so far go to the Host, which settles the
       *  round with the CI result. Absent: that entry cannot be run here. A rejection is the reason it could not;
       *  'skip', a round nobody needs any more (the Task left validating, or its round is already the Host's). */
      onHandedOff?: (a: { taskId: string; cwd: string; done: CheckResult[] }) => Promise<void | 'skip'>
      log?: (message: string) => void
      /** The app's language, for a reason a person reads (blockForValidation puts it in its question). Absent: English */
      lang?: () => Lang
      /** Reads a check's test report (core/tests/read.ts; Phase 3 Part 2). Absent: a failed check lists no report failures. */
      readTestReport?: (a: { cwd: string; spec: TestReportSpec; sinceMs: number }) => Promise<ReadReport>
      /** 테스트 주입용. 배선은 넘기지 않는다. A plugin check's budget across its pending answers too (PE-B part 2) */
      timeoutMs?: number
      /** Test seam: the wait before a pending plugin check is asked again (pendingWaitMs) */
      pendingWait?: (count: number, retryAfterSeconds?: number) => number
    }
  ) {
    this.timeoutMs = deps.timeoutMs ?? CHECK_TIMEOUT_MS
    this.pendingWait = deps.pendingWait ?? pendingWaitMs
  }

  /** `done`: the results a round already has, carried in front of the ones this runs: a round a person let go on past
   *  a check that could not be made (plugin Phase 5 C9 `skip-check`). `recheck`: a finished Task's checks run again
   *  (recheck.ts), under that name; the runner, the plugins and both callbacks are told it, and nothing here differs. */
  enqueue(a: { taskId: string; cwd: string; configIds: string[]; done?: CheckResult[]; recheck?: string }): void {
    // 중복 configId 를 지운다(첫 자리만 남긴다) — timedOutOnce 는 configId 로 키를 잡으므로, 같은
    // id 가 두 번 있으면 둘째 자리의 *첫* timeout 이 이미 "두 번째"로 읽혀 곧장 onCannotRun 으로 간다.
    const configIds = [...new Set(a.configIds)]
    const entry: Pending = {
      taskId: a.taskId, cwd: a.cwd, configIds, round: a.recheck === undefined ? {} : { recheck: a.recheck }, index: 0, results: [...(a.done ?? [])],
      runId: null, name: null, outsideSandbox: false, hiddenEnv: [], sandboxFailed: null, testReport: null, startedAt: null, settling: false, stopped: false,
      timedOut: false, timedOutOnce: new Set(), erroredOnce: new Set(), pending: null, timer: null
    }
    const q = this.queues.get(a.cwd)
    if (q) {
      q.push(entry)
      return
    }
    this.queues.set(a.cwd, [entry])
    void this.startHead(a.cwd)
  }

  /** Whether a validation of this Task is queued or running here, settling included: an entry leaves
   *  its queue only once its `onSettled` or `onCannotRun` has committed (`advance`). The Host's driver
   *  asks this before it gates a Task left `validating` (final review I1). */
  holds(taskId: string): boolean {
    for (const q of this.queues.values()) if (q.some((e) => e.taskId === taskId)) return true
    return false
  }

  /** Fed from RunManager's onStatus. Every run's exit comes through — the user's own, a validation that
   *  already settled — so anything that is not a queue head is ignored. */
  onRunExit(a: { runId: string; exitCode: number }): void {
    const found = this.headFor(a.runId)
    if (!found) {
      this.rememberEarlyExit(a)
      return
    }
    const { cwd, head } = found
    // **An exit that only says the app lost sight of the run is not a result.** The socket to the Host
    // dropped; the build is still running there and the reconnect re-adopts it under the same runId, so
    // the real exit reaches this same head afterwards and settles it. Read as a result it is a failed
    // validation, and three of those trip that Task's breaker over a network hiccup — the same
    // reasoning `markStopped` already applies to a stopped run, one step further: this is not even
    // "could not prove it", it is "the app has not been told yet".
    //
    // Nothing is settled and nothing advances, so the head keeps the queue for its cwd. If the run
    // really did die with its Host, no exit ever arrives and that cwd's queue waits until the app is
    // restarted — the stall side of the same asymmetry the Dispatch and the coordinator slot take.
    if (a.exitCode === PTY_LOST_SIGHT_EXIT_CODE) {
      this.deps.log?.(`validation run=${a.runId} task=${head.taskId} was lost sight of, not settled`)
      return
    }
    // The same head's exit can arrive twice — settling is an await, and a second exit landing inside it
    // still finds the head at the front. Settle once.
    if (head.settling) return
    head.settling = true
    this.clearTimer(head)
    const configId = head.configIds[head.index]
    const name = head.name ?? configId
    const now = new Date().toISOString()
    // 사용자 정지가 timeout 보다 먼저다 — 둘 다 "증명하지 못했다" 지만 정지는 사람의 결정이고, 그 뒤에 이
    // check 를 다시 띄우는 것은 그 결정을 무시하는 것이다.
    if (head.stopped) {
      head.stopped = false // the mark is consumed
      void this.cannotRun(cwd, head, t(this.deps.lang?.() ?? 'en', 'jobs.gate.validationStopped'), 'stopped')
      return
    }
    if (head.timedOut) {
      head.timedOut = false
      if (!head.timedOutOnce.has(configId)) {
        // 첫 timeout: 같은 check 를 한 번 다시(명세 §19). 결과는 기록하지 않는다 — 이 라운드의 판정이 아니다.
        // runId·name 을 먼저 지운다 — settling 을 내리기 전에 지우지 않으면, startCheck 의
        // await runner.start(...) 가 끝나기 전에(실제 배선에서는 파일시스템 I/O 다) 방금 끝난 run 의
        // 중복 exit 가 도착했을 때 headFor 가 옛 runId 로 이 head 를 다시 찾아 settling=false 를
        // 통과하고, timedOut 도 이미 꺼져 있으니 이 exit 를 코드 실패로 정산해 버린다 — timeout 이
        // 명세가 금지하는 코드 실패로 워커에게 가는 경로다.
        head.runId = null
        head.name = null
        head.timedOutOnce.add(configId)
        head.settling = false
        this.deps.log?.(`check "${name}" timed out once task=${head.taskId} — retrying it`)
        void this.startCheck(cwd, head)
        return
      }
      // 'timed-out' 은 여기서 기록되지만 onCannotRun 은 {taskId, reason} 만 나른다 — 이 결과와 그
      // 앞에 이미 통과한 check 들의 결과는 지금 onCannotRun 을 처리하는 쪽(Gate)에는 닿지 않는다.
      // CheckResult.status 의 주석이 말하는 "화면과 Journal" 은 아직 이 값을 읽는 자리가 없다 —
      // Gate 가 열릴 때 head.results 를 함께 넘기는 자리가 생기면 그때 쓴다.
      head.results.push({
        configId, name, status: 'timed-out', startedAt: head.startedAt ?? undefined, endedAt: now,
        ...(head.hiddenEnv.length > 0 ? { hiddenEnv: [...head.hiddenEnv] } : {})
      })
      // That round is not committed (onCannotRun carries the reason alone), so its question is where a person meets a check
      // that hung, perhaps for a login or a token the Credentials list kept from it: the words name those, by name, as a
      // failed result's line does (Task K fix round 4, R3)
      const without = head.hiddenEnv.length > 0 ? `; it started without ${head.hiddenEnv.join(', ')}, which the Credentials list hides there` : ''
      void this.cannotRun(cwd, head, `check "${name}" timed out twice (${this.timeoutMs}ms each)${without}`, { timedOut: name })
      return
    }
    // **Stripped here, not at display time.** This value's readers are not only the screen — it goes
    // into Task.result and the status message body, which the coordinator LLM reads to decide on a
    // retry. Stripping only on screen leaves the deciding side reading control characters. RunPanel's
    // xterm is untouched — that is a terminal and escapes do their job there.
    const output = stripAnsi(this.deps.runner.output(a.runId))
    // The sandbox stopped before the check started, as Astera's runner says by its own exit code and last line (fix round
    // 2, M1): settled as a check that could not be made, which asks a person, as a sandbox that could not be put around it
    // before the start does (rule E5). Only a run through the runner is read so: a check outside any sandbox, or a
    // `codex sandbox` straight in its pty, never goes through it
    const stoppedBefore = head.sandboxFailed?.(a.exitCode, output) ?? null
    if (stoppedBefore !== null) {
      this.deps.log?.(`check "${name}" task=${head.taskId}: the sandbox stopped before the check started: ${stoppedBefore}`)
      // Its output kept, which the words point the person to (fix round 3, N4)
      head.results.push({ configId, name, status: 'error', summary: stoppedBefore, outputTail: output, startedAt: head.startedAt ?? undefined, endedAt: now })
      for (const rest of head.configIds.slice(head.index + 1)) head.results.push({ configId: rest, name: rest, status: 'not-run' })
      this.settle(cwd, head)
      return
    }
    const passed = a.exitCode === 0
    const result: CheckResult = {
      configId, name, status: passed ? 'passed' : 'failed', exitCode: a.exitCode, outputTail: output,
      startedAt: head.startedAt ?? undefined, endedAt: now,
      ...(head.outsideSandbox ? { outsideSandbox: true as const } : {}),
      ...(head.hiddenEnv.length > 0 ? { hiddenEnv: [...head.hiddenEnv] } : {})
    }
    head.results.push(result)
    // The test report its configuration names (Phase 3 Part 2), read before anything goes on: how many tests ran, and of a
    // check that failed which. The head keeps its cwd's queue meanwhile, as an asked plugin check does
    const spec = head.testReport
    const reading = spec !== null && this.deps.readTestReport ? this.reportOf(head.cwd, spec, head.startedAt ?? now, passed) : null
    if (passed && head.index + 1 < head.configIds.length) {
      // 같은 이유로 runId·name 을 먼저 지운다(위 첫 timeout 자리와 같은 창) — 지우지 않으면 다음
      // check 의 시작이 끝나기 전에 이 check 의 중복 exit 가 도착했을 때 그것이 다음 check 의 결과로
      // (틀린 configId·이름으로) 기록되고, 0 exit 면 index 가 다시 올라 그 다음 check 를 통째로
      // 건너뛴다. advance 가 이 entry 를 큐에서 내보낸 뒤에도 늦게 끝나는 startCheck 가 runId·timer
      // 를 그 entry 에 얹으면, 이미 다음 entry 가 돌기 시작한 그 cwd 에 PTY 가 하나 더 도는 것과
      // 같다 — 이 클래스가 막으려는 바로 그 것.
      head.runId = null
      head.name = null
      const goOn = (): void => {
        head.index += 1
        head.settling = false
        void this.startCheck(cwd, head)
      }
      if (reading === null) goOn()
      else
        void reading.then((found) => {
          Object.assign(result, found)
          goOn()
        })
      return
    }
    if (!passed)
      // 돌리지 않은 check 의 이름은 여기서 모른다 — configId 를 적어 두면 받는 쪽(validation.ts 의 named)이
      // 구성에서 이름을 찾아 채운다.
      for (const rest of head.configIds.slice(head.index + 1))
        head.results.push({ configId: rest, name: rest, status: 'not-run' })
    void (async () => {
      if (reading) Object.assign(result, await reading)
      await this.deps.onSettled({ taskId: head.taskId, cwd, results: head.results, ...head.round })
    })()
      .catch((e) => this.deps.log?.(`validation settle failed task=${head.taskId}: ${String(e)}`))
      .finally(() => this.advance(cwd, head))
  }

  /** What a check's test report adds to its result: how many tests came to what, and of a check that failed its
   *  diagnostics, each failed or errored case, at most 20, with the count beyond. Only a fresh report counts; a stale or
   *  unreadable one adds nothing, one cut at its end no count, and none changes a status. Never rejects. A diagnostic's
   *  message names the test only: a finding's fingerprint is its message, and a still-failing test whose words changed
   *  ("expected 3 to be 4", then "expected 5 to be 4") stays the same finding (final review I6). The words are its `detail`. */
  private async reportOf(cwd: string, spec: TestReportSpec, startedAt: string, passed: boolean): Promise<Pick<CheckResult, 'tests' | 'diagnostics' | 'diagnosticsTotal'>> {
    try {
      const r = await this.deps.readTestReport!({ cwd, spec, sinceMs: Date.parse(startedAt) })
      if (r.outcome === 'unknown' || r.stale || !r.report) return {}
      const { cases, truncated } = r.report
      const failed = cases.filter((c) => c.status === 'failed' || c.status === 'errored')
      const skipped = cases.filter((c) => c.status === 'skipped').length
      const tests = truncated ? {} : { tests: { passed: cases.length - failed.length - skipped, failed: failed.length, skipped } }
      if (passed || failed.length === 0) return tests
      const diagnostics = failed.slice(0, 20).map((c): CheckDiagnostic => {
        const file = c.failure?.file ?? c.file
        const detail = c.failure ? clip(stripAnsi(c.failure.message).trim(), CHECK_DETAIL_MAX) : ''
        return {
          ...(file !== undefined ? { file } : {}),
          ...(file !== undefined && c.failure?.line !== undefined ? { line: c.failure.line } : {}),
          message: [...c.suite, c.name].join(' > '),
          ...(detail !== '' ? { detail } : {}),
          severity: 'error'
        }
      })
      return { ...tests, diagnostics, ...(failed.length > diagnostics.length ? { diagnosticsTotal: failed.length } : {}) }
    } catch (e) {
      this.deps.log?.(`test report of a check not read cwd=${cwd}: ${String(e)}`)
      return {}
    }
  }

  /** The user stopped this validation run (run.stop). Only the mark is left here; the judgement is made
   *  by the exit that follows — a stop cannot be told apart by exit code alone. A run that is not a head
   *  is not a validation, so nothing happens. */
  markStopped(runId: string): void {
    const found = this.headFor(runId)
    if (found) found.head.stopped = true
  }

  /** Keeps an exit that names no head, while a start is in flight (earlyExits). A lost-sight exit is not
   *  kept: it is not a result (onRunExit), and the real exit follows under the same runId. */
  private rememberEarlyExit(a: { runId: string; exitCode: number }): void {
    if (this.startsInFlight === 0 || a.exitCode === PTY_LOST_SIGHT_EXIT_CODE) return
    this.earlyExits.set(a.runId, a.exitCode)
    if (this.earlyExits.size > EARLY_EXIT_LIMIT) {
      const oldest = this.earlyExits.keys().next().value
      if (oldest !== undefined) this.earlyExits.delete(oldest)
    }
  }

  private clearTimer(head: Pending): void {
    if (head.timer) clearTimeout(head.timer)
    head.timer = null
  }

  private headFor(runId: string): { cwd: string; head: Pending } | null {
    for (const [cwd, q] of this.queues) {
      const head = q[0]
      if (head && head.runId === runId) return { cwd, head }
    }
    return null
  }

  private async startHead(cwd: string): Promise<void> {
    const head = this.queues.get(cwd)?.[0]
    if (!head) return
    await this.startCheck(cwd, head)
  }

  /** head 의 index 번째 check 를 띄운다. skip·시작 실패의 처리는 옛 startHead 그대로다 */
  private async startCheck(cwd: string, head: Pending): Promise<void> {
    const configId = head.configIds[head.index]
    // A carried round with nothing left to run is whole: its results are the verdict's (C9 skip-check of the last check)
    if (configId === undefined && head.index === 0 && head.results.length > 0) {
      this.settle(cwd, head)
      return
    }
    if (configId === GITHUB_CI_CHECK) {
      await this.handOff(cwd, head)
      return
    }
    if (configId !== undefined && pluginIdOfCheck(configId) !== null) {
      await this.askPlugin(cwd, head, configId)
      return
    }
    if (configId === undefined) {
      // 빈 목록은 onSettled 로 보내지 않는다 — results: [] 는 위쪽에서 [].every(...) 로 통과로
      // 읽혀 "검증할 것이 없다"가 "검증 통과"가 된다. 이것은 그 자체로 배선 결함이다: 배선은
      // checkConfigIdsOf 가 비면 아예 enqueue 하지 않아야 하므로, 여기 닿았다는 것은 그 규칙이
      // 깨졌다는 뜻이고 onCannotRun 이 그 신호를 사람에게(Gate) 넘기는 자리다.
      void this.cannotRun(cwd, head, t(this.deps.lang?.() ?? 'en', 'jobs.gate.validationNoChecks'))
      return
    }
    // Carried out of the try so advance is called after it, not inside
    let brokenReason: string | null = null
    let skipped = false
    /** The sandbox could not be put around this check (Task K): settled as a check that could not be made */
    let unavailable: { reason: string; name: string } | null = null
    /** This run's exit, if it arrived before the runId below was recorded (earlyExits). */
    let early: { runId: string; exitCode: number } | null = null
    this.startsInFlight++
    try {
      const outcome = await this.deps.runner.start({ cwd, taskId: head.taskId, configId, ...head.round })
      if (outcome === 'skip') skipped = true
      else if ('unavailable' in outcome) unavailable = { reason: outcome.unavailable, name: outcome.name }
      // **The exit can beat this assignment.** node-pty delivers its exit from the event loop, after this
      // continuation — but a runner may queue it as a microtask inside start (the app's Host pty factory
      // does, for a spawn that never reached the Host), and that microtask runs before this continuation.
      // onRunExit then finds no head and keeps the exit in earlyExits; it is taken out and replayed below,
      // once the runId and the timer are in place (review I1).
      else {
        head.runId = outcome.runId
        head.name = outcome.name
        head.outsideSandbox = outcome.outsideSandbox === true
        head.hiddenEnv = outcome.hiddenEnv ?? []
        head.sandboxFailed = outcome.sandboxFailed ?? null
        head.testReport = outcome.testReport ?? null
        head.startedAt = new Date().toISOString()
        head.timer = setTimeout(() => {
          if (head.runId !== outcome.runId || head.settling) return
          head.timedOut = true
          this.deps.log?.(`check "${outcome.name}" task=${head.taskId} exceeded ${this.timeoutMs}ms — stopping it`)
          this.deps.runner.stop(outcome.runId)
        }, this.timeoutMs)
        const code = this.earlyExits.get(outcome.runId)
        if (code !== undefined) {
          this.earlyExits.delete(outcome.runId)
          early = { runId: outcome.runId, exitCode: code }
        }
      }
    } catch (e) {
      // It never started, so no exit will come. Not advancing here would block that cwd for ever.
      this.deps.log?.(`validation could not start task=${head.taskId}: ${String(e)}`)
      brokenReason = String(e)
    } finally {
      this.startsInFlight--
      if (this.startsInFlight === 0) this.earlyExits.clear()
    }
    // Replayed outside the try: onRunExit's own failures are not "could not start". Caught all the same —
    // this runs inside an async method nobody awaits, so a throw here would be an unhandled rejection,
    // and in the Host that ends the process (Task 6 re-review m5).
    if (early) {
      try {
        this.onRunExit(early)
      } catch (e) {
        this.deps.log?.(`early exit replay failed run=${early.runId} task=${head.taskId}: ${String(e)}`)
      }
    }
    // An entry that is no longer work leaves quietly — no onCannotRun, no failure record. The queue has to
    // keep moving, so advance is called (its identity check drops exactly this entry). The point is that a
    // stale validation must not undo a person's rescue; the purpose of the check itself — not running a
    // build for minutes over a Task that has already moved on — stays.
    if (skipped) {
      this.deps.log?.(`validation no longer needed task=${head.taskId} cwd=${cwd}`)
      this.advance(cwd, head)
      return
    }
    if (unavailable !== null) {
      // As a plugin check that could not be made settles (askPlugin): recorded with its reason, the checks after it not
      // run, and the verdict (applyValidationResult) asks a person. Not asked again at once: nothing a moment changes
      // would put the sandbox around it
      this.deps.log?.(`check "${unavailable.name}" could not be put in the sandbox task=${head.taskId}: ${unavailable.reason}`)
      const now = new Date().toISOString()
      head.results.push({ configId, name: unavailable.name, status: 'error', summary: unavailable.reason, startedAt: now, endedAt: now })
      for (const rest of head.configIds.slice(head.index + 1)) head.results.push({ configId: rest, name: rest, status: 'not-run' })
      this.settle(cwd, head)
      return
    }
    if (brokenReason !== null) await this.cannotRun(cwd, head, brokenReason)
  }

  /** The round ends with no results: why goes to onCannotRun, and the queue moves on whatever that comes to. */
  private async cannotRun(cwd: string, head: Pending, reason: string, cause?: CannotRunCause): Promise<void> {
    await this.deps
      .onCannotRun({ taskId: head.taskId, reason, ...head.round, ...(head.round.recheck !== undefined && cause !== undefined ? { cause } : {}) })
      .catch((e) => this.deps.log?.(`onCannotRun failed task=${head.taskId}: ${String(e)}`))
    this.advance(cwd, head)
  }

  /** Asks the plugin for the head's `plugin:` check (plugin Phase 5 C8, C9). The same moves as a run's exit: a pass goes
   *  on, a failure stops the round, the checks after it not run. An `error` is asked once more; a second is recorded and
   *  settles the round. A `pending` is asked again after a wait, within the check's budget (PE-B part 2). **Identity-
   *  checked after the await**: the entry may have left its queue meanwhile. */
  private async askPlugin(cwd: string, head: Pending, configId: string): Promise<void> {
    // This check's waiting: its budget starts at the round's first ask of it
    if (head.pending?.configId !== configId) {
      const now = Date.now()
      head.pending = { configId, count: 0, since: new Date(now).toISOString(), sinceMs: now, waiting: false }
    }
    const p = head.pending
    const left = (): number => this.timeoutMs - (Date.now() - p.sinceMs)
    const waited = p.waiting
    p.waiting = false
    // Still pending, and no time left for another call
    if (waited && p.last !== undefined && left() < MIN_CALL_MS) {
      this.recordPlugin(cwd, head, configId, this.stillPending(p.last))
      return
    }
    head.startedAt = p.since
    // Before any pending answer, a call has the whole budget, as a check always had; after one, what is left of it
    const timeoutMs = p.count === 0 ? this.timeoutMs : Math.max(MIN_CALL_MS, Math.floor(left() / 1000) * 1000)
    const previous: CompletionCheckPrevious | undefined = p.count > 0 ? { pending: p.count, since: p.since, ...(p.state !== undefined ? { state: p.state } : {}) } : undefined
    let answer: PluginCheckAnswer | 'skip'
    try {
      answer = this.deps.plugins
        ? await this.deps.plugins.run({ cwd, taskId: head.taskId, configId, timeoutMs, ...(previous ? { previous } : {}), ...head.round })
        : { name: configId, ...unavailable('plugin checks cannot run here') }
    } catch (e) {
      // It could not be asked at all: as a run that could not start
      this.deps.log?.(`plugin check could not be asked task=${head.taskId} check=${configId}: ${String(e)}`)
      await this.cannotRun(cwd, head, String(e))
      return
    }
    if (this.queues.get(cwd)?.[0] !== head) return
    if (answer === 'skip') {
      this.deps.log?.(`validation no longer needed task=${head.taskId} cwd=${cwd}`)
      this.advance(cwd, head)
      return
    }
    if (answer.status === 'pending') {
      p.count += 1
      p.state = answer.state
      p.last = answer
      const remaining = left()
      if (remaining < MIN_CALL_MS) {
        this.recordPlugin(cwd, head, configId, this.stillPending(answer))
        return
      }
      const wait = Math.min(this.pendingWait(p.count, answer.retryAfterSeconds), remaining)
      p.waiting = true
      this.deps.log?.(`check "${answer.name}" is pending task=${head.taskId} — asking again in ${Math.round(wait / 1000)} s`)
      // On the entry's timer, which advance clears: a stopped or settled entry asks nothing more
      head.timer = setTimeout(() => {
        head.timer = null
        if (this.queues.get(cwd)?.[0] === head) void this.startCheck(cwd, head)
      }, wait)
      return
    }
    // An error is asked once more, as it always was; after a pending answer, only while the budget has a call left
    if (answer.status === 'error' && !head.erroredOnce.has(configId) && (p.count === 0 || left() >= MIN_CALL_MS)) {
      head.erroredOnce.add(configId)
      this.deps.log?.(`check "${answer.name}" could not be made task=${head.taskId}: ${answer.summary} — asking it once more`)
      void this.startCheck(cwd, head)
      return
    }
    this.recordPlugin(cwd, head, configId, answer)
  }

  /** A pending check's last answer once its budget ran out: unknown, in Astera's words ahead of the plugin's. */
  private stillPending(last: PluginCheckAnswer): PluginCheckAnswer {
    const { retryAfterSeconds: _r, state: _s, ...rest } = last
    return { ...rest, status: 'unknown', summary: clip(`still pending after ${spokenLimit(this.timeoutMs)} (the plugin said: ${last.summary})`, CHECK_SUMMARY_MAX) }
  }

  /** A plugin check's result, and the round's next move: a pass goes on, anything else stops the round. Unknown is kept
   *  as `error` with `unknown: true`, which a person chooses for (PE-B part 2). */
  private recordPlugin(cwd: string, head: Pending, configId: string, answer: PluginCheckAnswer): void {
    head.pending = null
    const unknown = answer.status === 'unknown' || answer.status === 'pending'
    head.results.push({
      configId,
      name: answer.name,
      status: answer.status === 'passed' || answer.status === 'failed' ? answer.status : 'error',
      ...(unknown ? { unknown: true as const } : {}),
      summary: answer.summary,
      ...(answer.diagnostics !== undefined ? { diagnostics: answer.diagnostics } : {}),
      ...(answer.diagnosticsTotal !== undefined ? { diagnosticsTotal: answer.diagnosticsTotal } : {}),
      ...(answer.externalUrl !== undefined ? { externalUrl: answer.externalUrl } : {}),
      // The commit the result was judged against (batch C design §1c)
      ...(answer.revision !== undefined ? { revision: answer.revision } : {}),
      ...(answer.revisionNotHead ? { revisionNotHead: true as const } : {}),
      startedAt: head.startedAt ?? new Date().toISOString(),
      endedAt: new Date().toISOString()
    })
    if (answer.status === 'passed' && head.index + 1 < head.configIds.length) {
      head.index += 1
      void this.startCheck(cwd, head)
      return
    }
    if (answer.status !== 'passed')
      for (const rest of head.configIds.slice(head.index + 1)) head.results.push({ configId: rest, name: rest, status: 'not-run' })
    this.settle(cwd, head)
  }

  /** `github:ci` (GitHub lifecycle §4): the round so far goes to the Host, which settles it once with the CI result. This
   *  validator settles nothing and frees the folder, so `holds` is false from here: the Task waits on GitHub, not here.
   *  **Identity-checked after the await**, as askPlugin is. */
  private async handOff(cwd: string, head: Pending): Promise<void> {
    head.settling = true
    try {
      if (!this.deps.onHandedOff) throw new Error('GitHub CI is checked by the Astera Host')
      if ((await this.deps.onHandedOff({ taskId: head.taskId, cwd, done: [...head.results] })) === 'skip')
        this.deps.log?.(`hand-off no longer needed task=${head.taskId} cwd=${cwd}`)
    } catch (e) {
      await this.deps
        .onCannotRun({ taskId: head.taskId, reason: e instanceof Error ? e.message : String(e) })
        .catch((err) => this.deps.log?.(`onCannotRun failed task=${head.taskId}: ${String(err)}`))
    }
    if (this.queues.get(cwd)?.[0] !== head) return
    this.advance(cwd, head)
  }

  /** Hands the head's round to onSettled, then moves past it. */
  private settle(cwd: string, head: Pending): void {
    head.settling = true
    void this.deps
      .onSettled({ taskId: head.taskId, cwd, results: head.results, ...head.round })
      .catch((e) => this.deps.log?.(`validation settle failed task=${head.taskId}: ${String(e)}`))
      .finally(() => this.advance(cwd, head))
  }

  /** Moves past the head to the next entry.
   *
   *  **`entry` is the identity check.** `settling` already keeps a second exit of the same head from
   *  reaching here; this is the layer beneath it, so that no caller can ever shift the *next* entry by
   *  mistake — one that never started, so no exit will ever come for it: its Task stays validating for
   *  ever, recomputeReady only promotes completed, and its whole dependent subtree stalls in pending
   *  with no recovery short of a restart. That is exactly the failure this class exists to prevent. */
  private advance(cwd: string, entry: Pending): void {
    this.clearTimer(entry)
    const q = this.queues.get(cwd)
    if (!q || q[0] !== entry) return
    q.shift()
    if (q.length === 0) {
      this.queues.delete(cwd)
      return
    }
    void this.startHead(cwd)
  }
}
