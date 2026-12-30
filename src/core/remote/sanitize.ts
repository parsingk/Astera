import type { OrchState } from '../orchestration/state'
import type { CheckResult, Job } from '../orchestration/types'

/** A check as a controller sees it: the output body is gone, its length stays. */
export type ControllerCheck = Omit<CheckResult, 'outputTail'> & { outputTailLength?: number }

/** The words a test failed with are of the output too. */
const withoutDetails = <C extends Pick<CheckResult, 'diagnostics'>>(c: C): C => (c.diagnostics ? { ...c, diagnostics: c.diagnostics.map(({ detail: _words, ...d }) => d) } : c)

/** A Job, or a view of one, without who made it, whose revoke paused it and who handed it over. */
export function jobForController<T extends object>(job: T): T {
  const j = job as T & Partial<Pick<Job, 'createdBy' | 'pausedBy' | 'placed'>>
  if (j.createdBy === undefined && j.pausedBy === undefined && j.placed === undefined) return job
  const { createdBy: _maker, pausedBy: _why, ...rest } = j
  return (j.placed ? { ...rest, placed: { key: '', from: '', base: j.placed.base } } : rest) as unknown as T
}

/**
 * The state a controller is shown (remote runtime design §3.6, D10.2). A check's output tail is up to
 * 4,000 characters per check, carried on every push of the whole state. Keeping it out keeps pushes
 * small; a controller that wants the output asks for it (`tasks-check-output`). It is told the length.
 * A Job's maker and a revoke's pause are left out too (remote governance R7-3), and so is who handed a placed Job over; the
 * mark that it was handed over stays. So are the lists of such orders and of the remotes this Host still has to tell a stop, and
 * the key a Task's work goes by on another computer: whoever has it may stop or answer that work there.
 *
 * Pure and copying: the Host's own state is never touched, so the one object the store holds stays
 * the one every local caller reads. Typed as an OrchState because every other field is unchanged;
 * the checks inside are ControllerChecks.
 */
export function sanitizeForController(state: OrchState): OrchState {
  const { placements: _orders, owedStops: _owed, ...shown } = state
  return {
    ...shown,
    // Which controller made a Job, and whose revoke paused it (remote governance design §8.1, §8.2; ruling R7-3): one
    // controller is not shown another's pairing, as clients-list is not open to it. The 403 on a resume says why.
    jobs: state.jobs.map(jobForController),
    // What a remote answered of its checks, as this Host's own checks below
    dispatches: state.dispatches.map((d) => {
      if (d.remote === undefined) return d
      const { result } = d.remote
      return { ...d, remote: { ...d.remote, key: '', ...(result ? { result: { ...result, checks: result.checks.map(({ outputTail: _tail, ...c }) => withoutDetails(c)) } } : {}) } }
    }),
    // A Run's report is the Host's snapshot: a controller reads it through `runs-report` (run report design C12).
    runs: state.runs.map((r) => {
      if (r.report === undefined) return r
      const { report: _report, ...rest } = r
      return rest
    }),
    tasks: state.tasks.map((t) =>
      t.checks
        ? {
            ...t,
            checks: t.checks.map(({ outputTail, ...c }): ControllerCheck =>
              withoutDetails(outputTail === undefined ? c : { ...c, outputTailLength: outputTail.length })
            )
          }
        : t
    )
  }
}
