// The Host's own parts, gathered for an overview (remote status design §7.3, §7.4): what its registries and
// orchestration state say now, as the rows' builder takes it, and the checks as the Host itself judges them. Kept out
// of index.ts so that each rule here is a test: which time a session "started" at, who can end a chat, which version
// is compared with which.

import type { HostSession } from '../../core/orchestration/command'
import type { OrchState } from '../../core/orchestration/state'
import { runIsRunning } from '../../core/orchestration/running'
import type { PtyEntry } from '../../core/host/protocol'
import type { OverviewCheck } from '../../core/remote/overview'
import type { RuntimeLimits } from '../../core/remote/limits'
import type { GatewayState } from '../../core/remote/gatewayState'
import type { ServerShellsEvery } from '../../core/remote/serverShells'
import { overviewChecks, statusChecks, type StatusCheck } from '../../core/runtime/statusChecks'
import type { LocalProbe } from '../../core/runtime/statusProbe'
import type { ServerRunLive } from '../runs/serverRuns'
import type { overviewRows } from './rows'
import type { SessionStarters } from './starters'
import type { stopAll } from './stopAll'

interface Registry {
  list(): PtyEntry[]
  openedAt(id: string): number | null
}

const msOf = (iso: unknown): number | null => {
  const at = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? at : null
}

export function overviewRowInputs(d: {
  state(): OrchState
  /** The registries' sessions: terminals, chats and agent terminals. */
  sessions(): Promise<HostSession[]>
  /** The agent conversations, which are in neither registry. Null on a Host that runs none. */
  acp: { rows(): HostSession[]; pidOf(id: string): number | null; record(id: string): { createdAt?: unknown } | undefined } | null
  ptys: Registry
  procs: Registry
  starters: SessionStarters
  hostStartedAt(): string
  /** The chats this Host holds itself. Null: every chat's process is the machine's own app's. */
  chats: { has(id: string): boolean } | null
  serverRuns: { live(): ServerRunLive[] } | null
  serverShells: ServerShellsEvery | null
  lsp: { status(): Array<{ pid?: number }> } | null
}): () => Promise<Omit<Parameters<typeof overviewRows>[0], 'caller'>> {
  return async () => {
    // Before the list is asked for: a session created while it is being read is not in it, and keeps its note
    const asked = d.starters.mark()
    const conversations = d.acp?.rows() ?? []
    const isConversation = new Set(conversations.map((s) => s.id))
    const sessions = [...(await d.sessions()), ...conversations]
    // Before the rows read a note: a session that replaced another in a roll takes its note, an ended one's goes
    d.starters.settle(sessions.filter((s) => s.alive), asked)
    return {
      state: d.state(),
      sessions,
      ptys: d.ptys.list(),
      procs: d.procs.list(),
      acpPid: (id) => d.acp?.pidOf(id) ?? null,
      // A conversation started when its record was made, not when its agent was last started: one restored at a Host
      // restart is older than this Host, and nobody here knows who asked for it
      startedAtOf: (s) =>
        isConversation.has(s.id)
          ? msOf(d.acp?.record(s.id)?.createdAt)
          : s.ptyId !== undefined
            ? d.ptys.openedAt(s.ptyId)
            : s.procId !== undefined
              ? d.procs.openedAt(s.procId)
              : null,
      starterOf: (id) => d.starters.of(id),
      hostStartedAt: msOf(d.hostStartedAt()) ?? 0,
      chatHeldByHost: (id) => d.chats?.has(id) ?? false,
      runs: d.serverRuns?.live() ?? [],
      shells: d.serverShells?.all() ?? [],
      shellOpenedAt: (ptyId) => d.ptys.openedAt(ptyId),
      lspPids: (d.lsp?.status() ?? []).flatMap((s) => (typeof s.pid === 'number' ? [s.pid] : []))
    }
  }
}

/** The Gateway's port and whether another program holds it, or null while there is none (remote logs and diagnosis design
 *  §5.9). A Gateway that failed for another reason has not lost its port. */
export const gatewayPort = (g: GatewayState | undefined): { port: number; inUse: boolean } | null =>
  g === undefined || g.state === 'disabled' || g.port === undefined ? null : { port: g.port, inUse: g.state === 'failed' && g.code === 'BIND_IN_USE' }

/** The checks as the Host itself judges them (§7.4). It reads the same facts `astera runtime status` reads, with its
 *  own environment: its PATH stands where the shell's does, so the agents are judged by the unit's PATH when the unit
 *  is installed and by the Host's own otherwise. */
export function hostStatusChecks(d: {
  probe(): Promise<LocalProbe>
  /** The version this Host process runs. */
  runningVersion: string
  /** The tightest disk, as the overview's meter shows it. */
  disk(): Promise<{ free: number; total: number } | null>
  /** Whether ffprobe is where the outputs strip looks for it. */
  ffprobe(): Promise<boolean>
  /** The limits in force, or null on a computer that is not used as a remote (remote short resources design §5.10).
   *  Absent, or a read that fails: the checks judge as on a computer that is not one. */
  remote?(): Promise<{ limits: RuntimeLimits } | null>
  /** The memory as the gate reads it. Absent, or a read that fails: the memory check is skipped. */
  memory?(): Promise<{ total: number; available: number } | null>
  /** The Job worktrees the Runtime gave up removing. Absent, or a read that fails: none. */
  leftover?(): Promise<readonly string[]>
  /** The Gateway's state, which says whether it got its port. Absent: the port check is skipped. */
  gateway?(): GatewayState
}): () => Promise<StatusCheck[]> {
  return async () => {
    const [local, disk, ffprobe, remote, memory, leftover] = await Promise.all([
      d.probe(),
      d.disk().catch(() => null),
      d.ffprobe().catch(() => false),
      d.remote ? d.remote().catch(() => null) : null,
      d.memory ? d.memory().catch(() => null) : null,
      d.leftover ? d.leftover().catch(() => []) : []
    ])
    const { shellTools, unitTools, localDisk: _localDisk, shellFfprobe: _shellFfprobe, ...facts } = local
    return statusChecks({
      ...facts,
      tools: { shell: shellTools, host: shellTools, unit: unitTools },
      // Only a Host package has an installed version to read from disk. An app or a source run would compare this
      // process with itself, so the check is skipped
      hostVersion: local.install.kind === 'host-package' ? d.runningVersion : null,
      disk: disk ? { free: disk.free, total: disk.total, scope: 'host' } : null,
      ffprobe: { found: ffprobe, scope: 'host' },
      remote,
      memory,
      leftover,
      gateway: gatewayPort(d.gateway?.())
    })
  }
}

/** The same as a window is sent them: `reads` is what its asker says it reads, and no sentence goes (overviewChecks). */
export function hostChecks(d: Parameters<typeof hostStatusChecks>[0]): (reads?: number) => Promise<OverviewCheck[]> {
  const read = hostStatusChecks(d)
  return async (reads = 1) => overviewChecks(await read(), reads)
}

/** Stop-all over the Host's own parts (§7.9). */
export function stopAllOver(d: {
  state(): OrchState
  /** `runs-stop` as the Host itself asks it, over a worker's hold. */
  hostStop(id: string): Promise<{ status: number; body: unknown }>
  /** Every session the Host lists, agent conversations included. */
  sessions(): Promise<HostSession[]>
  chatHeldByHost(id: string): boolean
  /** `sessions-stop` as the Host itself asks it. */
  stopSession(id: string): Promise<{ status: number }>
  serverRuns: { live(): ServerRunLive[]; stop(id: string): boolean } | null
  serverShells: ServerShellsEvery | null
  sleep(ms: number): Promise<void>
}): Parameters<typeof stopAll>[0] {
  return {
    runningRunIds: () => {
      const s = d.state()
      return s.runs.filter((r) => runIsRunning(s, r)).map((r) => r.id)
    },
    stopRun: d.hostStop,
    sessionsOutside: async (runs) => {
      // The sessions of a run that could not be stopped are left: ending them without pausing the run would let it
      // place its next Task. Those of a run that was just stopped ended with it, and are not sessions to count
      const s = d.state()
      const left = new Set(runs)
      const taskRun = new Map(s.tasks.map((t) => [t.id, t.runId]))
      const theirs = new Set<string>()
      for (const run of s.runs) if (left.has(run.id) && run.coordinatorSessionId !== undefined) theirs.add(run.coordinatorSessionId)
      for (const x of s.dispatches) if (left.has(taskRun.get(x.taskId) ?? '')) theirs.add(x.sessionId)
      return (await d.sessions())
        .filter((x) => x.alive && !theirs.has(x.id))
        .map((x) => ({ id: x.id, heldByApp: x.kind === 'chat' && x.procId !== undefined && !d.chatHeldByHost(x.id) }))
    },
    stopSession: async (id) => {
      const r = await d.stopSession(id)
      if (r.status >= 200 && r.status < 300) return { status: r.status }
      // It refused: because it ended between the list and the stop (which is what was asked for), or while it lives
      const still = (await d.sessions()).some((x) => x.id === id && x.alive)
      return { status: still ? r.status : 404 }
    },
    serverRunIds: () => (d.serverRuns?.live() ?? []).map((r) => r.runId),
    stopServerRun: (id) => d.serverRuns?.stop(id) ?? false,
    endEveryShell: () => d.serverShells?.endEvery() ?? 0,
    sleep: d.sleep
  }
}
