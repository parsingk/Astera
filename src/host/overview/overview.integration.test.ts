// The sampler against a real process (remote status design §11): a child that burns a core for a second and a half
// and then idles must show up with memory and with CPU. Not on Windows, where a Runtime's rows carry no figures.
import { spawn, type ChildProcess } from 'node:child_process'
import os from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createLiveSampler } from './live'

let child: ChildProcess | null = null
afterEach(() => {
  child?.kill('SIGKILL')
  child = null
})

const live = () => createLiveSampler({ platform: process.platform, profileDir: os.tmpdir(), projectRoots: () => [] })

describe.runIf(process.platform !== 'win32')('the sampler over a real process', () => {
  it('a child that works shows memory and CPU in the tree rooted at it', async () => {
    child = spawn(process.execPath, ['-e', 'const t=Date.now();while(Date.now()-t<1500){}; setInterval(()=>{},1000)'], { stdio: 'ignore' })
    const pid = child.pid as number
    expect(pid).toBeGreaterThan(0)
    // The first reading has nothing to measure against, so the sampler takes two, half a second apart, while the
    // child is still working
    const got = await live().trees(new Map([['child', [pid]]]))
    expect(got).not.toBeNull()
    const figures = got?.get('child')
    expect(figures?.memory ?? 0).toBeGreaterThan(0)
    expect(figures?.cpu ?? 0).toBeGreaterThan(20)
  }, 20_000)

  it('a tree nobody is in has no figures', async () => {
    const got = await live().trees(new Map([['nobody', []]]))
    expect(got?.get('nobody')).toEqual({ cpu: null, memory: null })
  }, 20_000)
})

describe('the sampler over this machine', () => {
  it('reads how busy the processors are, the memory, and the disk the profile folder is on', async () => {
    const m = await live().machine()
    expect(m.cpu.cores).toBe(os.cpus().length)
    expect(m.cpu.percent === null || (m.cpu.percent >= 0 && m.cpu.percent <= 100)).toBe(true)
    expect(m.memory.total).toBeGreaterThan(0)
    expect(m.memory.available).toBeGreaterThan(0)
    expect(m.memory.available).toBeLessThanOrEqual(m.memory.total)
    expect(m.disk).toMatchObject({ where: 'astera' })
    expect(m.disk?.total ?? 0).toBeGreaterThan(0)
    expect(m.disk?.free ?? -1).toBeGreaterThanOrEqual(0)
  }, 20_000)

  // Remote short resources design §5.11: on a Mac the system call's "free" leaves out what the system gives back on
  // demand, so a Mac read as always full and its Jobs' work would wait for memory that was there
  it.runIf(process.platform === 'darwin')('on macOS what is available counts what can be given back, not only what is free', async () => {
    const memory = await live().memory()
    expect(memory).not.toBeNull()
    expect(memory?.total).toBe(os.totalmem())
    expect(memory?.available ?? 0).toBeGreaterThan(0)
    expect(memory?.available ?? Infinity).toBeLessThanOrEqual(memory?.total ?? 0)
    // Free pages are part of the sum; half of them leaves room for what moved between the two readings
    expect(memory?.available ?? 0).toBeGreaterThan(os.freemem() / 2)
  }, 20_000)

  it('Windows has no process reader, so rows carry no figures there', async () => {
    const win = createLiveSampler({ platform: 'win32', profileDir: os.tmpdir(), projectRoots: () => [] })
    expect(await win.trees(new Map([['any', [process.pid]]]))).toBeNull()
  })
})
