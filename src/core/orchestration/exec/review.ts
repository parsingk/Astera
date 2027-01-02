// 검토 시작 — 앱(src/main/ipc.ts 의 bootOrch)과 Host 가 **같은 것을** 짓는다(설계 §5.1).
//
// 서버의 OrchServerDeps.startReview 가 흘려보내는 본문(검토자를 고르고, 검토 Dispatch 를 커밋하고,
// 검토 spec 을 조립해 세션을 띄운 뒤 그 Dispatch 를 메운다)과, 그것이 실패를 넘기는 reviewGate 를 한
// 자리에 둔다. 이 본문은 예전에 ipc.ts 안에 인라인으로 있었고 그 자리에는 유닛 테스트가 닿지 않아,
// Finding 1(resultPath 는 convergence Run 에서만)과 ruling F63(세워 둔 회차에는 검토 Dispatch 를 열기
// **전에** 거절한다)을 글자 가드(ipcConvergenceWiring.test.ts)로 지켰다 — 이제 review.test.ts 가 동작으로
// 지킨다(R28). ipc.ts 에서 옮긴 본문은 줄 단위로 같다: 상태를 읽는 자리, await 의 순서, 늦은 바인딩이
// 그대로다.
//
// **electron·src/main·src/renderer 를 import 하지 않는다.** 두 프로세스가 서로 다른 것은 전부
// ReviewContext 로 주입받는다: 상태의 문, 계정 목록과 로그인 조회, 경로 가드, spec 디렉터리, 그리고
// 체인과 tail 을 붙이는 startWorker 래퍼.
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Account } from '../../types'
import type { Lang } from '../../i18n'
import type { ProcFactory } from '../../sessions/proc'
import type { LaunchGate } from '../../agents/launchGate'
import { chosenReviewer, type ExternalReviewer, type ReviewerSettings } from '../../settings/externalReviewers'
import type { resolveAgentCommand } from '../../acp/spawn'
import type { checkAgentVersion } from '../../acp/version'
import type { ModelProfilesPort } from '../../modelProfiles/types'
import type { OrchServerDeps } from '../command'
import { checkConfigIdsOf, policyOf } from '../convergence'
import {
  chosenAccountReviewer,
  differentModelAdvice,
  independenceOf,
  modelIdentityOf,
  modelIndependenceOf,
  modelRefusal,
  pickReviewer,
  sameTaskReviewer
} from '../reviewer'
import { workerOf } from '../collabResult'
import type { AgentInstance } from '../../agents/resolve'
import type { Provider } from '../../providers/meta'
import type { ModelIndependence, ReviewIndependence } from '../types'
import { openReviewDispatch, workSandboxed, type OrchState } from '../state'
import { isLifecycleTask, latestOrdinaryWork, lifecycleBriefOf } from '../lifecycleTask'
import { reviewRevisionOf } from '../revise'
import { buildReviewSpecFile, knowledgeIn, specFileName } from './coordinator'
import { promptText, weakeningFindings } from '../../github/weakening'
import type { RunGitHubState } from '../../github/lifecycle'
import { createReviewGate, withUnseenEnds } from './reviewGate'
import { createExternalReviews, EXTERNAL_DIFF_MAX_BYTES, type ExternalReviews } from './externalReview'
import { startedSandboxKind, workRanSandboxed } from './checkSandbox'
import type { StartedWorker } from '../command'

/** What the review by an external agent needs from the process that drives (app or Host); see externalReview.ts. */
export interface ExternalReviewDeps {
  /** Throws when the settings file cannot be read: that becomes a Gate. */
  settings(): Promise<ReviewerSettings>
  /** The driver's own command door. 200 with body 'accepted' | 'alreadyReported' is success. */
  handle(cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }>
  spawn: ProcFactory
  /** The environment an agent reviewing in `cwd` starts from, before agentChildEnv: the one the driver's checks start from
   *  there, without what the person's Credentials list hides in that folder (final fix wave A3). */
  env(cwd: string): NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  platform: NodeJS.Platform
  clientVersion: string
  writeFile(path: string, text: string): Promise<void>
  appendLog(path: string, line: string): void
  /** Removes the old transcripts from their folder (externalReviewIo) but those named in `keep`; called when a review
   *  starts. Never throws. */
  pruneReviewLogs(dir: string, keep?: ReadonlySet<string>): void
  treeState(cwd: string): Promise<string | null>
  /** Tests shorten these. */
  timeoutMs?: number
  pollMs?: number
  /** Tests replace command resolution. */
  resolve?: typeof resolveAgentCommand
  /** Tests replace the version gate (acp/version.ts): an agent older than its preset's minimum does not start. */
  versionCheck?: typeof checkAgentVersion
  /** The Host's model profiles (model profiles design 3.7), read at each external attempt's start that names one. Absent
   *  in a process that keeps none (the app's own driver): such an attempt fails MODEL_PROFILE_UNKNOWN, never starts
   *  without its profile. */
  modelProfiles?: ModelProfilesPort
  /** The one check every start of a registered agent's program passes first (custom agents design): a person confirmed its
   *  exact command, args and env and its secrets are stored. It answers or throws; either stops the start. Its env is the
   *  registration's, given to the version probe and the child. */
  launch: LaunchGate
}

export interface ReviewContext {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
  now(): string
  /** The app's language, which a person is asked in */
  lang(): Lang
  log(m: string): void
  accounts(): Account[] | Promise<Account[]>
  loginStatus(accountId: string): Promise<boolean>
  assertAllowedPath(p: string): Promise<string>
  /** The start wrapper that attaches the chain and the tail — never the bare coordinator. */
  startWorker: OrchServerDeps['startWorker']
  specsDir: string
  /** The whole diff of a range in a folder, capped (`readRangeDiff`): what a lifecycle review's weakening findings are
   *  read from (GitHub lifecycle G5a). Absent: no findings. */
  rangeDiff?(cwd: string, base: string, head: string, o?: { maxBytes?: number }): Promise<{ diff: string; truncated: boolean } | null>
  /** The folder's HEAD commit, null when it cannot be read (universal agents Task 13, fix round 1): whether the folder moved
   *  past the head a review judges. Absent: not known, and an automatic review is as it was. */
  headOf?(cwd: string): Promise<string | null>
  /** The paths a range changes, null when git cannot answer: listed in an account reviewer's brief. Absent: not listed. */
  rangeFiles?(cwd: string, base: string, head: string): Promise<string[] | null>
  /** Absent: every review is automatic, as before external reviewers. */
  external?: ExternalReviewDeps
}

export type ReviewStarter = ((a: { taskId: string }) => Promise<void>) & {
  /** Dispatch ids of the external reviews running in this process. */
  externalInFlight(): ReadonlySet<string>
  /** Kills every external review of this process and records nothing. Synchronous. */
  disposeExternal(): void
  /** Resolves when no external review is in flight (tests, and the Host's bounded waits). */
  externalIdle(): Promise<void>
}

/** A registered external agent as the agent instance it is (agents/resolve.ts). */
const externalInstanceOf = (r: ExternalReviewer): AgentInstance => ({
  kind: 'external',
  id: r.id,
  name: r.name,
  command: r.command,
  args: [...r.args],
  env: (r.env ?? []).map((v) => ({ name: v.name, secret: v.secret })),
  ...(r.preset !== undefined ? { preset: r.preset } : {})
})

/** What a Gate on the Task's own reviewer advises (universal agents Task 13, fix round 1): `tasks review` may choose again
 *  over such a Gate (reviewRequest.ts), so the advice is one a person can take. */
const CHOSEN_ADVICE = 'Ask again with `tasks review` once it can run, or choose another reviewer there; or complete the task by hand.'

/** How many times one start begins again because the Task's reviewer changed under it before a person is asked. */
const MAX_REVIEWER_RESTARTS = 3

/** The range a review with a recorded head judges (coordinator.ts buildReviewSpecFile `judged`). */
type Judged = { base?: string; head: string; moved?: { now: string | null } }

/** The Task's own base: where its first attempt began, as the Host recorded it. */
function taskBaseOf(s: OrchState, taskId: string): string | undefined {
  return s.dispatches
    .filter((d) => d.taskId === taskId && !d.review)
    .sort((x, y) => x.startedAt.localeCompare(y.startedAt))
    .at(0)?.git?.base
}

/** The Run's CI failures of the verification configuration (G5a, design §4.6), each check and head once, from the Run's
 *  GitHub log: the snapshot is overwritten by later reads. */
function configurationNotesOf(gs: RunGitHubState | undefined): string[] {
  // The check's name is a workflow's own, which an agent can write: made fit for the prompt (G5a final review M-5)
  const notes = (gs?.log ?? [])
    .filter((e) => e.kind === 'ci-failed' && e.class === 'configuration')
    .map((e) => `${promptText(e.check ?? 'a check')}${e.sha ? ` on ${e.sha.slice(0, 7)}` : ''}`)
  return [...new Set(notes)]
}

/** OrchServerDeps.startReview 의 본문을 돌려준다. 돌려준 함수는 흘려보내는 쪽이 종단 .catch 를
 *  붙인다(ipc.ts 의 deps.startReview, validation.ts 의 onSettled). */
export function createReviewStarter(c: ReviewContext): ReviewStarter {
  /** 검토를 시작하지 못했을 때 Task 를 사람에게 넘기는 자리, 그리고 그중 넘기지 **않는** 하나의
   *  거절(ruling F37). 둘 다 reviewGate.ts 에 있다 — 여기의 화살표 함수는 부를 때 c 를 읽으므로,
   *  앱이 c 의 자리에 아직 정의되지 않은 deps 를 넘겨도 순서 문제는 없다(orchTails·repairDeps 와 같은 모양). */
  const reviewGate = createReviewGate({
    getState: () => c.getState(),
    setState: (next) => c.setState(next),
    now: () => c.now(),
    lang: () => c.lang(),
    log: (m) => c.log(m),
    // Read when a Gate removes an open external review Dispatch, after both are made (universal agents Task 14)
    externalLive: (id) => externalReviews?.inFlight().has(id) ?? false
  })
  const externalReviews = c.external
    ? createExternalReviews({
        getState: () => c.getState(),
        setState: (next) => c.setState(next),
        now: () => c.now(),
        log: (m) => c.log(m),
        assertAllowedPath: (p) => c.assertAllowedPath(p),
        specsDir: c.specsDir,
        external: c.external,
        reviewGate
      })
    : undefined

  /** 검토 세션 하나를 띄운다. 실패하는 모든 경로가 Gate 로 간다 — 조용히 통과시키면 "검토됨"과
   *  "검토 못 함"이 화면에서 같아진다. **한 갈래만 예외이고 그것은 실패가 아니다**: 이미 검토가
   *  돌고 있다는 거절(reviewGate.onOpenRefused).
   *
   *  `restarts` counts the times this start began again because the Task's reviewer changed under it (universal agents
   *  Task 13, fix round 1). */
  const begin = async (taskId: string, restarts: number): Promise<void> => {
    /** Gate 로 넘긴다. 규칙과 그 이유는 `createReviewGate` 에 있다(core/orchestration/exec/reviewGate.ts)
     *  — 이 자리에 있던 것을 그대로 옮겼고, 옮긴 이유는 그 파일의 머리말에 있다. */
    const gate = (reason: string): Promise<void> => reviewGate.gate({ taskId, reason })
    // The Task's own reviewer, as this start read it: named in every Gate on it (fix round 1, minor 1)
    let chosenRef: string | undefined
    /** The session this start started, once startWorker returned it: a failure after it leaves that session running, and
     *  the Gate keeps its end as unseen (universal agents Task 14, fix round 3) */
    let startedSession: { dispatchId: string; sessionId: string } | undefined
    try {
      const st = c.getState()
      const task = st.tasks.find((t) => t.id === taskId)
      // 큐를 거치지 않고 곧바로 오지만, setState 뒤에 불리므로 그 사이 task-update 가 상태를
      // 옮겼을 수 있다. validator.start 가 같은 이유로 'skip' 을 돌려준다.
      if (task?.status !== 'reviewing') return
      // **세워 둔 회차에는 검토자를 띄우지 않는다**(ruling F63). 판정과 거절을 함께 reviewGate 가
      // 들고 있다 — 그 이유는 그 파일에 있고, 요점은 그것이 상태를 놓고 검사할 수 있는 판정이라는
      // 것이다. **이 자리가 큐로 들어온 보고의 뒷문이기도 하다**: 대기 보고 배수가 worker_done 을
      // 적용하면 applyWorkerDone 이 수렴 Run 의 Task 를 곧바로 reviewing 으로 보내고 여기를 부른다.
      if (await reviewGate.refuseIfRunGated({ taskId })) return
      // 구현 Dispatch — 그 provider 를 피해야 하고, cwd 도 여기서 얻는다(그래서 이 함수는 taskId
      // 하나만 받는다: 호출자가 cwd 를 따로 구하면 두 경로가 갈라진다)
      // A lifecycle Task is reviewed in the Run root, the branch Astera pushed, over its pull request's diff; the
      // implementer to avoid is the latest repair of any of the Run's lifecycle Tasks — after a reconverge the earlier
      // one's repairs made the branch's latest changes (G5c final review M4) — else the Run's latest ordinary work
      // (GitHub lifecycle G3c1, §3.4 S7)
      const lifecycle = isLifecycleTask(task)
      const run = st.runs.find((r) => r.id === task.runId)
      const carriers = lifecycle ? new Set(st.tasks.filter((t) => t.runId === task.runId && isLifecycleTask(t)).map((t) => t.id)) : new Set([taskId])
      const impl =
        st.dispatches
          .filter((d) => carriers.has(d.taskId) && !d.review)
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
          .at(-1) ?? (lifecycle && task.runId !== undefined ? latestOrdinaryWork(st, task.runId)?.dispatch : undefined)
      if (!impl) return void (await gate(`no implementation dispatch for task ${taskId}`))
      const cwd = lifecycle ? run?.worktree : impl.cwd
      if (cwd === undefined) return void (await gate(`the Run of task ${taskId} has no folder of its own to review in`))
      const base = lifecycle ? run?.git?.base : undefined
      const diff = base !== undefined ? { base, head: run?.githubState?.lastPushedSha ?? 'HEAD' } : undefined
      // **The Task's own reviewer decides every review of it** (Task.reviewer, from `tasks review` or `tasks delegate
      // --reviewer`; universal agents Task 13), over the automatic choice and over Settings' reviewBy, which may be null. One
      // that cannot run is a question for a person naming it, which `tasks review` may answer by choosing again: no other
      // reviewer stands in. Its review records how it stands to the implementer. Unset: everything below is as it always was.
      const chosen = task.reviewer
      chosenRef = chosen === undefined ? undefined : 'agentId' in chosen ? chosen.agentId : chosen.accountIds.join(', ')
      /** A Gate on the chosen reviewer: it names it, and is marked so `tasks review` may choose again over it. */
      const gateChosen = (reason: string): Promise<void> => reviewGate.gate({ taskId, reason, chosenReviewer: chosenRef! })
      /** The Task's reviewer changed after this start read it (fix round 1, Important 2): it begins again with the one the
       *  Task has now, and never opens a review with the one it read. */
      const again = async (): Promise<void> => {
        if (restarts >= MAX_REVIEWER_RESTARTS)
          return void (await gate(`the reviewer of task ${taskId} kept changing while its review started. Ask again with \`tasks review\`.`))
        c.log(`review of task=${taskId}: its reviewer changed while the review started; starting again with the one it has now`)
        return begin(taskId, restarts + 1)
      }
      // **The range a review with a recorded head judges** (fix round 1, Important 1): from the Task's own base (its first
      // attempt's) to the head its current revision's last attempt recorded, never the folder as it is now, where a sibling
      // Task's commit or a person's own may have landed since. The Task's own reviewer always judges it; the automatic one
      // once the folder's HEAD is not that head (or cannot be read), and is as it always was when nothing moved. The Host
      // records an attempt's head after it ends, so a review that follows the work at once often has none, and reads the
      // folder's HEAD, which is that work's.
      const recorded = lifecycle ? undefined : impl.git?.head
      const ownBase = taskBaseOf(st, taskId)
      const folderHead = recorded !== undefined && c.headOf ? await c.headOf(cwd).catch(() => null) : undefined
      const reviewHead = recorded !== undefined && (chosen !== undefined || (folderHead !== undefined && folderHead !== recorded)) ? recorded : undefined
      const judged: Judged | undefined =
        reviewHead === undefined
          ? undefined
          : { ...(ownBase !== undefined ? { base: ownBase } : {}), head: reviewHead, ...(folderHead !== reviewHead ? { moved: { now: folderHead ?? null } } : {}) }
      // **Whether the reviewer runs another model than the work** (model profiles design 3.11): the work's model is its
      // Dispatch's binding, or its account's provider. Every review records it; a review requires another model when the
      // Task asks it (Task.requireDifferentModel) or Settings › 검토자 does (reviewRequireDifferentModel), and then a
      // reviewer on the same model, or one whose model is unknown, is refused before it runs
      const workerModel = modelIdentityOf(workerOf(impl, []).instance, impl.modelBinding)
      /** Settings as this start read them, when it read them. */
      let settingsRead: ReviewerSettings | undefined
      const modelAsked = (settings: ReviewerSettings | undefined): { worker: typeof workerModel; required?: true } => ({
        worker: workerModel,
        ...(task.requireDifferentModel === true || settings?.reviewRequireDifferentModel === true ? { required: true as const } : {})
      })
      /** Settings' reviewers, or null when they could not be read (a Gate is open then) or this driver is disposed.
       *  `chosenWhy`: the question for the chosen reviewer then, in place of the usual one. */
      const readSettings = async (ext: ExternalReviewDeps, runs: ExternalReviews, chosenWhy?: (why: string) => string): Promise<ReviewerSettings | null> => {
        try {
          return await ext.settings()
        } catch (e) {
          const why = e instanceof Error ? e.message : String(e)
          // A disposed driver opens no Gate either
          if (runs.disposed()) c.log(`external review of task=${taskId} not started: this driver has been disposed`)
          else if (chosenRef !== undefined) await gateChosen(chosenWhy ? chosenWhy(why) : `could not read Settings for the chosen reviewer ${chosenRef}: ${why}. ${CHOSEN_ADVICE}`)
          else await gate(`could not read the reviewer setting: ${why}`)
          return null
        }
      }
      if (chosen !== undefined && 'agentId' in chosen) {
        if (!externalReviews || !c.external)
          return void (await gateChosen(`the chosen reviewer ${chosen.agentId} is an external agent, and this process runs no external reviews. ${CHOSEN_ADVICE}`))
        const settings = await readSettings(c.external, externalReviews)
        if (settings === null) return
        const reviewer = settings.reviewers.find((r) => r.id === chosen.agentId)
        if (!reviewer) return void (await gateChosen(`the chosen reviewer ${chosen.agentId} is not registered any more (Settings, Agents). ${CHOSEN_ADVICE}`))
        const independence = independenceOf(workerOf(impl, settings.reviewers).instance, externalInstanceOf(reviewer)).label
        return void (await externalReviews.start({
          taskId,
          reviewer,
          cwd,
          implProvider: impl.provider,
          buildPrompt: (p) => externalPromptOf(c, { taskId, cwd, ...p, ...(judged !== undefined ? { judged } : {}) }),
          gate: gateChosen,
          chosenForTask: true,
          record: { independence, ...(reviewHead !== undefined ? { reviewHead } : {}) },
          madeFor: { reviewer: chosen, again },
          // On the model profile the Task picked for its reviewer (model profiles design 3.7)
          ...(chosen.modelProfileId !== undefined ? { modelProfileId: chosen.modelProfileId } : {}),
          model: modelAsked(settings)
        }))
      }
      // A reviewer registered in Settings (an external agent) needs no account, so this comes before the account lookup.
      // None chosen: the automatic review below runs as it always has.
      if (chosen === undefined && externalReviews && c.external) {
        const settings = await readSettings(c.external, externalReviews)
        if (settings === null) return
        settingsRead = settings
        const reviewer = chosenReviewer(settings)
        if (reviewer)
          return void (await externalReviews.start({
            taskId,
            reviewer,
            cwd,
            implProvider: impl.provider,
            buildPrompt: (p) => externalPromptOf(c, { taskId, cwd, ...p, ...(judged !== undefined ? { judged } : {}) }),
            gate,
            ...(reviewHead !== undefined ? { record: { reviewHead } } : {}),
            madeFor: { reviewer: undefined, again },
            // On the model profile Settings picked for its reviewer (reviewByModelProfile), with no collaboration check:
            // the person picked it there
            ...(settings.reviewByModelProfile !== undefined ? { modelProfileId: settings.reviewByModelProfile } : {}),
            model: modelAsked(settings)
          }))
      }
      const accounts = await c.accounts()
      // core.ts 의 defaultAccountIdFor 와 같은 모양 — 로그인 조회는 계정마다 파일(또는 macOS 에서는
      // Keychain)을 읽으므로 순차로 돌리면 계정 수만큼 늘어난다. 같은 일을 하는 자리가 이미 있으니
      // 그 모양을 따른다.
      const loggedInIds = await Promise.all(
        accounts.map(async (a) => ((await c.loginStatus(a.id)) ? a.id : null))
      )
      const loggedIn = new Set(loggedInIds.filter((id): id is string => id !== null))
      // An external agent's provider is a placeholder (Phase 5 A1 final review I5): there is no provider of ours to avoid
      const avoid = impl.externalAgent ? null : impl.provider
      let picked: { provider: Provider; accountId: string }
      let independence: ReviewIndependence | undefined
      if (chosen !== undefined) {
        // The chosen accounts, in their order, whatever provider the implementer had (reviewer.ts chosenAccountReviewer)
        const mine = chosenAccountReviewer({ accountIds: chosen.accountIds, accounts, loggedInIds: loggedIn })
        if ('error' in mine) return void (await gateChosen(`${mine.error}. ${CHOSEN_ADVICE}`))
        picked = mine
        // The implementer's registration is not needed here: an account is never the same agent as an external one
        independence = independenceOf(workerOf(impl, []).instance, { kind: 'account', provider: mine.provider, accountIds: [mine.accountId] }).label
      } else {
        const auto = pickReviewer({ implProvider: avoid, accounts, loggedInIds: loggedIn })
        if (!auto)
          return void (await gate(avoid === null ? 'no logged-in account to review with' : `no logged-in account on a provider other than ${avoid}`))
        picked = auto
      }
      // The account's model against the work's, before anything opens or starts
      const modelIndependence: ModelIndependence = modelIndependenceOf(
        workerModel,
        modelIdentityOf({ kind: 'account', provider: picked.provider, accountIds: [picked.accountId] }, undefined)
      )
      // A chosen account reviewer asks Settings › 검토자 too, read only when it matters (fix round 1): the Task does not
      // ask already and its model is not known to differ. Settings that cannot be read then are a question that says so
      if (chosen !== undefined && settingsRead === undefined && task.requireDifferentModel !== true && modelIndependence !== 'different-model' && externalReviews && c.external) {
        const settings = await readSettings(c.external, externalReviews, (why) =>
          `Settings could not be read (${why}), so whether this review requires a different model is not known, and the chosen reviewer ${chosenRef} runs ${
            modelIndependence === 'same-model' ? 'the same model as the work' : "a model not known to differ from the work's"
          }. Ask again with \`tasks review\` once Settings can be read, or complete the task by hand.`
        )
        if (settings === null) return
        settingsRead = settings
      }
      const refusal = modelRefusal(modelAsked(settingsRead).required === true, modelIndependence)
      if (refusal !== null) {
        const advice = differentModelAdvice(workerModel, chosen !== undefined)
        return void (await (chosen !== undefined ? gateChosen(`${refusal} ${advice}`) : gate(`${refusal} ${advice}`)))
      }
      // PTY 를 띄울 경로는 가드를 통과해야 한다 — validator.start 와 같은 이유(Dispatch.cwd 는
      // 오케스트레이션 소켓에서 온 값이고 정규화는 검증이 아니다, ADR-003).
      await c.assertAllowedPath(cwd)
      // The pull request's whole diff, read for what can weaken its checks (GitHub lifecycle G5a, §7.4 S9): a read that
      // fails gives no findings, never a review that does not start
      const read = lifecycle && diff && c.rangeDiff ? await c.rangeDiff(cwd, diff.base, diff.head).catch(() => null) : null
      const findings = read ? { ...weakeningFindings(read.diff), cut: read.truncated } : undefined
      // The paths the judged range changes, for the brief; a read that fails lists none, never a review that does not start
      const changedPaths = judged?.base !== undefined && c.rangeFiles ? await c.rangeFiles(cwd, judged.base, judged.head).catch(() => null) : null
      // Dispatch 를 먼저 커밋한다 — 세션을 띄우기 전에 id 가 있어야 spec 파일의 보고 문장에
      // 그것을 실을 수 있다. worker-start 가 같은 순서다(server.ts: openDispatch 커밋 → startWorker).
      //
      // **입구의 st 가 아니라 여기서 다시 읽은 상태를 넘긴다.** 위의 loginStatus 와
      // assertAllowedPath 는 진짜 await(계정마다 파일·Keychain 읽기, knownProjectPaths)이고, 그
      // 사이에 다른 흐름이 커밋할 수 있다. st 를 넘기면 setState 가 그 낡은 상태를 통째로 되쓰므로
      // 그 창에 들어온 커밋이 디스크에서만이 아니라 메모리에서도 사라진다 — 남의 Task 의
      // worker_done 이 되돌려져 그 Dispatch 가 다시 열리고, 이미 "ok" 를 듣고 떠난 워커는 두 번
      // 보고하지 않는다. server.ts 가 probeLimit 뒤에 getState 를 다시 읽는 것과 같은 규칙이고,
      // store.ts 가 같은 것을 못박아 두었다. worker-start 는 openDispatch 앞의 검사가 전부 동기라서
      // 입구 스냅숏을 그대로 넘길 수 있다 — 이쪽은 그렇지 않다.
      //
      // 그 창에서 옮겨졌을 상태도 여기서 다시 본다. 입구의 검사는 이제 너무 이르다 — 그것은
      // 로그인 조회를 아끼는 값싼 선검사로 남는다.
      const fresh = c.getState()
      const freshTask = fresh.tasks.find((t) => t.id === taskId)
      if (freshTask?.status !== 'reviewing') return
      // The reviewer too: one chosen, or chosen again, since this start read the Task takes the review (fix round 1, I2)
      if (!sameTaskReviewer(freshTask.reviewer, chosen)) return void (await again())
      const opened = openReviewDispatch(
        fresh,
        {
          taskId,
          provider: picked.provider,
          accountId: picked.accountId,
          // 세션 id 는 아직 없다. worker-start 가 같은 자리에서 쓰는 자리표시자와 같은 모양이다
          // (server.ts 의 handleCommand, worker-start 분기의 pendingSessionId: `pending:${randomBytes(4).toString('hex')}`) — 그 값은 어떤 세션도
          // 가리키지 않으며 jobTaskOf 의 isKnownSession 이 걸러 낸다.
          sessionId: `pending:${randomBytes(4).toString('hex')}`,
          cwd,
          specPath: '',
          ...(reviewHead !== undefined ? { reviewHead } : {}),
          ...(independence !== undefined ? { independence } : {}),
          modelIndependence
        },
        c.now()
      )
      // **모든 거절이 Gate 로 가지는 않는다** — `dispatch already open` 은 실패가 아니라 남이 먼저
      // 시작했다는 뜻이고, 그것을 Gate 로 보내면 돌고 있는 검토가 무너진다(ruling F37). 판정은
      // `onOpenRefused` 안에 있다.
      if (!opened.ok) return void (await reviewGate.onOpenRefused({ taskId, error: opened.error }))
      await c.setState(opened.state)
      // The reviewer judges the Run's objective and Tasks for a lifecycle Task, not its placeholder (G3c1 final review I1)
      const brief = lifecycle ? lifecycleBriefOf(fresh, task) : { title: task.title, spec: task.spec }
      const spec = buildReviewSpecFile({
        title: brief.title,
        spec: brief.spec,
        taskId,
        dispatchId: opened.value.id,
        implReport: task.result,
        filesModified: task.filesModified,
        // A revision past the first: the change asked for is part of what is judged (universal agents Task 12, C2)
        revision: reviewRevisionOf(task),
        // checkConfigIdsOf 는 옛 validateConfigId 와 새 validateConfigIds 를 함께 읽는다 — 이 칸만
        // 보면 새 필드만 쓰는 Task 는 "검증 없음"으로 잘못 읽힌다.
        validated: checkConfigIdsOf(task).length > 0,
        // 구현자와 **같은 목록**을 받는다 — 검토자의 일이 "닫힌 결정이 다시 열렸는지"를 잡는 것인데
        // 그 목록을 안 주면 그 자리가 빈다. 훑는 뿌리도 같다: 검토자는 구현자가 일한 트리에서
        // 돈다(바로 아래 worktree 'current' + runCwd = 그 cwd).
        knowledge: await knowledgeIn(cwd, c.log),
        // 이 Task 가 이미 들고 있는 값을 그대로 옮긴다(설계 §8.1·§8.3) — checks 는 마지막 검증
        // 라운드의 check 별 결과, previousIssues 는 직전 검토 라운드의 이슈(buildReviewSpecFile
        // 이 그중 blocking 만 추린다), suspiciousFiles 는 startValidation 이 검증을 큐에 넣을 때
        // best-effort 로 채워 둔 것이다.
        //
        // **suspiciousFiles 만 freshTask 에서 읽는다, task 가 아니다(리뷰 fix 1차, Minor).**
        // startValidation 의 그 계산은 이 흐름과 동시에 도는 별개의 비동기 흐름이라, 맨 위의 st
        // 를 읽은 뒤 이 자리에 오기까지의 그 어떤 await(로그인 조회 등) 사이에도 끝나 커밋될 수
        // 있다 — checks·previousIssues 는 이 판정이 reviewing 으로 넘어오기 전에 이미 끝난
        // 값이라 그런 창이 없다.
        checks: task.checks,
        previousIssues: task.reviewIssues,
        ...(diff ? { diff } : {}),
        ...(judged !== undefined ? { judged: { ...judged, ...(changedPaths ? { changedPaths } : {}) } } : {}),
        ...(lifecycle ? { lifecycle: { ...(findings ? { findings } : {}), configurationNotes: configurationNotesOf(run?.githubState) } } : {}),
        suspiciousFiles: freshTask.suspiciousFiles,
        policyChanged: freshTask.policyChanged === true,
        // review.ts·state.ts 가 이미 기대하는 이름과 같은 규칙이다 — 이 Dispatch 의 spec 파일
        // 이름(coordinator.ts 의 specFileName, startWorker 가 실제로 쓰는 그 이름)에
        // `.review.json` 을 붙인 것. **리터럴을 다시 적지 않는다** — 여기서 조립하는 시점에는
        // 코디네이터가 아직 돌지 않아 진짜 specPath 를 모르므로 같은 함수로 미리 계산해야 하고,
        // 독립된 리터럴은 오늘은 우연히 같아도 한쪽만 바뀌는 날 조용히 갈라진다(검토자는 아무도
        // 읽지 않는 파일에 쓰고, server.ts 는 그 파일을 찾지 못한다 — malformed 도 "이슈 없음"도
        // 아니다).
        //
        // **convergence Run 에서만 넘긴다(전체 브랜치 리뷰, Important 1).** server.ts 는
        // policyOf(...) !== null 일 때만 이 파일을 읽는다(applyReviewResult) — 없는 Run 에도 항상
        // 넘기면 그 Run 의 검토자가 아무도 읽지 않는 파일에 쓰고, "구조화된 판정" 절이 "파싱 실패는
        // 사람에게 간다"는 거짓을 말하게 된다. **raw 필드가 아니라 policyOf 다** — 나머지 모든
        // 관문과 같은 판별식(reconciler.ts 의 주석, exec/validation.ts 의 startValidation 가드와 같은 이유).
        ...(policyOf(fresh, task) !== null
          ? { resultPath: path.join(c.specsDir, `${specFileName(taskId, opened.value.id)}.review.json`) }
          : {})
      })
      let started: StartedWorker
      try {
        // 검토자는 구현자가 일한 트리에서 돈다 — worktree 'current' + runCwd = 그 cwd.
        //
        // **coordinator.startWorker 가 아니라 c.startWorker(앱의 deps.startWorker)다.** 그쪽은 통과 함수가 아니다 —
        // 코디네이터를 부른 뒤 orchTails.start 로 그 세션의 출력을 이 Dispatch 에 묶는다. 직접
        // 부르면 검토 Dispatch 에는 tail 이 없고 worker-read 가 untracked 를 돌려준다: 검토자가
        // 멈췄거나 판정이 이해되지 않을 때 코디네이터가 볼 것이 사라진다. 그리고 그 차이는 검토
        // Dispatch 만 다르게 행동하는 자리가 되어 다음 사람을 속인다.
        started = await c.startWorker({
          dispatchId: opened.value.id,
          taskId,
          title: `Review: ${task.title}`,
          // spec 은 본문이고 coordinator 가 그것을 **구현자의** 템플릿으로 감싼다 — 검토 파일을
          // 그 자리에 넣으면 H1 과 보고 의무가 두 벌이 되고, 마지막 줄이 "바꾼 파일의 경로를
          // --files-modified 로 넘겨라"가 되어 맨 위의 "코드를 바꾸지 말라"와 정면으로 부딪힌다.
          // 그래서 조립이 끝난 파일은 specFileContent 로 넘긴다(coordinator.ts 에 이유가 있다).
          // spec 은 이 경로에서 쓰이지 않지만 인터페이스의 필수 필드이므로 Task 의 본문을 준다 —
          // 빈 문자열을 주면 이 값이 무엇인지 다음 사람이 읽을 수 없다.
          spec: task.spec,
          specFileContent: spec,
          provider: picked.provider,
          accountId: picked.accountId,
          runCwd: cwd,
          worktree: 'current',
          // Task K part 3: the reviewer works in the implementer's tree and commonly runs its tests, so a reviewer of work
          // done in a sandbox (or under Claude Code's deny rules on Windows) starts in its own CLI's sandbox, recorded on
          // its Dispatch
          // Fix round 1 (the controller's ruling, after E2): where the reviewer's CLI has no sandbox (Claude Code on
          // Windows without its shell route into Codex's sandbox) it starts with the deny rules only, as a sandboxed
          // profile's session does there, and the Task's record says so (Task.reviewFileToolsOnly), rather than being
          // refused; with the route it starts sandboxed and is not marked (state.ts records the Dispatch's kind)
          // Fix round 2 (the controller's ruling, correcting that one): only for work a profile's switch sandboxed (E2).
          // Work a sandboxed session made (C3) keeps the person's strict rule: the worker start forces the sandbox
          // (workerStart.ts) and, without the allowance, a Claude reviewer on Windows without the route is refused with
          // the reason's code (claude shell sandbox design D5)
          ...(workRanSandboxed(c.getState(), task)
            ? { sandbox: true as const, ...(workSandboxed(c.getState(), task) ? {} : { sandboxDenyOnly: true as const }) }
            : {})
        })
      } catch (e) {
        // 검토 Dispatch 의 롤백은 gate() 안에 있다 — 커밋 뒤에 던지는 경로가 이 자리 하나가 아니기
        // 때문이다(그 이유는 gate 의 주석에 있다).
        return void (await gate(
          `failed to start ${chosenRef !== undefined ? `the chosen reviewer ${chosenRef}` : 'the reviewer'}: ${e instanceof Error ? e.message : String(e)}`
        ))
      }
      startedSession = { dispatchId: opened.value.id, sessionId: started.sessionId }
      // 실제 세션 id 와 spec 경로로 Dispatch 를 메운다. **여기서도 최신 상태를 다시 읽는다** —
      // 코디네이터를 기다리는 동안 그 Dispatch 에 다른 변경이 내려앉았을 수 있고, 넘겨줄 것은
      // 이 세 필드뿐이다(worker-start 의 같은 주석 참고).
      const latest = c.getState()
      const filled: OrchState = {
        ...latest,
        dispatches: latest.dispatches.map((d) =>
          d.id === opened.value.id
            ? { ...d, sessionId: started.sessionId, cwd: started.cwd, specPath: started.specPath, ...startedSandboxKind(latest, started) }
            : d
        )
      }
      // A Gate removed the Dispatch while the session started: the session runs on with nothing to stop or watch it by,
      // so its end is kept as unseen on the Task (universal agents Task 14, fix round 3)
      const gone = !latest.dispatches.some((d) => d.id === opened.value.id)
      await c.setState(gone ? withUnseenEnds(filled, taskId, [startedSession]) : filled)
      c.log(
        `review started task=${taskId} provider=${picked.provider} dispatch=${opened.value.id}`
      )
    } catch (err) {
      await reviewGate.gate({
        taskId,
        reason: chosenRef !== undefined ? `the review by the chosen reviewer ${chosenRef} could not start: ${String(err)}` : String(err),
        ...(startedSession !== undefined ? { started: startedSession } : {})
      })
    }
  }
  const startReview = ({ taskId }: { taskId: string }): Promise<void> => begin(taskId, 0)

  return Object.assign(startReview, {
    externalInFlight: (): ReadonlySet<string> => externalReviews?.inFlight() ?? new Set<string>(),
    disposeExternal: (): void => externalReviews?.dispose(),
    externalIdle: (): Promise<void> => externalReviews?.idle() ?? Promise.resolve()
  })
}

/** The prompt of an external review (design 3.4 step 3): the automatic review's own, read from the state as it is now, with
 *  the verdict asked for inline and the diff embedded, because that reviewer has no astera CLI and no shell to run git in. */
async function externalPromptOf(c: ReviewContext, a: { taskId: string; cwd: string; dispatchId: string; resultPath?: string; judged?: Judged }): Promise<string> {
  const st = c.getState()
  const task = st.tasks.find((t) => t.id === a.taskId)
  if (!task) throw new Error(`task ${a.taskId} is gone`)
  const lifecycle = isLifecycleTask(task)
  const run = st.runs.find((r) => r.id === task.runId)
  const brief = lifecycle ? lifecycleBriefOf(st, task) : { title: task.title, spec: task.spec }
  // A lifecycle Task: the Run's base to the head Astera pushed. Any other Task: from where its first attempt began to the
  // head the review judges (`judged`, universal agents Task 13 fix round 1), the one its last attempt recorded, whatever
  // landed in the folder since. Without one, HEAD: the driver records an attempt's head after it ends, and an automatic
  // review's prompt is often built moments later, before it has (final fix wave B2), in the folder the work was just done
  // in, whose HEAD is what would be recorded.
  let range: { base: string; head: string } | undefined
  if (lifecycle) {
    if (run?.git?.base !== undefined) range = { base: run.git.base, head: run.githubState?.lastPushedSha ?? 'HEAD' }
  } else {
    const base = taskBaseOf(st, a.taskId)
    if (base !== undefined) range = { base, head: a.judged?.head ?? 'HEAD' }
  }
  /** A diff that cannot be read leaves the reviewer to read the files; that is said in the log, never swallowed. */
  const readDiff = async (r: { base: string; head: string }, o?: { maxBytes?: number }): Promise<{ diff: string; truncated: boolean } | null> => {
    if (!c.rangeDiff) return null
    const read = await c.rangeDiff(a.cwd, r.base, r.head, o).catch((e: unknown) => {
      c.log(`external review of task=${a.taskId} dispatch=${a.dispatchId}: the diff ${r.base}..${r.head} could not be read: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    })
    if (read === null) c.log(`external review of task=${a.taskId} dispatch=${a.dispatchId}: the diff ${r.base}..${r.head} could not be read: git failed`)
    return read ?? null
  }
  const diffRead = range ? await readDiff(range, { maxBytes: EXTERNAL_DIFF_MAX_BYTES }) : null
  // What can weaken a pull request's checks is read from the whole diff, not from the part the prompt carries
  const wholeRead = lifecycle && range ? await readDiff(range) : null
  const findings = wholeRead ? { ...weakeningFindings(wholeRead.diff), cut: wholeRead.truncated } : undefined
  const current = c.getState().tasks.find((t) => t.id === a.taskId) ?? task
  return buildReviewSpecFile({
    title: brief.title,
    spec: brief.spec,
    taskId: a.taskId,
    dispatchId: a.dispatchId,
    implReport: current.result,
    filesModified: current.filesModified,
    // A revision past the first: the change asked for is part of what is judged (universal agents Task 12, C2)
    revision: reviewRevisionOf(current),
    validated: checkConfigIdsOf(current).length > 0,
    knowledge: await knowledgeIn(a.cwd, c.log),
    checks: current.checks,
    previousIssues: current.reviewIssues,
    ...(lifecycle ? { lifecycle: { ...(findings ? { findings } : {}), configurationNotes: configurationNotesOf(run?.githubState) } } : {}),
    suspiciousFiles: current.suspiciousFiles,
    policyChanged: current.policyChanged === true,
    ...(a.resultPath !== undefined ? { resultPath: a.resultPath } : {}),
    report: 'inline',
    ...(a.judged !== undefined ? { judged: a.judged } : {}),
    // An empty diff is no diff: the reviewer is told to read the files instead
    ...(diffRead && diffRead.diff.trim() !== '' ? { diffText: { text: diffRead.diff, truncated: diffRead.truncated } } : {})
  })
}
