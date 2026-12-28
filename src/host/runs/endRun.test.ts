// Ending what a stopped server run leaves (remote status real check, finding B): a run whose command put itself in a
// process group of its own (`timeout` does), or left a child behind by exiting, kept those running after 멈추기, because
// the stop hung up the pty's process alone. These hold the parts with a made process table, and one case runs it for
// real on Linux.

import { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { endRunProcesses, endRunTree, sessionMembers, statSession, type EndRunDeps } from './endRun'

const gone = (): Error => Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })

function rig(over: Partial<EndRunDeps> & { alive?: number[][] } = {}) {
  const log: string[] = []
  /** What the session holds at each reading, the last one from then on. */
  const readings = over.alive ?? [[]]
  let read = 0
  const deps: EndRunDeps = {
    platform: 'linux',
    killTree: vi.fn(async (pid: number) => void log.push(`tree ${pid}`)),
    session: vi.fn(async (sid: number) => {
      log.push(`session ${sid}`)
      return readings[Math.min(read++, readings.length - 1)]!
    }),
    signals: {
      kill: (pid, sig) => void log.push(`${sig} ${pid}`),
      sleep: async (ms) => void log.push(`sleep ${ms}`)
    },
    hostPid: 500,
    graceMs: 300,
    ...over
  }
  return { deps, log }
}

describe('statSession: the session of a /proc stat line', () => {
  it('is the sixth field, counted from the last bracket of a name that may hold spaces and brackets', () => {
    expect(statSession('4242 (sleep) S 4100 4242 4100 34816 4242 4194304')).toBe(4100)
    expect(statSession('4242 (my (odd) name) R 1 4242 77 0 -1')).toBe(77)
  })
  it('is none for a process that has ended and waits to be reaped, and for a line that is no stat line', () => {
    expect(statSession('4242 (sh) Z 1 4242 4100 0 -1')).toBeNull()
    expect(statSession('4242 (sh) X 1 4242 4100 0 -1')).toBeNull()
    expect(statSession('')).toBeNull()
    expect(statSession('4242 (sh) S 1')).toBeNull()
    expect(statSession('4242 (sh) S 1 4242 x 0')).toBeNull()
  })
})

describe('sessionMembers', () => {
  it('lists the live pids of one session and leaves out what ended while it read', async () => {
    const table: Record<number, string> = {
      1: '1 (init) S 0 1 1 0 -1',
      4100: '4100 (sh) S 500 4100 4100 0 -1',
      4242: '4242 (sleep) S 1 4242 4100 0 -1',
      4300: '4300 (other) S 1 4300 4300 0 -1',
      4400: '4400 (sh) Z 1 4400 4100 0 -1'
    }
    const got = await sessionMembers(4100, {
      list: async () => ['1', '4100', '4242', '4300', '4400', '4500', 'self', 'meminfo'],
      stat: async (pid) => table[pid] ?? Promise.reject(new Error('ENOENT'))
    })
    expect(got).toEqual([4100, 4242])
  })
})

describe('endRunProcesses', () => {
  it('ends the tree from one listing, then asks the run\u2019s session what is left: nothing, and no signal of its own', async () => {
    const { deps, log } = rig()
    await endRunProcesses(4100, deps)
    expect(log).toEqual(['tree 4100', 'session 4100'])
  })

  it('what is left in the session is told to end, and killed when it outlives the grace', async () => {
    const { deps, log } = rig({ alive: [[4242, 4243], [4242, 4243], [4243], [4243]] })
    await endRunProcesses(4100, deps)
    expect(log).toEqual([
      'tree 4100',
      'session 4100',
      'SIGTERM 4242',
      'SIGTERM 4243',
      'sleep 100',
      'session 4100',
      'sleep 100',
      'session 4100',
      'sleep 100',
      'session 4100',
      // Only what the last reading still found in the session
      'SIGKILL 4243'
    ])
  })

  it('stops waiting as soon as the session is empty', async () => {
    const { deps, log } = rig({ alive: [[4242], []] })
    await endRunProcesses(4100, deps)
    expect(log).toEqual(['tree 4100', 'session 4100', 'SIGTERM 4242', 'sleep 100', 'session 4100'])
  })

  it('never signals pid 1 or the Host itself, whatever the session reading says', async () => {
    const { deps, log } = rig({ alive: [[1, 500, 4242], []] })
    await endRunProcesses(4100, deps)
    expect(log.filter((l) => l.startsWith('SIG'))).toEqual(['SIGTERM 4242'])
  })

  it('refuses a pid that is no run\u2019s: 0, 1, the Host\u2019s own, a fraction', async () => {
    for (const pid of [0, 1, 500, 12.5, -4]) {
      const { deps, log } = rig()
      await expect(endRunProcesses(pid, deps)).rejects.toThrow(/not a run's pid/)
      expect(log).toEqual([])
    }
  })

  it('off Linux the tree alone is ended', async () => {
    const { deps, log } = rig({ platform: 'darwin', alive: [[4242]] })
    await endRunProcesses(4100, deps)
    expect(log).toEqual(['tree 4100'])
  })

  it('a tree that could not be listed does not stop the session\u2019s sweep, and its failure is thrown after', async () => {
    const { deps, log } = rig({ killTree: vi.fn(async () => Promise.reject(new Error('ps failed'))), alive: [[4242], []] })
    await expect(endRunProcesses(4100, deps)).rejects.toThrow('ps failed')
    expect(log).toEqual(['session 4100', 'SIGTERM 4242', 'sleep 100', 'session 4100'])
  })

  it('a member that ended before its signal is no failure, and one that may not be signalled is thrown after the rest', async () => {
    const sent: string[] = []
    const { deps } = rig({
      alive: [[4242, 4243, 4244], []],
      signals: {
        kill: (pid, sig) => {
          if (pid === 4242) throw gone()
          if (pid === 4243) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
          sent.push(`${sig} ${pid}`)
        },
        sleep: async () => {}
      }
    })
    await expect(endRunProcesses(4100, deps)).rejects.toThrow('EPERM')
    expect(sent).toEqual(['SIGTERM 4244'])
  })
})

// The real thing, where there is a /proc and a `timeout` that moves to a group of its own
describe.skipIf(process.platform !== 'linux')('endRunTree on Linux', () => {
  it('ends a group the command moved to and a child it left behind, with the pty\u2019s own process', async () => {
    // detached: the child leads a session of its own, as a pty's process does
    const child = spawn('sh', ['-c', 'timeout 120 sleep 120 & (sleep 121 &) ; sleep 122'], { detached: true, stdio: 'ignore' })
    const sid = child.pid!
    try {
      await vi.waitFor(async () => expect((await sessionMembers(sid)).length).toBeGreaterThanOrEqual(5), { timeout: 5_000, interval: 50 })
      await endRunTree(sid)
      expect(await sessionMembers(sid)).toEqual([])
    } finally {
      for (const pid of await sessionMembers(sid)) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // gone
        }
      }
    }
  }, 20_000)
})
