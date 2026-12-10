// The Host's agent terminal manager (S5b Task 4): Antigravity and OpenCode registrations opened as terminal sessions in a
// Host pty. Most tests hand it a fake pty registry; one spawns the fake TUI (agentTerminals/__fixtures__/fakeTui.mjs) in a
// real pty through the real Host registry. No test runs agy or opencode: the version check and the command lookup are
// stubbed, so a registration keeps the preset's own command and is never looked up on PATH.
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as pty from 'node-pty'
import { removeFixture, waitPidsGone } from '../core/testFixtures'
import { AGENT_TERMINAL_ID } from '../core/agentTerminals/ids'
import { AGY_CAPTURE_SCRIPT } from '../core/agentTerminals/launch'
import { OPENCODE_STATUS_PLUGIN } from '../core/agentTerminals/opencodePlugin'
import { readAgentTerminalRegistry } from '../core/agentTerminals/registry'
import { captureCommand } from '../core/sessions/statusline'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import type { PtyMeta, PtyOpenOptions } from '../core/host/protocol'
import { PtyRegistry } from './registry'
import { createAgentTerminals, type AgentTerminalDeps } from './agentTerminals'

const FAKE_TUI = fileURLToPath(new URL('../core/agentTerminals/__fixtures__/fakeTui.mjs', import.meta.url))
const AT = new Date('2026-12-10T09:00:00.000Z')

const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const OPENCODE: ExternalReviewer = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const COPILOT: ExternalReviewer = { id: 'ext_0000c0b1', name: 'Copilot CLI', command: 'copilot', args: ['--acp'], preset: 'copilot' }

const roots: string[] = []
const pids: number[] = []
afterEach(async () => {
  await waitPidsGone(pids.splice(0))
  for (const r of roots.splice(0)) await removeFixture(r)
})

/** A temp root with a profile and a work folder; `name` may hold a space and Hangul. */
function folders(profileName = 'profile', workName = 'work') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-agt-'))
  roots.push(root)
  const profileDir = path.join(root, profileName)
  const cwd = path.join(root, workName)
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  return { root, profileDir, cwd }
}

type Opened = { id: string; file: string; args: string[] | string; opts: PtyOpenOptions; meta?: PtyMeta }

/** The registry members the manager uses, recording each open; `refuse` makes every open fail as a spawn that threw. */
function fakePtys(o: { refuse?: string } = {}) {
  const opened: Opened[] = []
  const killed: string[] = []
  const exitCbs = new Set<(id: string, code: number) => void>()
  return {
    opened,
    killed,
    open: (a: Opened) => {
      opened.push(a)
      return o.refuse !== undefined ? { ok: false as const, error: o.refuse } : { ok: true as const, pid: 4321 }
    },
    onExit: (cb: (id: string, code: number) => void) => {
      exitCbs.add(cb)
      return () => exitCbs.delete(cb)
    },
    kill: (id: string) => {
      killed.push(id)
    },
    exit: (id: string, code = 0) => {
      for (const cb of exitCbs) cb(id, code)
    }
  }
}

/** The manager as the Host builds it, its version check and command lookup stubbed, over `agents`. */
function managerOf(profileDir: string, agents: ExternalReviewer[], over: Partial<AgentTerminalDeps> = {}) {
  const ptys = fakePtys()
  const asked: Array<{ command: string; args: string[] }> = []
  const versions: string[] = []
  const deps: AgentTerminalDeps = {
    profileDir,
    platform: process.platform,
    ptys,
    agents: async () => agents,
    bypass: async () => true,
    policyMode: async () => 'compatibility',
    env: () => ({ PATH: '/usr/bin' }),
    nodePath: () => '/opt/node/bin/node',
    orchEnv: () => ({ cliPath: path.join(profileDir, 'orch', 'astera'), skillsPath: '/skills' }),
    mintGateway: () => ({ ASTERA_GATEWAY_TOKEN: 'workload-token', ASTERA_GATEWAY_GRANT: '' }),
    checkVersion: async (a) => {
      versions.push(a.id)
      return { version: '9.9.9', min: null, refusal: null }
    },
    resolveCommand: async (r) => {
      asked.push(r)
      return { ok: true, file: r.command, args: r.args }
    },
    now: () => AT,
    log: () => {},
    ...over
  }
  return { m: createAgentTerminals(deps), ptys: (over.ptys as ReturnType<typeof fakePtys> | undefined) ?? ptys, asked, versions }
}

const errorOf = async (p: Promise<unknown>): Promise<Error & { code?: string; agent?: string }> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  )
  expect(e).toBeInstanceOf(Error)
  return e as Error & { code?: string; agent?: string }
}

const terminalsDir = (profileDir: string): string => path.join(profileDir, 'agent-terminals')

describe('agent terminals: create', () => {
  it("create starts the pty with the agy args, the agent env and an 'agent' note, records the session and lists it as a terminal row with accountId null and agent adapter pty", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, asked, versions } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd, title: 'agy work' }, { callerBoxed: false })

    expect(row.id).toMatch(AGENT_TERMINAL_ID)
    const id = row.id
    const sessionDir = path.join(terminalsDir(profileDir), id)
    const settingsPath = path.join(sessionDir, 'agy-settings.json')
    const capturePath = path.join(terminalsDir(profileDir), 'astera-agy-status.cjs')
    // The version was asked, and the command looked up with the terminal launch's arguments, not the ACP ones
    expect(versions).toEqual([AGY.id])
    expect(asked).toEqual([{ command: 'agy', args: ['--settings', settingsPath] }])
    // One pty: the agent's own command, its arguments, the folder, and the note the app will adopt it by
    expect(ptys.opened).toHaveLength(1)
    const o = ptys.opened[0]
    expect(o).toMatchObject({ file: 'agy', args: ['--settings', settingsPath], opts: { cwd } })
    expect(o.meta).toEqual({ kind: 'agent', id, restore: { agentId: AGY.id, cwd, title: 'agy work' } })
    expect(o.opts.env).toMatchObject({
      AGY_CLI_OSC7501: 'on',
      ASTERA_AGENT_STATUS_OUT: path.join(sessionDir, 'status.json'),
      ASTERA_SESSION: id,
      NO_BROWSER: 'true'
    })
    // The per-session settings (bypass on: no agentMode) and the profile's capture script it names
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual({
      statusLine: { type: 'command', command: captureCommand('/opt/node/bin/node', capturePath), stack_with_default: true }
    })
    expect(fs.readFileSync(capturePath, 'utf8')).toBe(AGY_CAPTURE_SCRIPT)
    // The record, on the disk
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([
      {
        id,
        agentId: AGY.id,
        name: 'Google Antigravity',
        preset: 'antigravity',
        command: 'agy',
        cwd,
        title: 'agy work',
        createdAt: AT.toISOString(),
        ask: false,
        status: 'osc7501'
      }
    ])
    // The row: a terminal on no account, its pty, its agent, and where its facts come from
    const expected = {
      id,
      kind: 'terminal',
      title: 'agy work',
      accountId: null,
      cwd,
      alive: true,
      state: 'unknown',
      ptyId: o.id,
      agent: { id: 'google-antigravity', instanceId: AGY.id, name: 'Google Antigravity', adapter: 'pty' },
      sources: { status: 'osc7501', prompt: 'osc7501', usage: 'agent-statusline', conversation: 'none' }
    }
    expect(row).toEqual(expected)
    expect(m.list()).toEqual([expected])
    expect(m.has(id)).toBe(true)
    expect(m.has('agt_000000000000')).toBe(false)
    // The pty's end is the session's
    ptys.exit('some-other-pty')
    expect(m.list()[0].alive).toBe(true)
    ptys.exit(o.id)
    expect(m.list()[0]).toMatchObject({ id, alive: false })
  })

  it('the env carries ASTERA_CLI, ASTERA_SESSION, the gateway token and the shuttle PATH, and no Host-only keys', async () => {
    const { profileDir, cwd } = folders()
    const inherited = {
      PATH: '/usr/bin',
      HOME: '/home/me',
      ELECTRON_RUN_AS_NODE: '1',
      ASTERA_HOST_CLI_EXEC: '/app/astera',
      ASTERA_SESSION: 'the-parent-session',
      ASTERA_GATEWAY_TOKEN: 'the-parent-token',
      ASTERA_AGENT_STATUS_OUT: '/parent/status.json',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'parent'
    }
    // The default token minter: a fresh workload token with no shared server granted
    const { m, ptys } = managerOf(profileDir, [AGY], { env: () => ({ ...inherited }), mintGateway: undefined })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const env = ptys.opened[0].opts.env
    const shuttleDir = path.join(profileDir, 'orch')
    expect(env).toMatchObject({
      ASTERA_CLI: path.join(shuttleDir, 'astera'),
      ASTERA_PROFILE_DIR: profileDir,
      ASTERA_SKILLS: '/skills',
      ASTERA_SESSION: row.id,
      ASTERA_GATEWAY_GRANT: '',
      ASTERA_AGENT_STATUS_OUT: path.join(terminalsDir(profileDir), row.id, 'status.json'),
      HOME: '/home/me'
    })
    expect(env.ASTERA_GATEWAY_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(env.ASTERA_GATEWAY_TOKEN).not.toBe('the-parent-token')
    expect(env.PATH).toBe(`${shuttleDir}${path.delimiter}/usr/bin`)
    for (const k of ['ELECTRON_RUN_AS_NODE', 'ASTERA_HOST_CLI_EXEC', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID']) expect(env, k).not.toHaveProperty(k)
  })

  it('a Host whose shuttle is not written yet starts the agent without the Astera CLI', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], { orchEnv: () => undefined })
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const env = ptys.opened[0].opts.env
    for (const k of ['ASTERA_CLI', 'ASTERA_PROFILE_DIR', 'ASTERA_SKILLS', 'ASTERA_SESSION']) expect(env, k).not.toHaveProperty(k)
    expect(env).toMatchObject({ PATH: '/usr/bin', ASTERA_GATEWAY_TOKEN: 'workload-token', AGY_CLI_OSC7501: 'on' })
  })

  it("asks before acting when Astera's permission mode is not bypass: agy's agentMode and OpenCode's permission", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { bypass: async () => false })
    const agy = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const settings = JSON.parse(fs.readFileSync(path.join(terminalsDir(profileDir), agy.id, 'agy-settings.json'), 'utf8')) as Record<string, unknown>
    expect(settings.agentMode).toBe('')
    expect(ptys.opened[1].opts.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.ask])).toEqual([
      [agy.id, true],
      [oc.id, true]
    ])
  })

  it('a settings file that cannot be read refuses the start: it may have said ask', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], {
      bypass: async () => {
        throw new Error('app-settings.json is damaged; open Astera to repair it')
      }
    })
    expect((await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))).message).toContain('damaged')
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
  })

  it('opencode starts with its own config folder holding the status plugin', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [OPENCODE])
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const sessionDir = path.join(terminalsDir(profileDir), row.id)
    const configDir = path.join(sessionDir, 'opencode')
    expect(asked).toEqual([{ command: 'opencode', args: [] }])
    expect(ptys.opened[0].opts.env).toMatchObject({ OPENCODE_CONFIG_DIR: configDir, ASTERA_AGENT_STATUS_OUT: path.join(sessionDir, 'status.json') })
    expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_PERMISSION')
    expect(fs.readFileSync(path.join(configDir, 'plugins', 'astera-status.js'), 'utf8')).toBe(OPENCODE_STATUS_PLUGIN)
    // No agy capture script for an OpenCode session
    expect(fs.existsSync(path.join(terminalsDir(profileDir), 'astera-agy-status.cjs'))).toBe(false)
    expect(row).toMatchObject({
      agent: { id: 'opencode', instanceId: OPENCODE.id, name: 'OpenCode', adapter: 'pty' },
      sources: { status: 'plugin', prompt: 'plugin', usage: 'none', conversation: 'none' }
    })
  })

  it("a user's own OPENCODE_CONFIG_DIR is kept, the plugin is not loaded and the row's status and prompt read none", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { env: () => ({ PATH: '/usr/bin', OPENCODE_CONFIG_DIR: '/home/me/oc' }) })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(ptys.opened[0].opts.env.OPENCODE_CONFIG_DIR).toBe('/home/me/oc')
    expect(fs.existsSync(path.join(terminalsDir(profileDir), row.id, 'opencode'))).toBe(false)
    expect(row.sources).toEqual({ status: 'none', prompt: 'none', usage: 'none', conversation: 'none' })
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ id: row.id, status: 'none', statusReason: expect.stringContaining('OPENCODE_CONFIG_DIR') })])
  })

  it('the capture script is written once and rewritten only when its content differs', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY])
    const capturePath = path.join(terminalsDir(profileDir), 'astera-agy-status.cjs')
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(capturePath, old, old)
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(fs.statSync(capturePath).mtimeMs).toBe(old.getTime())
    fs.writeFileSync(capturePath, '// an older script')
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(fs.readFileSync(capturePath, 'utf8')).toBe(AGY_CAPTURE_SCRIPT)
    expect(fs.readdirSync(terminalsDir(profileDir)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('a startedBy and createdBy are recorded', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd, createdBy: 'ses-parent', startedBy: 'agent' }, { callerBoxed: false })
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ id: row.id, title: null, createdBy: 'ses-parent', startedBy: 'agent' })])
  })
})

describe('agent terminals: refusals', () => {
  it('Enforce and a sandboxed caller are refused before anything is written', async () => {
    const { profileDir, cwd } = folders()
    let asked = 0
    const enforced = managerOf(profileDir, [AGY], {
      policyMode: async () => 'enforce',
      agents: async () => {
        asked += 1
        return [AGY]
      }
    })
    expect((await errorOf(enforced.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))).message).toBe('ENFORCE_UNAVAILABLE: agent-terminal')
    const boxed = managerOf(profileDir, [AGY])
    expect((await errorOf(boxed.m.create({ agentId: AGY.id, cwd }, { callerBoxed: true }))).message).toBe('SANDBOX_UNAVAILABLE: agent-terminal')
    expect(asked).toBe(0)
    expect(enforced.versions).toEqual([])
    expect(boxed.versions).toEqual([])
    expect([...enforced.ptys.opened, ...boxed.ptys.opened]).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
    expect(enforced.m.list()).toEqual([])
  })

  it('an unknown agent, a non-terminal preset and a missing cwd are refused', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, versions } = managerOf(profileDir, [AGY, COPILOT, { ...AGY, id: 'ext_0000f00d', command: 'node', preset: 'antigravity' }])
    const unknown = await errorOf(m.create({ agentId: 'ext_0000dead', cwd }, { callerBoxed: false }))
    expect(unknown.code).toBe('NOT_FOUND')
    expect(unknown.message).toContain('ext_0000dead')
    expect((await errorOf(m.create({ agentId: 'not-an-ext-id', cwd }, { callerBoxed: false }))).code).toBe('NOT_FOUND')
    const copilot = await errorOf(m.create({ agentId: COPILOT.id, cwd }, { callerBoxed: false }))
    expect(copilot.code).toBe('UNSUPPORTED_AGENT')
    expect(copilot.message).toContain('Copilot CLI')
    expect(copilot.message).toContain('Google Antigravity')
    expect(copilot.message).toContain('OpenCode')
    // A registration whose command is no longer the preset's program is a custom agent, which keeps the chat
    expect((await errorOf(m.create({ agentId: 'ext_0000f00d', cwd }, { callerBoxed: false }))).code).toBe('UNSUPPORTED_AGENT')
    const missing = path.join(cwd, 'gone')
    expect((await errorOf(m.create({ agentId: AGY.id, cwd: missing }, { callerBoxed: false }))).message).toBe(`CWD_MISSING: ${missing} does not exist`)
    expect(versions).toEqual([])
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
  })

  it('an agent older than its preset allows and a command that cannot be run are refused naming the agent, before anything is written', async () => {
    const { profileDir, cwd } = folders()
    const old = managerOf(profileDir, [OPENCODE], { checkVersion: async () => ({ version: '1.0.0', min: '1.19.6', refusal: 'OpenCode 1.0.0 is older than 1.19.6' }) })
    const tooOld = await errorOf(old.m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }))
    expect(tooOld).toMatchObject({ code: 'UNSUPPORTED_VERSION', agent: 'OpenCode', message: 'OpenCode 1.0.0 is older than 1.19.6' })
    const unrunnable = managerOf(profileDir, [AGY], { resolveCommand: async () => ({ ok: false, error: 'this command runs through cmd.exe, which cannot carry %' }) })
    const refused = await errorOf(unrunnable.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))
    expect(refused).toMatchObject({ code: 'COMMAND_REFUSED', agent: 'Google Antigravity' })
    expect(refused.message).toContain('cannot carry %')
    expect([...old.ptys.opened, ...unrunnable.ptys.opened]).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
  })

  it('a pty that cannot be opened writes no record and lists nothing', async () => {
    const { profileDir, cwd } = folders()
    const ptys = fakePtys({ refuse: 'Error: File not found' })
    const { m } = managerOf(profileDir, [AGY], { ptys })
    const e = await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'PROVIDER_CRASH', agent: 'Google Antigravity' })
    expect(e.message).toContain('File not found')
    expect(ptys.opened).toHaveLength(1)
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([])
    expect(fs.existsSync(path.join(terminalsDir(profileDir), 'registry.json'))).toBe(false)
    // The session's folder goes with it
    expect(fs.readdirSync(terminalsDir(profileDir)).filter((n) => AGENT_TERMINAL_ID.test(n))).toEqual([])
    expect(m.list()).toEqual([])
  })

  it('a session whose record cannot be written is ended and not listed', async () => {
    const { profileDir, cwd } = folders()
    // A folder where the registry file should be: it cannot be read, so it is not written over either
    fs.mkdirSync(path.join(terminalsDir(profileDir), 'registry.json'), { recursive: true })
    const { m, ptys } = managerOf(profileDir, [AGY])
    await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))
    expect(ptys.opened).toHaveLength(1)
    expect(ptys.killed).toEqual([ptys.opened[0].id])
    expect(m.list()).toEqual([])
  })
})

describe('agent terminals: a real pty', () => {
  it('a session whose cwd and profile hold a space and Hangul starts', async () => {
    const { profileDir, cwd } = folders(path.join('홍 길동', 'astera profile'), '작업 폴더 one')
    const output: string[] = []
    const registry = new PtyRegistry({
      spawn: (file, args, opts) => pty.spawn(file, args, { name: 'xterm-256color', ...opts }),
      log: () => {}
    })
    const { m } = managerOf(profileDir, [AGY], {
      ptys: registry,
      env: () => ({ ...process.env }),
      // The fake TUI stands in for agy: node runs it with the terminal launch's arguments after it
      resolveCommand: async (r) => ({ ok: true, file: process.execPath, args: [FAKE_TUI, ...r.args] })
    })
    registry.onData((_id, d) => output.push(d))
    const exited = new Promise<void>((resolve) => registry.onExit(() => resolve()))
    const row = await m.create({ agentId: AGY.id, cwd, title: '한글 제목' }, { callerBoxed: false })
    const ptyId = row.ptyId!
    pids.push(registry.list().find((e) => e.id === ptyId)!.pid)
    expect(registry.metaOf(ptyId)).toEqual({ kind: 'agent', id: row.id, restore: { agentId: AGY.id, cwd, title: '한글 제목' } })
    await until(() => output.join('').includes('fake tui ready'))
    // Asked where it runs and what it was given: it writes both to the status file its env names
    const statusFile = path.join(terminalsDir(profileDir), row.id, 'status.json')
    registry.write(ptyId, 'whoami\r')
    const seen = await until(() => {
      try {
        return JSON.parse(fs.readFileSync(statusFile, 'utf8')) as { argv: string[]; cwd: string }
      } catch {
        return undefined
      }
    })
    expect(seen.argv).toEqual(['--settings', path.join(terminalsDir(profileDir), row.id, 'agy-settings.json')])
    expect(fs.realpathSync.native(seen.cwd)).toBe(fs.realpathSync.native(cwd))
    expect(m.list()[0]).toMatchObject({ id: row.id, alive: true, ptyId })
    // It ends itself, as an agent the person quits
    registry.write(ptyId, 'exit 0\r')
    await exited
    expect(m.list()[0]).toMatchObject({ id: row.id, alive: false })
  })
})

/** Resolves with the first value `check` gives that is not undefined or false; 20 s, for a real process on a loaded machine. */
function until<T>(check: () => T | undefined | false, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now()
    const tick = (): void => {
      const v = check()
      if (v !== undefined && v !== false) return resolve(v)
      if (Date.now() - t0 > ms) return reject(new Error('timed out'))
      setTimeout(tick, 25)
    }
    tick()
  })
}
