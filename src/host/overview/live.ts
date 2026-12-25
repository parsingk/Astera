// The sampler over the real machine (remote status design §7.2): /proc on Linux, `ps` on macOS and no process table on
// Windows, where a Runtime's rows carry no figures. The Host builds one for its whole life; nothing here runs until an
// overview is asked for.

import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DISK_READ_BOUND_MS, createDiskReader, createOverviewSampler, memoryOf, type OverviewSampler } from './machine'
import { PS_TIMEOUT_MS, linuxReader, linuxUnits, psReader, type ProcessReader } from './processes'
import { execTextWithin } from '../workspace/posixProc'

/** The free and whole size of the disk `p` is on, in bytes, as an unprivileged process may use it (`bavail`, what `df`
 *  shows); null when it cannot be read. */
export const diskOf = (p: string): Promise<{ free: number; total: number } | null> =>
  fsp.statfs(p).then(
    (s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }),
    () => null
  )

const isThere = (p: string): Promise<boolean> =>
  fsp.stat(p).then(
    () => true,
    () => false
  )

/** Runs `fn` after `ms` without keeping the process up for it; what it returns calls it off. */
const afterMs = (ms: number, fn: () => void): (() => void) => {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/** `p` when it is there, else the nearest folder above it that is: the place to measure the disk a folder not made
 *  yet will be made on. */
export async function nearestExisting(p: string, exists: (p: string) => Promise<boolean> = isThere): Promise<string> {
  let at = p
  for (;;) {
    const there = await exists(at)
    const up = path.dirname(at)
    if (there || up === at) return at
    at = up
  }
}

/** The folder to measure a worktree root's disk at, found within the bound one disk read is given. The root may sit
 *  on a mount of its own, and a mount that stopped answering never answers a `stat`: the gate, the Jobs view and the
 *  status all wait on this figure, so a walk that has not come back is left out (null) when the bound passes, and is
 *  not started again while it is still out, since each one out holds a thread Node reads files with. */
export function createRootFinder(d: {
  exists(p: string): Promise<boolean>
  /** Runs `fn` after `ms`; what it returns calls it off. */
  after(ms: number, fn: () => void): () => void
}): (root: string) => Promise<string | null> {
  /** The roots whose walk has not come back. */
  const out = new Set<string>()
  return (root) => {
    if (out.has(root)) return Promise.resolve(null)
    out.add(root)
    const walk = Promise.resolve()
      .then(() => nearestExisting(root, d.exists))
      .catch(() => null)
      .finally(() => out.delete(root))
    return new Promise((resolve) => {
      const cancel = d.after(DISK_READ_BOUND_MS, () => resolve(null))
      void walk.then((at) => {
        cancel()
        resolve(at)
      })
    })
  }
}

export function liveProcessReader(platform: NodeJS.Platform): ProcessReader | null {
  if (platform === 'linux')
    return linuxReader({ readdir: (p) => fsp.readdir(p), readFile: (p) => fsp.readFile(p, 'utf8'), units: () => linuxUnits(execTextWithin(PS_TIMEOUT_MS)) })
  if (platform === 'darwin')
    return psReader({
      run: (file, args, o) =>
        new Promise((resolve) => {
          execFile(file, args, { timeout: o.timeoutMs, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...o.env } }, (err, stdout) =>
            resolve({ code: err ? 1 : 0, stdout: String(stdout) })
          )
        })
    })
  return null
}

export function createLiveSampler(a: {
  platform: NodeJS.Platform
  profileDir: string
  /** The registered projects' folders now. */
  projectRoots(): readonly string[] | Promise<readonly string[]>
  /** The folder Job worktrees are made under (remote short resources design §5.2): its disk is the one a Job fills,
   *  and it need not hold a project or the profile. Measured with the projects' disks; a root not made yet is measured
   *  by the folder above it. Absent or null: a Host that makes no worktrees. */
  worktreeRoot?(): string | null
  /** For a test: whether a folder is there, and the timer the worktree root's bound runs on. */
  exists?(p: string): Promise<boolean>
  after?(ms: number, fn: () => void): () => void
}): OverviewSampler {
  const rootAt = createRootFinder({ exists: a.exists ?? isThere, after: a.after ?? afterMs })
  const osMemory = (): { total: number; available: number } => ({ total: os.totalmem(), available: os.freemem() })
  // One reader for the Host's life: it remembers which folders have a read that never came back (design §7.13)
  const disk = createDiskReader({
    dev: (p) =>
      fsp.stat(p).then(
        (s) => s.dev,
        () => null
      ),
    statfs: diskOf,
    wait: (ms) =>
      new Promise((r) => {
        setTimeout(r, ms).unref()
      })
  })
  return createOverviewSampler({
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    cpus: () => os.cpus(),
    memory: () =>
      memoryOf({
        platform: a.platform,
        meminfo: () => fsp.readFile('/proc/meminfo', 'utf8'),
        // Bounded as `ps` is: a vm_stat that hangs must not hold an overview, a check or the gate
        vmStat: () => execTextWithin(PS_TIMEOUT_MS)('vm_stat', []),
        os: osMemory
      }),
    disk: async () => {
      const root = a.worktreeRoot?.() ?? null
      const [roots, at] = await Promise.all([a.projectRoots(), root === null ? null : rootAt(root)])
      return disk({ profileDir: a.profileDir, projectRoots: at === null ? roots : [...roots, at] })
    },
    reader: liveProcessReader(a.platform)
  })
}
