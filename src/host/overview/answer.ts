// A Runtime's overview, assembled for one caller (remote status design §7.1): the machine's figures, what runs there as
// rows with the figures of each row's process tree, and the checks. Only what was asked for is read: without `rows` no
// process table, without `checks` no check.

import type { OverviewCheck, OverviewTool, RuntimeOverview } from '../../core/remote/overview'
import type { Hold, RuntimeLimits } from '../../core/remote/limits'
import type { RuntimeUpdate } from '../../core/remote/update'
import type { OverviewSampler } from './machine'
import { overviewRows, type OverviewCaller } from './rows'

export interface OverviewAsk {
  rows: boolean
  checks: boolean
  caller: OverviewCaller
  /** What the asker says it reads (remote short resources design §5.10): absent is 1, a window from before the two
   *  new checks, which is sent neither. */
  reads?: number
}

/** The key of the Host's own tree among the trees asked of the sampler; a row's is `<kind>:<id>`, which never reads so. */
const OWN = 'own'

export function createOverview(d: {
  now(): number
  hostStartedAt(): string
  platform: NodeJS.Platform
  sampler: OverviewSampler
  /** What the registries and the orchestration state say now. */
  rowInputs(): Promise<Omit<Parameters<typeof overviewRows>[0], 'caller'>>
  jobContinuity(): Promise<boolean>
  /** The machine's own desktop app is attached to this Host. */
  hasApp(): boolean
  /** The Host process's resident size, in bytes. */
  ownRss(): number
  /** `reads`: what the asker reads (1 or more), so it is sent no check it would drop the whole overview for. */
  checks(reads: number): Promise<OverviewCheck[]>
  /** The limits in force on a computer used as a remote, null on one that is not (remote short resources design §5.3).
   *  Absent, or a read that fails: the overview carries none. */
  limits?(): Promise<RuntimeLimits | null>
  /** How many Job work agents wait to start, and why. Absent, or a read that fails: the overview does not say. */
  waiting?(): Promise<{ n: number; hold: Hold | null }>
  /** The newer version installed here and what a change to it waits for (remote update design §5.10), null where none is.
   *  Absent, or a read that fails: the overview does not say. */
  update?(): Promise<RuntimeUpdate | null>
  /** The tools the work here calls, and what the logs take (remote logs and diagnosis design §5.9). Absent, or a read that
   *  fails: the overview does not say. */
  tools?(): Promise<OverviewTool[]>
  logBytes?(): Promise<number>
}): (ask: OverviewAsk) => Promise<RuntimeOverview> {
  return async (ask) => {
    const [machine, inputs, jobContinuity] = await Promise.all([d.sampler.machine(), d.rowInputs(), d.jobContinuity()])
    // The counts come from the same pass whether rows are sent or not: the status bar asks without rows
    const built = overviewRows({ ...inputs, caller: ask.caller })
    const answer: RuntimeOverview = {
      at: d.now(),
      startedAt: d.hostStartedAt(),
      platform: d.platform,
      cpu: machine.cpu,
      memory: machine.memory,
      disk: machine.disk,
      jobContinuity,
      appAttached: d.hasApp(),
      counts: built.counts,
      rowUsage: false
    }
    if (ask.rows) {
      const keyOf = (r: { kind: string; id: string }): string => `${r.kind}:${r.id}`
      const roots = new Map<string, readonly number[]>(built.rows.map((r) => [keyOf(r), r.roots]))
      roots.set(OWN, built.ownRoots)
      const trees = await d.sampler.trees(roots)
      answer.rowUsage = trees !== null
      answer.rows = built.rows.map(({ roots: _roots, ...row }) => {
        const figures = trees?.get(keyOf(row))
        return { ...row, cpu: figures?.cpu ?? null, memory: figures?.memory ?? null }
      })
      answer.more = built.more
      answer.own = { memory: trees ? d.ownRss() + (trees.get(OWN)?.memory ?? 0) : null }
    }
    if (ask.checks) {
      const full = ask.caller.permission === 'full-control'
      const [checks, tools, bytes] = await Promise.all([d.checks(ask.reads ?? 1), d.tools?.().catch(() => null) ?? null, full ? (d.logBytes?.().catch(() => null) ?? null) : null])
      answer.checks = checks
      if (tools) answer.tools = tools
      if (bytes !== null) answer.logs = { bytes }
    }
    const [limits, waiting, update] = await Promise.all([
      d.limits?.().catch(() => null) ?? null,
      d.waiting?.().catch(() => null) ?? null,
      d.update?.().catch(() => null) ?? null
    ])
    if (limits) answer.limits = limits
    if (waiting) answer.waiting = { n: waiting.n, hold: waiting.hold }
    // A read-only pairing is told of no terminal, here as in the rows
    if (update) answer.update = ask.caller.permission === 'full-control' ? update : { ...update, ends: { ...update.ends, terminals: null } }
    return answer
  }
}
