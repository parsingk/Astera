import { EventEmitter } from 'node:events'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { killIfAlive } from '../../core/testFixtures'
import { nodeProcFactory } from './nodeProcFactory'

const ECHO = 'process.stdin.setEncoding("utf8"); let buf=""; process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) !== -1) { process.stdout.write("echo:" + buf.slice(0, i) + "\\n"); buf = buf.slice(i + 1) } })'

const until = <T>(check: () => T | undefined, ms = 5000): Promise<T> =>
  new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = (): void => {
      const v = check()
      if (v !== undefined) return resolve(v)
      if (Date.now() - t0 > ms) return reject(new Error('timed out'))
      setTimeout(tick, 20)
    }
    tick()
  })

describe('nodeProcFactory', () => {
  it('writes a line with its newline, delivers the child\'s lines without theirs, and ends on kill', async () => {
    const lines: string[] = []
    let exit: number | null = null
    const p = nodeProcFactory(process.execPath, ['-e', ECHO], { cwd: process.cwd(), env: process.env })
    p.onExit((e) => { exit = e.exitCode })
    try {
      p.onLine((l) => lines.push(l))
      p.write('{"id":1}')
      await until(() => (lines.includes('echo:{"id":1}') ? true : undefined))
      expect(p.outlivesApp).toBeUndefined() // the router stamps it; the factory does not
      p.kill()
      await until(() => (exit === null ? undefined : exit))
    } finally {
      p.kill() // no-op once already exited; kills the child on any earlier failure or timeout
    }
  })
  it('a missing binary ends with code 1', async () => {
    let exit: number | null = null
    const p = nodeProcFactory('astera-no-such-binary-xyz', [], { cwd: process.cwd(), env: process.env })
    p.onExit((e) => { exit = e.exitCode })
    expect(await until(() => (exit === null ? undefined : exit))).toBe(1)
  })
})

// An ACP agent's spawn (batch C 9): on macOS and Linux the agent leads its own process group and a kill ends the group
const onWindows = process.platform === 'win32'
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** Starts a child that waits a minute and prints its pid; with `ignoreTerm`, the parent and the child both ignore SIGTERM
 *  by their own handler, and the pid is printed only once the child said its handler is set, so the test's kill never
 *  races the child's start (it did on CI, and a shell's `trap "" TERM` before `exec` is not kept by every sh either). */
const parentOfSleep = (ignoreTerm: boolean): string =>
  ignoreTerm
    ? "process.on('SIGTERM', () => {}); const c = require('child_process').spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); process.stdout.write('ready\\\\n'); setInterval(() => {}, 1000)\"], { stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.once('data', () => console.log(c.pid)); setInterval(() => {}, 1000)"
    : "const c = require('child_process').spawn('sleep', ['60'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)"

describe('nodeProcFactory with a process group', () => {
  const start = (script: string, group: boolean): { p: ReturnType<typeof nodeProcFactory>; child: Promise<number> } => {
    const lines: string[] = []
    const p = nodeProcFactory(process.execPath, ['-e', script], { cwd: process.cwd(), env: process.env, ...(group ? { group: true } : {}) })
    p.onLine((l) => lines.push(l))
    return { p, child: until(() => (lines[0] ? Number(lines[0]) : undefined)) }
  }
  const cleanup = (pid: number): void => {
    killIfAlive(pid, 'SIGKILL')
  }

  it.skipIf(onWindows)('a kill ends the processes the agent started too', async () => {
    const { p, child } = start(parentOfSleep(false), true)
    let pid = 0
    try {
      pid = await child
      expect(alive(pid)).toBe(true)
      p.kill()
      await until(() => (alive(pid) ? undefined : true))
    } finally {
      cleanup(pid)
      p.kill()
    }
  })

  it.skipIf(onWindows)('a group that ignores SIGTERM is ended with SIGKILL after 3 seconds', async () => {
    const { p, child } = start(parentOfSleep(true), true)
    let pid = 0
    try {
      pid = await child
      const t0 = Date.now()
      p.kill()
      await new Promise((r) => setTimeout(r, 1500))
      expect(alive(pid)).toBe(true)
      await until(() => (alive(pid) ? undefined : true), 8000)
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2900)
    } finally {
      cleanup(pid)
      p.kill()
    }
  }, 15_000)

  it.skipIf(onWindows)('without the option a kill reaches only the process, as a chat session’s always has', async () => {
    const { p, child } = start(parentOfSleep(false), false)
    let pid = 0
    let exited = false
    p.onExit(() => {
      exited = true
    })
    try {
      pid = await child
      p.kill()
      await until(() => (exited ? true : undefined))
      expect(alive(pid)).toBe(true)
    } finally {
      cleanup(pid)
      p.kill()
    }
  })
})

describe('nodeProcFactory — 마지막 말', () => {
  it('stderr 에 찍고 죽으면 그 꼬리가 종료 이벤트에 실린다', async () => {
    const proc = nodeProcFactory(process.execPath, ['-e', 'process.stderr.write("error: Could not parse project manifest\\n"); process.exit(8)'], {
      cwd: process.cwd(),
      env: process.env as Record<string, string | undefined>
    })
    const exit = await new Promise<{ exitCode: number; stderrTail?: string }>((r) => proc.onExit(r))
    expect(exit.exitCode).toBe(8)
    expect(exit.stderrTail).toContain('Could not parse project manifest')
  })

  it('stderr 에 아무것도 안 찍으면 칸 자체가 없다', async () => {
    const proc = nodeProcFactory(process.execPath, ['-e', 'process.exit(0)'], {
      cwd: process.cwd(),
      env: process.env as Record<string, string | undefined>
    })
    const exit = await new Promise<{ exitCode: number; stderrTail?: string }>((r) => proc.onExit(r))
    expect(exit).not.toHaveProperty('stderrTail')
  })

  // 최종 리뷰 파동(finding 3): 'close' 만 기다리면, 파이프를 쥔 그랜드차일드가 살아 있는 동안 종료가
  // 영영 안 온다(설계가 경고하는 회귀) — 'exit' 이 짧은 유예 타이머를 걸어 그 경우에도 보고한다.
  // 자식은 그랜드차일드를 'inherit' 로 띄우고 곧바로 자기 자신은 종료해, 파이프의 쓰기 쪽을
  // 그랜드차일드가 계속 쥐고 있게 만든다 — 그랜드차일드는 10초 뒤 스스로 끝나 뒤처리가 필요 없다.
  it("그랜드차일드가 파이프를 쥐고 있어도 유예 시간 뒤엔 종료를 보고한다 — 'close' 만 기다리면 안 온다", async () => {
    const script =
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 10000)'], { stdio: 'inherit' }); process.exit(6)"
    const t0 = Date.now()
    const proc = nodeProcFactory(process.execPath, ['-e', script], {
      cwd: process.cwd(),
      env: process.env as Record<string, string | undefined>
    })
    const exit = await new Promise<{ exitCode: number; stderrTail?: string }>((r) => proc.onExit(r))
    // 유예 타이머(150ms) 뒤에 온다. 상한을 그랜드차일드 수명(10초)의 절반으로 크게 잡는 이유: 이 단언이
    // 재는 것은 '유예 타이머가 쟀느냐 close 를 끝까지 기다렸느냐' 라는 **둘 중 하나**이고, 둘의 간격이
    // 66배라 정밀한 상한이 필요 없다. 이 저장소는 CI 와 Release 가 러너를 함께 잡을 때 빡빡한 시간
    // 단언이 반복해서 빨개진 이력이 있다 — 여유가 곧 이 테스트가 말하는 것을 지키는 방법이다.
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(exit.exitCode).toBe(6)
  })
})

// Universal agents Task 14, fix round 1: Node emits `error` for a kill it could not deliver as well as for a spawn that
// failed. The first still ends the handle, as before, but is marked as an end not seen: the child may be running.
describe('nodeProcFactory — an error after the start', () => {
  /** A child that starts, or fails to start, and whose kill cannot be delivered; every other spawn (taskkill) fails. */
  const fakeChild = (start: boolean): EventEmitter => {
    const stream = (): EventEmitter => Object.assign(new EventEmitter(), { setEncoding: () => {}, write: () => true })
    const child = Object.assign(new EventEmitter(), {
      pid: start ? 4242 : undefined,
      stdout: stream(),
      stderr: stream(),
      stdin: stream(),
      kill: () => {
        setImmediate(() => child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' })))
        return false
      }
    })
    setImmediate(() => (start ? child.emit('spawn') : child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))))
    return child
  }
  const withFake = async (start: boolean): Promise<typeof nodeProcFactory> => {
    vi.resetModules()
    let first = true
    vi.doMock('node:child_process', () => ({
      spawn: () => {
        if (first) {
          first = false
          return fakeChild(start)
        }
        const taskkill = new EventEmitter()
        setImmediate(() => taskkill.emit('error', new Error('taskkill ENOENT')))
        return taskkill
      }
    }))
    return (await import('../../core/sessions/nodeProcFactory')).nodeProcFactory
  }
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.resetModules()
  })

  it('a kill that cannot be delivered ends the handle with endNotSeen', async () => {
    const factory = await withFake(true)
    const p = factory('agent', [], { cwd: process.cwd(), env: {} })
    const exit = new Promise<{ exitCode: number; endNotSeen?: true }>((r) => p.onExit(r))
    await new Promise((r) => setImmediate(r))
    p.kill()
    expect(await exit).toEqual({ exitCode: 1, endNotSeen: true })
  })

  it('a spawn that failed is an end: nothing ran', async () => {
    const factory = await withFake(false)
    const p = factory('agent', [], { cwd: process.cwd(), env: {} })
    expect(await new Promise((r) => p.onExit(r))).toEqual({ exitCode: 1 })
  })
})
