// Stop-all on a Runtime (remote status design §7.9): every running run, every live session outside them, every server
// run and every server shell, in that order, under one request. What cannot be ended is left and counted, never forced:
// a chat the machine's own app holds, a run whose worker is still starting after ten seconds, and that run's sessions,
// since ending them without pausing the run would let it place its next Task.

import type { OverviewRowKind } from '../../core/remote/overview'

export type StopAllTally = Record<OverviewRowKind, number>
export interface StopAllResult {
  ended: StopAllTally
  left: StopAllTally
}

/** How long a run whose worker is still starting is waited for, tried again once a second. One wait for all of them. */
export const STOP_ALL_START_WAIT_MS = 10_000
const RETRY_MS = 1_000

const ok = (status: number): boolean => status >= 200 && status < 300
const stillStarting = (r: { status: number; body: unknown }): boolean =>
  r.status === 409 && typeof r.body === 'object' && r.body !== null && (r.body as { reason?: unknown }).reason === 'still-starting'

export async function stopAll(d: {
  /** The runs with work in flight now, by the rule the overview lists them with. */
  runningRunIds(): string[]
  /** `runs-stop` as the Host itself asks it: a worker's hold is cleared first. */
  stopRun(id: string): Promise<{ status: number; body: unknown }>
  /** The live sessions that belong to none of `runs`, read after the runs were stopped. */
  sessionsOutside(runs: readonly string[]): Promise<Array<{ id: string; heldByApp: boolean }>>
  stopSession(id: string): Promise<{ status: number }>
  serverRunIds(): string[]
  stopServerRun(id: string): boolean
  /** Ends every server shell, whoever owns it. How many were alive. */
  endEveryShell(): number
  sleep(ms: number): Promise<void>
}): Promise<StopAllResult> {
  const ended: StopAllTally = { job: 0, session: 0, run: 0, terminal: 0 }
  const left: StopAllTally = { job: 0, session: 0, run: 0, terminal: 0 }

  // 1. The runs. One that throws is one that refused
  const tryRun = (id: string): Promise<{ status: number; body: unknown }> => d.stopRun(id).catch(() => ({ status: 500, body: null }))
  const stopped: string[] = []
  const refused: string[] = []
  let starting: string[] = []
  for (const id of d.runningRunIds()) {
    const r = await tryRun(id)
    if (ok(r.status)) stopped.push(id)
    else if (stillStarting(r)) starting.push(id)
    else refused.push(id)
  }
  for (let waited = 0; starting.length > 0 && waited < STOP_ALL_START_WAIT_MS; waited += RETRY_MS) {
    await d.sleep(RETRY_MS)
    const again: string[] = []
    for (const id of starting) {
      const r = await tryRun(id)
      if (ok(r.status)) stopped.push(id)
      else if (stillStarting(r)) again.push(id)
      else refused.push(id)
    }
    starting = again
  }
  // A run that refused because it finished meanwhile is not one that could not be stopped
  const still = new Set(d.runningRunIds())
  const leftRuns = [...refused, ...starting].filter((id) => still.has(id))
  ended.job = stopped.length
  left.job = leftRuns.length

  // 2. The sessions that belong to no run: not to one that was left, whose sessions are left with it, and not to one
  //    that was just stopped, whose coordinator and workers ended with it and are alive only until their processes exit
  for (const s of await d.sessionsOutside([...stopped, ...leftRuns])) {
    if (s.heldByApp) continue
    const status = await d.stopSession(s.id).then(
      (r) => r.status,
      () => 500
    )
    if (ok(status)) ended.session += 1
    // 404: it ended between the list and the stop, which is what was asked for
    else if (status !== 404) left.session += 1
  }

  // 3. The server runs
  for (const id of d.serverRunIds()) {
    if (d.stopServerRun(id)) ended.run += 1
    else left.run += 1
  }

  // 4. The server shells, every owner's
  ended.terminal = d.endEveryShell()
  return { ended, left }
}
