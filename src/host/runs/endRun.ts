// Ending what a stopped server run leaves (remote status real check, finding B). A stop used to hang up the pty's own
// process and nothing else: a command that had moved to a process group of its own (`timeout` does) never heard of it,
// and neither did a child the command had left behind by exiting. Both went on running, and on using the remote
// computer, after the person had pressed 멈추기 and the row was gone.
//
// A stopped run is ended in two steps. First its tree, from one listing taken while the pty's process is still there to
// list from (killPosixTree): every group a process of the tree leads, and each process whose group is led from outside
// it, which is how a child started in a session of its own is reached while its parent lives. Then, on Linux, whatever
// is still in the run's session. The pty's process leads a session whose id is its pid, a process keeps its session when
// its parent ends, and the kernel gives that number to nobody else while one process is still in the session, so the
// session is what a child left behind can still be found by. A process that started a session of its own and whose
// parent had ended before the stop is in neither, and stays: nothing leads to it.

import fsp from 'node:fs/promises'
import { GROUP_KILL_GRACE_MS, killPosixTree, realSignals, type Signals } from '../workspace/posixProc'

const POLL_MS = 100

/** The session of a /proc/<pid>/stat line (its sixth field), or null for a line that is none and for a process that has
 *  ended and waits to be reaped. The command name (the second field) may hold spaces and brackets, so the fields are
 *  counted from the last ')'. */
export function statSession(stat: string): number | null {
  const close = stat.lastIndexOf(')')
  if (close < 0) return null
  // state, ppid, pgrp, session
  const f = stat
    .slice(close + 1)
    .trim()
    .split(/\s+/)
  if (f.length < 4 || f[0] === 'Z' || f[0] === 'X') return null
  const sid = Number(f[3])
  return Number.isSafeInteger(sid) ? sid : null
}

export interface ProcDir {
  /** The names in /proc. */
  list(): Promise<string[]>
  /** /proc/<pid>/stat; rejects for a process that has gone. */
  stat(pid: number): Promise<string>
}

export const realProcDir: ProcDir = {
  list: () => fsp.readdir('/proc'),
  stat: (pid) => fsp.readFile(`/proc/${pid}/stat`, 'utf8')
}

/** The live processes whose session is `sid`, in pid order. One that ends while this reads is left out. */
export async function sessionMembers(sid: number, d: ProcDir = realProcDir): Promise<number[]> {
  const pids = (await d.list()).filter((n) => /^\d+$/.test(n)).map(Number)
  const found = await Promise.all(pids.map(async (pid) => ((await d.stat(pid).then(statSession, () => null)) === sid ? pid : null)))
  return found.filter((p): p is number => p !== null).sort((a, b) => a - b)
}

export interface EndRunDeps {
  platform: NodeJS.Platform
  /** Ends the pid and everything it started, from one listing taken before any signal (killPosixTree). */
  killTree(pid: number): Promise<void>
  /** The live processes of one session (sessionMembers). Asked on Linux only. */
  session(sid: number): Promise<number[]>
  signals: Signals
  hostPid: number
  /** How long what is left in the session is given to end before it is killed. */
  graceMs: number
}

const isGone = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'ESRCH'

/** Ends a stopped run by its pty's pid: the tree, then on Linux whatever its session still holds, told to end and killed
 *  once `graceMs` has passed. The session is read again before each round, so a signal goes only to what is in it then.
 *  A process already gone is no failure; one that may not be signalled does not stop the rest, and the first failure,
 *  the tree's before the session's, is thrown once all is done. Never pid 1 or the Host itself. */
export async function endRunProcesses(pid: number, d: EndRunDeps): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === d.hostPid) throw new Error(`not a run's pid: ${pid}`)
  const failures: unknown[] = []
  await d.killTree(pid).catch((err: unknown) => void failures.push(err))
  if (d.platform === 'linux') await endSession(pid, d, failures)
  if (failures.length > 0) throw failures[0]
}

async function endSession(sid: number, d: EndRunDeps, failures: unknown[]): Promise<void> {
  const members = async (): Promise<number[]> => (await d.session(sid)).filter((p) => p > 1 && p !== d.hostPid)
  const send = (pids: readonly number[], sig: NodeJS.Signals): void => {
    for (const p of pids) {
      try {
        d.signals.kill(p, sig)
      } catch (err) {
        if (!isGone(err)) failures.push(err)
      }
    }
  }
  let left = await members()
  if (left.length === 0) return
  send(left, 'SIGTERM')
  for (let waited = 0; waited < d.graceMs; waited += POLL_MS) {
    await d.signals.sleep(POLL_MS)
    left = await members()
    if (left.length === 0) return
  }
  send(left, 'SIGKILL')
}

/** The Host's own: what its server runs are stopped with. */
export const endRunTree = (pid: number): Promise<void> =>
  endRunProcesses(pid, {
    platform: process.platform,
    killTree: (p) => killPosixTree(p),
    session: (sid) => sessionMembers(sid),
    signals: realSignals,
    hostPid: process.pid,
    graceMs: GROUP_KILL_GRACE_MS
  })
