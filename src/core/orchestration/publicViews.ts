// The views the public reads answer with (`jobs get`, `runs get`, `tasks list --brief`), and the public events carry
// (publicEvents.ts, SDK 1d): one definition, so an event's payload is what a read of the same object shows. Moved out
// of command.ts with no change.
import type { JobOutcome, RunOutcome as RunOutcomePublic } from '../publicContract'
import type { RunOutcome, TokenTotals } from '../types'
import type { OrchState } from './state'
import type { Dispatch, ExternalUsageTotal, Job, JobRun, Task } from './types'
import { outcomeOf, progressOf } from './view'
import { githubLifecycleOf } from '../github/view'
import { lifecycleFactsOf } from './lifecycleTask'

/**
 * 계획과 회차에 붙는 파생값 — 공개 읽기 표면이 상태를 말하는 방식(공개 CLI 설계 §6).
 *
 * **저장된 칸이 아니다.** Job 에도 JobRun 에도 상태 칸은 없고, 상태는 그것이 거느린 Task 에 있다.
 * 화면이 쓰는 함수를 그대로 쓴다(view.ts 의 outcomeOf·progressOf) — 같은 Job 을 앱에서 보는 것과
 * 셸에서 보는 것이 다르면 둘 중 하나는 거짓이다.
 *
 * `questionsOpen` 을 따로 세는 이유는 status 명령과 같다: 그것만이 **사람을 기다리는** 수이고,
 * 나머지 상태와 달리 사람이 답해야 움직인다.
 *
 * One deliberate difference: for a Job with no Run the app's Jobs view (view.ts snapshotFor) keeps
 * `running`, which its glyph and sort rely on, and shows its "not started" chip from `pendingStart`,
 * while the CLI/MCP view says `pending` (jobView below).
 */
const derivedFor = (
  s: OrchState,
  ownerId: string,
  runIds: readonly string[]
): { outcome: RunOutcome; progress: { done: number; total: number }; questionsOpen: number } => ({
  outcome: outcomeOf(s, ownerId),
  progress: progressOf(s, ownerId),
  questionsOpen: s.gates.filter((g) => g.status === 'open' && runIds.includes(g.runId)).length
})

/** 그 계획의 마지막 회차. 번호로 고른다 — 배열의 순서가 곧 시간순이 아니다(앞 회차를 지워도
 *  남은 번호는 그대로다). */
export const latestRunOf = (s: OrchState, job: Job): JobRun | undefined =>
  s.runs.filter((r) => r.jobId === job.id).sort((a, b) => a.ordinal - b.ordinal).at(-1)

/** 회차가 없으면 계획의 정의 Task 를 센다 — tasksOwnedBy 가 두 id 를 다 받는다(view.ts). */
export const jobView = (s: OrchState, job: Job, run: JobRun | undefined): Record<string, unknown> => ({
  ...job,
  ...derivedFor(s, run?.id ?? job.id, run ? [run.id] : []),
  // A Job with no Run has started nothing. outcomeOf reads a Task-less owner as running (right for a
  // Run just made), so without this a Job whose `jobs run` failed read `running` beside
  // `pendingStart: true` (the e2e check of 2026-10-01). `pending` is JOB_STATES' word for it, and
  // stateWord reads it as PENDING. The app's sidebar keeps its own row (view.ts) with its
  // not-started chip, and a scheduled Job still reads SCHEDULED, since stateWord asks that first.
  ...(run === undefined ? { outcome: 'pending' satisfies JobOutcome } : {}),
  // Its latest Run is paused: the same word runView gives that Run.
  ...(run?.paused === true ? { outcome: 'paused' satisfies JobOutcome } : {})
})

/** A paused Run's `outcome` is `paused` (e2e 2026-10-01: `runs stop` left `paused: true` beside
 *  `outcome: "running"`). outcomeOf reads only the Tasks, so it cannot see the pause. `paused` is the
 *  JOB_STATES word, and stateWord puts it ahead of the Tasks' outcome, as this does.
 *
 *  A GitHub lifecycle Job's Run carries `github`, derived from the Host's record (githubState, kept back). */
export const runView = (s: OrchState, run: JobRun): Record<string, unknown> => {
  const policy = s.jobs.find((j) => j.id === run.jobId)?.github
  const github = policy ? githubLifecycleOf(policy, run.githubState, lifecycleFactsOf(s, run.id)) : undefined
  // The report is the Host's snapshot for the app, never public output (run report design C9)
  const { report: _report, externalUsageCarried: _carried, ...body } = run
  return {
    ...body,
    ...derivedFor(s, run.id, [run.id]),
    ...(run.paused === true ? { outcome: 'paused' satisfies RunOutcomePublic } : {}),
    ...(github !== undefined ? { github } : {})
  }
}

/** What one session spent for one owner, as the Host keeps it (host/tokens/store.ts): a worker's for its Dispatch, a
 *  coordinator's for its Run. A rolled Dispatch has one per session it ran in, each the tokens that session itself
 *  spent, so adding them counts nothing twice (Review Focus 5). */
export interface SpentTokens {
  sessionId: string
  dispatchId?: string
  coordinatorOf?: string
  input: number
  output: number
}

/** The sum of `spent`, or undefined when there is nothing in it: unknown is left out, never given as zeros. */
const totalOf = (spent: readonly SpentTokens[]): TokenTotals | undefined => {
  if (spent.length === 0) return undefined
  let input = 0
  let output = 0
  for (const e of spent) {
    input += e.input
    output += e.output
  }
  return { input, output, total: input + output }
}

const ofDispatches = (s: OrchState, taskIds: ReadonlySet<string>, spent: readonly SpentTokens[]): TokenTotals | undefined => {
  const dispatches = new Set(s.dispatches.filter((d) => taskIds.has(d.taskId)).map((d) => d.id))
  return totalOf(spent.filter((e) => e.dispatchId !== undefined && dispatches.has(e.dispatchId)))
}

/** `tasks-get`'s `tokens` (observe mode design §10): what the sessions of every attempt at the Task spent. */
export const taskTokensOf = (s: OrchState, taskId: string, spent: readonly SpentTokens[]): TokenTotals | undefined =>
  ofDispatches(s, new Set([taskId]), spent)

/** `runs get`'s `tokens` and `coordinatorTokens`: the Run's total is its Tasks' (design §10), and what the coordinator
 *  Astera started for it spent is beside it, under its own name, so neither is taken for the other. Each is left out
 *  when nothing was read for it. */
export const runTokensOf = (
  s: OrchState,
  runId: string,
  spent: readonly SpentTokens[]
): { tokens?: TokenTotals; coordinatorTokens?: TokenTotals } => {
  const tokens = ofDispatches(s, new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id)), spent)
  const coordinatorTokens = totalOf(spent.filter((e) => e.coordinatorOf === runId))
  return { ...(tokens ? { tokens } : {}), ...(coordinatorTokens ? { coordinatorTokens } : {}) }
}

export type { ExternalUsageTotal }

/** Adds one attempt's reported usage to its agent's row of `by`. */
const addUsage = (by: Map<string, ExternalUsageTotal>, u: NonNullable<Dispatch['externalUsage']>): void => {
  let row = by.get(u.agentId)
  if (!row) by.set(u.agentId, (row = { agentId: u.agentId, attempts: 0 }))
  row.attempts++
  if (u.tokens) {
    const tokens = (row.tokens ??= {})
    for (const [k, v] of Object.entries(u.tokens) as [keyof NonNullable<typeof u.tokens>, number][]) tokens[k] = (tokens[k] ?? 0) + v
  }
  if (u.cost) addCost(row, u.cost.currency, u.cost.amount)
}
const addCost = (row: ExternalUsageTotal, currency: string, amount: number): void => {
  const costs = (row.costs ??= [])
  const same = costs.find((c) => c.currency === currency)
  if (same) same.amount = Math.round((same.amount + amount) * 1e9) / 1e9
  else costs.push({ currency, amount })
}
/** The rows of a Run's carry, copied into `by`, so the live attempts add to them. */
const addRow = (by: Map<string, ExternalUsageTotal>, r: ExternalUsageTotal): void => {
  let row = by.get(r.agentId)
  if (!row) by.set(r.agentId, (row = { agentId: r.agentId, attempts: 0 }))
  row.attempts += r.attempts
  if (r.tokens) {
    const tokens = (row.tokens ??= {})
    for (const [k, v] of Object.entries(r.tokens) as [keyof NonNullable<typeof r.tokens>, number][]) tokens[k] = (tokens[k] ?? 0) + v
  }
  for (const c of r.costs ?? []) addCost(row, c.currency, c.amount)
}

/** `runs get`'s `externalUsage`: what the external agents of the Run's attempts reported, per agent, apart from `tokens`
 *  (accounts' sessions) and `coordinatorTokens`; never added to either. The live attempts' usage plus the Run's carry
 *  (attempts whose Dispatch was removed). Undefined when no attempt reported any. `attempts` counts those that reported;
 *  what an agent reported as context occupancy is a level, not an amount spent, so it is read per attempt (`worker-show`)
 *  and not added. */
export const externalUsageOf = (s: OrchState, runId: string): ExternalUsageTotal[] | undefined => {
  const taskIds = new Set(s.tasks.filter((t) => t.runId === runId).map((t) => t.id))
  const by = new Map<string, ExternalUsageTotal>()
  for (const r of s.runs.find((x) => x.id === runId)?.externalUsageCarried ?? []) addRow(by, r)
  for (const d of s.dispatches) if (d.externalUsage && taskIds.has(d.taskId)) addUsage(by, d.externalUsage)
  return by.size > 0 ? [...by.values()] : undefined
}

/** The state with the usage the `removed` Dispatches reported folded into their Runs' carry, to be written in the commit that
 *  removes them (a review that failed into a question has its Dispatch deleted). Unchanged when none reported any. */
export const carryExternalUsage = (s: OrchState, removed: readonly Dispatch[]): OrchState => {
  const used = removed.filter((d) => d.externalUsage !== undefined)
  if (used.length === 0) return s
  const runOf = new Map(s.tasks.map((t) => [t.id, t.runId]))
  const byRun = new Map<string, Map<string, ExternalUsageTotal>>()
  for (const d of used) {
    const runId = runOf.get(d.taskId)
    if (runId === undefined) continue
    let by = byRun.get(runId)
    if (!by) {
      by = new Map()
      for (const r of s.runs.find((x) => x.id === runId)?.externalUsageCarried ?? []) addRow(by, r)
      byRun.set(runId, by)
    }
    addUsage(by, d.externalUsage!)
  }
  if (byRun.size === 0) return s
  return { ...s, runs: s.runs.map((r) => (byRun.has(r.id) ? { ...r, externalUsageCarried: [...byRun.get(r.id)!.values()] } : r)) }
}

/** A spec longer than this is cut in a brief Task (`tasks list --brief`, and every Task an event carries). */
const BRIEF_SPEC_CHARS = 160

/** `tasks list --brief`: the spec on one line, cut at 160 characters, with the mark of the cut. */
export const briefTask = (t: Task): Record<string, unknown> => {
  const spec = t.spec.replace(/\s+/g, ' ')
  return { ...t, spec: spec.slice(0, BRIEF_SPEC_CHARS), spec_truncated: spec.length > BRIEF_SPEC_CHARS }
}
