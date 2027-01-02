// The work of a Task by an external agent spoken to over ACP (Phase 5 A1, design "External agent workers"). The dispatch
// loop opens the Dispatch through `external-work-start`, and that command hands it here; the app and the Host build this
// driver alike, and everything that differs between the two processes arrives through `ExternalWorkDeps`, as it does for
// the external review (externalReview.ts), whose rules this run keeps:
// - `setState` is never given a state read before an await: the state is read again right before each commit.
// - Every end that is ours calls `stop` first, so the exit that follows is a consequence and never a cause.
// - A Dispatch closed under the run (a Run stopped, a worker-stop, a reset) and a dispose end it silently: the process is
//   killed and nothing is recorded.
// - A failure is a Gate: the Dispatch ends unproven and the Task is put to a person, who answers to have it worked again.
// - A repair (universal agents Task 17) is one more attempt: exec/repair.ts performRepair hands over the repair Dispatch
//   an automatic repair or a person's retry opened, and its brief says what failed (buildExternalWorkSpec). It waits for
//   its folder first (folderTakenFor). One that fails ends unproven like any attempt, which uses up no repair round
//   (convergence.ts repairCountOf counts a repair only once it reports).
// - The turn's end is the report: `worker_done` through the same command a worker uses, so validation, review and the
//   completion checks run as they do for any Task.
// - An agent told to commit whose turn leaves the folder's commit where it began is asked once, in the same session, to
//   commit or to say the task needed no change (NO_COMMIT_ASK); what it says then is the report, a commit or not, and
//   `tasks result` says when there is none (collabResult.ts).
// - A Dispatch a cancel closed (`tasks cancel`, universal agents Task 14) is reported back once the run is over: the
//   agent's exit, when it is seen, or at once when no process was started, confirms the cancel (cancelTask.ts
//   observeStopEnd). An exit never reported confirms nothing.
// - A failure that closes the Dispatch records whether the agent's end was seen (`exitObserved`, fix round 2): true when
//   its exit was seen or no process was started, false otherwise, and the exit seen later marks it true the same way. A
//   kill sent or a timeout is never a seen end.
import os from 'node:os'
import path from 'node:path'
import { codeSuffix } from '../../agents/errors'
import { launchRefusalWords } from '../../agents/launchGate'
import { AcpFailure, killOnce, openAcpSession, watchExit, type AcpPermissionRequest, type AcpSession, type AcpTurn, type AcpUsage } from '../../acp/client'
import { agentDialectOf } from '../../acp/dialect'
import { JSONRPC_LINE_MAX_CHARS } from '../../acp/jsonRpc'
import { redactAgentText } from '../../acp/shared'
import { accountDirOf, signInStep } from '../../agents/agentAccount'
import { hermesAsksNever } from '../../agents/hermesHome'
import { homeOf } from '../../agents/homeSignIn'
import { applyRegistrationEnv } from '../../agents/registrationEnv'
import { agentChildEnv, resolveAgentCommand } from '../../acp/spawn'
import { checkAgentVersion } from '../../acp/version'
import { isSamePath } from '../../files/tree'
import type { ProcLike } from '../../sessions/proc'
import { canWork, presetOf } from '../../settings/externalReviewers'
import { declaredAgentOf, declaredStopOf } from '../../agents/declared'
import type { AgentPermissionMode } from '../../types'
import { t, type Lang } from '../../i18n'
import { endedUnproven, gateOrFail, workSandboxed, type OrchState } from '../state'
import type { Dispatch } from '../types'
import { commitDuty, externalRepairSection, lackingSection, revisionSection, specFileName, type RepairSection } from './coordinator'
import { revisionSectionOf, type RevisionSection } from '../revise'
import { repairSectionOf } from './repair'
import { mergeUsage, recordExternalUsage } from './externalUsage'
import { permissionText } from './permissionText'
import { observeStopEnd } from '../cancelTask'
import { dispatchesWorkingIn, startEnds } from '../integrate'
import { lackingHere, type TaskEnd } from './startCommit'
import { EXTERNAL_OPEN_POLL_MS, openTranscripts, reviewLogsDir, TRANSCRIPT_MESSAGE_MAX, transcriptFileOf } from './externalReview'
import { attemptEnv, attemptProfile, withModelBinding } from './externalProfile'
import type { ExternalReviewDeps } from './review'

/** The budget of one external agent's work, counted while it works: a permission question a person has not answered yet
 *  stops the clock (design: no answer leaves it waiting). */
export const EXTERNAL_WORK_TIMEOUT_MS = 60 * 60_000
/** How long one `ask` waits before it is asked again with `--resume`. */
export const EXTERNAL_WORK_ASK_MS = 10 * 60_000
const STDERR_IN_REASON = 600
const AGENT_TEXT_IN_REASON = 300
/** The report's subject is the first line of the agent's message, cut here. */
const SUBJECT_MAX = 120
/** The first line of a message that says the agent could not finish (the brief asks for it). */
const FAILED_MARK = /^\s*FAILED:/

export interface ExternalWorkDeps extends ExternalReviewDeps {
  /** The app-wide `agentPermissionMode`, read at each permission request: `yolo` allows, `manual` asks the person. */
  permissionMode(): Promise<AgentPermissionMode>
  /** Tests shorten one `ask`'s wait. */
  askMs?: number
  /** Tests shorten how long a cancelled turn is waited for (CANCEL_WAIT_MS). */
  cancelMs?: number
  /** The folder's commit (HEAD), null when it cannot be read: an agent told to commit whose turn left it where it began is
   *  asked once to commit. Absent: not known, and nothing is asked. */
  headOf?(cwd: string): Promise<string | null>
}

export interface ExternalWorks {
  /** Starts the run of the external agent on a Dispatch `external-work-start` opened. Never throws. */
  start(a: { dispatchId: string }): void
  /** The Dispatches this driver runs now: the orphan close leaves them open. */
  inFlight(): ReadonlySet<string>
  dispose(): void
  idle(): Promise<void>
}

interface Running {
  release(): void
  silent: boolean
  stop(): void
  /** Asks the agent to cancel its turn, then stops (a Dispatch closed under the work). */
  cancel(): void
  done: Promise<void>
}

const STOPPED = new Error('stopped')

const isOpenIn = (s: OrchState, dispatchId: string): boolean => {
  const d = s.dispatches.find((x) => x.id === dispatchId)
  return d !== undefined && !d.outcome && !d.endedAt
}

const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
const agentWords = (text: string): string => oneLine(redactAgentText(text, Number.MAX_SAFE_INTEGER)).slice(0, AGENT_TEXT_IN_REASON)
const errorText = (body: unknown): string => {
  if (typeof body === 'string') return body
  const e = (body as { error?: unknown } | null)?.error
  return typeof e === 'string' ? e : JSON.stringify(body)
}

/** What the external agent reads: the Task, a revision's request on a revision past the first (universal agents Task 12,
 *  the worker brief's own section), the commit obligation when it works in a worktree, on a repair what failed (universal
 *  agents Task 17, the worker brief's own section in this agent's voice: coordinator.ts externalRepairSection), and how
 *  its work ends. In English, as the worker brief is (buildSpecFile): an agent reads it. It has no `astera` command to
 *  report with, so its turn's end is the report. */
export function buildExternalWorkSpec(a: { title: string; spec: string; committing: boolean; inProjectFolder?: boolean; revision?: RevisionSection; lacking?: TaskEnd[]; repair?: RepairSection }): string {
  const commit = a.committing
    ? a.inProjectFolder
      ? `
---
## Commit obligation (assembled by Astera, do not delete)

You are working in the project folder itself, and this task was delegated to you. When the work is finished you must
commit it here: Astera and the reviewer read the commit you make, so an uncommitted change is invisible to both, and each
revision of this task is read as the commit you leave. Stage only the files this task changed.

  git add <the files you changed>
  git commit -m "<one-line summary of the change>" -- <the files you changed>

Commit before you end your turn.
`
      : `
---
## Commit obligation (assembled by Astera, do not delete)

You are working in a git worktree, not in the project folder. When the work is finished you must commit it here:
committing is the only way this work leaves this folder, and whatever you do not commit is thrown away with it.

  git add -A
  git commit -m "<one-line summary of the change>"

Commit before you end your turn.
`
    : ''
  return `# ${a.title}

${a.spec}
${a.revision ? revisionSection(a.revision, 'assembled by Astera, do not delete') : ''}${lackingSection(a.lacking, 'assembled by Astera, do not delete')}${commit}${a.repair ? externalRepairSection(a.repair) : ''}
---
## How this task ends (assembled by Astera, do not delete)

Work until the task is done, then end your turn. The message you end your turn with is your report: its first line is
a one-line status, then a few sentences on what you did, what you found, and what is left. Do not run any command to
report; Astera records the end of your turn.

If you cannot finish the task, begin that message with FAILED: and say why.

When an action needs permission, ask for it as you always do: Astera answers it as this task's permission mode says, or
puts it to the person and waits for their answer.
`
}

/** The option a `yolo` run picks: the narrowest allow, else a reject (an agent that offers no allow is not allowed). */
export function allowOptionOf(req: AcpPermissionRequest): string | null {
  const by = (kind: string): string | undefined => req.options.find((o) => o.kind === kind)?.optionId
  return by('allow_once') ?? by('allow_always') ?? by('reject_once') ?? by('reject_always') ?? null
}

/** The label each option is offered to the person as: its name, else its kind, without the commas `ask` splits on. */
const labelOf = (o: AcpPermissionRequest['options'][number]): string => (o.name ?? o.kind).replace(/\s*,\s*/g, ' ').trim() || o.optionId

/** Said to an agent whose turn ended because a request was declined (AcpTurn.declined), so that the work goes on. */
const goOnWithout = (what: string): string =>
  `Your request was declined: ${what}\n\nDo not ask for it again. Go on with the task without it and end your turn with your report. If the task cannot be finished without it, begin that message with FAILED: and say why.`

/** Said once to an agent told to commit whose turn left the folder's commit where it began (measured 2026-12-18, Qwen Code):
 *  one that forgot commits, and one whose task needed no change says so. Astera never commits for it (buildSpecFile). */
const NO_COMMIT_ASK =
  'You ended your turn without making a commit, and this task asks you to commit your work (see "Commit obligation" in the task).\n\n' +
  'If you changed or added files for this task, commit them now as that section says, then end your turn with your report. If the task needed no change, end your turn with your report and say so.'

/** The option a person's answer picks: the label they chose, or an option id; anything else rejects. */
export function optionForAnswer(req: AcpPermissionRequest, answer: string): string | null {
  const a = answer.trim()
  const hit = req.options.find((o) => labelOf(o) === a) ?? req.options.find((o) => o.optionId === a)
  if (hit) return hit.optionId
  return req.options.find((o) => o.kind === 'reject_once')?.optionId ?? req.options.find((o) => o.kind === 'reject_always')?.optionId ?? null
}

/** What an external agent's repair Dispatch `d` waits for before it starts (universal agents Task 17, fix round 1): another
 *  Task's attempt open in its folder, since the agent works in that folder itself, as a first attempt does, which the loop
 *  places only once nobody works there (dispatchLoop placeExternal). A repair not started yet (no brief or spec, so no
 *  agent or worker running it) holds back only a repair opened after it, in `startedAt` then id order: two repairs waiting
 *  on one folder start one after the other and never wait on each other. Undefined when the folder is free. */
export function folderTakenFor(s: OrchState, d: Dispatch): Dispatch | undefined {
  const before = (x: Dispatch): boolean => x.startedAt < d.startedAt || (x.startedAt === d.startedAt && x.id < d.id)
  return dispatchesWorkingIn(s, d.cwd).find((x) => x.taskId !== d.taskId && (x.repair === undefined || x.specPath !== '' || before(x)))
}

export function createExternalWorks(c: {
  getState(): OrchState
  setState(next: OrchState): Promise<void>
  now(): string
  /** The app's language, which a person is asked in */
  lang(): Lang
  log(m: string): void
  specsDir: string
  external: ExternalWorkDeps
}): ExternalWorks {
  const ext = c.external
  /** The folder's commit, or null when it is not known (no reader, or a read that failed) */
  const headIn = (cwd: string): Promise<string | null> => (ext.headOf ? ext.headOf(cwd).catch(() => null) : Promise.resolve(null))
  const running = new Map<string, Running>()
  let disposed = false
  const unregister = (id: string, self: Running): void => {
    if (running.get(id) === self) running.delete(id)
    self.release()
  }
  /** Ends a run silently: killed at once, or (`cancel`, a Dispatch closed under it) asked to cancel its turn first. */
  const abort = (dispatchId: string, cancel = false): void => {
    const r = running.get(dispatchId)
    if (!r) return
    r.silent = true
    if (cancel) r.cancel()
    else r.stop()
  }

  async function run(d: Dispatch, self: Running): Promise<void> {
    const taskId = d.taskId
    const agentId = d.externalAgent?.id ?? ''
    let name = agentId
    let command = agentId
    let signIn = ''
    const specPath = path.join(c.specsDir, specFileName(taskId, d.id))
    const logFile = transcriptFileOf(c.specsDir, taskId, d.id)
    const log = (line: string): void => {
      try {
        // Redacted once, here, for every line: a tool title or a message of the agent may carry a secret (S5 Task 12 follow-up)
        ext.appendLog(logFile, `${new Date().toISOString()} ${redactAgentText(line, Number.MAX_SAFE_INTEGER)}`)
      } catch {
        // a transcript that cannot be written is not a reason to end the work
      }
    }
    const budgetMs = ext.timeoutMs ?? EXTERNAL_WORK_TIMEOUT_MS
    let left = budgetMs
    let clockFrom = 0
    let proc: ProcLike | undefined
    /** Settles when the agent's process is seen to end; absent while none was started. */
    let exited: Promise<void> | undefined
    /** Whether that end was seen yet, read with no await before a record; absent while no process was started. */
    let hasExited: (() => boolean) | undefined
    let session: AcpSession | undefined
    /** What the prompts of this attempt that ended before the one in flight reported (a turn asked to commit follows one) */
    let usedBefore: AcpUsage | undefined
    const usedSoFar = (): AcpUsage | undefined => mergeUsage(usedBefore, session?.lastTurnUsage())
    let timer: ReturnType<typeof setTimeout> | undefined
    let poll: ReturnType<typeof setInterval> | undefined
    let stopped = false
    let timedOut = false
    /** Why its plugin ended the work under it (a revocation, Safe Mode: provider plugin SDK §8) */
    let stoppedFor: string | undefined
    /** Ends a wait for the folder at once (folderFree) */
    let wake: (() => void) | undefined

    const stop = (): void => {
      stopped = true
      wake?.()
      if (timer !== undefined) clearTimeout(timer)
      if (poll !== undefined) clearInterval(poll)
      timer = poll = undefined
      // The session's close ends the tree, or lets an agent with nothing running end by itself (a dialect's close grace:
      // Hermes's shared gateway); the process is killed here only when no session opened
      session?.close()
      if (session === undefined) proc?.kill()
    }
    self.stop = stop
    let cancelling = false
    /** A Dispatch closed under the work: `session/cancel` lets the agent end its turn, which is waited for up to
     *  CANCEL_WAIT_MS, then the tree is killed as before. */
    const cancelThenStop = async (): Promise<void> => {
      if (stopped || cancelling) return
      cancelling = true
      if (poll !== undefined) clearInterval(poll)
      poll = undefined
      await session?.cancel()
      stop()
    }
    self.cancel = () => void cancelThenStop()
    /** The budget runs only while the agent works: `pauseClock` keeps what is left while a person is asked. */
    const startClock = (): void => {
      if (stopped || timer !== undefined) return
      clockFrom = Date.now()
      timer = setTimeout(() => {
        timedOut = true
        stop()
      }, Math.max(0, left))
    }
    const pauseClock = (): void => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      left -= Date.now() - clockFrom
    }
    const checkpoint = (): void => {
      if (stopped) throw STOPPED
    }
    const dropped = (): boolean => {
      if (self.silent) return true
      if (isOpenIn(c.getState(), d.id)) return false
      log('the Dispatch is not open any more; nothing is recorded')
      return true
    }
    const logTurn = (turn: { stopReason: string; text: string }): void => {
      const cut = turn.text.length > TRANSCRIPT_MESSAGE_MAX
      log(`turn ended: ${turn.stopReason}`)
      const kept = cut ? turn.text.slice(0, TRANSCRIPT_MESSAGE_MAX) : turn.text
      const marker = cut ? `\n[message cut at ${TRANSCRIPT_MESSAGE_MAX} characters, ${turn.text.length - TRANSCRIPT_MESSAGE_MAX} more not kept]` : ''
      log(`agent message:\n${kept}${marker}`)
    }
    /** The one record a failure makes: the Dispatch ends unproven and the Task goes to a person, in one commit read with
     *  no await before it. Answering the Gate makes the Task ready again, and the loop starts the agent once more. */
    const fail = async (reason: string): Promise<void> => {
      stop()
      if (self.silent) return
      log(`failed: ${reason}`)
      const s = c.getState()
      const x = s.dispatches.find((y) => y.id === d.id)
      if (!x || x.outcome || x.endedAt) return void c.log(`external work of task=${taskId} dispatch=${d.id} failed after its Dispatch was closed: ${reason}`)
      // Whether the end was seen: a cancel of the blocked Task reads it (cancelTask.ts), and endSeen marks a false one
      const ended = hasExited === undefined || hasExited()
      // What the agent had reported before it failed (a timeout, a crash) is kept in the same commit that closes the Dispatch
      const used = usedSoFar()
      const closed: OrchState = {
        ...s,
        dispatches: s.dispatches.map((y) =>
          y.id === d.id ? { ...endedUnproven(y, c.now()), exitObserved: ended, ...(used !== undefined ? { externalUsage: { agentId, ...used } } : {}) } : y
        )
      }
      // A Gate that cannot be opened marks the Task failed instead (final review M7)
      await c.setState(
        gateOrFail(
          closed,
          taskId,
          `${t(c.lang(), 'jobs.gate.externalWorkFailed', { reason, file: logFile })}\n${t(c.lang(), 'jobs.gate.externalWorkAnswer')}`,
          c.now()
        )
      )
    }
    const reasonOf = (e: unknown): string => {
      if (timedOut) return `the external agent ${name} did not finish in ${Math.max(1, Math.round(budgetMs / 60_000))} minutes.`
      if (stoppedFor !== undefined) return `the external agent ${name} was stopped: ${stoppedFor}`
      if (e instanceof AcpFailure) {
        return acpReason(e) + codeSuffix(e.kind === 'exited' && proc !== undefined && proc.pid === 0 ? { kind: 'not-found' } : e)
      }
      return `the external agent ${name} could not be used: ${agentWords(e instanceof Error ? e.message : String(e))}`
    }
    const acpReason = (e: AcpFailure): string => {
      switch (e.kind) {
        case 'sign-in':
          return `the external agent ${name} needs a sign-in: ${agentWords(e.message).replace(/\.+$/, '')}. ${signIn}`
        case 'exited':
          if (proc !== undefined && proc.pid === 0)
            return `the external agent ${name} could not be started: ${command} was not found. Install it or correct the command in Settings.`
          return `the external agent ${name} stopped before it finished (exit ${/exited with code (-?\d+)/.exec(e.message)?.[1] ?? '?'}): ${(e.stderrTail ?? '').slice(-STDERR_IN_REASON)}`
        default:
          return `the external agent ${name} could not be used: ${agentWords(e.message)}`
      }
    }
    /** Why a turn that answered is no report, or undefined when it is one. */
    const notAReport = (t: AcpTurn): string | undefined =>
      // Told to go on each time and it never did: nothing it did is a report, whatever stop reason it gave
      t.declined !== undefined
        ? `the external agent ${name} stopped each time one of its requests was declined, the last one for ${agentWords(t.declined)}.`
        : t.stopReason !== 'end_turn'
          ? `the external agent ${name} ended its turn with ${agentWords(t.stopReason)}.`
          : undefined

    /** A repair waits here until its folder is free (folderTakenFor), polled as often as its Dispatch is; the work clock
     *  has not started, and starts only once the agent is spawned. False when the Dispatch closes meanwhile (a cancel, a
     *  Run stopped) or the driver stops it: nothing was started, so nothing is recorded. */
    const folderFree = async (): Promise<boolean> => {
      let told = false
      for (;;) {
        if (stopped || dropped()) return false
        const other = folderTakenFor(c.getState(), d)
        if (other === undefined) return true
        if (!told) {
          told = true
          c.log(`external work: task=${taskId} waits — a worker is still working in ${d.cwd}`)
          log(`waiting: task ${other.taskId} is still working in ${d.cwd}`)
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ext.pollMs ?? EXTERNAL_OPEN_POLL_MS)
          wake = () => {
            clearTimeout(t)
            resolve()
          }
        })
        wake = undefined
      }
    }

    /** Requests are decided one at a time (final review I6): a person is asked one question at a time, which the app
     *  shows, and the clock is stopped from the first ask to the last answer instead of restarted by the first answer. */
    let deciding: Promise<unknown> = Promise.resolve()
    const decide = (req: AcpPermissionRequest): Promise<string | null> => {
      const next = deciding.then(() => decideOne(req))
      deciding = next.catch(() => {})
      return next
    }
    /** One permission request, decided as the app-wide permission mode says. A Run stopped or a closed Dispatch ends the
     *  wait, and the agent is told it was cancelled. */
    const decideOne = async (req: AcpPermissionRequest): Promise<string | null> => {
      // Once the turn is asked to cancel, nothing more is allowed: ACP answers what is pending with `cancelled`
      if (stopped || cancelling) return null
      let mode: AgentPermissionMode
      try {
        mode = await ext.permissionMode()
      } catch {
        // An unreadable setting is not a permission: the person is asked
        mode = 'manual'
      }
      if (mode === 'yolo') return stopped || cancelling ? null : allowOptionOf(req)
      if (req.options.length === 0) return null
      pauseClock()
      try {
        const labels = req.options.map(labelOf)
        const question = permissionText(c.lang(), name, req)
        let questionId: string | undefined
        while (!stopped && !cancelling) {
          let reply: { status: number; body: unknown }
          try {
            reply = await ext.handle('ask', {
              ...(questionId ? { resume: questionId } : { taskId, dispatchId: d.id, question, options: labels.join(',') }),
              timeoutMs: ext.askMs ?? EXTERNAL_WORK_ASK_MS
            })
          } catch (e) {
            log(`permission question could not be asked: ${e instanceof Error ? e.message : String(e)}`)
            return null
          }
          const body = (reply.body ?? {}) as { answered?: boolean; answer?: string; timedOut?: boolean; questionId?: string }
          if (reply.status !== 200) {
            log(`permission question refused: ${errorText(reply.body)}`)
            return null
          }
          if (body.answered === true && typeof body.answer === 'string') return optionForAnswer(req, body.answer)
          if (body.timedOut === true && typeof body.questionId === 'string') {
            questionId = body.questionId
            continue
          }
          // abandoned: the Dispatch ended under the question
          return null
        }
        return null
      } finally {
        startClock()
      }
    }

    try {
      if (!isOpenIn(c.getState(), d.id)) return
      try {
        ext.pruneReviewLogs(reviewLogsDir(c.specsDir), openTranscripts(c.getState()))
      } catch (e) {
        c.log(`external agent transcripts could not be pruned: ${String(e)}`)
      }
      // A repair works where another Task's attempt may still be working: it waits for that folder before its brief is
      // written, so the brief says what failed as it stands when the agent starts (fix round 1)
      if (d.repair !== undefined && !(await folderFree())) return
      let settings
      try {
        settings = await ext.settings()
      } catch (e) {
        return await fail(`the external agent setting could not be read: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (dropped()) return
      const agent = settings.reviewers.find((r) => r.id === agentId)
      if (!agent)
        return await fail(`the external agent ${agentId} is not registered in Settings, Agents any more. Register it again, or mark this Task failed and make a new one.`)
      name = agent.name
      command = agent.command
      signIn = signInStep(agent)
      // A declared agent works a Task only as its plugin lets it, even one chosen by its registration (provider plugin SDK §7)
      if (!canWork(agent)) {
        const declared = agent.plugin !== undefined ? declaredAgentOf(agent.plugin) : undefined
        return await fail(`the external agent ${name} cannot work a Task: ${declared?.plugin.displayName ?? 'its plugin'} does not let ${declared?.name ?? name} work one`)
      }

      // The brief, and the agent's name on the Dispatch, in one commit read right before it
      const s0 = c.getState()
      const task = s0.tasks.find((t) => t.id === taskId)
      const run0 = task ? s0.runs.find((r) => r.id === task.runId) : undefined
      const job = run0 ? s0.jobs.find((j) => j.id === run0.jobId) : undefined
      if (!task) return
      // Work that must run in a sandbox never reaches an agent that runs outside it (final review C2): external-work-start
      // refuses a first attempt, and a repair opened on a verdict (universal agents Task 17) is refused here
      if (workSandboxed(s0, task))
        return await fail(`the external agent ${name} cannot work this Task: its work must run in a sandbox, and an external agent cannot be sandboxed.`)
      // The launch gate, before anything of this start is written or run: a refusal or a throw ends the attempt, and
      // the version probe and the child get the registration's env
      let registrationEnv: Record<string, string>
      try {
        const verdict = await ext.launch.check(agent, { taskId, runId: task.runId, ...(run0 ? { jobId: run0.jobId } : {}) })
        if (dropped()) return
        // With the refusal's first next step, which says where in the app the person fixes it (ruling R12)
        if (!verdict.ok) return await fail(`the external agent ${name} could not be started: ${launchRefusalWords(verdict.refusal)}`)
        registrationEnv = verdict.env
      } catch (e) {
        return await fail(`the external agent ${name} could not be started: ${agentWords(e instanceof Error ? e.message : String(e))}`)
      }
      const revision = revisionSectionOf(s0, task)
      // A repair is told what failed, read from the same state as an account worker's repair spec is (repairSectionOf)
      const attempt = s0.dispatches.find((x) => x.id === d.id)
      const repair = attempt?.repair !== undefined ? repairSectionOf(s0, task, attempt) : undefined
      // As for an account's worker (startCommit.ts bringWork), whose repair is told nothing of it either
      const lacking = d.repair === undefined ? await lackingHere({ cwd: d.cwd, ends: startEnds(s0, taskId) }, { log: c.log }) : []
      if (dropped()) return
      const duty = commitDuty(task.delegation !== undefined, d.cwd, job?.cwd ?? '')
      const prompt = buildExternalWorkSpec({
        title: task.title,
        spec: task.spec,
        ...duty,
        ...(revision ? { revision } : {}),
        lacking,
        ...(repair ? { repair } : {})
      })
      await ext.writeFile(specPath, prompt)
      if (dropped()) return
      const s1 = c.getState()
      await c.setState({ ...s1, dispatches: s1.dispatches.map((x) => (x.id === d.id ? { ...x, specPath, externalAgent: { id: agent.id, name: agent.name } } : x)) })
      log(`task: ${task.title} (${prompt.length} characters of brief)`)

      // An agent that decides at its start whether it asks follows the permission mode as it is now; an unreadable one asks
      const mode = await ext.permissionMode().catch(() => 'manual' as const)
      if (dropped()) return
      const resolved = await (ext.resolve ?? resolveAgentCommand)(agent, ext.platform, { permission: mode === 'yolo' ? 'skip' : 'ask' })
      if (dropped()) return
      if (!resolved.ok) return await fail(`the external agent ${name} could not be started: ${resolved.error}`)
      const baseEnv = await ext.env(d.cwd)
      if (dropped()) return
      // Every start, so an agent downgraded since its Test is caught before it runs; asked with the environment the
      // agent gets in that folder
      const gate = await (ext.versionCheck ?? checkAgentVersion)(agent, { platform: ext.platform, env: applyRegistrationEnv({ ...baseEnv }, registrationEnv, ext.platform) })
      if (dropped()) return
      if (gate?.refusal) return await fail(`the external agent ${name} could not be started: ${gate.refusal}${codeSuffix({ kind: 'too-old' })}`)
      if (gate) log(`version: ${gate.version ?? 'unknown (none could be read, so the start goes on)'}`)
      let env = { ...applyRegistrationEnv(agentChildEnv(baseEnv, ext.platform), registrationEnv, ext.platform), ...resolved.env }
      // Hermes asks before a dangerous command only as its profile says: one whose approvals are off works no Task while
      // Astera asks (spec 2026-12-19), read from the profile it runs on
      if (presetOf(agent) === 'hermes' && mode !== 'yolo' && (await hermesAsksNever(homeOf('hermes', env, os.homedir(), accountDirOf(agent), ext.platform)))) {
        if (dropped()) return
        return await fail(`the external agent ${name} could not be started: its Hermes profile never asks before a dangerous command (approvals.mode: off), so it works no Task while Astera asks before running one (code HERMES_ASKS_NEVER)`)
      }
      if (dropped()) return
      // The Task's model profile (model profiles design 3.7), read as it is now and its Ollama checked, after the version
      // gate and before the spawn: a refusal fails this attempt, and none starts without it. The binding is recorded first.
      if (task.modelProfileId !== undefined) {
        const model = await attemptProfile(ext.modelProfiles, task.modelProfileId, agent)
        if (dropped()) return
        if (!model.ok) return await fail(`the external agent ${name} could not be started: ${model.reason}`)
        await c.setState(withModelBinding(c.getState(), d.id, model.binding))
        if (dropped()) return
        env = attemptEnv(env, baseEnv.OPENCODE_CONFIG_CONTENT, model.config)
        log(`model profile: ${model.binding.name} (${model.binding.modelProviderId}/${model.binding.modelId})`)
      }
      // Where the folder's commit stands before the agent works, when it is told to commit: its turn's end is read against it
      const startHead = duty.committing ? await headIn(d.cwd) : null
      if (dropped()) return
      try {
        const watched = watchExit(
          // The protocol line cap on the process too: a line that never ends is cut at it, not held (S5 Task 12 follow-up)
          ext.spawn(resolved.file, resolved.args, { cwd: d.cwd, env, group: true, maxLineChars: JSONRPC_LINE_MAX_CHARS })
        )
        exited = watched.exited
        hasExited = watched.hasExited
        proc = killOnce(watched.proc)
      } catch (e) {
        return await fail(`the external agent ${name} could not be started: ${e instanceof Error ? e.message : String(e)}`)
      }
      startClock()
      // A Run stopped, a worker-stop or a reset closes the Dispatch: the work ends without a record. A declared agent's
      // plugin revoked or put to sleep by Safe Mode ends it at once, and the Gate says why (provider plugin SDK §8)
      poll = setInterval(() => {
        if (!isOpenIn(c.getState(), d.id)) return abort(d.id, true)
        const why = declaredStopOf(agent.plugin)
        if (why === null) return
        stoppedFor = why
        stop()
      }, ext.pollMs ?? EXTERNAL_OPEN_POLL_MS)

      session = await openAcpSession({
        proc,
        cwd: d.cwd,
        clientVersion: ext.clientVersion,
        log,
        worker: { decide },
        carryOn: goOnWithout,
        dialect: agentDialectOf(agent),
        ...(ext.cancelMs !== undefined ? { timeouts: { cancelMs: ext.cancelMs } } : {})
      })
      checkpoint()
      log(`agent: ${session.agent.title ?? session.agent.name ?? 'unknown'} ${session.agent.version ?? ''}`.trimEnd())

      let turn = await session.prompt(prompt)
      checkpoint()
      logTurn(turn)
      await recordExternalUsage(c, d.id, agentId, turn.usage)
      const unreported = notAReport(turn)
      if (unreported !== undefined) return await fail(unreported)
      // Told to commit and the folder's commit is where it began: asked once, and what it says then is its report. One that
      // reports it could not finish is not asked, and a commit that cannot be read is not judged.
      if (startHead !== null && !FAILED_MARK.test(turn.finalText.trim()) && (await headIn(d.cwd)) === startHead) {
        checkpoint()
        log('no commit was made; the agent is asked once to commit')
        usedBefore = usedSoFar()
        const asked = await session.prompt(NO_COMMIT_ASK)
        checkpoint()
        logTurn(asked)
        await recordExternalUsage(c, d.id, agentId, usedSoFar())
        const why = notAReport(asked)
        if (why !== undefined) return await fail(why)
        if ((await headIn(d.cwd)) === startHead) log('still no commit after it was asked; its report goes as it is')
        // An answer with no words leaves the report it gave before
        if (asked.finalText.trim() !== '') turn = asked
      }
      // The turn is the work: the process has nothing more to do and is ended before the report
      stop()
      if (dropped()) return
      // The report is the agent's last message, after its last tool call: what it said before is narration (C1)
      // Redacted before anything is stored: the report lands in the orchestration state and is shown (S5 Ruling)
      const text = redactAgentText(turn.finalText, Number.MAX_SAFE_INTEGER).trim()
      const first = text.split(/\r?\n/, 1)[0] ?? ''
      const failed = FAILED_MARK.test(first)
      let reply: { status: number; body: unknown }
      try {
        reply = await ext.handle('send', {
          type: 'worker_done',
          taskId,
          dispatchId: d.id,
          outcome: failed ? 'failed' : 'succeeded',
          subject: first === '' ? (failed ? 'failed' : 'done') : first.slice(0, SUBJECT_MAX),
          body: text === '' ? `The external agent ${name} ended its turn without a message.` : text
        })
      } catch (e) {
        reply = { status: 500, body: { error: e instanceof Error ? e.message : String(e) } }
      }
      if (reply.status === 200 && (reply.body === 'accepted' || reply.body === 'alreadyReported')) {
        log(`reported: ${failed ? 'failed' : 'succeeded'} (${String(reply.body)})`)
        return
      }
      if (!isOpenIn(c.getState(), d.id)) return void log(`the report was refused (${errorText(reply.body)}) after the Dispatch closed; nothing is recorded`)
      await fail(`the report of the external agent ${name} was refused: ${errorText(reply.body)}`)
    } catch (e) {
      if (self.silent) return
      await fail(reasonOf(e))
    } finally {
      stop()
      // A turn that never answered (a cancel closes the Dispatch first) still used what it reported: written onto the closed record
      if (!disposed)
        await recordExternalUsage(c, d.id, agentId, usedSoFar(), { closed: true }).catch((e) => c.log(`external work dispatch=${d.id}: its usage could not be recorded: ${String(e)}`))
      void endSeen(d.id, exited)
    }
  }

  /** Reports the end of a run back to a cancel that closed its Dispatch (universal agents Task 14), or to a failure's
   *  close that did not see it yet (fix round 2): once the process is seen to end, or at once when none was started, the
   *  Dispatch's stop is seen, which confirms the cancel when it was the last one. Waits as long as that takes and no longer
   *  than the process lives: an exit never reported records nothing. A Dispatch neither marked is left as it is
   *  (observeStopEnd), and a disposed driver records nothing. */
  async function endSeen(dispatchId: string, exit: Promise<void> | undefined): Promise<void> {
    try {
      if (exit !== undefined) await exit
      if (disposed) return
      const next = observeStopEnd(c.getState(), (x) => x.id === dispatchId)
      if (next !== null) await c.setState(next)
    } catch (e) {
      c.log(`external work dispatch=${dispatchId}: the end of its stop could not be recorded: ${String(e)}`)
    }
  }

  return {
    start({ dispatchId }) {
      if (disposed) return void c.log(`external work dispatch=${dispatchId} not started: this driver has been disposed`)
      const d = c.getState().dispatches.find((x) => x.id === dispatchId)
      if (!d || !d.externalAgent || d.outcome || d.endedAt) return void c.log(`external work dispatch=${dispatchId} not started: it is not an open external agent Dispatch`)
      if (running.has(dispatchId)) return
      // Registered before anything awaits: the orphan close counts it from the start
      let release: () => void = () => {}
      const self: Running = { silent: false, stop: () => {}, cancel: () => {}, release: () => release(), done: new Promise<void>((r) => (release = r)) }
      running.set(dispatchId, self)
      c.log(`external work started task=${d.taskId} agent=${d.externalAgent.id} dispatch=${dispatchId}`)
      void run(d, self)
        .catch((e) => c.log(`external work of task=${d.taskId} dispatch=${dispatchId} ended with an error: ${String(e)}`))
        .finally(() => unregister(dispatchId, self))
    },
    inFlight: () => new Set(running.keys()),
    dispose() {
      disposed = true
      for (const id of [...running.keys()]) abort(id)
    },
    async idle() {
      while (running.size > 0) await Promise.all([...running.values()].map((r) => r.done))
    }
  }
}
