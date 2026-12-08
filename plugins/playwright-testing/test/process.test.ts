// Running node and git (PE-06): an argument list and no shell, a time limit and an output cap, a call's own variables,
// the tail of a stream, and everything a call started ended when it is stopped. A Node script stands in for both
// (fixtures/fake-cli.mjs).
import { describe, it, expect } from 'vitest'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { createRunner, killTree } = await import('../lib/process.mjs')

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-cli.mjs')
const runner = () => createRunner({ program: process.execPath, prefix: [FAKE] })

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** Waits until none of `pids` is alive, for at most `ms`; answers the ones still alive. */
async function gone(pids: number[], ms = 5000): Promise<number[]> {
  const until = Date.now() + ms
  for (;;) {
    const left = pids.filter(alive)
    if (left.length === 0 || Date.now() > until) return left
    await new Promise((r) => setTimeout(r, 100))
  }
}

describe('running node and git', () => {
  it('runs with the arguments as given, through no shell', async () => {
    const args = ['a b', '$HOME', '&&', 'x', '%PATH%', '"q"']
    const r = await runner().run(['echo', ...args], { timeoutMs: 10_000 })
    expect(r.failure).toBeUndefined()
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(args)
  })

  it('runs in the folder it is given', async () => {
    const dir = realpathSync(os.tmpdir())
    expect((await runner().run(['cwd'], { timeoutMs: 10_000, cwd: dir })).stdout).toBe(dir)
    let out = ''
    const s = runner().stream(['cwd'], { timeoutMs: 10_000, cwd: dir, onOutput: (text: string) => void (out += text) })
    await s.done
    expect(out).toBe(dir)
  })

  it('says when the program is not there', async () => {
    const r = await createRunner({ program: 'astera-no-such-node' }).run(['version'], { timeoutMs: 10_000 })
    expect(r).toMatchObject({ code: null, failure: 'not-found' })
  })

  it('ends a call that runs too long, with what it started', async () => {
    const r = await runner().run(['tree'], { timeoutMs: 1500 })
    expect(r.failure).toBe('timeout')
    const pids = JSON.parse(r.stdout.split('\n')[0]) as { child: number; grand: number }
    expect(await gone([pids.child, pids.grand])).toEqual([])
  }, 20_000)

  it('ends a call whose output passes its cap', async () => {
    const r = await runner().run(['flood', String(2 * 1024 * 1024)], { timeoutMs: 10_000, maxBytes: 100_000 })
    expect(r.failure).toBe('too-large')
    expect(r.stdout.length).toBeLessThanOrEqual(100_000)
    expect(r.stdout.length).toBeGreaterThan(0)
  }, 20_000)

  it('cancels on its signal', async () => {
    const ac = new AbortController()
    const p = runner().run(['sleep', '30000'], { timeoutMs: 60_000, signal: ac.signal })
    setTimeout(() => ac.abort(), 300)
    expect((await p).failure).toBe('cancelled')
    // Aborted before it starts: nothing runs
    expect((await runner().run(['sleep', '30000'], { timeoutMs: 60_000, signal: AbortSignal.abort() })).failure).toBe('cancelled')
  }, 20_000)

  it('streams text as it comes and stops on request', async () => {
    const seen: string[] = []
    const s = runner().stream(['split'], { timeoutMs: 60_000, onOutput: (text: string, from: string) => void seen.push(`${from}:${text}`) })
    const until = Date.now() + 5000
    while (!seen.join('').includes('\n') && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    expect(seen.join('')).not.toContain('�')
    expect(seen.map((x) => x.replace(/^out:/, '')).join('')).toBe('é\n')
    s.stop()
    expect((await s.done).failure).toBe('cancelled')
  }, 20_000)

  // The final review: on POSIX Playwright starts the config's web server in a process group of its own and stops it on
  // SIGINT (Ctrl+C), not on SIGTERM to the runner's group, so the server stayed and held its port
  it('asks Playwright to stop first on macOS and Linux, then ends its process group', () => {
    const sent: Array<[number, string]> = []
    const timers: Array<[number, () => void]> = []
    killTree(4321, 'linux', { kill: (pid: number, sig: string) => void sent.push([pid, sig]), later: (fn: () => void, ms: number) => void timers.push([ms, fn]) })
    expect(sent).toEqual([[4321, 'SIGINT']])
    for (const [, fn] of [...timers].sort((a, b) => a[0] - b[0])) fn()
    expect(sent).toEqual([[4321, 'SIGINT'], [-4321, 'SIGTERM'], [-4321, 'SIGKILL']])
    expect(timers.map(([ms]) => ms).sort((a, b) => a - b)).toEqual([3000, 6000])
  })

  // The final review: a process the run started that keeps the output pipe (in a group of its own) kept the run "active"
  // after the run's own process had exited
  it('ends a call whose process exited even when something it started keeps the output open', async () => {
    let out = ''
    const s = runner().stream(['orphan'], { timeoutMs: 60_000, onOutput: (text: string) => void (out += text) })
    const settled = await Promise.race([s.done.then((r) => r), new Promise((r) => setTimeout(() => r('still waiting'), 8000))])
    const grand = (JSON.parse(out.split('\n')[0]) as { grand: number }).grand
    try {
      process.kill(grand)
    } catch {
      // gone
    }
    expect(settled).toMatchObject({ code: 0 })
  }, 20_000)

  it('needs a program: node or git, never a default', () => {
    expect(() => createRunner({} as never)).toThrow(/program/)
  })

  it('adds and removes variables for one call', async () => {
    const r = createRunner({ program: process.execPath, prefix: [FAKE], env: { ...process.env, PE_G3_DROP: 'kept by the runner' } })
    const one = await r.run(['env', 'PE_G3_ADD', 'PE_G3_DROP'], { timeoutMs: 10_000, env: { PE_G3_ADD: 'yes', PE_G3_DROP: undefined } })
    expect(JSON.parse(one.stdout)).toEqual({ PE_G3_ADD: 'yes', PE_G3_DROP: null })
    let out = ''
    const s = r.stream(['env', 'PE_G3_ADD', 'PE_G3_DROP'], { timeoutMs: 10_000, env: { PE_G3_ADD: 'yes', PE_G3_DROP: undefined }, onOutput: (text: string) => void (out += text) })
    await s.done
    expect(JSON.parse(out)).toEqual({ PE_G3_ADD: 'yes', PE_G3_DROP: null })
    // The next call is the runner's own again
    expect(JSON.parse((await r.run(['env', 'PE_G3_ADD', 'PE_G3_DROP'], { timeoutMs: 10_000 })).stdout)).toEqual({ PE_G3_ADD: null, PE_G3_DROP: 'kept by the runner' })
  })

  it('keeps the tail of what it streamed', async () => {
    let out = ''
    const s = runner().stream(['lines', '12000'], { timeoutMs: 10_000, onOutput: (text: string) => void (out += text) })
    await s.done
    expect(out.length).toBeGreaterThan(100_000)
    expect(s.tail()).toHaveLength(65_536)
    expect(s.tail()).toBe(out.slice(-65_536))
    expect(s.tail().endsWith('line 11999\n')).toBe(true)
  })

  it('ends the tree of a stream it stops', async () => {
    let first = ''
    const s = runner().stream(['tree'], { timeoutMs: 60_000, onOutput: (text: string) => void (first += text) })
    const until = Date.now() + 5000
    while (!first.includes('\n') && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    const pids = JSON.parse(first.split('\n')[0]) as { child: number; grand: number }
    s.stop()
    await s.done
    expect(await gone([pids.child, pids.grand])).toEqual([])
  }, 20_000)
})
