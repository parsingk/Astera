// The sampler over the real machine (remote status design §7.2): /proc on Linux, `ps` on macOS and no process table on
// Windows, where a Runtime's rows carry no figures. The Host builds one for its whole life; nothing here runs until an
// overview is asked for.

import { execFile } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDiskReader, createOverviewSampler, memoryOf, type OverviewSampler } from './machine'
import { PS_TIMEOUT_MS, linuxReader, linuxUnits, psReader, type ProcessReader } from './processes'
import { execTextWithin } from '../workspace/posixProc'

/** The free and whole size of the disk `p` is on, in bytes, as an unprivileged process may use it (`bavail`, what `df`
 *  shows); null when it cannot be read. */
export const diskOf = (p: string): Promise<{ free: number; total: number } | null> =>
  fsp.statfs(p).then(
    (s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }),
    () => null
  )

/** `p` when it is there, else the nearest folder above it that is: the place to measure the disk a folder not made
 *  yet will be made on. */
export async function nearestExisting(p: string): Promise<string> {
  let at = p
  for (;;) {
    const there = await fsp.stat(at).then(
      () => true,
      () => false
    )
    const up = path.dirname(at)
    if (there || up === at) return at
    at = up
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
}): OverviewSampler {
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
      const roots = await a.projectRoots()
      return disk({ profileDir: a.profileDir, projectRoots: root === null ? roots : [...roots, await nearestExisting(root)] })
    },
    reader: liveProcessReader(a.platform)
  })
}
