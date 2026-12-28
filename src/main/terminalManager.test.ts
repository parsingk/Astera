import { describe, it, expect, vi, afterEach } from 'vitest'
import type { PtyFactory, PtyLike, PtySpawnOptions } from '../core/sessions/pty'
import { win32 } from 'node:path'
import {
  PROBE_CACHE_TTL_MS,
  PROBE_DEGRADED_TTL_MS,
  PROBE_TIMEOUT_MS,
  PathKeyedCache,
  createProbePool,
  createProber,
  type ProbeResult
} from '../core/sessions/pathProbe'
import { TerminalManager, createOnPath } from './terminalManager'

class FakePty implements PtyLike {
  pid = 999
  dataCb: (d: string) => void = () => {}
  exitCb: (e: { exitCode: number }) => void = () => {}
  killed = false
  written: string[] = []
  resized: { cols: number; rows: number }[] = []
  onData(cb: (d: string) => void) { this.dataCb = cb }
  onExit(cb: (e: { exitCode: number }) => void) { this.exitCb = cb }
  write(d: string) { this.written.push(d) }
  resize(cols: number, rows: number) { this.resized.push({ cols, rows }) }
  kill() { this.killed = true; this.exitCb({ exitCode: 0 }) }
  pause() {}
  resume() {}
  /** What `createPtyRouter` stamps on a real handle. Absent is the app's own child, which is what
   *  the router writes with no Host and what every other test in this file wants. */
  outlivesApp?: boolean
}

function setup(platform: NodeJS.Platform = 'win32') {
  const spawned: { file: string; args: string[] | string; opts: PtySpawnOptions; pty: FakePty }[] = []
  const factory: PtyFactory = (file, args, opts) => {
    const pty = new FakePty()
    spawned.push({ file, args, opts, pty })
    return pty
  }
  const mgr = new TerminalManager(factory, platform, async (f) => (f === 'pwsh.exe' ? 'C:\\PS7\\pwsh.exe' : null), undefined, {
    cwdProbe: async () => 'present'
  })
  return { mgr, spawned }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TerminalManager', () => {
  it('looks for every candidate shell at once, and still takes the first one in order', async () => {
    const spawned: string[] = []
    const factory: PtyFactory = (file) => {
      spawned.push(file)
      return new FakePty()
    }
    const asked: string[] = []
    const gates: (() => void)[] = []
    const locate = (f: string) => {
      asked.push(f)
      return new Promise<string | null>((res) => gates.push(() => res(f !== 'pwsh.exe' ? `C:\\Windows\\System32\\${f}` : null)))
    }
    const mgr = new TerminalManager(factory, 'win32', locate, undefined, { cwdProbe: async () => 'present' })
    const opening = mgr.open('D:\\p')
    await vi.waitFor(() => expect(asked).toEqual(['pwsh.exe', 'powershell.exe', 'cmd.exe']))
    gates.forEach((g) => g())
    await opening
    expect(spawned).toEqual(['C:\\Windows\\System32\\powershell.exe'])
  })

  // node-pty (conpty.cc) walks PATH itself, synchronously, for a relative file name. So the pty must
  // be handed the absolute path the async lookup found, or one dead PATH entry freezes the thread.
  it('hands the pty the absolute path the lookup found, never a bare name', async () => {
    const { mgr, spawned } = setup()
    await mgr.open('D:\\p')
    expect(spawned[0].file).toBe('C:\\PS7\\pwsh.exe')
  })

  it('falls back to cmd.exe under SystemRoot, by absolute path, when no candidate was found', async () => {
    const files: string[] = []
    const factory: PtyFactory = (file) => (files.push(file), new FakePty())
    const mgr = new TerminalManager(factory, 'win32', async () => null, undefined, {
      cwdProbe: async () => 'present',
      systemRoot: 'C:\\WINDOWS'
    })
    await mgr.open('D:\\p')
    expect(files).toEqual(['C:\\WINDOWS\\System32\\cmd.exe'])
  })

  it('a project folder that is not there fails with CWD_MISSING, and no pty is started', async () => {
    const files: string[] = []
    const factory: PtyFactory = (file) => (files.push(file), new FakePty())
    const mgr = new TerminalManager(factory, 'win32', async () => 'C:\\PS7\\pwsh.exe', undefined, { cwdProbe: async () => 'absent' })
    await expect(mgr.open('D:\\gone')).rejects.toThrow('CWD_MISSING: D:\\gone')
    expect(files).toEqual([])
    expect(mgr.list('D:\\gone')).toEqual([])
  })

  it('a project folder whose probe never answers fails at 1.5 s with "folder not reachable", and no pty is started', async () => {
    vi.useFakeTimers()
    const files: string[] = []
    const factory: PtyFactory = (file) => (files.push(file), new FakePty())
    const cwdProbe = createProber({ access: () => new Promise<void>(() => {}), log: () => {}, pool: createProbePool(), skipQueue: true })
    const cwd = '\\\\offline-server\\share\\proj'
    const mgr = new TerminalManager(factory, 'win32', async () => 'C:\\PS7\\pwsh.exe', undefined, { cwdProbe })
    const outcome = mgr.open(cwd).then(
      () => 'resolved',
      (e: Error) => e.message
    )
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS - 1)
    let settled = false
    void outcome.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toBe(`CWD_UNREACHABLE: folder not reachable: ${cwd}`)
    expect(files).toEqual([])
  })

  it('해석된 셸을 프로젝트 경로 cwd로 spawn한다', async () => {
    const { mgr, spawned } = setup()
    const info = await mgr.open('D:\\work\\proj')
    expect(info.projectPath).toBe('D:\\work\\proj')
    expect(info.id).toBeTruthy()
    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('C:\\PS7\\pwsh.exe')
    expect(spawned[0].args).toEqual([])
    expect(spawned[0].opts.cwd).toBe('D:\\work\\proj')
  })

  it('cols/rows를 넘기면 그대로 쓰고, 없으면 기본값', async () => {
    const { mgr, spawned } = setup()
    await mgr.open('D:\\p', 100, 40)
    expect({ cols: spawned[0].opts.cols, rows: spawned[0].opts.rows }).toEqual({ cols: 100, rows: 40 })
    await mgr.open('D:\\p')
    expect({ cols: spawned[1].opts.cols, rows: spawned[1].opts.rows }).toEqual({ cols: 120, rows: 30 })
  })

  it('같은 프로젝트에 여러 개를 열 수 있고 id가 서로 다르다', async () => {
    const { mgr } = setup()
    const a = await mgr.open('D:\\p')
    const b = await mgr.open('D:\\p')
    expect(a.id).not.toBe(b.id)
    expect(mgr.list('D:\\p').map((t) => t.id).sort()).toEqual([a.id, b.id].sort())
  })

  it('list는 프로젝트별로 격리된다', async () => {
    const { mgr } = setup()
    const a = await mgr.open('D:\\one')
    await mgr.open('D:\\two')
    expect(mgr.list('D:\\one').map((t) => t.id)).toEqual([a.id])
    expect(mgr.list('D:\\one')).toHaveLength(1)
    expect(mgr.list('D:\\nope')).toEqual([])
  })

  it('출력을 버퍼에 누적하고 onData로 알린다', async () => {
    const { mgr, spawned } = setup()
    const seen: { id: string; data: string }[] = []
    mgr.onData = (e) => seen.push(e)
    const info = await mgr.open('D:\\p')
    spawned[0].pty.dataCb('hello ')
    spawned[0].pty.dataCb('world')
    expect(seen).toEqual([
      { id: info.id, data: 'hello ' },
      { id: info.id, data: 'world' }
    ])
    expect(mgr.list('D:\\p')[0].buffer).toBe('hello world')
  })

  it('버퍼는 200,000자에서 잘린다 (뒤쪽을 남긴다)', async () => {
    const { mgr, spawned } = setup()
    await mgr.open('D:\\p')
    spawned[0].pty.dataCb('x'.repeat(199_998))
    spawned[0].pty.dataCb('abcd')
    const buf = mgr.list('D:\\p')[0].buffer
    expect(buf).toHaveLength(200_000)
    expect(buf.endsWith('abcd')).toBe(true)
  })

  it('write/resize를 해당 pty에만 전달한다', async () => {
    const { mgr, spawned } = setup()
    const a = await mgr.open('D:\\p')
    await mgr.open('D:\\p')
    mgr.write(a.id, 'ls\r')
    mgr.resize(a.id, 90, 20)
    expect(spawned[0].pty.written).toEqual(['ls\r'])
    expect(spawned[0].pty.resized).toEqual([{ cols: 90, rows: 20 }])
    expect(spawned[1].pty.written).toEqual([])
    expect(spawned[1].pty.resized).toEqual([])
  })

  it('없는 id로 write/resize/close해도 던지지 않는다', async () => {
    const { mgr } = setup()
    expect(() => {
      mgr.write('nope', 'x')
      mgr.resize('nope', 1, 1)
      mgr.close('nope')
    }).not.toThrow()
  })

  it('close는 pty를 kill하고 목록에서 즉시 제거한다', async () => {
    const { mgr, spawned } = setup()
    const info = await mgr.open('D:\\p')
    mgr.close(info.id)
    expect(spawned[0].pty.killed).toBe(true)
    expect(mgr.list('D:\\p')).toEqual([])
  })

  it('셸이 스스로 죽으면 목록에서 사라지고 onExit이 발생한다', async () => {
    const { mgr, spawned } = setup()
    const exited: { id: string; exitCode: number }[] = []
    mgr.onExit = (e) => exited.push(e)
    const info = await mgr.open('D:\\p')
    spawned[0].pty.exitCb({ exitCode: 3 })
    expect(exited).toEqual([{ id: info.id, exitCode: 3 }])
    expect(mgr.list('D:\\p')).toEqual([])
  })

  it('closeAppOwned는 모든 프로젝트의 터미널을 kill한다', async () => {
    const { mgr, spawned } = setup()
    await mgr.open('D:\\one')
    await mgr.open('D:\\two')
    mgr.closeAppOwned()
    expect(spawned.every((s) => s.pty.killed)).toBe(true)
    expect(mgr.list('D:\\one')).toEqual([])
    expect(mgr.list('D:\\two')).toEqual([])
  })

  // A terminal opened before the Host answered is this process's own child and dies with the app; one
  // opened after belongs to the Host and is exactly what a restart takes back. It stays in the map too —
  // closing it here would drop the app's record of a pty that is still running.
  it('closeAppOwned leaves a terminal whose pty outlives the app open', async () => {
    const { mgr, spawned } = setup()
    await mgr.open('D:\\one')
    const kept = await mgr.open('D:\\two')
    spawned[1].pty.outlivesApp = true
    mgr.closeAppOwned()
    expect(spawned.map((s) => s.pty.killed)).toEqual([true, false])
    expect(mgr.list('D:\\one')).toEqual([])
    expect(mgr.list('D:\\two').map((t) => t.id)).toEqual([kept.id])
  })

  // Fix round 1, I4: HOST_ACT_PATH_IN_USE needs a terminal counted only while its pty is this app's
  // own — a Host-backed one is already visible to the Host that asked. Mutation-proof: removing the
  // `!t.pty.outlivesApp` filter in runningAppOwned would make this see both terminals.
  it('runningAppOwned answers the local terminal only', async () => {
    const { mgr, spawned } = setup()
    const local = await mgr.open('D:\\one')
    await mgr.open('D:\\two')
    spawned[1].pty.outlivesApp = true
    expect(mgr.runningAppOwned()).toEqual([{ id: local.id, projectPath: 'D:\\one' }])
  })

  it('non-win32에서는 envShell을 쓴다', async () => {
    const spawned: { file: string }[] = []
    const factory: PtyFactory = (file) => {
      spawned.push({ file })
      return new FakePty()
    }
    const mgr = new TerminalManager(factory, 'linux', async () => null, '/bin/zsh', { cwdProbe: async () => 'present' })
    await mgr.open('/home/u/p')
    expect(spawned[0].file).toBe('/bin/zsh')
  })

  // The Host stores this and hands it back after a restart; it is the only thing that lets the app
  // rebuild this terminal's record without having persisted anything itself.
  it('tells the pty factory what this terminal is, so it can be rebuilt later', async () => {
    const { mgr, spawned } = setup()
    const info = await mgr.open('D:/p')
    expect(spawned[0].opts.meta).toEqual({ kind: 'terminal', id: info.id, restore: { projectPath: 'D:/p' } })
  })

  // A DeepSeek account's sign-in tab (agentAccounts.signInTerminal): its own variables over the app's, a name of its own
  // kept across a restart, and one line typed for the shell it got once that shell is there
  describe('a terminal opened with more than a shell', () => {
    it('runs on the variables given over the app’s, null taking one away', async () => {
      const { mgr, spawned } = setup()
      process.env.ASTERA_TEST_DROPPED = 'pc key'
      try {
        await mgr.open('D:/p', 80, 24, { env: { DSH_HOME: 'C:\\acc', ASTERA_TEST_DROPPED: null } })
      } finally {
        delete process.env.ASTERA_TEST_DROPPED
      }
      expect(spawned[0].opts.env).toMatchObject({ DSH_HOME: 'C:\\acc' })
      expect(spawned[0].opts.env).not.toHaveProperty('ASTERA_TEST_DROPPED')
    })

    it('keeps its name in what it answers, in the list and in what rebuilds it after a restart', async () => {
      const { mgr, spawned } = setup()
      const info = await mgr.open('D:/p', undefined, undefined, { label: 'work' })
      expect(info).toEqual({ id: info.id, projectPath: 'D:/p', label: 'work' })
      expect(spawned[0].opts.meta).toEqual({ kind: 'terminal', id: info.id, restore: { projectPath: 'D:/p', label: 'work' } })
      expect(mgr.list('D:/p')).toEqual([{ id: info.id, buffer: '', label: 'work' }])
      const again = setup().mgr
      expect(again.adopt({ kind: 'terminal', id: info.id, pty: new FakePty(), restore: { projectPath: 'D:/p', label: 'work' } })).toEqual({ id: info.id, projectPath: 'D:/p', label: 'work' })
      expect(again.list('D:/p')[0].label).toBe('work')
      // A name that is not a string is no name
      expect(again.adopt({ kind: 'terminal', id: 'other', pty: new FakePty(), restore: { projectPath: 'D:/p', label: 7 } })).toEqual({ id: 'other', projectPath: 'D:/p' })
    })

    // An account's sign-in tab says whose it is (DeepSeek's, Hermes's), after a restart too
    it('keeps the agent it is badged with beside its name', async () => {
      const { mgr, spawned } = setup()
      const info = await mgr.open('D:/p', undefined, undefined, { label: 'work', badge: 'hermes' })
      expect(info).toEqual({ id: info.id, projectPath: 'D:/p', label: 'work', badge: 'hermes' })
      expect(spawned[0].opts.meta).toEqual({ kind: 'terminal', id: info.id, restore: { projectPath: 'D:/p', label: 'work', badge: 'hermes' } })
      expect(mgr.list('D:/p')).toEqual([{ id: info.id, buffer: '', label: 'work', badge: 'hermes' }])
      const again = setup().mgr
      expect(again.adopt({ kind: 'terminal', id: info.id, pty: new FakePty(), restore: { projectPath: 'D:/p', label: 'work', badge: 'hermes' } })).toEqual({ id: info.id, projectPath: 'D:/p', label: 'work', badge: 'hermes' })
      expect(again.list('D:/p')[0].badge).toBe('hermes')
      expect(again.adopt({ kind: 'terminal', id: 'other', pty: new FakePty(), restore: { projectPath: 'D:/p', label: 'w', badge: 1 } })).toEqual({ id: 'other', projectPath: 'D:/p', label: 'w' })
    })

    it('types its line, written for the shell it got, once that shell has printed something, and once only', async () => {
      const { mgr, spawned } = setup()
      await mgr.open('D:/p', undefined, undefined, { input: (shell) => `run in ${shell}\r` })
      const pty = spawned[0].pty
      expect(pty.written).toEqual([])
      pty.dataCb('PS D:\\p> ')
      pty.dataCb('more')
      expect(pty.written).toEqual(['run in C:\\PS7\\pwsh.exe\r'])
    })
  })

  describe('adopt', () => {
    // After a restart the shell is already running; adopt rebuilds only the app's own record of it.
    it('adopts a running pty and puts the terminal back', async () => {
      const { mgr } = setup()
      const pty = new FakePty()
      const info = mgr.adopt({ kind: 'terminal', id: 'term-from-host', pty, restore: { projectPath: 'D:/p' } })
      expect(info).toMatchObject({ projectPath: 'D:/p' })
      expect(mgr.list('D:/p').map((t) => t.id)).toEqual([info!.id])
      pty.dataCb('replayed output')
      expect(mgr.list('D:/p')[0].buffer).toContain('replayed output')
    })

    it('an adopted terminal takes input and leaves the list when its shell dies', async () => {
      const { mgr } = setup()
      const exited: { id: string; exitCode: number }[] = []
      mgr.onExit = (e) => exited.push(e)
      const pty = new FakePty()
      const info = mgr.adopt({ kind: 'terminal', id: 'term-from-host', pty, restore: { projectPath: 'D:/p' } })!
      mgr.write(info.id, 'ls\r')
      expect(pty.written).toEqual(['ls\r'])
      pty.exitCb({ exitCode: 3 })
      expect(exited).toEqual([{ id: info.id, exitCode: 3 }])
      expect(mgr.list('D:/p')).toEqual([])
    })

    // The terminal keeps the id it had before the restart, so the renderer's tab still addresses it.
    it('keeps the id it is handed rather than minting one', async () => {
      const { mgr } = setup()
      const pty = new FakePty()
      const info = mgr.adopt({ kind: 'terminal', id: 'term-from-host', pty, restore: { projectPath: 'D:/p' } })!
      expect(info.id).toBe('term-from-host')
      expect(mgr.list('D:/p').map((t) => t.id)).toEqual(['term-from-host'])
      mgr.write('term-from-host', 'echo hi\r')
      expect(pty.written).toEqual(['echo hi\r'])
    })

    // **이것이 프로젝트 터미널에는 rendererGate 가 필요 없는 이유다.** 재부착이 끝나면 Host 는
    // 보관하던 스크롤백을 평범한 출력으로 단 한 번 돌려주는데, 그것이 도착할 때 이 매니저의
    // onData 는 이미 걸려 있어 live.buffer 로 들어간다. 그래서 그 사이 렌더러가 아직 없어
    // terminal:data 이벤트를 놓치더라도, 패널이 열릴 때 list() 가 같은 내용을 통째로 돌려준다 —
    // 되물을 곳이 있는 것이다. 세션에는 이 보관이 없어서(core/sessions/manager.ts 는 backpressure
    // 만 한다) 놓치면 그것으로 끝이고, 게이트는 그쪽에만 선다.
    it('입양한 뒤 도착한 Host 의 재생을 버퍼에 담아 list 로 돌려준다', async () => {
      const { mgr } = setup()
      const pty = new FakePty()
      mgr.adopt({ kind: 'terminal', id: 'term-from-host', pty, restore: { projectPath: 'D:/p' } })

      // 입양 직후의 버퍼는 비어 있다 — 앱이 재시작 동안 본 것이 없다.
      expect(mgr.list('D:/p')).toEqual([{ id: 'term-from-host', buffer: '' }])

      // sendAttach 에 Host 가 답한 ring buffer 가 평범한 출력으로 들어온다.
      pty.dataCb('$ npm run dev\r\n')
      pty.dataCb('ready in 300ms\r\n')

      expect(mgr.list('D:/p')).toEqual([
        { id: 'term-from-host', buffer: '$ npm run dev\r\nready in 300ms\r\n' }
      ])
    })

    // A run's note is readable as a terminal's — projectPath is a strict subset of it — so without the
    // kind, try-each-manager routing would quietly rebuild a run as a terminal.
    it("refuses a run's note, readable though it is", async () => {
      const { mgr } = setup()
      const runNote = {
        projectPath: 'D:/p',
        projectName: 'p',
        configId: 'cfg',
        configName: 'dev',
        command: 'npm run dev',
        cwd: 'D:/p',
        seq: 0,
        startedAt: 1_700_000_000_000
      }
      expect(mgr.adopt({ kind: 'run', id: 'run-from-host', pty: new FakePty(), restore: runNote })).toBeNull()
      expect(mgr.list('D:/p')).toEqual([])
    })

    it('refuses a restore it cannot read', async () => {
      const { mgr } = setup()
      expect(mgr.adopt({ kind: 'terminal', id: 'term-from-host', pty: new FakePty(), restore: {} })).toBeNull()
      expect(mgr.list('D:/p')).toEqual([])
    })

    // An agent terminal's note names a folder too; read as a terminal's, it would put the agent in the bottom panel.
    it("refuses an agent terminal's note", async () => {
      const { mgr } = setup()
      expect(mgr.adopt({ kind: 'agent', id: 'agt_0123456789ab', pty: new FakePty(), restore: { agentId: 'ext_1', cwd: 'D:/p', projectPath: 'D:/p' } })).toBeNull()
      expect(mgr.holds('agt_0123456789ab')).toBe(false)
    })
  })

  // S5b Task 8: an Antigravity or OpenCode session the Host started (note kind `agent`) is held here under its session id
  // (ruling R6: the tab's terminal id is the `agt_` id), so the renderer types into it, sizes it and reads its output on
  // the terminal channels as it does a shell's. It is never one of a project's terminals: the bottom panel lists those.
  describe('adoptAgent', () => {
    const ID = 'agt_0123456789ab'
    const restore = { agentId: 'ext_1', cwd: 'D:/work/app', title: 'fix the build', conversationId: 'conv-1' }

    it('holds an agent pty under its session id, and keeps it out of every project terminal list', async () => {
      const { mgr } = setup()
      const data: { id: string; data: string }[] = []
      const exits: { id: string; exitCode: number }[] = []
      mgr.onData = (e) => data.push(e)
      mgr.onExit = (e) => exits.push(e)
      const pty = new FakePty()
      ;(pty as FakePty).outlivesApp = true
      expect(mgr.adoptAgent({ kind: 'agent', id: ID, pty, restore })).toEqual({ id: ID, ...restore })
      expect(mgr.holds(ID)).toBe(true)
      expect(mgr.agentOf(ID)).toEqual({ id: ID, ...restore })
      expect(mgr.list('D:/work/app')).toEqual([])
      expect(mgr.runningAppOwned()).toEqual([])
      // The Host's replay and what follows land in its buffer, which the agent list hands out
      pty.dataCb('\x1b[2Jagy> ')
      expect(data).toEqual([{ id: ID, data: '\x1b[2Jagy> ' }])
      expect(mgr.agentList()).toEqual([{ id: ID, ...restore, buffer: '\x1b[2Jagy> ' }])
      mgr.write(ID, 'y')
      mgr.resize(ID, 100, 30)
      expect(pty.written).toEqual(['y'])
      expect(pty.resized).toEqual([{ cols: 100, rows: 30 }])
      // Closing the app leaves the Host's agent running
      mgr.closeAppOwned()
      expect(pty.killed).toBe(false)
      pty.exitCb({ exitCode: 0 })
      expect(exits).toEqual([{ id: ID, exitCode: 0 }])
      expect(mgr.holds(ID)).toBe(false)
      expect(mgr.agentOf(ID)).toBeNull()
      expect(mgr.agentList()).toEqual([])
    })

    // Final review, Important 1: the folder of an agent terminal session main holds is a session's folder, which main's
    // folder check allows, so the tab's stop and resume, and a file its terminal links to, are not refused for it
    it('names the folders of the agent sessions it holds, and of nothing else', async () => {
      const { mgr } = setup()
      expect(mgr.agentCwds()).toEqual([])
      const pty = new FakePty()
      ;(pty as FakePty).outlivesApp = true
      mgr.adoptAgent({ kind: 'agent', id: ID, pty, restore })
      mgr.adoptAgent({ kind: 'agent', id: 'agt_ba9876543210', pty: new FakePty(), restore: { agentId: 'ext_1', cwd: 'E:/other' } })
      mgr.adopt({ kind: 'terminal', id: 'term-1', pty: new FakePty(), restore: { projectPath: 'F:/shell' } })
      expect(mgr.agentCwds()).toEqual(['D:/work/app', 'E:/other'])
      pty.exitCb({ exitCode: 0 })
      expect(mgr.agentCwds()).toEqual(['E:/other'])
    })

    it('reads a note without a title or a conversation, and leaves out a conversation that is not a string', async () => {
      const { mgr } = setup()
      expect(mgr.adoptAgent({ kind: 'agent', id: ID, pty: new FakePty(), restore: { agentId: 'ext_1', cwd: 'D:/p', title: null } })).toEqual({ id: ID, agentId: 'ext_1', cwd: 'D:/p', title: null })
      const other = 'agt_ba9876543210'
      expect(mgr.adoptAgent({ kind: 'agent', id: other, pty: new FakePty(), restore: { agentId: 'ext_1', cwd: 'D:/p', conversationId: 7 } })).toEqual({ id: other, agentId: 'ext_1', cwd: 'D:/p', title: null })
    })

    it('refuses a note of another kind, an id that is not an agent session id, or a restore it cannot read', async () => {
      const { mgr } = setup()
      expect(mgr.adoptAgent({ kind: 'terminal', id: ID, pty: new FakePty(), restore })).toBeNull()
      expect(mgr.adoptAgent({ kind: 'agent', id: 'trm_1', pty: new FakePty(), restore })).toBeNull()
      for (const bad of [{}, { agentId: 'ext_1' }, { cwd: 'D:/p' }, { agentId: '', cwd: 'D:/p' }, { agentId: 'ext_1', cwd: '' }, { agentId: 'ext_1', cwd: 'D:/p', title: 3 }])
        expect(mgr.adoptAgent({ kind: 'agent', id: ID, pty: new FakePty(), restore: bad as Record<string, unknown> }), JSON.stringify(bad)).toBeNull()
      expect(mgr.holds(ID)).toBe(false)
    })
  })
})

describe('createOnPath — the default shell lookup', () => {
  it('keeps a clean answer for the full cache time, and one a timeout went into for 10 s only', async () => {
    let t = 0
    let probes = 0
    let offline = true
    const probe = async (p: string): Promise<ProbeResult> => {
      probes++
      if (p.startsWith('Z:')) return offline ? 'timeout' : 'absent'
      return p === 'C:\\Windows\\System32\\cmd.exe' ? 'present' : 'absent'
    }
    const onPath = createOnPath(probe, () => 'Z:\\tools;C:\\Windows\\System32', new PathKeyedCache(PROBE_CACHE_TTL_MS, () => t), ';', win32.join)
    expect(await onPath('pwsh.exe')).toBeNull()
    const first = probes
    t += PROBE_DEGRADED_TTL_MS - 1
    expect(await onPath('pwsh.exe')).toBeNull()
    expect(probes).toBe(first)
    t += 1
    offline = false
    expect(await onPath('pwsh.exe')).toBeNull()
    expect(probes).toBeGreaterThan(first)
    // Clean now: kept for the full time.
    const second = probes
    t += PROBE_CACHE_TTL_MS - 1
    expect(await onPath('pwsh.exe')).toBeNull()
    expect(probes).toBe(second)
    // The answer is where the file is, so the pty never walks PATH itself.
    expect(await onPath('cmd.exe')).toBe('C:\\Windows\\System32\\cmd.exe')
  })
})
