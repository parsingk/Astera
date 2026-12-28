import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FolderCheck } from '../host/plugins/folderCheck'
import { devEventLine, ignoredByDev, runPluginDev, watchPluginFolder, type DevEvent } from './pluginDevWatch'

// Phase 2 step 4b (spec E4 dev): watch, check, reinstall with the grant first approved; anything new asked waits for the
// person. The file watcher, the folder check and the Host are fakes here; cli/run.ts wires the real ones.
afterEach(() => {
  vi.useRealTimers()
})

const approved = { grant: ['projects.read'], permissions: ['projects.read'], capabilities: [], trust: 'trusted' }
const clean: FolderCheck = { plugin: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted' }, problems: [], warnings: [] }

function rig(o: { check?: () => Promise<FolderCheck>; asks?: () => Promise<typeof approved | null>; install?: (grant: string[]) => Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; message: string }> } = {}) {
  vi.useFakeTimers()
  let change: () => void = () => {}
  const events: DevEvent[] = []
  const installs: string[][] = []
  let release: (() => void) | null = null
  const w = watchPluginFolder({
    folder: '/w/p',
    approved,
    check: o.check ?? (async () => clean),
    asks: o.asks ?? (async () => approved),
    install:
      o.install ??
      (async (grant) => {
        installs.push(grant)
        return { ok: true, body: { version: '0.1.0' } }
      }),
    watch: (_folder, onChange) => {
      change = onChange
      return () => {
        change = () => {}
      }
    },
    emit: (e) => void events.push(e),
    now: () => new Date('2026-11-25T10:00:00Z')
  })
  return { w, events, installs, change: () => change(), hold: () => new Promise<void>((r) => (release = r)), release: () => release?.() }
}

describe('watchPluginFolder', () => {
  it('installs once a change has settled, with the grant first approved', async () => {
    const r = rig()
    r.change()
    await vi.advanceTimersByTimeAsync(299)
    expect(r.installs).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await r.w.idle()
    expect(r.installs).toEqual([['projects.read']])
    expect(r.events).toEqual([{ event: 'installed', version: '0.1.0', at: '2026-11-25T10:00:00.000Z' }])
  })

  it('makes one install of a burst of changes', async () => {
    const r = rig()
    for (let i = 0; i < 5; i++) {
      r.change()
      await vi.advanceTimersByTimeAsync(100)
    }
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    expect(r.installs).toHaveLength(1)
  })

  it('installs once more after a change made while an install was under way, never two at once', async () => {
    let running = 0
    let most = 0
    let gate: (() => void) | null = null
    const r = rig({
      install: async () => {
        running += 1
        most = Math.max(most, running)
        await new Promise<void>((res) => (gate = res))
        running -= 1
        return { ok: true, body: { version: '0.1.0' } }
      }
    })
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    ;(gate as unknown as () => void)()
    await vi.advanceTimersByTimeAsync(0)
    ;(gate as unknown as () => void)()
    await r.w.idle()
    expect(most).toBe(1)
    expect(r.events.filter((e) => e.event === 'installed')).toHaveLength(2)
  })

  it('does not install a folder with problems, and says what they are', async () => {
    const r = rig({ check: async () => ({ ...clean, problems: [{ code: 'UI_MISSING', message: 'the ui ui/index.html is not a file in the plugin' }] }) })
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    expect(r.installs).toEqual([])
    expect(r.events).toEqual([{ event: 'problems', problems: [{ code: 'UI_MISSING', message: 'the ui ui/index.html is not a file in the plugin' }] }])
  })

  it('does not install a folder that asks for anything new, and with no one to ask says to run dev again', async () => {
    const r = rig({ asks: async () => ({ ...approved, permissions: ['projects.read', 'jobs.create'] }) })
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    expect(r.installs).toEqual([])
    expect(r.events).toEqual([{ event: 'needsApproval', asks: { permissions: ['projects.read', 'jobs.create'], capabilities: [], trust: 'trusted' }, added: ['jobs.create'], removed: [] }, { event: 'notAsked' }])
  })

  it('asks again when a declared agent runs something else, naming the lines', async () => {
    const r = rig({ asks: async () => ({ ...approved, agents: ['mock acp: mock-agent acp --x'] }) })
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    expect(r.installs).toEqual([])
    expect(r.events).toEqual([
      { event: 'needsApproval', asks: { permissions: ['projects.read'], capabilities: [], trust: 'trusted', agents: ['mock acp: mock-agent acp --x'] }, added: ['agent mock acp: mock-agent acp --x'], removed: [] },
      { event: 'notAsked' }
    ])
  })

  it('says an install was refused, and installs again on the next change', async () => {
    let n = 0
    const r = rig({ install: async () => (++n === 1 ? { ok: false, message: 'the Host is not running' } : { ok: true, body: { version: '0.1.1' } }) })
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    r.change()
    await vi.advanceTimersByTimeAsync(300)
    await r.w.idle()
    expect(r.events).toEqual([
      { event: 'failed', message: 'the Host is not running' },
      { event: 'installed', version: '0.1.1', at: '2026-11-25T10:00:00.000Z' }
    ])
  })

  it('stops watching on stop', async () => {
    const r = rig()
    r.w.stop()
    r.change()
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.installs).toEqual([])
  })
})

describe('runPluginDev', () => {
  const inspection = { id: 'p', name: 'p', displayName: 'P', version: '0.1.0', trust: 'trusted', permissions: ['projects.read'], capabilities: [] }
  const host = (installed = { status: 200, body: { id: 'p', version: '0.1.0', permissions: ['projects.read'], requested: ['projects.read'], capabilities: [], trust: 'trusted', dev: true } }) => {
    const calls: string[] = []
    return {
      calls,
      call: async (cmd: string) => {
        calls.push(cmd)
        return cmd === 'plugins-inspect' ? { status: 200, body: inspection } : installed
      }
    }
  }

  it('asks for approval as install does, installing nothing and leaving nothing watched', async () => {
    const h = host()
    const unwatch = vi.fn()
    const events: DevEvent[] = []
    const r = await runPluginDev({ args: { path: '/w/p' }, cwd: '/w', version: '1.6.0', call: h.call, watch: () => unwatch, emit: (e) => void events.push(e), onStop: () => {} })
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/asks for: projects\.read\..*Approve with --yes/) } })
    expect(h.calls).toEqual(['plugins-inspect'])
    expect(unwatch).toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('installs with the approval, says so, watches until stopped, and removes its install when it ends', async () => {
    const h = host()
    const events: DevEvent[] = []
    let stop: () => void = () => {}
    const closed = vi.fn()
    const done = runPluginDev({
      args: { path: '/w/p', yes: true },
      cwd: '/w',
      version: '1.6.0',
      call: h.call,
      watch: () => closed,
      emit: (e) => void events.push(e),
      onStop: (s) => (stop = s),
      now: () => new Date('2026-11-25T10:00:00Z')
    })
    await vi.waitFor(() => expect(events.map((e) => e.event)).toEqual(['installed', 'watching']))
    stop()
    expect(await done).toEqual({ ok: true })
    expect(closed).toHaveBeenCalled()
    expect(h.calls).toEqual(['plugins-inspect', 'plugins-install', 'plugins-remove'])
    expect(events.at(-1)?.event).toBe('unregistered')
  })

  it('ends with the Host’s refusal of the first install, leaving nothing watched', async () => {
    const h = host({ status: 409, body: { error: 'the folder changed after it was shown' } } as never)
    const unwatch = vi.fn()
    const r = await runPluginDev({ args: { path: '/w/p', yes: true }, cwd: '/w', version: '1.6.0', call: h.call, watch: () => unwatch, emit: () => {}, onStop: () => {} })
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: 'the folder changed after it was shown' } })
    expect(unwatch).toHaveBeenCalled()
  })
})

describe('devEventLine', () => {
  it('says each event as one sentence', () => {
    expect(devEventLine({ event: 'installed', version: '0.1.1', at: '2026-11-25T10:00:00.000Z' })).toBe('installed 0.1.1 at 2026-11-25T10:00:00.000Z')
    expect(devEventLine({ event: 'watching', folder: '/w/p' })).toBe('watching /w/p; Ctrl+C stops and removes the install, keeping its settings and secrets')
    expect(devEventLine({ event: 'problems', problems: [{ code: 'UI_MISSING', message: 'the ui x is not a file in the plugin' }] })).toBe(
      'not installed: UI_MISSING: the ui x is not a file in the plugin'
    )
    expect(devEventLine({ event: 'failed', message: 'no Host' })).toBe('not installed: no Host')
  })
})

describe('run.ts runs plugins dev', () => {
  const run = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.ts'), 'utf8')
  it('refuses a request id and an agent session, calls the Host once per call, and stops on Ctrl+C', () => {
    const block = run.slice(run.indexOf("if (parsed.cmd === 'plugins-dev') {"))
    expect(block).toMatch(/if \(presented\)\s*fail\(/)
    expect(block).toMatch(/if \(agentShell\)\s*fail\(\{\s*code: 'PERMISSION_DENIED'/)
    expect(block).toMatch(/const conn = await connectHost\(\{ address, profileDir, app: CLI_VERSION, log: logToStderr \}\)[\s\S]*?finally \{\s*conn\.close\(\)/)
    expect(block).toMatch(/onStop: \(stop\) => \{\s*process\.once\('SIGINT', stop\)\s*process\.once\('SIGTERM', stop\)/)
    // Final review minor: a closed terminal stops it the same way
    expect(block).toMatch(/process\.once\('SIGHUP', stop\)/)
    expect(block).toMatch(/watch: chokidarWatch/)
  })

  // PE-B part 3: the question is read from dev's own console, asked only when it opened, and y or yes is yes
  it('asks in its own console, prompting only once the console is open', () => {
    const block = run.slice(run.indexOf("if (parsed.cmd === 'plugins-dev') {"))
    expect(block).toMatch(/ask: \(\) => \{\s*const read = readConsoleLine\(\{\s*onOpen: \(\) => \(mode === 'human' \? void process\.stdout\.write\('Install with these\? \[y\/N\] '\) : emit\(\{ event: 'asking', prompt: 'Install with these\? \[y\/N\]' \}\)\)/)
    expect(block).toMatch(/l === null \? null : \/\^\\s\*y\(\?:es\)\?\\s\*\$\/i\.test\(l\)/)
  })
})

// Final review of plugins dev
describe('plugins dev, final review', () => {
  // M8: a save made while the first install runs is installed after it
  it('installs again after the first install a change made during it', async () => {
    let change: () => void = () => {}
    const calls: string[] = []
    let installs = 0
    const done = runPluginDev({
      args: { path: '/w/p', yes: true },
      cwd: '/w',
      version: '1.6.0',
      call: async (cmd) => {
        calls.push(cmd)
        if (cmd === 'plugins-inspect') return { status: 200, body: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted', permissions: [], capabilities: [] } }
        if (cmd === 'plugins-get') return { status: 200, body: { id: 'p', dev: true } }
        if (cmd === 'plugins-install' && ++installs === 1) change()
        return { status: 200, body: { id: 'p', version: '0.1.0', permissions: [], requested: [], capabilities: [], trust: 'trusted', dev: true } }
      },
      watch: (_f, onChange) => {
        change = onChange
        return () => {}
      },
      emit: () => {},
      onStop: (s) => setTimeout(s, 1500),
      check: async () => ({ plugin: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted' }, problems: [], warnings: [] }),
      asks: async () => ({ permissions: [], capabilities: [], trust: 'trusted' })
    })
    await done
    expect(installs).toBe(2)
  })

  // M9: an editor's side files make no round
  it('leaves editor side files and the folders it never watches alone', () => {
    for (const rel of ['.index.mjs.swp', 'index.mjs~', '.#index.mjs', '#index.mjs#', '4913', 'node_modules/a/index.js', '.git/HEAD', 'ui/.panel.js.swo'])
      expect(ignoredByDev(rel), rel).toBe(true)
    for (const rel of ['index.mjs', 'ui/panel.js', 'package.json']) expect(ignoredByDev(rel), rel).toBe(false)
  })

  // M7, M6: a watcher error is said, not a crash; output lines are made safe as every other command's
  it('listens for a watcher error, and writes each line safely', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'pluginDevWatch.ts'), 'utf8')
    expect(src).toMatch(/watcher\.on\('error', /)
    const run = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.ts'), 'utf8')
    expect(run).toMatch(/out\(mode === 'human' \? terminalSafe\(devEventLine\(e\)\) : jsonSafe\(okEnvelope\('plugins-dev', e\)\)\)/)
  })
})

// PE-B part 3 (spec dev): asked again in its own terminal, never over an install it did not make, and its install removed
// when it stops, keeping settings and secrets for the next dev
describe('plugins dev, PE-B part 3', () => {
  type Asks = { permissions: string[]; capabilities: string[]; trust: string }
  const FIRST: Asks = { permissions: ['projects.read'], capabilities: [], trust: 'trusted' }
  type Call = { status: number; body: unknown } | { unreachable: string } | { stuck: string }

  /** dev against fakes: the folder asks for `asks` (changed with set), the Host answers as a Host would, `answer` is what
   *  the person types to each question. */
  function devRun(o: { got?: Call; answer?: (asks: Asks) => { answer: Promise<boolean | null>; cancel(): void }; remove?: () => Promise<Call>; unregisterMs?: number; check?: () => Promise<FolderCheck>; oldHost?: boolean; manifestIdOf?: () => string; gotLater?: () => Call | undefined } = {}) {
    let asks: Asks = FIRST
    let change: () => void = () => {}
    let stop: () => void = () => {}
    const events: DevEvent[] = []
    const calls: { cmd: string; args: Record<string, unknown> }[] = []
    const questions: Asks[] = []
    const holds: string[] = []
    const order: string[] = []
    const call = async (cmd: string, args: Record<string, unknown>): Promise<Call> => {
      calls.push({ cmd, args })
      order.push(cmd)
      if (cmd === 'plugins-get') return o.gotLater?.() ?? o.got ?? { status: 404, body: { error: 'no plugin p is installed' } }
      if (cmd === 'plugins-inspect') return { status: 200, body: { id: 'p', name: 'p', displayName: 'P', version: '0.1.0', ...asks } }
      if (cmd === 'plugins-install') {
        const grant = String(args.grant ?? '').split(',').filter((g) => g !== '')
        return { status: 200, body: { id: 'p', version: '0.1.0', permissions: Array.isArray(args.grant) ? args.grant : grant, requested: asks.permissions, capabilities: asks.capabilities, trust: asks.trust, ...(args.dev === true && o.oldHost !== true ? { dev: true } : {}) } }
      }
      if (cmd === 'plugins-remove') return o.remove ? o.remove() : { status: 200, body: { id: 'p', version: '0.1.0', removed: true, keptData: true } }
      return { status: 404, body: {} }
    }
    const done = runPluginDev({
      args: { path: '/w/p', yes: true },
      cwd: '/w',
      version: '1.6.0',
      call,
      watch: (_f, onChange) => {
        change = onChange
        return () => {}
      },
      emit: (e) => void events.push(e),
      onStop: (s) => (stop = s),
      now: () => new Date('2026-12-03T10:00:00Z'),
      check: o.check ?? (async () => ({ plugin: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted' }, problems: [], warnings: [] })),
      asks: async () => asks,
      manifestId: async () => (o.manifestIdOf ? o.manifestIdOf() : 'p'),
      quietMs: 5,
      ...(o.unregisterMs !== undefined ? { unregisterMs: o.unregisterMs } : {}),
      ask: (a) => {
        questions.push(a)
        return o.answer ? o.answer(a) : { answer: Promise.resolve(true), cancel: () => {} }
      },
      hold: async (id) => {
        holds.push(`hold ${id}`)
        order.push('hold')
        return {
          release: () => {
            holds.push('release')
            order.push('release')
          }
        }
      }
    })
    const kinds = (): string[] => events.map((e) => e.event)
    return {
      holds,
      order,
      done,
      events,
      calls,
      questions,
      kinds,
      set: (a: Asks) => (asks = a),
      change: () => change(),
      stop: () => stop(),
      installs: () => calls.filter((c) => c.cmd === 'plugins-install')
    }
  }
  const MORE: Asks = { permissions: ['projects.read', 'jobs.create'], capabilities: [], trust: 'trusted' }

  it('asks when the folder asks for more, and installs with the new grant on yes, which becomes the approval', async () => {
    const r = devRun()
    await vi.waitFor(() => expect(r.kinds()).toEqual(['installed', 'watching']))
    r.set(MORE)
    r.change()
    await vi.waitFor(() => expect(r.kinds()).toEqual(['installed', 'watching', 'needsApproval', 'approved', 'installed']))
    expect(r.events[2]).toMatchObject({ event: 'needsApproval', asks: MORE, added: ['jobs.create'], removed: [] })
    expect(String(r.installs().at(-1)?.args.grant)).toBe('projects.read,jobs.create')
    // The same asks later install without asking
    r.change()
    await vi.waitFor(() => expect(r.installs()).toHaveLength(3))
    expect(r.questions).toHaveLength(1)
    r.stop()
    await r.done
  })

  it('keeps watching without installing on no, and installs again once the folder asks only for what was approved', async () => {
    const r = devRun({ answer: () => ({ answer: Promise.resolve(false), cancel: () => {} }) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.set(MORE)
    r.change()
    await vi.waitFor(() => expect(r.kinds()).toContain('declined'))
    expect(r.installs()).toHaveLength(1)
    r.set(FIRST)
    r.change()
    await vi.waitFor(() => expect(r.installs()).toHaveLength(2))
    r.stop()
    await r.done
  })

  it('falls back to saying it needs approval when no console answers', async () => {
    const r = devRun({ answer: () => ({ answer: Promise.resolve(null), cancel: () => {} }) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.set(MORE)
    r.change()
    await vi.waitFor(() => expect(r.kinds()).toEqual(['installed', 'watching', 'needsApproval', 'notAsked']))
    expect(r.installs()).toHaveLength(1)
    r.stop()
    await r.done
  })

  it('waits on a change made while the question is open, and asks again after yes when the folder asks for even more', async () => {
    let yes: (v: boolean) => void = () => {}
    const r = devRun({ answer: (a) => (a.permissions.length === 2 ? { answer: new Promise<boolean>((res) => (yes = res)), cancel: () => {} } : { answer: Promise.resolve(false), cancel: () => {} }) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.set(MORE)
    r.change()
    await vi.waitFor(() => expect(r.questions).toHaveLength(1))
    const EVEN_MORE: Asks = { permissions: ['projects.read', 'jobs.create', 'jobs.run'], capabilities: [], trust: 'trusted' }
    r.set(EVEN_MORE)
    r.change()
    await new Promise((res) => setTimeout(res, 30))
    expect(r.questions).toHaveLength(1)
    yes(true)
    await vi.waitFor(() => expect(r.questions).toHaveLength(2))
    expect(r.questions[1]).toEqual(EVEN_MORE)
    // Nothing was installed for the folder as it was first asked about: it changed before the install
    expect(r.installs()).toHaveLength(1)
    r.stop()
    await r.done
  })

  it('refuses to start over an install it did not make, naming where it came from and plugins remove', async () => {
    const r = devRun({ got: { status: 200, body: { id: 'p', version: '1.0.0', source: { kind: 'catalog', id: 'p', version: '1.0.0', sha256: 'a'.repeat(64), url: 'https://x.invalid/p.tgz' } } } })
    const result = await r.done
    expect(result).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: expect.stringMatching(/catalog[\s\S]*astera plugins remove --id p[\s\S]*settings and secrets/) } })
    expect(r.installs()).toEqual([])
    expect(r.calls.some((c) => c.cmd === 'plugins-remove')).toBe(false)
  })

  it('replaces a dev install left behind', async () => {
    const r = devRun({ got: { status: 200, body: { id: 'p', version: '0.1.0', dev: true, source: { kind: 'folder', path: '/w/p' } } } })
    await vi.waitFor(() => expect(r.kinds()).toEqual(['installed', 'watching']))
    r.stop()
    expect(await r.done).toEqual({ ok: true })
  })

  it('unregisters with keepData when stopped, and every install it made carries dev', async () => {
    const r = devRun()
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.stop()
    expect(await r.done).toEqual({ ok: true })
    expect(r.calls.at(-1)).toEqual({ cmd: 'plugins-remove', args: { id: 'p', keepData: true } })
    expect(r.events.at(-1)).toEqual({ event: 'unregistered', keptData: true })
    expect(r.installs().every((c) => c.args.dev === true)).toBe(true)
  })

  it('stopping while the question is open cancels it and still unregisters', async () => {
    const cancel = vi.fn()
    const r = devRun({ answer: () => ({ answer: new Promise<boolean | null>(() => {}), cancel }) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.set(MORE)
    r.change()
    await vi.waitFor(() => expect(r.questions).toHaveLength(1))
    r.stop()
    expect(await r.done).toEqual({ ok: true })
    expect(cancel).toHaveBeenCalled()
    expect(r.calls.at(-1)?.cmd).toBe('plugins-remove')
  })

  it('says the install is still there, and how to remove it, when the Host does not answer the unregister', async () => {
    const r = devRun({ remove: () => new Promise<Call>(() => {}), unregisterMs: 30 })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.stop()
    expect(await r.done).toEqual({ ok: true })
    expect(r.events.at(-1)).toMatchObject({ event: 'unregisterFailed', message: expect.stringContaining('astera plugins remove --id p') })
  })

  // Final review minor: a Host that refuses because the install is not dev's says so, and dev does not advise removing an
  // install someone made on purpose
  it('says the install is left as it is, in the Host\'s words, when the Host refuses the unregister', async () => {
    const r = devRun({ remove: async () => ({ status: 409, body: { error: 'p was not installed by astera plugins dev, so it is left as it is' } }) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.stop()
    await r.done
    expect(r.events.at(-1)).toEqual({ event: 'unregisterFailed', message: 'p was not installed by astera plugins dev, so it is left as it is' })
  })
  // Final review I2: a stop while a round is running waits for it, and a stopped round installs nothing, so a save just
  // before Ctrl+C is not installed again after the removal
  it('installs nothing after it stops, even when a round was running', async () => {
    let release: () => void = () => {}
    let held = false
    const r = devRun({
      check: () =>
        held
          ? new Promise((res) => (release = () => res({ plugin: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted' }, problems: [], warnings: [] })))
          : Promise.resolve({ plugin: { id: 'p', name: 'p', version: '0.1.0', trust: 'trusted' }, problems: [], warnings: [] })
    })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    held = true
    r.change()
    await new Promise((res) => setTimeout(res, 30))
    r.stop()
    release()
    expect(await r.done).toEqual({ ok: true })
    const order = r.calls.map((c) => c.cmd)
    expect(order.slice(order.indexOf('plugins-remove'))).toEqual(['plugins-remove'])
    expect(r.installs()).toHaveLength(1)
  })

  // Final review I3: a Host from before dev installs ignores keepData and would delete the settings and secrets
  it('leaves its install in place when the Host does not mark dev installs, saying so', async () => {
    const r = devRun({ oldHost: true })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    r.stop()
    expect(await r.done).toEqual({ ok: true })
    expect(r.calls.some((c) => c.cmd === 'plugins-remove')).toBe(false)
    expect(r.events.at(-1)).toMatchObject({ event: 'unregisterFailed', message: expect.stringMatching(/does not know[\s\S]*astera plugins remove --id p/) })
  })

  // Final review minor: a removal the Host answers as already gone is no failure, and a refusal is said once
  it('says the install was already gone, and a refusal in the Host\'s words alone', async () => {
    const gone = devRun({ remove: async () => ({ status: 404, body: { error: 'no plugin p is installed' } }) })
    await vi.waitFor(() => expect(gone.kinds()).toContain('watching'))
    gone.stop()
    await gone.done
    expect(gone.events.at(-1)).toEqual({ event: 'unregistered', keptData: false })
    // Another refusal keeps the Host's words and names the removal once
    const refused = devRun({ remove: async () => ({ status: 500, body: { error: 'the registry could not be written; remove it with astera plugins remove --id p' } }) })
    await vi.waitFor(() => expect(refused.kinds()).toContain('watching'))
    refused.stop()
    await refused.done
    const message = (refused.events.at(-1) as { message: string }).message
    expect(message.match(/astera plugins remove --id p/g)).toHaveLength(1)
  })

  // Final review minor: a renamed package is another plugin, which dev neither checked nor will remove
  it('does not install a folder that now holds another plugin id', async () => {
    let id = 'p'
    const r = devRun({ manifestIdOf: () => id })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    id = 'q'
    r.change()
    await vi.waitFor(() => expect(r.kinds()).toContain('failed'))
    expect(r.events.at(-1)).toMatchObject({ event: 'failed', message: expect.stringMatching(/now holds q[\s\S]*not p/) })
    expect(r.installs()).toHaveLength(1)
    r.stop()
    await r.done
  })

  // Final review minor: an install made some other way while dev ran is not written over by the next save
  it('does not write over an install of its id that was made some other way while it ran', async () => {
    let later = false
    const r = devRun({ gotLater: () => (later ? { status: 200, body: { id: 'p', version: '0.2.0', source: { kind: 'npm', spec: 'p', version: '0.2.0' } } } : undefined) })
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    later = true
    r.change()
    await vi.waitFor(() => expect(r.kinds()).toContain('failed'))
    expect(r.events.at(-1)).toMatchObject({ event: 'failed', message: expect.stringMatching(/npm/) })
    expect(r.installs()).toHaveLength(1)
    r.stop()
    await r.done
  })
  // The person's choice (2026-12-03): dev holds its install by a connection to the Host, so however dev ends the Host
  // removes it; a clean stop removes it first and then lets the connection go
  it('holds its install by a connection after the first install, and lets it go after its own removal', async () => {
    const r = devRun()
    await vi.waitFor(() => expect(r.kinds()).toContain('watching'))
    expect(r.holds).toEqual(['hold p'])
    r.stop()
    await r.done
    expect(r.holds).toEqual(['hold p', 'release'])
    expect(r.order.indexOf('plugins-remove')).toBeLessThan(r.order.indexOf('release'))
  })

  // The person's choice (2026-12-03): an install from the very folder dev watches (what the dev before PE-B part 3 left)
  // is dev's own: taken over, not refused
  it('takes over a folder install from the folder it watches, and still refuses one from another folder', async () => {
    const own = devRun({ got: { status: 200, body: { id: 'p', version: '0.1.0', source: { kind: 'folder', path: path.resolve('/w', '/w/p') } } } })
    await vi.waitFor(() => expect(own.kinds()).toEqual(['installed', 'watching']))
    own.stop()
    expect(await own.done).toEqual({ ok: true })
    const other = devRun({ got: { status: 200, body: { id: 'p', version: '0.1.0', source: { kind: 'folder', path: path.resolve('/w', '/elsewhere/p') } } } })
    expect(await other.done).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: expect.stringMatching(/elsewhere/) } })
  })
})

describe('devEventLine, PE-B part 3', () => {
  it('says what changed, the answer, and what stopping did', () => {
    expect(devEventLine({ event: 'needsApproval', asks: { permissions: ['jobs.create', 'projects.read'], capabilities: ['job-source'], trust: 'trusted' }, added: ['jobs.create', 'the job-source capability'], removed: ['workspace.read'] })).toBe(
      'the folder now asks for something other than what you approved: adds jobs.create, the job-source capability; drops workspace.read'
    )
    expect(devEventLine({ event: 'needsApproval', asks: { permissions: [], capabilities: [], trust: 'restricted-ui' }, added: [], removed: [], trust: { from: 'trusted', to: 'restricted-ui' } })).toBe(
      'the folder now asks for something other than what you approved: changes from trusted code to restricted UI'
    )
    expect(devEventLine({ event: 'approved', asks: { permissions: ['jobs.create'], capabilities: [], trust: 'trusted' } })).toBe('approved: installing with jobs.create as trusted code')
    expect(devEventLine({ event: 'asking', prompt: 'Install with these? [y/N]' })).toBe('Install with these? [y/N]')
    expect(devEventLine({ event: 'declined' })).toBe('not installed: dev keeps watching, and installs again once the folder asks only for what you approved')
    expect(devEventLine({ event: 'notAsked' })).toBe('not installed: there is no console to ask in; stop dev and run it again to approve that')
    expect(devEventLine({ event: 'unregistered', keptData: true })).toBe('stopped: the install is removed, its settings and secrets kept for the next plugins dev')
    expect(devEventLine({ event: 'unregisterFailed', message: 'the Host did not answer within 10 s; remove it with astera plugins remove --id p' })).toBe(
      'stopped, but the install is still there: the Host did not answer within 10 s; remove it with astera plugins remove --id p'
    )
  })
})
