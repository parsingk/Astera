import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answerRemote, cliReachesRuntime, trailingRuntimeError, type RemoteDeps } from './remote'
import { USAGE } from '../core/orchestration/cliUsage'
import { nextStepsFor } from '../core/orchestration/cliOutput'
import { controllerRegistry } from './runtimes'
import { RemoteError } from '../core/remote/client'
import type { RemoteLink, RemoteTarget } from '../core/remote/link'
import type { HelloFrame } from '../core/remote/frames'
import { factsOf } from '../core/runtimes/registry'
import { askCallerSandboxed } from './callerSandboxed'
import type { connectHost } from '../core/host/connect'

const FP = 'F'.repeat(43)
let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remote-cli-'))
  const reg = await controllerRegistry(dir)
  await reg.add({ runtimeId: 'rt_a', name: 'Office', address: '10.0.0.2', port: 47831, fingerprint: FP, permission: 'full-control', createdAt: 'x', lastSeenAt: null }, 'tok-a')
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

/** A link that records what it was asked and answers through `answer`. */
function deps(answer: (cmd: string, args: Record<string, unknown>, o?: { request?: string }) => Awaited<ReturnType<RemoteLink['call']>> = () => ({ status: 200, body: [] })) {
  const calls: Array<{ cmd: string; args: Record<string, unknown>; o?: { request?: string; retry?: true; timeoutMs?: number } }> = []
  const targets: RemoteTarget[] = []
  let registryReads = 0
  const d: RemoteDeps = {
    registry: async () => {
      registryReads++
      return controllerRegistry(dir)
    },
    link: (t) => {
      targets.push(t)
      return {
        hello: () => null,
        call: async (cmd, args, o) => {
          calls.push({ cmd, args, ...(o ? { o } : {}) })
          return answer(cmd, args, o)
        },
        subscribe: () => () => {}, close: () => {}
      }
    }
  }
  return { d, calls, targets, registryReads: () => registryReads }
}

const ask = (cmd: string, args: Record<string, unknown>, d: RemoteDeps, runtime = 'rt_a', agent = false) =>
  answerRemote({ cmd, args, runtime, request: 'req-1', profileDir: dir, mode: 'json', write: () => {}, version: '1.4.8', agent, deps: d })

describe('answerRemote (remote runtime design §2.8, X1-14)', () => {
  it('refuses a command with no remote form before it reads anything here', async () => {
    const h = deps()
    for (const cmd of ['host-start', 'skills-list', 'mcp-status', 'projects-add', 'runtime-pair', 'version', 'browser-js']) {
      const r = await ask(cmd, {}, h.d)
      expect(r, cmd).toMatchObject({ error: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    }
    expect(h.registryReads()).toBe(0)
    expect(h.calls).toEqual([])
  })

  // Headless runtime design §6: `astera --runtime r tasks result` reaches the Runtime
  it('sends tasks result to the Runtime', async () => {
    const h = deps(() => ({ status: 200, body: { task: 'tA' } }))
    expect(await ask('tasks-result', { task: 'tA' }, h.d)).not.toMatchObject({ error: expect.anything() })
    expect(h.calls.map((c) => c.cmd)).toEqual(['tasks-result'])
  })

  it('a remote jobs create needs --cwd, and sends it as typed', async () => {
    const h = deps(() => ({ status: 200, body: { id: 'job_1' } }))
    expect(await ask('jobs-create', { objective: 'o' }, h.d)).toMatchObject({ error: { code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/--cwd/) } })
    expect(h.calls).toEqual([])
    await ask('jobs-create', { objective: 'o', cwd: 'relative/dir' }, h.d)
    expect(h.calls[0].args).toEqual({ objective: 'o', cwd: 'relative/dir' })
  })

  it('reaches the named Runtime with its stored token, by id or by name', async () => {
    const h = deps()
    await ask('jobs-list', {}, h.d, 'office')
    expect(h.targets[0]).toEqual({ runtimeId: 'rt_a', address: '10.0.0.2', port: 47831, fingerprint: FP, token: 'tok-a' })
  })

  // Phase 3 minor (design §4.5): a call that reached the Runtime records when, at most once a minute.
  it('records lastSeenAt on a call that reached the Runtime, and not on one that did not', async () => {
    await ask('jobs-list', {}, deps(() => new RemoteError('RUNTIME_OFFLINE', 'down')).d)
    expect((await (await controllerRegistry(dir)).list())[0].lastSeenAt).toBeNull()
    await ask('jobs-list', {}, deps().d)
    const seen = (await (await controllerRegistry(dir)).list())[0].lastSeenAt
    expect(seen).not.toBeNull()
    await ask('jobs-list', {}, deps().d)
    expect((await (await controllerRegistry(dir)).list())[0].lastSeenAt).toBe(seen)
  })
  // Remote governance design §4.1: the sign-in hello is kept as the Runtime's facts, before the command answers.
  it("the link's hello is kept as the Runtime's facts", async () => {
    const hello: HelloFrame = {
      t: 'hello', runtimeId: 'rt_a', displayName: 'Office', asteraVersion: '1.5.0', hostProtocol: 4, gatewayProtocol: 1, bootId: 'b1',
      platform: 'linux', pathStyle: 'posix', permission: 'full-control', capabilities: ['pty.seq']
    }
    const d: RemoteDeps = {
      registry: () => controllerRegistry(dir),
      link: (_t, o) => ({
        hello: () => hello,
        call: async () => (o?.onHello?.(hello), { status: 200, body: [] }),
        subscribe: () => () => {},
        close: () => {}
      })
    }
    await ask('jobs-list', {}, d)
    expect((await (await controllerRegistry(dir)).list())[0].facts).toMatchObject({ asteraVersion: '1.5.0', platform: 'linux', hostProtocol: 4, capabilities: ['pty.seq'] })
  })
  // Task 4 review: noteFacts takes the store's cross-process lock, which a busy profile holds for up to 5 s. Facts the
  // profile already holds (in any capability order) are not written, so a command does not wait on that lock.
  it('facts the profile already holds cause no noteFacts call', async () => {
    const hello: HelloFrame = {
      t: 'hello', runtimeId: 'rt_a', displayName: 'Office', asteraVersion: '1.5.0', hostProtocol: 4, gatewayProtocol: 1, bootId: 'b1',
      platform: 'linux', pathStyle: 'posix', permission: 'full-control', capabilities: ['pty.seq', 'pty.checkpoint']
    }
    await (await controllerRegistry(dir)).noteFacts('rt_a', factsOf({ ...hello, capabilities: ['pty.checkpoint', 'pty.seq'] }, 'earlier'))
    let notes = 0
    const d: RemoteDeps = {
      registry: async () => {
        const r = await controllerRegistry(dir)
        return { ...r, noteFacts: (id, f) => (notes++, r.noteFacts(id, f)) }
      },
      link: (_t, o) => ({
        hello: () => hello,
        call: async () => (o?.onHello?.(hello), { status: 200, body: [] }),
        subscribe: () => () => {},
        close: () => {}
      })
    }
    await ask('jobs-list', {}, d)
    expect(notes).toBe(0)
    await ask('jobs-list', {}, { ...d, link: (t, o) => d.link(t, { onHello: (h) => o?.onHello?.({ ...h, asteraVersion: '1.5.1' }) }) })
    expect(notes).toBe(1)
  })
  // Remote governance design §7.1: the Runtime reads a CLI as a person only when it says it is not in an agent session.
  it('answerRemote sends agent true from inside a session and false from a person’s shell', async () => {
    const clients: unknown[] = []
    const d: RemoteDeps = {
      registry: () => controllerRegistry(dir),
      link: (_t, o) => (clients.push(o?.client), { hello: () => null, call: async () => ({ status: 200, body: [] }), subscribe: () => () => {}, close: () => {} })
    }
    await ask('jobs-list', {}, d, 'rt_a', true)
    await ask('jobs-list', {}, d, 'rt_a', false)
    expect(clients).toEqual([
      { name: 'astera cli', version: '1.4.8', surface: 'cli', agent: true },
      { name: 'astera cli', version: '1.4.8', surface: 'cli', agent: false }
    ])
  })
  // Remote governance design §7.4: a sandboxed session only reads a Runtime.
  it("a sandboxed session's jobs create to a Runtime is refused before any link opens", async () => {
    const h = deps()
    let linked = 0
    const d: RemoteDeps = { ...h.d, link: (t, o) => (linked++, h.d.link(t, o)), callerSandboxed: async () => true }
    const r = await ask('jobs-create', { objective: 'o', cwd: '/srv/repo' }, d, 'rt_a', true)
    expect(r).toEqual({
      error: {
        code: 'PERMISSION_DENIED',
        message: 'a sandboxed session can only read another computer: jobs create changes work there, so it was not sent (if this shell is not an agent session, unset ASTERA_SESSION)'
      }
    })
    expect(linked).toBe(0)
    expect(h.calls).toEqual([])
  })
  // Remote files design: a sandboxed session reads no Runtime file either; its sandbox decides what it reaches
  it("a sandboxed session's files read to a Runtime is refused before the registry is read", async () => {
    const h = deps()
    let registry = 0
    const d: RemoteDeps = { ...h.d, registry: () => (registry++, h.d.registry()), callerSandboxed: async () => true }
    const r = await ask('files-read', { root: 'web', path: 'a.ts' }, d, 'rt_a', true)
    expect(r).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect((r as { error: { message: string } }).error.message).toContain('files read')
    expect(registry).toBe(0)
    expect(h.calls).toEqual([])
  })
  it('an unsandboxed files read is sent with no request id, and a files write with one', async () => {
    const h = deps(() => ({ status: 200, body: {} }))
    const d: RemoteDeps = { ...h.d, callerSandboxed: async () => false }
    await ask('files-read', { root: 'web', path: 'a.ts' }, d, 'rt_a', false)
    await ask('files-write', { root: 'web', path: 'a.ts', text: 'x', create: true }, d, 'rt_a', false)
    expect(h.calls.map((c) => [c.cmd, c.o?.request])).toEqual([
      ['files-read', undefined],
      ['files-write', 'req-1']
    ])
  })
  // Remote files design ruling: a call too large for one frame is refused before it is written, as a bad argument
  it('a call too large for one frame is INVALID_ARGUMENTS naming REMOTE_CALL_TOO_LARGE', async () => {
    const h = deps(() => new RemoteError('REMOTE_CALL_TOO_LARGE', 'this call is larger than one frame', { unsent: true }))
    const r = await ask('files-write', { root: 'web', path: 'a.ts', text: 'x', create: true }, h.d, 'rt_a', false)
    expect(r).toMatchObject({ error: { code: 'INVALID_ARGUMENTS', details: { code: 'REMOTE_CALL_TOO_LARGE', runtime: 'rt_a' } } })
  })
  it('its jobs list is sent', async () => {
    const h = deps()
    let asked = 0
    await ask('jobs-list', {}, { ...h.d, callerSandboxed: async () => (asked++, true) }, 'rt_a', true)
    expect(h.calls.map((c) => c.cmd)).toEqual(['jobs-list'])
    // A read does not ask at all: nothing it could answer would refuse it.
    expect(asked).toBe(0)
  })
  // Ruling R13-4: only the MCP server reads a missing session as unknown; the CLI's person's shell stays unrestricted.
  it('the CLI with no session env stays unrestricted, and asks no Host', async () => {
    const h = deps(() => ({ status: 200, body: { id: 'job_1' } }))
    let connects = 0
    const connect = (async () => (connects++, { error: 'unreachable' as const })) as unknown as typeof connectHost
    const callerSandboxed = () => askCallerSandboxed({ env: { PATH: '/usr/bin' }, platform: process.platform, home: os.homedir(), version: '1.4.8', connect })
    expect(await ask('jobs-create', { objective: 'o', cwd: '/srv/repo' }, { ...h.d, callerSandboxed }, 'rt_a', false)).toEqual({ status: 200, body: { id: 'job_1' } })
    expect(connects).toBe(0)
  })
  it('with no callerSandboxed dep, nothing is asked', async () => {
    const h = deps(() => ({ status: 200, body: { id: 'job_1' } }))
    expect(await ask('jobs-create', { objective: 'o', cwd: '/srv/repo' }, h.d, 'rt_a', true)).toEqual({ status: 200, body: { id: 'job_1' } })
    expect(h.calls.map((c) => c.cmd)).toEqual(['jobs-create'])
  })
  it('an unknown Runtime is RUNTIME_NOT_FOUND', async () => {
    expect(await ask('jobs-list', {}, deps().d, 'nope')).toMatchObject({ error: { code: 'RUNTIME_NOT_FOUND' } })
  })

  it('a change carries the request id, a read carries none', async () => {
    const h = deps(() => ({ status: 200, body: {} }))
    await ask('jobs-run', { id: 'job_1' }, h.d)
    await ask('jobs-list', {}, h.d)
    expect(h.calls.map((c) => c.o?.request)).toEqual(['req-1', undefined])
  })

  it('outcome unknown carries the request id and the line that lists the newest Jobs', async () => {
    const h = deps(() => new RemoteError('RUNTIME_OUTCOME_UNKNOWN', 'the answer was lost'))
    const r = await ask('jobs-run', { id: 'job_1' }, h.d)
    expect(r).toMatchObject({ error: { code: 'RUNTIME_OUTCOME_UNKNOWN', details: { runtime: 'rt_a', requestId: 'req-1' } } })
  })

  it('an unreachable Runtime is RUNTIME_OFFLINE, and nothing is written in this profile', async () => {
    const before = (await fs.readdir(dir)).sort()
    const h = deps(() => new RemoteError('RUNTIME_OFFLINE', 'connect ECONNREFUSED'))
    expect(await ask('send', { type: 'worker_done', taskId: 't', dispatchId: 'd', outcome: 'succeeded' }, h.d)).toMatchObject({
      error: { code: 'RUNTIME_CAPABILITY_MISSING' }
    })
    expect(await ask('jobs-list', {}, h.d)).toMatchObject({ error: { code: 'RUNTIME_OFFLINE' } })
    expect((await fs.readdir(dir)).sort()).toEqual(before)
  })

  // Final review I2: a Runtime's refusal names that Runtime, so its next steps point there, not at this machine.
  it("a Runtime's refusal keeps its code and names the Runtime", async () => {
    const h = deps(() => ({ status: 403, body: { error: 'needs full control', code: 'RUNTIME_PERMISSION_DENIED' } }))
    expect(await ask('runs-stop', { id: 'run_1' }, h.d)).toEqual({ error: { code: 'RUNTIME_PERMISSION_DENIED', message: 'needs full control', details: { runtime: 'rt_a' } } })
  })
  it('a retry that finds the first attempt still running points at requests show on that Runtime', async () => {
    const h = deps(() => ({ status: 409, body: { error: 'request req-1 is already running', requestId: 'req-1' } }))
    const r = (await ask('jobs-run', { id: 'job_1' }, h.d)) as { error: { code: string; details: Record<string, unknown> } }
    expect(r.error).toMatchObject({ code: 'CONFLICT', details: { requestId: 'req-1', runtime: 'rt_a' } })
    expect(nextStepsFor({ code: 'CONFLICT', cmd: 'jobs-run', details: r.error.details })).toEqual(['astera --runtime rt_a requests show --id req-1'])
  })
  it("the Runtime's own outcome unknown reads like the link's: request id, runtime, and the list to check", async () => {
    const h = deps(() => ({ status: 409, body: { error: 'no receipt for req-1; list what it changed', code: 'RUNTIME_OUTCOME_UNKNOWN', retry: 'outcome-unknown' } }))
    const r = (await ask('jobs-run', { id: 'job_1' }, h.d)) as { error: { code: string; message: string; details: Record<string, unknown> } }
    expect(r.error.code).toBe('RUNTIME_OUTCOME_UNKNOWN')
    // and the command that asks that Runtime about the id (R3 final review I2)
    expect(r.error.details).toEqual({ runtime: 'rt_a', requestId: 'req-1', queryCommand: 'astera --runtime rt_a requests show --id req-1' })
    expect(r.error.message).toMatch(/newest Jobs on this runtime/)
  })
  // Final review I5: run-create is jobs create under its old name, with the same Host-side default folder.
  it('a remote run-create needs --cwd too', async () => {
    const h = deps()
    expect(await ask('run-create', { objective: 'o' }, h.d)).toMatchObject({ error: { code: 'INVALID_ARGUMENTS' } })
    expect(h.calls).toEqual([])
  })

  it('runs follow is the same loop of calls, over the link', async () => {
    let n = 0
    const h = deps(() => {
      n++
      return n === 1
        ? { status: 200, body: { events: [{ at: '2026-10-08T00:00:00.000Z', text: 'started' }], ending: null } }
        : { status: 200, body: { events: [{ at: '2026-10-08T00:00:00.000Z', text: 'started' }], ending: { state: 'completed' } } }
    })
    const lines: string[] = []
    const r = await answerRemote({ cmd: 'runs-follow', args: { id: 'run_1' }, runtime: 'rt_a', request: 'req-1', profileDir: dir, mode: 'json', write: (l) => lines.push(l), version: '1.4.8', agent: false, deps: h.d })
    expect(r).toMatchObject({ status: 200, body: { state: 'completed' } })
    expect(h.calls.every((c) => c.cmd === 'runs-follow' && c.o?.request === undefined)).toBe(true)
  })
})

// Final review I4: a command not in the public table takes any flag, so --runtime after it would be dropped into args
// and the command would run on this machine.
describe('trailingRuntimeError', () => {
  it('refuses --runtime after the command, for every command', () => {
    expect(trailingRuntimeError({ runtime: 'office' })).toMatch(/before the command/)
    expect(trailingRuntimeError({ run: 'r1' })).toBeNull()
  })
})

// Phase 4 review M6: run.ts imports remote.ts, so remote.ts must not import run.ts back.
describe('the module graph', () => {
  it('remote.ts does not import run.ts', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./remote.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/from '\.\/run'/)
  })
  // Phase 4 review M4: a local-only command is refused before stdin is read, so a terminal does not block for EOF first.
  it('run.ts refuses a local-only --runtime command before it reads stdin', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./run.ts', import.meta.url), 'utf8')
    const refusal = src.indexOf('!cliReachesRuntime(parsed.cmd)')
    expect(refusal).toBeGreaterThan(0)
    expect(refusal).toBeLessThan(src.indexOf('await readStdin()'))
  })
  // Headless runtime design §2: `settings` is a person's change on this machine's own profile, never another's.
  it('run.ts refuses settings with --runtime before its branch reads the profile', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./run.ts', import.meta.url), 'utf8')
    const branch = src.indexOf("parsed.cmd.startsWith('settings-')")
    expect(branch).toBeGreaterThan(0)
    expect(src.indexOf('!cliReachesRuntime(parsed.cmd)')).toBeLessThan(branch)
  })
})

// Remote logs and diagnosis, final review I1: the Host's own `runtime-logs`, `runtime-diagnose` and `runtime-update` are
// offered to a controller, and the CLI's commands of the same names answer for this computer: with `--runtime box` they gave
// this computer's logs as box's
describe('cliReachesRuntime', () => {
  it("is false for every `runtime` command, whatever the Host offers a controller by that name", () => {
    const named = Object.keys(USAGE).filter((c) => c.startsWith('runtime-'))
    expect(named).toEqual(expect.arrayContaining(['runtime-logs', 'runtime-diagnose', 'runtime-update', 'runtime-status', 'runtime-pair']))
    for (const cmd of named) expect(cliReachesRuntime(cmd), cmd).toBe(false)
  })
  it('is true for what a Runtime answers, and false for what works here only', () => {
    for (const cmd of ['jobs-list', 'runs-wait', 'files-read']) expect(cliReachesRuntime(cmd), cmd).toBe(true)
    for (const cmd of ['host-status', 'settings-get', 'plugins-configure', 'plugins-dev', 'ext-list', 'mcp-status', 'agents-capabilities']) expect(cliReachesRuntime(cmd), cmd).toBe(false)
  })
  it('a call for one is refused before anything is read here', async () => {
    const h = deps()
    expect(await ask('runtime-logs', {}, h.d)).toMatchObject({ error: { code: 'RUNTIME_CAPABILITY_MISSING', message: 'runtime logs works on this machine only; it has no --runtime form' } })
    expect(h.registryReads()).toBe(0)
  })
})

describe('an SSH Runtime (managed SSH design §4)', () => {
  it("--runtime opens an SSH profile's link with its route", async () => {
    await (await controllerRegistry(dir)).add({ runtimeId: 'rt_s', name: 'build-box', address: '127.0.0.1', port: 47831, fingerprint: FP, permission: 'full-control', createdAt: 'x', lastSeenAt: null, ssh: { destination: 'build-box', remoteCommand: '/opt/a' } }, 'tok-s')
    const h = deps()
    await ask('jobs-list', {}, h.d, 'build-box')
    expect(h.targets).toHaveLength(1)
    expect(h.targets[0].ssh).toEqual({ destination: 'build-box', remoteCommand: '/opt/a', knownHostsFile: path.join(dir, 'runtimes', 'ssh_known_hosts') })
  })
})

describe('an SSH failure through --runtime (managed SSH design §5)', () => {
  it('an SSH failure reaches the envelope with its reason', async () => {
    const h = deps(() => new RemoteError('RUNTIME_AUTH_FAILED', 'build-box refused the SSH login', { reason: 'ssh-auth' }))
    const r = await ask('jobs-list', {}, h.d)
    expect(r).toMatchObject({ error: { code: 'RUNTIME_AUTH_FAILED', details: { runtime: 'rt_a', reason: 'ssh-auth' } } })
  })
})

describe('a sandboxed session and an SSH Runtime (managed SSH design §4a)', () => {
  it('a sandboxed session reading an SSH Runtime is refused before ssh runs', async () => {
    await (await controllerRegistry(dir)).add({ runtimeId: 'rt_s', name: 'build-box', address: '127.0.0.1', port: 47831, fingerprint: FP, permission: 'full-control', createdAt: 'x', lastSeenAt: null, ssh: { destination: 'build-box' } }, 'tok-s')
    const h = deps()
    let asked = 0
    const r = await ask('jobs-list', {}, { ...h.d, callerSandboxed: async () => (asked++, true) }, 'build-box')
    expect(r).toMatchObject({ error: { code: 'RUNTIME_PERMISSION_DENIED', details: { runtime: 'rt_s', reason: 'sandboxed' } } })
    expect((r as { error: { message: string } }).error.message).toMatch(/SSH/)
    expect(h.targets).toEqual([])
    expect(asked).toBe(1)
  })
  it('a sandboxed session still reads a direct Runtime, and an unsandboxed one an SSH Runtime', async () => {
    await (await controllerRegistry(dir)).add({ runtimeId: 'rt_s', name: 'build-box', address: '127.0.0.1', port: 47831, fingerprint: FP, permission: 'full-control', createdAt: 'x', lastSeenAt: null, ssh: { destination: 'build-box' } }, 'tok-s')
    const h = deps()
    expect(await ask('jobs-list', {}, { ...h.d, callerSandboxed: async () => true })).not.toHaveProperty('error')
    expect(await ask('jobs-list', {}, { ...h.d, callerSandboxed: async () => false }, 'build-box')).not.toHaveProperty('error')
    expect(h.targets.map((t) => t.runtimeId)).toEqual(['rt_a', 'rt_s'])
  })
})

// R3 gap 3: `--retry` on a change to a paired Runtime rides the link as a retry
describe('answerRemote and --retry', () => {
  it('a change marked as a retry is sent as one', async () => {
    const h = deps(() => ({ status: 200, body: { id: 'job_1' } }))
    await answerRemote({ cmd: 'jobs-create', args: { objective: 'x', cwd: '/srv/p' }, runtime: 'rt_a', request: 'req-1', retry: true, profileDir: dir, mode: 'json', write: () => {}, version: '1.4.8', agent: false, deps: h.d })
    expect(h.calls.find((c) => c.cmd === 'jobs-create')?.o).toMatchObject({ request: 'req-1', retry: true })
  })
})

// Remote status design §7.8: a Runtime this computer disconnected from is not dialled by a command either
describe('--runtime and a disconnected Runtime', () => {
  const MESSAGE = 'Office is disconnected on this computer. Reconnect it with "astera runtimes reconnect --id rt_a", or with Reconnect in the app\'s Settings.'
  it('a read and a change are refused with the code and how to reconnect, before any link opens', async () => {
    await (await controllerRegistry(dir)).setDisconnected('rt_a', true)
    const h = deps()
    for (const [cmd, args] of [['jobs-list', {}], ['jobs-run', { id: 'j1' }], ['runs-follow', { id: 'r1' }]] as const) {
      const r = await ask(cmd, args, h.d, 'Office')
      expect(r, cmd).toEqual({ error: { code: 'RUNTIME_DISCONNECTED', message: MESSAGE, details: { runtime: 'rt_a' } } })
    }
    expect(h.targets).toEqual([])
    expect(h.calls).toEqual([])
    // The step names the Runtime the refusal carries
    expect(nextStepsFor({ code: 'RUNTIME_DISCONNECTED', cmd: 'jobs-list', details: { runtime: 'rt_a' } })).toEqual(['astera runtimes reconnect --id rt_a'])
  })
  // Final review M3: a command already running when the person disconnects (`jobs wait`, `runs follow`) loses its
  // connection and would dial again; its link is given the check to ask before every dial
  it('hands the link a check that refuses a dial once this computer has disconnected', async () => {
    const h = deps()
    let mayDial: (() => Promise<unknown>) | undefined
    await ask('jobs-list', {}, { ...h.d, link: (t, o) => ((mayDial = o?.mayDial), h.d.link(t, o)) })
    expect(await mayDial?.()).toBeNull()
    await (await controllerRegistry(dir)).setDisconnected('rt_a', true)
    expect(await mayDial?.()).toMatchObject({ code: 'RUNTIME_DISCONNECTED', message: MESSAGE })
    await (await controllerRegistry(dir)).setDisconnected('rt_a', false)
    expect(await mayDial?.()).toBeNull()
  })
  it('once reconnected the same command is sent', async () => {
    const reg = await controllerRegistry(dir)
    await reg.setDisconnected('rt_a', true)
    await reg.setDisconnected('rt_a', false)
    const h = deps()
    expect(await ask('jobs-list', {}, h.d)).toMatchObject({ status: 200 })
    expect(h.calls.map((c) => c.cmd)).toEqual(['jobs-list'])
  })
})
