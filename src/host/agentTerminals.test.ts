// The Host's agent terminal manager (S5b Tasks 4-6): Antigravity and OpenCode registrations opened as terminal sessions in
// a Host pty, their state, and their stop, resume and Host restart. Most tests hand it a fake pty registry; one spawns the fake TUI (agentTerminals/__fixtures__/fakeTui.mjs) in a
// real pty through the real Host registry. No test runs agy or opencode: the version check and the command lookup are
// stubbed, so a registration keeps the preset's own command and is never looked up on PATH.
import { describe, it, expect, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as pty from 'node-pty'
import { DatabaseSync } from 'node:sqlite'
import * as zlib from 'node:zlib'
import { removeFixture, waitPidsGone } from '../core/testFixtures'
import { AGENT_TERMINAL_ID } from '../core/agentTerminals/ids'
import { guidePathsOf } from '../core/agentTerminals/guide'
import { AGY_CAPTURE_SCRIPT } from '../core/agentTerminals/launch'
import { OPENCODE_STATUS_PLUGIN } from '../core/agentTerminals/opencodePlugin'
import { readAgentTerminalRegistry, updateAgentTerminalRegistry } from '../core/agentTerminals/registry'
import { agentUsageFile, readAgentUsage } from '../core/agentTerminals/usageFile'
import { captureCommand } from '../core/sessions/statusline'
import { REVIEWER_PRESETS, type ExternalReviewer } from '../core/settings/externalReviewers'
import { accountFields } from '../core/agents/agentAccount'
import { usePiAdapter } from '../core/acp/piAdapter'
import { PI_ASK_EXTENSION } from '../core/acp/piAsk'
import type { HostMessage, PtyMeta, PtyOpenOptions } from '../core/host/protocol'
import { agentTerminalStartRefusal, type AgentTerminalSignal } from '../core/orchestration/command'
import { PtyRegistry } from './registry'
import { createAgentTerminals, resolveTerminalCommand, type AgentTerminalDeps } from './agentTerminals'
import { attachAgentTerminalPush } from './agentTerminalPush'
import { registrySessions } from './sessions'
import { createSessionFacts } from './sessionFacts'
import type { ModelProfile, ModelProfilesPort } from '../core/modelProfiles/types'
import type { OllamaFailure } from '../core/modelProfiles/ollama'
import { bindingOf } from '../core/modelProfiles/store'
import { opencodeProfileConfig } from '../core/modelProfiles/opencodeConfig'
import { readOpencodeUsage } from '../core/agentHistory/opencodeUsage'
import type { AgentConversation } from '../core/agentHistory/types'
import { createLaunchGate, type LaunchContext, type LaunchGate } from '../core/agents/launchGate'
import { agentTrust } from '../core/agents/trust'
import { agentSecrets } from '../core/agents/agentSecrets'
import { agentSecretStore } from '../core/agents/agentStore'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'

/** Hermes's store as the Host reads it, faked: what a test puts in `list`, and the folders it was read in. */
const fakeHermes = vi.hoisted(() => ({ list: [] as AgentConversation[], homes: [] as string[] }))
vi.mock('../core/agentHistory/homeStores', async (actual) => {
  const m = await actual<typeof import('../core/agentHistory/homeStores')>()
  const hermes = { list: async (home: string) => (fakeHermes.homes.push(home), [...fakeHermes.list]), messages: async () => [], watch: () => [] }
  return { ...m, HOME_STORES: { ...m.HOME_STORES, hermes } }
})

const FAKE_TUI = fileURLToPath(new URL('../core/agentTerminals/__fixtures__/fakeTui.mjs', import.meta.url))
const AT = new Date('2026-12-10T09:00:00.000Z')

const AGY: ExternalReviewer = { id: 'ext_0000a9a9', name: 'Google Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }
const OPENCODE: ExternalReviewer = { id: 'ext_0000c0de', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' }
const GEMINI: ExternalReviewer = { id: 'ext_0000c0b1', name: 'Gemini CLI', command: 'gemini', args: ['--acp'], preset: 'gemini' }
const COPILOT: ExternalReviewer = { id: 'ext_0000c0b0', name: 'Copilot CLI', command: 'copilot', args: ['--acp'], preset: 'copilot' }

/** The gate of every test that is not about it: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

const GROK: ExternalReviewer = { id: 'ext_0000c0b3', name: 'Grok Build', command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], preset: 'grok' }
const home = (preset: 'grok' | 'kimi' | 'qwen' | 'pi', id: string, dir: string): ExternalReviewer => ({ id, name: `${preset} work`, command: preset, ...accountFields(preset, dir), preset })

const roots: string[] = []
const pids: number[] = []
/** Every fake registry a test made: its ptys are ended after the test, so no session's status watch outlives it. */
const fakes: Array<{ opened: Array<{ id: string }>; exit(id: string): void }> = []
afterEach(async () => {
  for (const f of fakes.splice(0)) for (const o of f.opened) f.exit(o.id)
  // The last read an ended session makes of its status file
  await sleep(50)
  await waitPidsGone(pids.splice(0))
  for (const r of roots.splice(0)) await removeFixture(r)
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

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

/** The registry members the manager uses, recording each open and note; `refuse` makes every open fail as a spawn that
 *  threw. `data` is a pty's output, `exit` its end. */
function fakePtys(o: { refuse?: string } = {}) {
  const opened: Opened[] = []
  const killed: string[] = []
  const notes: Array<[string, Record<string, unknown>]> = []
  const exitCbs = new Set<(id: string, code: number) => void>()
  const dataCbs = new Set<(id: string, data: string) => void>()
  const f = {
    opened,
    killed,
    notes,
    open: (a: Opened) => {
      opened.push(a)
      return o.refuse !== undefined ? { ok: false as const, error: o.refuse } : { ok: true as const, pid: 4321 }
    },
    onExit: (cb: (id: string, code: number) => void) => {
      exitCbs.add(cb)
      return () => exitCbs.delete(cb)
    },
    onData: (cb: (id: string, data: string) => void) => {
      dataCbs.add(cb)
      return () => dataCbs.delete(cb)
    },
    note: (id: string, patch: Record<string, unknown>) => {
      notes.push([id, patch])
    },
    kill: (id: string) => {
      killed.push(id)
    },
    /** Whether a person submitted in (from, to]: a test sets it as the person's Enter. */
    personEnter: false,
    personSubmittedBetween: () => f.personEnter,
    /** What a person last typed: a test sets it. */
    personKey: null as string | null,
    personTypedAfter: () => f.personKey,
    exit: (id: string, code = 0) => {
      for (const cb of exitCbs) cb(id, code)
    },
    data: (id: string, chunk: string) => {
      for (const cb of dataCbs) cb(id, chunk)
    },
    /** How many listeners the manager holds on the registry. */
    listeners: () => exitCbs.size + dataCbs.size
  }
  fakes.push(f)
  return f
}

/** An OSC 7501 record as agy prints it with AGY_CLI_OSC7501=on. */
const osc = (body: string): string => `\x1b]7501;${body}\x07`
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')

/** Written as agy's capture and OpenCode's plugin write it: a temp file, then a rename over the old one. Retried as a
 *  writer must on Windows (core/renameRetry.ts): while the Host reads the file, a rename over it is refused. The wait
 *  between tries yields, since the reader here is this same process and must get to closing the file. */
async function writeStatus(file: string, v: unknown): Promise<void> {
  const tmp = `${file}.test.tmp`
  fs.writeFileSync(tmp, typeof v === 'string' ? v : JSON.stringify(v))
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (e) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(String((e as { code?: unknown }).code))) throw e
      await sleep(10)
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
    bypass: async () => false,
    policyMode: async () => 'compatibility',
    env: () => ({ PATH: '/usr/bin' }),
    nodePath: () => '/opt/node/bin/node',
    orchEnv: () => ({ cliPath: path.join(profileDir, 'orch', 'astera'), skillsPath: '/skills' }),
    mintGateway: () => ({ ASTERA_GATEWAY_TOKEN: 'workload-token', ASTERA_GATEWAY_GRANT: '' }),
    checkVersion: async (a) => {
      versions.push(a.id)
      return { version: '1.19.6', min: null, refusal: null }
    },
    resolveCommand: async (r) => {
      asked.push(r)
      return { ok: true, file: r.command, args: r.args }
    },
    now: () => AT,
    // Read often, so a test waits a moment rather than the Host's second
    statusPollMs: 25,
    log: () => {},
    launch: OPEN_GATE,
    ...over
  }
  return { m: createAgentTerminals(deps), ptys: (over.ptys as ReturnType<typeof fakePtys> | undefined) ?? ptys, asked, versions }
}

const statusFileOf = (profileDir: string, id: string): string => path.join(terminalsDir(profileDir), id, 'status.json')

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
    const { m, ptys, asked, versions } = managerOf(profileDir, [AGY], { bypass: async () => true })
    const row = await m.create({ agentId: AGY.id, cwd, title: 'agy work' }, { callerBoxed: false })

    expect(row.id).toMatch(AGENT_TERMINAL_ID)
    const id = row.id
    const sessionDir = path.join(terminalsDir(profileDir), id)
    const settingsPath = path.join(sessionDir, 'agy-settings.json')
    const capturePath = path.join(terminalsDir(profileDir), 'astera-agy-status.cjs')
    // The version was asked, and the command looked up with the terminal launch's arguments, not the ACP ones
    expect(versions).toEqual([AGY.id])
    expect(asked).toEqual([{ command: 'agy', args: ['--settings', settingsPath, '--dangerously-skip-permissions'] }])
    // One pty: the agent's own command, its arguments, the folder, and the note the app will adopt it by
    expect(ptys.opened).toHaveLength(1)
    const o = ptys.opened[0]
    expect(o).toMatchObject({ file: 'agy', args: ['--settings', settingsPath, '--dangerously-skip-permissions'], opts: { cwd } })
    expect(o.meta).toEqual({ kind: 'agent', id, restore: { agentId: AGY.id, cwd, title: 'agy work' } })
    // The statusLine as the Host's platform runs it: through cmd on Windows, its paths in the environment (fix B)
    const win = process.platform === 'win32'
    const command = win ? 'cd /d %ASTERA_AGY_NODE_DIR%&&.\\node -e require(process.env.ASTERA_AGY_CAPTURE)' : captureCommand('/opt/node/bin/node', capturePath)
    expect(o.opts.env).toMatchObject({
      AGY_CLI_OSC7501: 'on',
      ASTERA_AGENT_STATUS_OUT: path.join(sessionDir, 'status.json'),
      ASTERA_SESSION: id,
      NO_BROWSER: 'true',
      ...(win ? { ASTERA_AGY_CAPTURE: capturePath, ASTERA_AGY_NODE_DIR: '\\opt\\node\\bin' } : {})
    })
    // The per-session settings (bypass on: no agentMode) and the profile's capture script it names
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual({
      statusLine: { type: 'command', command, stack_with_default: true }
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
        // Model profiles, Task 7 fix round 1: when it was last started
        startedAt: AT.toISOString(),
        skipsChecks: true,
        ask: false,
        status: 'osc7501'
      }
    ])
    // The row: a terminal on no account, its pty, its agent, and where its facts come from
    const expected = {
      id,
      kind: 'terminal',
      title: 'agy work',
      skipsChecks: true,
      accountId: null,
      cwd,
      alive: true,
      state: 'unknown',
      ptyId: o.id,
      agent: { id: 'google-antigravity', instanceId: AGY.id, name: 'Google Antigravity', adapter: 'pty' },
      sources: { status: 'osc7501', prompt: 'osc7501', usage: 'agent-statusline', conversation: 'store' }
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

  // S5b Task 11 fix B: agy runs its statusLine through cmd on Windows, so its form is the Host's platform's (d.platform)
  it("agy's statusLine follows the Host's platform: through cmd with its paths in the environment on win32, captureCommand's form elsewhere", async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [AGY], { platform })
      const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      const capturePath = path.join(terminalsDir(profileDir), 'astera-agy-status.cjs')
      const settings = JSON.parse(fs.readFileSync(path.join(terminalsDir(profileDir), row.id, 'agy-settings.json'), 'utf8')) as { statusLine: { command: string } }
      const env = ptys.opened[0].opts.env
      if (platform === 'win32') {
        expect(settings.statusLine.command).toBe('cd /d %ASTERA_AGY_NODE_DIR%&&.\\node -e require(process.env.ASTERA_AGY_CAPTURE)')
        expect(env).toMatchObject({ ASTERA_AGY_CAPTURE: capturePath, ASTERA_AGY_NODE_DIR: '\\opt\\node\\bin' })
      } else {
        expect(settings.statusLine.command).toBe(captureCommand('/opt/node/bin/node', capturePath))
        expect(env).not.toHaveProperty('ASTERA_AGY_CAPTURE')
        expect(env).not.toHaveProperty('ASTERA_AGY_NODE_DIR')
      }
    }
  })

  describe('the orchestration guide', () => {
    const STUB = '---\nname: astera-orchestration\n---\nUse `astera` to drive a Run.\n'
    /** A skills folder holding the stub (or, with `text` null, an empty one) and the Host's env over it. */
    function withSkills(root: string, text: string | null) {
      const skillsPath = path.join(root, 'skills')
      fs.mkdirSync(skillsPath, { recursive: true })
      if (text !== null) fs.writeFileSync(path.join(skillsPath, 'orchestration-stub.md'), text)
      return { orchEnv: () => ({ cliPath: path.join(root, 'orch', 'astera'), skillsPath }) }
    }
    const addDirOf = (args: string[] | string): string | undefined => (Array.isArray(args) ? args[args.indexOf('--add-dir') + 1] : undefined)

    it('writes the orchestration guide for agy and OpenCode from the stub, unchanged', async () => {
      const { root, profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], withSkills(root, STUB))
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      const g = guidePathsOf(terminalsDir(profileDir))
      expect(fs.readFileSync(g.agySkill, 'utf8')).toBe(STUB)
      expect(fs.readFileSync(g.opencodeSkill, 'utf8')).toBe(STUB)
      expect(ptys.opened[0].args).toContain('--add-dir')
      expect(addDirOf(ptys.opened[0].args)).toBe(g.agyDir)
      // OpenCode takes no argument for it: its config folder carries the skill
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(ptys.opened[1].args).not.toContain('--add-dir')
    })

    it('does not rewrite an unchanged guide', async () => {
      const { root, profileDir, cwd } = folders()
      const { m } = managerOf(profileDir, [AGY], withSkills(root, STUB))
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      const g = guidePathsOf(terminalsDir(profileDir))
      const old = new Date('2026-01-01T00:00:00Z')
      for (const f of [g.agySkill, g.opencodeSkill]) fs.utimesSync(f, old, old)
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      for (const f of [g.agySkill, g.opencodeSkill]) expect(fs.statSync(f).mtime.getTime()).toBe(old.getTime())
    })

    it('rewrites a guide whose text differs from the stub', async () => {
      const { root, profileDir, cwd } = folders()
      const { m } = managerOf(profileDir, [AGY], withSkills(root, STUB))
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      const g = guidePathsOf(terminalsDir(profileDir))
      fs.writeFileSync(g.agySkill, 'stale')
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      expect(fs.readFileSync(g.agySkill, 'utf8')).toBe(STUB)
    })

    it('starts agy without --add-dir when the Host has no orchestration env', async () => {
      const { profileDir, cwd } = folders()
      const logs: string[] = []
      const { m, ptys } = managerOf(profileDir, [AGY], { orchEnv: () => undefined, log: (l) => logs.push(l) })
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      expect(ptys.opened).toHaveLength(2)
      for (const o of ptys.opened) expect(o.args).not.toContain('--add-dir')
      expect(logs.filter((l) => l.includes('orchestration guide'))).toHaveLength(1)
      expect(fs.existsSync(guidePathsOf(terminalsDir(profileDir)).agyDir)).toBe(false)
    })

    it('starts agy without --add-dir when the stub cannot be read', async () => {
      const { root, profileDir, cwd } = folders()
      const logs: string[] = []
      const { m, ptys } = managerOf(profileDir, [AGY], { ...withSkills(root, null), log: (l) => logs.push(l) })
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      expect(ptys.opened).toHaveLength(1)
      expect(ptys.opened[0].args).not.toContain('--add-dir')
      expect(logs.filter((l) => l.includes('orchestration guide'))).toHaveLength(1)
      expect(fs.existsSync(guidePathsOf(terminalsDir(profileDir)).agyDir)).toBe(false)
    })

    it("writes no guide into a person's own OPENCODE_CONFIG_DIR", async () => {
      const { root, profileDir, cwd } = folders()
      const mine = path.join(root, 'mine')
      fs.mkdirSync(mine)
      const { m } = managerOf(profileDir, [OPENCODE], { ...withSkills(root, STUB), env: () => ({ PATH: '/usr/bin', OPENCODE_CONFIG_DIR: mine }) })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(fs.existsSync(path.join(mine, 'skills'))).toBe(false)
      expect(fs.readdirSync(mine)).toEqual([])
    })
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

  it('opencode starts with the profile\'s shared config folder holding the status plugin', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [OPENCODE], { bypass: async () => true })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const sessionDir = path.join(terminalsDir(profileDir), row.id)
    const configDir = path.join(terminalsDir(profileDir), 'opencode')
    expect(asked).toEqual([{ command: 'opencode', args: ['--auto'] }])
    expect(ptys.opened[0].opts.env).toMatchObject({ OPENCODE_CONFIG_DIR: configDir, ASTERA_AGENT_STATUS_OUT: path.join(sessionDir, 'status.json') })
    expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_PERMISSION')
    expect(fs.readFileSync(path.join(configDir, 'plugins', 'astera-status.js'), 'utf8')).toBe(OPENCODE_STATUS_PLUGIN)
    // No agy capture script for an OpenCode session
    expect(fs.existsSync(path.join(terminalsDir(profileDir), 'astera-agy-status.cjs'))).toBe(false)
    expect(row).toMatchObject({
      agent: { id: 'opencode', instanceId: OPENCODE.id, name: 'OpenCode', adapter: 'pty' },
      sources: { status: 'plugin', prompt: 'plugin', usage: 'none', conversation: 'store' }
    })
  })

  it("a user's own OPENCODE_CONFIG_DIR is kept, the plugin is not loaded and the row's status and prompt read none", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { env: () => ({ PATH: '/usr/bin', OPENCODE_CONFIG_DIR: '/home/me/oc' }) })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(ptys.opened[0].opts.env.OPENCODE_CONFIG_DIR).toBe('/home/me/oc')
    expect(fs.existsSync(path.join(terminalsDir(profileDir), 'opencode'))).toBe(false)
    expect(fs.existsSync(path.join(terminalsDir(profileDir), row.id, 'opencode'))).toBe(false)
    expect(row.sources).toEqual({ status: 'none', prompt: 'none', usage: 'none', conversation: 'store' })
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ id: row.id, status: 'none', statusReason: expect.stringContaining('OPENCODE_CONFIG_DIR') })])
  })

  it('two opencode sessions share one plugin file, each with its own status file, and it is rewritten only when it differs', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE])
    const [a, b] = await Promise.all([m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }), m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })])
    const configDir = path.join(terminalsDir(profileDir), 'opencode')
    const plugin = path.join(configDir, 'plugins', 'astera-status.js')
    expect(ptys.opened.map((o) => o.opts.env.OPENCODE_CONFIG_DIR)).toEqual([configDir, configDir])
    expect(ptys.opened.map((o) => o.opts.env.ASTERA_AGENT_STATUS_OUT).sort()).toEqual([path.join(terminalsDir(profileDir), a.id, 'status.json'), path.join(terminalsDir(profileDir), b.id, 'status.json')].sort())
    expect(fs.readFileSync(plugin, 'utf8')).toBe(OPENCODE_STATUS_PLUGIN)
    expect(fs.existsSync(path.join(terminalsDir(profileDir), a.id, 'opencode'))).toBe(false)
    expect(fs.existsSync(path.join(terminalsDir(profileDir), b.id, 'opencode'))).toBe(false)
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(plugin, old, old)
    await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(fs.statSync(plugin).mtimeMs).toBe(old.getTime())
    fs.writeFileSync(plugin, '// an older plugin')
    await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(fs.readFileSync(plugin, 'utf8')).toBe(OPENCODE_STATUS_PLUGIN)
    expect(fs.readdirSync(path.dirname(plugin)).filter((n) => n.endsWith('.tmp'))).toEqual([])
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

describe('agent terminals: slack', () => {
  it('a created agent terminal keeps slack across a Host restart, with the thread set for it', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd, slack: true }, { callerBoxed: false })
    const plain = await before.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(row).toMatchObject({ slack: true })
    expect(plain).not.toHaveProperty('slack')
    before.m.setSlackThread(row.id, { channel: 'C1', ts: '1700000000.000100' })
    before.m.setSlackThread('agt_000000000000', null) // an unknown id is ignored
    await untilAsync(async () => (await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.slackThread !== undefined)
    const after = managerOf(profileDir, [AGY])
    await after.m.boot()
    expect(after.m.list().find((r) => r.id === row.id)).toMatchObject({ slack: true, slackThread: { channel: 'C1', ts: '1700000000.000100' } })
    expect(after.m.list().find((r) => r.id === plain.id)).not.toHaveProperty('slack')
    after.m.setSlackThread(row.id, null)
    expect(after.m.list().find((r) => r.id === row.id)).toMatchObject({ slack: true, slackThread: null })
  })
})

// Release step 5, Task 7a: the start form's "권한 확인 없이 실행" is the session's own choice, kept in its record. Given, it
// decides the launch at the start and at every resume, whatever the app-wide mode says then; not given (a Host or CLI
// start, a Run's coordinator), the app-wide mode is read at each start and resume as before
describe("agent terminals: the session's own permission choice", () => {
  const unreadable = async (): Promise<boolean> => {
    throw new Error('app-settings.json is damaged; open Astera to repair it')
  }
  const agySettings = (profileDir: string, id: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(terminalsDir(profileDir), id, 'agy-settings.json'), 'utf8')) as Record<string, unknown>

  it('an unticked box asks under the app-wide bypass, and the record holds the choice', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { bypass: async () => true })
    const agy = await m.create({ agentId: AGY.id, cwd, bypassPermissions: false }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: false }, { callerBoxed: false })
    expect(agySettings(profileDir, agy.id).agentMode).toBe('')
    expect(ptys.opened[0].args).not.toContain('--dangerously-skip-permissions')
    expect(ptys.opened[1].args).not.toContain('--auto')
    expect(ptys.opened[1].opts.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.bypass, r.ask])).toEqual([
      [agy.id, false, true],
      [oc.id, false, true]
    ])
  })

  it("a ticked box skips the checks with the agent's own flag under the app-wide manual mode", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [AGY, OPENCODE], { bypass: async () => false })
    const agy = await m.create({ agentId: AGY.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    const settingsPath = path.join(terminalsDir(profileDir), agy.id, 'agy-settings.json')
    expect(asked[0]).toEqual({ command: 'agy', args: ['--settings', settingsPath, '--dangerously-skip-permissions'] })
    expect(ptys.opened[0].args).toEqual(['--settings', settingsPath, '--dangerously-skip-permissions'])
    expect(agySettings(profileDir, agy.id)).not.toHaveProperty('agentMode')
    expect(ptys.opened[1].args).toEqual(['--auto'])
    expect(ptys.opened[1].opts.env).not.toHaveProperty('OPENCODE_PERMISSION')
    expect(ptys.opened[1].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.bypass, r.ask])).toEqual([
      [agy.id, true, false],
      [oc.id, true, false]
    ])
  })

  it('a choice given starts even when the settings file cannot be read: it does not need the file', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], { bypass: unreadable })
    const ticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    const unticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: false }, { callerBoxed: false })
    expect(ptys.opened[0].args).toContain('--dangerously-skip-permissions')
    expect(agySettings(profileDir, unticked.id).agentMode).toBe('')
    expect([ticked.alive, unticked.alive]).toEqual([true, true])
    // None given: refused, as before
    expect((await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))).message).toContain('damaged')
    expect(ptys.opened).toHaveLength(2)
  })

  it('a resume keeps the choice after the app-wide mode flipped, and after a Host restart', async () => {
    const { profileDir, cwd } = folders()
    let bypass = false
    const { m, ptys } = managerOf(profileDir, [AGY], { bypass: async () => bypass })
    const ticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    await endedWith(profileDir, ptys, ticked, 'antigravity', 'conv-t')
    bypass = true
    const unticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: false }, { callerBoxed: false })
    await endedWith(profileDir, ptys, unticked, 'antigravity', 'conv-u')
    // The app-wide mode flips both ways; each session keeps its own
    bypass = false
    await m.resume(ticked.id, { callerBoxed: false })
    expect(ptys.opened[2].args).toContain('--dangerously-skip-permissions')
    expect(agySettings(profileDir, ticked.id)).not.toHaveProperty('agentMode')
    bypass = true
    await m.resume(unticked.id, { callerBoxed: false })
    expect(ptys.opened[3].args).not.toContain('--dangerously-skip-permissions')
    expect(agySettings(profileDir, unticked.id).agentMode).toBe('')
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.bypass, r.ask])).toEqual([
      [ticked.id, true, false],
      [unticked.id, false, true]
    ])
    ptys.exit(ptys.opened[2].id)
    ptys.exit(ptys.opened[3].id)

    // A Host restart reads the choice back from the record, with a settings file it cannot read
    const after = managerOf(profileDir, [AGY], { bypass: unreadable })
    await after.m.boot()
    await after.m.resume(ticked.id, { callerBoxed: false })
    await after.m.resume(unticked.id, { callerBoxed: false })
    expect(after.ptys.opened[0].args).toContain('--dangerously-skip-permissions')
    expect(after.ptys.opened[1].args).not.toContain('--dangerously-skip-permissions')
    expect(agySettings(profileDir, unticked.id).agentMode).toBe('')
  })

  it('a record whose choice is not a boolean is read as one with none: the app-wide mode decides', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, row, 'antigravity', 'conv-1')
    await updateAgentTerminalRegistry(profileDir, (records) => records.map((r) => ({ ...r, bypass: 'yes' as unknown as boolean })))
    const after = managerOf(profileDir, [AGY], { bypass: async () => false })
    await after.m.boot()
    await after.m.resume(row.id, { callerBoxed: false })
    expect(after.ptys.opened[0].args).not.toContain('--dangerously-skip-permissions')
    expect(agySettings(profileDir, row.id).agentMode).toBe('')
  })

  describe('the app-wide "run without permission checks" reaches a session that made no choice', () => {
    const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
    const NOREAD = { checkVersion: async () => ({ version: null, min: null, refusal: null }) }

    it("with it on, an agy start and an OpenCode 2.x start carry the agent's own flag", async () => {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { ...V2, bypass: async () => true })
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(ptys.opened[0].args).toContain('--dangerously-skip-permissions')
      expect(ptys.opened[1].args).toContain('--auto')
    })

    it("with it on, the session's own false still asks", async () => {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { ...V2, bypass: async () => true })
      const agy = await m.create({ agentId: AGY.id, cwd, bypassPermissions: false }, { callerBoxed: false })
      await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: false }, { callerBoxed: false })
      expect(ptys.opened[0].args).not.toContain('--dangerously-skip-permissions')
      expect(ptys.opened[1].args).not.toContain('--auto')
      expect(agySettings(profileDir, agy.id).agentMode).toBe('')
      expect(JSON.stringify(ptys.opened[1].opts.env)).toContain('ask')
    })

    it('with it off and no choice, neither flag is passed', async () => {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { ...V2, bypass: async () => false })
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(ptys.opened[0].args).not.toContain('--dangerously-skip-permissions')
      expect(ptys.opened[1].args).not.toContain('--auto')
    })

    it('an OpenCode whose version is unreadable gets no --auto even with it on', async () => {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...NOREAD, bypass: async () => true })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(ptys.opened[0].args).not.toContain('--auto')
    })

    it('a resume of a record with no choice follows the mode read at that resume', async () => {
      const { profileDir, cwd } = folders()
      let bypass = false
      const { m, ptys } = managerOf(profileDir, [AGY], { bypass: async () => bypass })
      const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      await endedWith(profileDir, ptys, row, 'antigravity', 'conv-r')
      bypass = true
      await m.resume(row.id, { callerBoxed: false })
      expect(ptys.opened[1].args).toContain('--dangerously-skip-permissions')
    })
  })
})

// Release step 11, Task 7: a terminal row says `skipsChecks` when its start gave the agent its skip flag
describe('agent terminals: the row says a session runs without permission checks', () => {
  const NOREAD = { checkVersion: async () => ({ version: null, min: null, refusal: null }) }

  it('lists it for a ticked start and for no choice under the app-wide bypass; not for an unticked one', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY], { bypass: async () => true })
    const ticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    const none = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const unticked = await m.create({ agentId: AGY.id, cwd, bypassPermissions: false }, { callerBoxed: false })
    expect(ticked.skipsChecks).toBe(true)
    expect(none.skipsChecks).toBe(true)
    expect(unticked).not.toHaveProperty('skipsChecks')
    expect(m.list().map((r) => [r.id, r.skipsChecks])).toEqual([
      [ticked.id, true],
      [none.id, true],
      [unticked.id, undefined]
    ])
  })

  it('lists none for no choice under the app-wide manual mode', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY], { bypass: async () => false })
    expect(await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })).not.toHaveProperty('skipsChecks')
  })

  it('lists none for an OpenCode whose version is unreadable, ticked or under bypass: its own mode runs', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [OPENCODE], { ...NOREAD, bypass: async () => true })
    const a = await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    const b = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(a).not.toHaveProperty('skipsChecks')
    expect(b).not.toHaveProperty('skipsChecks')
  })

  it('a relaunch rewrites it from the new start, in the row and in the record', async () => {
    const { profileDir, cwd } = folders()
    let bypass = true
    const { m, ptys } = managerOf(profileDir, [AGY], { bypass: async () => bypass })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(row.skipsChecks).toBe(true)
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-s')
    bypass = false
    const again = await m.resume(row.id, { callerBoxed: false })
    expect(again).not.toHaveProperty('skipsChecks')
    expect(m.list()[0]).not.toHaveProperty('skipsChecks')
    expect((await readAgentTerminalRegistry(profileDir))[0]).not.toHaveProperty('skipsChecks')
    ptys.exit(ptys.opened[1].id)
    bypass = true
    const third = await m.resume(row.id, { callerBoxed: false })
    expect(third.skipsChecks).toBe(true)
    expect((await readAgentTerminalRegistry(profileDir))[0].skipsChecks).toBe(true)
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
    const { m, ptys, versions } = managerOf(profileDir, [AGY, GEMINI, { ...AGY, id: 'ext_0000f00d', command: 'node', preset: 'antigravity' }])
    const unknown = await errorOf(m.create({ agentId: 'ext_0000dead', cwd }, { callerBoxed: false }))
    expect(unknown.code).toBe('NOT_FOUND')
    expect(unknown.message).toContain('ext_0000dead')
    expect((await errorOf(m.create({ agentId: 'not-an-ext-id', cwd }, { callerBoxed: false }))).code).toBe('NOT_FOUND')
    const gemini = await errorOf(m.create({ agentId: GEMINI.id, cwd }, { callerBoxed: false }))
    expect(gemini.code).toBe('UNSUPPORTED_AGENT')
    expect(gemini.message).toContain('Gemini CLI')
    expect(gemini.message).toContain('only Copilot CLI, OpenCode, Google Antigravity, DeepSeek Harness, Hermes Agent, Grok Build, Kimi Code, Qwen Code and Pi do')
    // A registration whose command is no longer the preset's program is a custom agent, which keeps the chat
    expect((await errorOf(m.create({ agentId: 'ext_0000f00d', cwd }, { callerBoxed: false }))).code).toBe('UNSUPPORTED_AGENT')
    const missing = path.join(cwd, 'gone')
    expect((await errorOf(m.create({ agentId: AGY.id, cwd: missing }, { callerBoxed: false }))).message).toBe(`CWD_MISSING: ${missing} does not exist`)
    expect(versions).toEqual([])
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
  })

  // Release step 2, Review Focus 2: a registration hidden after its Job was made coordinates nothing, as a deleted one
  it('a coordinator start refuses a hidden registration before anything is written; any other start of it goes on', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, versions } = managerOf(profileDir, [{ ...AGY, hidden: true }])
    const hidden = await errorOf(m.create({ agentId: AGY.id, cwd, startedBy: 'agent', initialPrompt: 'Read x', coordinator: true }, { callerBoxed: false }))
    expect(hidden.code).toBe('NOT_FOUND')
    expect(hidden.message).toBe('Google Antigravity is hidden, so it cannot coordinate a Run')
    expect(versions).toEqual([])
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
    expect(m.list()).toEqual([])
    // Hidden takes it out of the account list only: a session asked for by its id still starts
    expect((await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })).alive).toBe(true)
    expect(ptys.opened).toHaveLength(1)
  })

  // Review fix round 1: an OpenCode whose version cannot be read starts with none of Astera's commands, so it could not
  // coordinate: the start is refused, the way a hidden or deleted registration's is
  it('a coordinator start refuses an OpenCode whose version cannot be read, before anything is written', async () => {
    const { profileDir, cwd } = folders()
    const lines: string[] = []
    const seen: unknown[] = []
    const { m, ptys } = managerOf(profileDir, [OPENCODE], {
      checkVersion: async (_a, _e, o) => {
        seen.push(o)
        return { version: null, min: null, refusal: null }
      },
      log: (l) => void lines.push(l)
    })
    const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd, startedBy: 'agent', initialPrompt: 'Read x', coordinator: true }, { callerBoxed: false }))
    expect(e).toMatchObject({
      code: 'UNSUPPORTED_VERSION',
      agent: 'OpenCode',
      message: "OpenCode's version could not be read, so it cannot coordinate a Run: it would start without Astera's commands"
    })
    // Read twice first, as any start reads it
    expect(seen).toEqual([undefined, { fresh: true, timeoutMs: 15_000 }])
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
    expect(m.list()).toEqual([])
    expect(lines.filter((l) => l.includes('version unreadable'))).toEqual([])
    // Any other start of it goes on as a plain terminal, as before
    await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(1)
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

  // Final review, Task 4 minor: off Windows node-pty forks before it runs the program, so a missing agy or opencode would
  // open a pty that ends at once, a session recorded live that has already ended. The command's lookup says it is not
  // there, and the start is refused as Windows' own pty open refuses it (`File not found`), before anything is written.
  it('a program not found on PATH is refused as a pty that cannot be opened is, and nothing is written or started', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], { resolveCommand: async (r) => ({ ok: false, error: `File not found: ${r.command}`, missing: true }) })
    const e = await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'PROVIDER_CRASH', agent: 'Google Antigravity', message: 'Google Antigravity could not be started: File not found: agy' })
    expect(ptys.opened).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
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

// Grok Build, Kimi Code, Qwen Code and Pi (design 2026-12-17): each says its state in OSC 7501 by itself, and what decides
// whether it asks is read from the folder its account runs on.
describe('agent terminals: Grok Build, Kimi Code, Qwen Code and Pi', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const V = { checkVersion: async () => ({ version: '9.9.9', min: null, refusal: null }) }
  const KIMI_ID = 'session_381be8c9-33f9-4389-bc04-d7fffdb777b3'
  /** What Kimi and Pi print to say which command brings them back, signed with the token they were given. */
  function comesBack(token: unknown, argv: string[]): string {
    const body = `pid=1:time=1:argv=${argv.map(b64).join(',')}`
    return `\x1b]7577;${body}:mac=${createHash('sha256').update(`${body}:${String(token)}`, 'utf8').digest('hex')}\x1b\\`
  }

  it.each([
    ['grok', ['--permission-mode', 'default'], 'grok-build'],
    ['qwen', ['--approval-mode', 'default'], 'qwen-code'],
    ['pi', ['-e'], 'pi']
  ] as const)('%s starts on a conversation Astera names, asking', async (preset, asks, catalogId) => {
    const { profileDir, cwd, root } = folders()
    const { m, ptys } = managerOf(profileDir, [home(preset, 'ext_00000a01', path.join(root, 'acc'))], V)
    const row = await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    const { args, opts } = ptys.opened[0]
    expect((args as string[])[0]).toBe('--session-id')
    expect((args as string[])[1]).toMatch(UUID)
    expect((args as string[]).slice(2, 2 + asks.length)).toEqual(asks)
    expect(opts.env).toMatchObject({ ASTERA_SESSION: row.id })
    expect(m.record(row.id)).toMatchObject({ preset, status: 'osc7501', conversationId: (args as string[])[1] })
    expect(row).toMatchObject({ agent: { id: catalogId }, sources: { status: 'osc7501', prompt: 'osc7501' } })
    ptys.data(ptys.opened[0].id, osc('state=blocked:kind=permission'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    ptys.exit(ptys.opened[0].id)
    await m.resume(row.id, { callerBoxed: false })
    expect((ptys.opened[1].args as string[]).slice(0, 2)).toEqual([preset === 'pi' ? '--session' : '--resume', (args as string[])[1]])
  })

  it('Pi is given the extension that asks, written before it starts, and none when it is to go on without asking', async () => {
    const { profileDir, cwd, root } = folders()
    fs.writeFileSync(path.join(root, 'orchestration-stub.md'), 'the guide')
    const { m, ptys } = managerOf(profileDir, [home('pi', 'ext_00000a01', path.join(root, 'acc'))], { ...V, orchEnv: () => ({ cliPath: path.join(root, 'astera'), skillsPath: root }) })
    const ask = path.join(terminalsDir(profileDir), 'pi', 'ask.js')
    await m.create({ agentId: 'ext_00000a01', cwd, bypassPermissions: true }, { callerBoxed: false })
    expect(ptys.opened[0].args).not.toContain('-e')
    expect(fs.existsSync(ask)).toBe(false)
    await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    expect((ptys.opened[1].args as string[]).slice(2, 4)).toEqual(['-e', ask])
    expect(fs.readFileSync(ask, 'utf8')).toBe(PI_ASK_EXTENSION)
    expect((ptys.opened[1].args as string[]).slice(4)).toEqual(['--skill', path.join(terminalsDir(profileDir), 'guide', '.agents', 'skills', 'astera-orchestration')])
  })

  it('Pi on Windows finds the Git Bash Astera found first on its PATH', async () => {
    const { profileDir, cwd, root } = folders()
    usePiAdapter({ script: '', dir: terminalsDir(profileDir), gitBash: { resolve: async () => 'E:\\Git\\bin\\bash.exe' } })
    try {
      const { m, ptys } = managerOf(profileDir, [home('pi', 'ext_00000a01', path.join(root, 'acc')), home('qwen', 'ext_00000a02', path.join(root, 'acc2'))], {
        ...V,
        platform: 'win32',
        resolveCommand: async (r) => ({ ok: true, file: `C:\\tools\\${r.command}.exe`, args: r.args })
      })
      await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
      await m.create({ agentId: 'ext_00000a02', cwd }, { callerBoxed: false })
      expect(String(ptys.opened[0].opts.env?.PATH)).toContain('E:\\Git\\bin')
      expect(String(ptys.opened[1].opts.env?.PATH)).not.toContain('E:\\Git\\bin')
    } finally {
      usePiAdapter(null)
    }
  })

  it('Pi does not start without it', async () => {
    const { profileDir, cwd, root } = folders()
    fs.mkdirSync(terminalsDir(profileDir), { recursive: true })
    fs.writeFileSync(path.join(terminalsDir(profileDir), 'pi'), 'a file where the folder goes')
    const { m, ptys } = managerOf(profileDir, [home('pi', 'ext_00000a01', path.join(root, 'acc'))], V)
    await errorOf(m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false }))
    expect(ptys.opened).toEqual([])
    expect(m.list()).toEqual([])
  })

  it('Kimi says itself which conversation it is on, and only with the token it was given', async () => {
    const { profileDir, cwd, root } = folders()
    const { m, ptys } = managerOf(profileDir, [home('kimi', 'ext_00000a01', path.join(root, 'acc'))], V)
    const row = await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    const pty = ptys.opened[0]
    expect(pty.args).not.toContain('--session')
    expect(m.record(row.id)?.conversationId).toBeUndefined()
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).code).toBe('BUSY')
    ptys.data(pty.id, comesBack('a file was printed', ['kimi', '-r', 'session_of-somebody-else']))
    expect(m.record(row.id)?.conversationId).toBeUndefined()
    const said = comesBack(pty.opts.env?.OSC7577_TOKEN, ['kimi', '-r', KIMI_ID])
    ptys.data(pty.id, said.slice(0, 40))
    ptys.data(pty.id, said.slice(40))
    expect(m.record(row.id)?.conversationId).toBe(KIMI_ID)
    expect(ptys.notes).toContainEqual([pty.id, { conversationId: KIMI_ID }])
    ptys.exit(pty.id)
    await m.resume(row.id, { callerBoxed: false })
    expect((ptys.opened[1].args as string[]).slice(0, 2)).toEqual(['--session', KIMI_ID])
    // Another run, another token
    expect(ptys.opened[1].opts.env?.OSC7577_TOKEN).not.toBe(pty.opts.env?.OSC7577_TOKEN)
    ptys.data(ptys.opened[1].id, comesBack(ptys.opened[1].opts.env?.OSC7577_TOKEN, ['kimi', '-r', 'session_the-next-one']))
    expect(m.record(row.id)?.conversationId).toBe('session_the-next-one')
  })

  it('Kimi is found on its PATH on Windows, which it looks for itself on before it says that', async () => {
    const { profileDir, cwd, root } = folders()
    const { m, ptys } = managerOf(profileDir, [home('kimi', 'ext_00000a01', path.join(root, 'acc'))], {
      ...V,
      platform: 'win32',
      resolveCommand: async (r) => ({ ok: true, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:\\tools\\kimi.cmd', ...r.args] })
    })
    await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    expect(String(ptys.opened[0].opts.env?.PATH)).toContain('C:\\tools')
  })

  it('Kimi is not opened to ask on settings that have it run without asking', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = path.join(root, 'acc')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'config.toml'), 'default_permission_mode = "auto"\n')
    const { m, ptys } = managerOf(profileDir, [home('kimi', 'ext_00000a01', dir)], V)
    const e = await errorOf(m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'COMMAND_REFUSED', agent: 'kimi work' })
    expect(e.message).toContain('default_permission_mode')
    await m.create({ agentId: 'ext_00000a01', cwd, bypassPermissions: true }, { callerBoxed: false })
    expect(ptys.opened.map((o) => (o.args as string[])[0])).toEqual(['--auto'])
  })

  it('Kimi is given its first prompt once, when its input box is there', async () => {
    const { profileDir, cwd, root } = folders()
    const given: Array<[string, string]> = []
    const { m, ptys } = managerOf(profileDir, [home('kimi', 'ext_00000a01', path.join(root, 'acc'))], { ...V, deliver: (id, text) => given.push([id, text]) })
    const row = await m.create({ agentId: 'ext_00000a01', cwd, initialPrompt: 'Read x' }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    // As it starts: idle, and only then its question whether the folder can be trusted, which a space would answer
    ptys.data(pty, osc('state=idle'))
    ptys.data(pty, osc('state=blocked:kind=permission') + 'Trust this project?')
    // Answered by the person: idle again, while what is typed goes nowhere
    ptys.data(pty, osc('state=idle') + 'Preparing Kimi Code…')
    expect(given).toEqual([])
    ptys.data(pty, '\x1b[1mW\x1b[0m\x1b[1melcome to Ki')
    ptys.data(pty, 'mi Code!\x1b[0m')
    expect(given).toEqual([[row.id, 'Read x']])
    ptys.data(pty, osc('state=working') + osc('state=done') + 'Welcome to Kimi Code!')
    expect(given).toHaveLength(1)
  })

  it('a Kimi that ended before it could be given its first prompt leaves a word of it in the log', async () => {
    const { profileDir, cwd, root } = folders()
    const given: string[] = []
    const logs: string[] = []
    const { m, ptys } = managerOf(profileDir, [home('kimi', 'ext_00000a01', path.join(root, 'acc'))], { ...V, deliver: (_id, text) => given.push(text), log: (l) => logs.push(l) })
    const row = await m.create({ agentId: 'ext_00000a01', cwd, initialPrompt: 'Read x' }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=idle'))
    ptys.exit(ptys.opened[0].id)
    expect(given).toEqual([])
    expect(logs).toContain(`agent terminal ${row.id}: it ended before its first prompt could be given`)
  })

  // The person's own folder is theirs: a session on the PC's login starts without the guide
  it.each(['grok', 'kimi'] as const)('%s on the PC login is started with nothing written to its folder', async (preset) => {
    const { profileDir, cwd, root } = folders()
    fs.writeFileSync(path.join(root, 'orchestration-stub.md'), '<!-- managed by Astera -->\nthe guide')
    const pc = path.join(root, 'pc')
    fs.mkdirSync(pc)
    const agent: ExternalReviewer = { id: 'ext_00000a01', name: preset, command: preset, args: [...REVIEWER_PRESETS.find((p) => p.key === preset)!.args], preset }
    const { m, ptys } = managerOf(profileDir, [agent], { ...V, homedir: () => pc, orchEnv: () => ({ cliPath: path.join(root, 'astera'), skillsPath: root }) })
    await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(1)
    expect(fs.readdirSync(pc)).toEqual([])
  })

  // Measured: neither finds a skill in a folder added to its session
  it.each(['grok', 'kimi'] as const)('%s finds the orchestration guide in its own folder, where a skill a person made is left alone', async (preset) => {
    const { profileDir, cwd, root } = folders()
    const [mine, theirs] = ['mine', 'theirs'].map((n) => path.join(root, n))
    const at = (dir: string): string => path.join(dir, 'skills', 'astera-orchestration', 'SKILL.md')
    fs.writeFileSync(path.join(root, 'orchestration-stub.md'), '<!-- managed by Astera -->\nthe guide')
    fs.mkdirSync(path.dirname(at(theirs)), { recursive: true })
    fs.writeFileSync(at(theirs), 'a skill of their own')
    const { m, ptys } = managerOf(profileDir, [home(preset, 'ext_00000a01', mine), home(preset, 'ext_00000a02', theirs)], { ...V, orchEnv: () => ({ cliPath: path.join(root, 'astera'), skillsPath: root }) })
    for (const agentId of ['ext_00000a01', 'ext_00000a02']) await m.create({ agentId, cwd }, { callerBoxed: false })
    expect(fs.readFileSync(at(mine), 'utf8')).toBe('<!-- managed by Astera -->\nthe guide')
    expect(fs.readFileSync(at(theirs), 'utf8')).toBe('a skill of their own')
    expect(ptys.opened).toHaveLength(2)
    // An older one of Astera's is brought up to date
    fs.writeFileSync(at(mine), '<!-- managed by Astera -->\nan older guide')
    await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    expect(fs.readFileSync(at(mine), 'utf8')).toBe('<!-- managed by Astera -->\nthe guide')
  })

  it("reads its last answer from its account's folder", async () => {
    const { profileDir, cwd, root } = folders()
    const dir = path.join(root, 'acc')
    const { m } = managerOf(profileDir, [home('pi', 'ext_00000a01', dir)], { ...V, homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    expect(await m.lastAnswer(row.id)).toBeNull()
    const id = m.record(row.id)?.conversationId
    fs.mkdirSync(path.join(dir, 'sessions', 'w'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'sessions', 'w', `t_${id}.jsonl`), [{ type: 'session', id, cwd }, { type: 'message', id: 'a', parentId: null, message: { role: 'assistant', content: [{ type: 'text', text: ' the answer ' }] } }].map((x) => JSON.stringify(x)).join('\n'))
    expect(await m.lastAnswer(row.id)).toBe('the answer')
  })

  it('an account runs on its own folder, and its first state is no news', async () => {
    const { profileDir, cwd, root } = folders()
    const told: AgentTerminalSignal[] = []
    const { m, ptys } = managerOf(profileDir, [home('qwen', 'ext_00000a01', path.join(root, 'acc'))], V)
    m.subscribe((_id, s) => told.push(s))
    await m.create({ agentId: 'ext_00000a01', cwd }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=blocked:kind=auth'))
    expect(told).toEqual([{ state: 'waiting', prompt: 'question', alive: true, notify: false }])
  })
})

// Copilot (design 2026-12-16): its conversation is named by the start, its state is the OSC 7501 it prints by itself, and
// its sign-in, settings and folder trust are read from the folder its account runs on.
// dsh-tui 0.21.3 on DeepSeek Harness 0.3.0-rc.2 (measured 2026-12-18, a stand-in model, no DeepSeek account)
describe('agent terminals: DeepSeek Harness', () => {
  const V = { checkVersion: async () => ({ version: '0.3.0', min: null, refusal: null }) }
  const READY = 'Say something, or type / for commands'
  /** A DeepSeek account whose dsh-tui is beside its dsh, as the person confirmed it. */
  function dsh(root: string, o: { tui?: boolean } = {}): { reg: ExternalReviewer; acc: string; tui: string } {
    const bin = path.join(root, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const tui = path.join(bin, 'dsh-tui')
    if (o.tui !== false) fs.writeFileSync(tui, '')
    const acc = path.join(root, 'acc')
    return { reg: { id: 'ext_00000d01', name: 'DeepSeek work', command: path.join(bin, 'dsh'), ...accountFields('deepseek-harness', acc), preset: 'deepseek-harness', terminal: tui }, acc, tui }
  }

  it('opens dsh-tui beside dsh on DeepSeek, its dsh before the rest of PATH', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg, tui } = dsh(root)
    const { m, ptys, asked } = managerOf(profileDir, [reg], { ...V, platform: 'linux' })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    expect(asked).toEqual([{ command: tui, args: ['.', '--backend=dsh'] }])
    const { opts } = ptys.opened[0]
    expect(opts.env).toMatchObject({ DSH_TUI_LANG: 'en', DSH_PERMISSION_MODE: 'workspace-write' })
    expect(String(opts.env?.PATH).endsWith(`${path.dirname(tui)}${path.delimiter}/usr/bin`)).toBe(true)
    expect(m.record(row.id)).toMatchObject({ preset: 'deepseek-harness', status: 'osc7501' })
    expect(m.record(row.id)?.conversationId).toBeUndefined()
  })

  it('is refused, with a code the app says, without dsh-tui, and on Windows where it would not ask', async () => {
    const { profileDir, cwd, root } = folders()
    const missing = dsh(root, { tui: false })
    expect(await errorOf(managerOf(profileDir, [missing.reg], { ...V, platform: 'linux' }).m.create({ agentId: missing.reg.id, cwd }, { callerBoxed: false }))).toMatchObject({ code: 'DSH_TUI_MISSING', agent: 'DeepSeek work' })
    const { reg: noField } = dsh(root)
    const { terminal: _, ...plain } = noField
    expect(await errorOf(managerOf(profileDir, [plain], { ...V, platform: 'linux' }).m.create({ agentId: plain.id, cwd }, { callerBoxed: false }))).toMatchObject({ code: 'DSH_TUI_MISSING' })
    const { reg } = dsh(root)
    const win = managerOf(profileDir, [reg], { ...V, platform: 'win32' })
    expect(await errorOf(win.m.create({ agentId: reg.id, cwd }, { callerBoxed: false }))).toMatchObject({ code: 'DSH_TUI_ASKS_NEVER' })
    expect(await errorOf(win.m.create({ agentId: reg.id, cwd, coordinator: true, initialPrompt: 'Run it' }, { callerBoxed: false }))).toMatchObject({ code: 'DSH_TUI_ASKS_NEVER' })
    await win.m.create({ agentId: reg.id, cwd, bypassPermissions: true }, { callerBoxed: false })
    expect(win.ptys.opened[0].opts.env).toMatchObject({ DSH_PERMISSION_MODE: 'danger-full-access' })
  })

  it('is typed into only once its input box is there, Enter given again until it starts', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg } = dsh(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux' })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    // Its first-run guide says idle too
    ptys.data(pty, osc('state=idle:app=dsh-tui') + 'Sign in to DeepSeek')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    ptys.data(pty, '\x1b[2mSay something, or ty')
    ptys.data(pty, 'pe / for commands\x1b[0m')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null, resendsEnter: true })
  })

  // Review, Minor 4: a dsh-tui whose input box reads otherwise is never seen ready by its words; a turn it started says
  // its input box took what was typed (its first-run guide only ever says idle)
  it('is ready once it starts a turn, whatever its input box reads', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg } = dsh(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux' })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    ptys.data(pty, osc('state=idle:app=dsh-tui') + 'Type a message')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    ptys.data(pty, osc('state=working:app=dsh-tui'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'working', prompt: null, resendsEnter: true })
    ptys.data(pty, osc('state=idle:app=dsh-tui'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null, resendsEnter: true })
  })

  it('learns the conversation it opened from the account\u2019s sessions, once it starts working', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg, acc } = dsh(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux', dshListPollMs: 20 })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    const put = (id: string, folder: string, createdAt: number): void => {
      const dir = path.join(acc, 'sessions', '--w--', id)
      fs.mkdirSync(dir, { recursive: true })
      const events = [{ type: 'session', version: 4, id, createdAt, cwd: folder, delegationDepth: 0 }, { type: 'user/message', seq: 1, time: createdAt, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }]
      fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(events.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n')))))
    }
    put('11111111-2222-4333-8444-555555555555', cwd, AT.getTime() - 60_000)
    put('22222222-2222-4333-8444-555555555555', path.join(root, 'other'), AT.getTime() + 3_000)
    ptys.data(pty, osc('state=working:app=dsh-tui'))
    put('33333333-2222-4333-8444-555555555555', cwd, AT.getTime() + 4_000)
    await until(() => m.record(row.id)?.conversationId)
    expect(m.record(row.id)?.conversationId).toBe('33333333-2222-4333-8444-555555555555')
    ptys.exit(pty)
    await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened[1].args).toEqual(['.', '--backend=dsh', '--resume', '33333333-2222-4333-8444-555555555555'])
  })

  /** A conversation DeepSeek made in `folder` of the account `acc`. */
  function putDsh(acc: string, id: string, folder: string, createdAt: number): void {
    const dir = path.join(acc, 'sessions', '--w--', id)
    fs.mkdirSync(dir, { recursive: true })
    const events = [{ type: 'session', version: 4, id, createdAt, cwd: folder, delegationDepth: 0 }, { type: 'user/message', seq: 1, time: createdAt, data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }]
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat(events.map((e) => zlib.zstdCompressSync(Buffer.from(JSON.stringify(e) + '\n')))))
  }

  // Review, Important 1: DeepSeek makes the conversations in the order the first messages were sent, so the tab that went
  // working first takes the first one made, whichever tab reads the account's sessions first
  it('gives two tabs on one account and folder their conversations in the order they went working', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg, acc } = dsh(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux', dshListPollMs: 600 })
    const a = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const b = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    // A reads at 600 ms (nothing yet) and again at 1200; B, working from 400 ms, reads first at 1000, after the first is made
    ptys.data(ptys.opened[0].id, osc('state=working:app=dsh-tui'))
    await sleep(400)
    ptys.data(ptys.opened[1].id, osc('state=working:app=dsh-tui'))
    await sleep(400)
    putDsh(acc, '44444444-2222-4333-8444-555555555555', cwd, AT.getTime() + 4_000)
    await until(() => m.record(a.id)?.conversationId ?? m.record(b.id)?.conversationId)
    putDsh(acc, '55555555-2222-4333-8444-555555555555', cwd, AT.getTime() + 5_000)
    await until(() => m.record(a.id)?.conversationId !== undefined && m.record(b.id)?.conversationId !== undefined)
    expect(m.record(a.id)?.conversationId).toBe('44444444-2222-4333-8444-555555555555')
    expect(m.record(b.id)?.conversationId).toBe('55555555-2222-4333-8444-555555555555')
  })

  // Review, Minor 5: a first turn slower than the reads it is given (a slow disk) is looked for again at the next one
  it('looks for its conversation again at its next turn when the reads of the first ran out', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg, acc } = dsh(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux', dshListPollMs: 10 })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    ptys.data(pty, osc('state=working:app=dsh-tui'))
    await sleep(400)
    ptys.data(pty, osc('state=idle:app=dsh-tui'))
    putDsh(acc, '66666666-2222-4333-8444-555555555555', cwd, AT.getTime() + 4_000)
    ptys.data(pty, osc('state=working:app=dsh-tui'))
    expect(await until(() => m.record(row.id)?.conversationId, 3_000)).toBe('66666666-2222-4333-8444-555555555555')
  })
})

// Hermes Agent 1.0.7 (measured 2026-12-18, a stand-in model, no account of any provider)
describe('agent terminals: Hermes Agent', () => {
  const V = { checkVersion: async () => ({ version: '1.0.7', min: null, refusal: null }) }
  /** An account: the Hermes profile astera-work in a root of its own. */
  function hermes(root: string): { reg: ExternalReviewer; profile: string } {
    const profile = path.join(root, 'hermes', 'profiles', 'astera-work')
    return { reg: { id: 'ext_00000e01', name: 'Hermes work', command: 'hermes', ...accountFields('hermes', profile), preset: 'hermes' }, profile }
  }
  /** A skills folder holding the orchestration stub, as the Host's shuttle has it. */
  function withSkills(root: string) {
    const skillsPath = path.join(root, 'skills')
    fs.mkdirSync(skillsPath, { recursive: true })
    fs.writeFileSync(path.join(skillsPath, 'orchestration-stub.md'), '---\nname: astera-orchestration\n---\nUse `astera`.\n')
    return { orchEnv: () => ({ cliPath: path.join(root, 'orch', 'astera'), skillsPath }) }
  }

  // The person's decision (spec 2026-12-19): Hermes's shell commands see nothing of Astera's session, so the commands
  // kept from an agent's session stay kept from it by the one mark
  it('opens its TUI with only the mark of an agent\u2019s shell: no Astera session, token, commands or guide', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg } = hermes(root)
    const inherited = { PATH: '/usr/bin', HOME: '/home/me', ASTERA_SESSION: 'the-parent-session', ASTERA_GATEWAY_TOKEN: 'the-parent-token', ASTERA_AGENT_SHELL: '0' }
    const { m, ptys, asked } = managerOf(profileDir, [reg], { ...V, ...withSkills(root), platform: 'linux', env: () => ({ ...inherited }) })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    expect(asked).toEqual([{ command: 'hermes', args: ['chat', '--tui'] }])
    const env = ptys.opened[0].opts.env
    expect(env).toMatchObject({ ASTERA_AGENT_SHELL: '1', HOME: '/home/me', PATH: '/usr/bin' })
    for (const k of ['ASTERA_CLI', 'ASTERA_PROFILE_DIR', 'ASTERA_SKILLS', 'ASTERA_SESSION', 'ASTERA_GATEWAY_TOKEN', 'ASTERA_GATEWAY_GRANT']) expect(env, k).not.toHaveProperty(k)
    expect(fs.existsSync(guidePathsOf(terminalsDir(profileDir)).agySkill)).toBe(false)
    expect(m.record(row.id)).toMatchObject({ preset: 'hermes', status: 'osc7501' })
    // An agent beside it is given all of it as before
    const agy = managerOf(profileDir, [AGY], { ...withSkills(root), platform: 'linux' })
    const other = await agy.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(agy.ptys.opened[0].opts.env).toMatchObject({ ASTERA_SESSION: other.id, ASTERA_GATEWAY_TOKEN: 'workload-token' })
  })

  // A Job's coordinator registration edited to Hermes since: it would hold the Run's slot with no `astera` to run
  it('is not started as a Run\u2019s coordinator', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg } = hermes(root)
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux' })
    expect(await errorOf(m.create({ agentId: reg.id, cwd, coordinator: true, initialPrompt: 'Run it' }, { callerBoxed: false }))).toMatchObject({ code: 'UNSUPPORTED_AGENT' })
    expect(ptys.opened).toEqual([])
  })

  it('learns the conversation its TUI opened from its profile\u2019s store, never one a chat opened', async () => {
    const { profileDir, cwd, root } = folders()
    const { reg, profile } = hermes(root)
    fakeHermes.list = []
    fakeHermes.homes = []
    const { m, ptys } = managerOf(profileDir, [reg], { ...V, platform: 'linux', dshListPollMs: 20 })
    const row = await m.create({ agentId: reg.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    const made = (id: string, openedIn: 'terminal' | 'chat', s: number): AgentConversation => {
      const at = new Date(AT.getTime() + s * 1000).toISOString()
      return { kind: 'hermes', store: 'hermes', id, title: 't', folder: cwd, updatedAt: at, createdAt: at, openedIn }
    }
    ptys.data(pty, osc('state=working:app=hermes'))
    fakeHermes.list.push(made('20261210_090002_aaaaaa', 'chat', 2), made('20261210_090004_bbbbbb', 'terminal', 4))
    expect(await until(() => m.record(row.id)?.conversationId)).toBe('20261210_090004_bbbbbb')
    expect(fakeHermes.homes[0]).toBe(profile)
    ptys.exit(pty)
    await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened[1].args).toEqual(['chat', '--tui', '--resume', '20261210_090004_bbbbbb'])
  })

  it('looks in the profile its root has in use for the PC\u2019s own Hermes, on the Host\u2019s platform', async () => {
    const { profileDir, cwd } = folders()
    const pc: ExternalReviewer = { id: 'ext_00000e02', name: 'Hermes Agent', command: 'hermes', args: ['acp'], preset: 'hermes' }
    fakeHermes.list = []
    fakeHermes.homes = []
    const { m, ptys } = managerOf(profileDir, [pc], { ...V, platform: 'linux', homedir: () => '/h/me', env: () => ({ PATH: '/usr/bin' }), dshListPollMs: 20 })
    await m.create({ agentId: pc.id, cwd }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=working:app=hermes'))
    expect(await until(() => fakeHermes.homes[0])).toBe('/h/me/.hermes')
  })
})

describe('agent terminals: Copilot', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const V = { checkVersion: async () => ({ version: '1.0.128', min: null, refusal: null }) }
  /** A Copilot folder: `signedIn`, `trusted` folders and `settings` as Copilot writes them. */
  function copilotHomeAt(dir: string, o: { signedIn?: boolean; trusted?: string[]; settings?: Record<string, unknown> } = {}): string {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'config.json'), `// User settings belong in settings.json.\n${JSON.stringify({ ...(o.signedIn ? { lastLoggedInUser: { host: 'https://github.com', login: 'octocat' } } : {}), trustedFolders: o.trusted ?? [] })}`)
    if (o.settings !== undefined) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(o.settings))
    return dir
  }
  const account = (dir: string): ExternalReviewer => ({ ...COPILOT, id: 'ext_0000c0b2', name: 'work', ...accountFields('copilot', dir) })

  it('starts on a conversation of its own name, which its record and its pty keep, and reads no status file', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true, trusted: [cwd] })
    const launch: LaunchGate = { check: async () => ({ ok: true, env: { COPILOT_HOME: dir }, secretNames: [] }) }
    const { m, ptys } = managerOf(profileDir, [account(dir)], { ...V, launch })
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    const { args, opts, meta } = ptys.opened[0]
    const conversation = (args as string[])[1]
    expect(args).toEqual(['--session-id', conversation, '-i', '/permissions default'])
    expect(conversation).toMatch(UUID)
    expect(opts.env).toMatchObject({ COPILOT_HOME: dir, ASTERA_SESSION: row.id })
    expect(m.record(row.id)).toMatchObject({ preset: 'copilot', conversationId: conversation, status: 'osc7501' })
    expect(meta).toMatchObject({ kind: 'agent', restore: { conversationId: conversation } })
    expect(row).toMatchObject({ agent: { id: 'github-copilot-cli' }, sources: { status: 'osc7501', prompt: 'osc7501', usage: 'none', conversation: 'store' } })
    ptys.data(ptys.opened[0].id, osc('state=working:app=copilot'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'working', prompt: null })
    await writeStatus(statusFileOf(profileDir, row.id), { state: 'idle', conversationId: 'another' })
    await sleep(120)
    expect(m.turnOf(row.id)?.state).toBe('working')
    expect(m.record(row.id)?.conversationId).toBe(conversation)
  })

  it("a folder nobody signed in to is kept from the PC's GitHub sign-in; the PC's own is not", async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { trusted: [cwd] })
    const { m, ptys } = managerOf(profileDir, [COPILOT, account(dir)], { ...V, homedir: () => root })
    await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    await m.create({ agentId: COPILOT.id, cwd }, { callerBoxed: false })
    expect(ptys.opened[0].args).toContain('--no-auto-login')
    expect(ptys.opened[1].args).not.toContain('--no-auto-login')
    const byToken = account(dir)
    const t = managerOf(profileDir, [{ ...byToken, env: [...(byToken.env ?? []), { name: 'GH_TOKEN', secret: true }] }], V)
    await t.m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    expect(t.ptys.opened[0].args).not.toContain('--no-auto-login')
  })

  it('a session that asks says so first, and is refused a first prompt its settings would not ask for', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true, trusted: [cwd] })
    const { m, ptys } = managerOf(profileDir, [account(dir)], V)
    await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    expect(ptys.opened[0].args).toEqual(expect.arrayContaining(['-i', '/permissions default']))
    const e = await errorOf(m.create({ agentId: 'ext_0000c0b2', cwd, initialPrompt: 'go' }, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'COMMAND_REFUSED', agent: 'work' })
    expect(e.message).toContain('defaultPermissionMode')
    expect(ptys.opened).toHaveLength(1)
  })

  it('opens a past conversation of its own', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true, trusted: [cwd] })
    const { m, ptys } = managerOf(profileDir, [account(dir)], V)
    const id = '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10'
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd, conversation: { id, store: 'copilot' } }, { callerBoxed: false })
    expect((ptys.opened[0].args as string[]).slice(0, 2)).toEqual(['--session-id', id])
    expect(m.record(row.id)?.conversationId).toBe(id)
  })

  it('resumes in the conversation it was started on', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true, trusted: [cwd] })
    const { m, ptys } = managerOf(profileDir, [account(dir)], V)
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    const conversation = m.record(row.id)?.conversationId
    ptys.exit(ptys.opened[0].id)
    await m.resume(row.id, { callerBoxed: false })
    expect((ptys.opened[1].args as string[]).slice(0, 2)).toEqual(['--session-id', conversation])
  })

  // Measured (1.0.128): it says `idle` first and then asks whether the folder can be trusted, so that first `idle` is no
  // free session: what the Host types there, with its Enter, would answer for the person
  it('in a folder it has not been told to trust, its first idle is a question until a person answers', async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true })
    const { m, ptys } = managerOf(profileDir, [account(dir)], V)
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    ptys.data(pty, osc('state=idle:app=copilot'))
    ptys.data(pty, 'Do you trust the files in this folder?')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    ptys.personEnter = true
    ptys.data(pty, 'MCP Servers reloaded')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
    expect(told).toEqual([
      { state: 'waiting', prompt: 'question', alive: true, notify: false },
      { state: 'waiting', prompt: null, alive: true, notify: false }
    ])
  })

  // Measured (1.0.128): 1 and 2 answer at once, with no Enter; the arrows only move
  it('a number answers it as an Enter does', async () => {
    const { profileDir, cwd, root } = folders()
    const { m, ptys } = managerOf(profileDir, [account(copilotHomeAt(path.join(root, 'acc'), { signedIn: true }))], V)
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    ptys.data(pty, osc('state=idle:app=copilot'))
    ptys.personKey = '\x1b[B'
    ptys.data(pty, '❯ 2. Yes')
    expect(m.turnOf(row.id)?.prompt).toBe('question')
    ptys.personKey = '2'
    ptys.data(pty, 'MCP Servers reloaded')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
  })

  it('a turn it starts there says by itself that the folder was answered for', async () => {
    const { profileDir, cwd, root } = folders()
    const { m, ptys } = managerOf(profileDir, [account(copilotHomeAt(path.join(root, 'acc'), { signedIn: true, settings: { defaultPermissionMode: 'manual' } }))], V)
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd, initialPrompt: 'go' }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    for (const state of ['idle', 'working', 'done']) ptys.data(pty, osc(`state=${state}:app=copilot`))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
  })

  it("reads its last answer from its account's folder", async () => {
    const { profileDir, cwd, root } = folders()
    const dir = copilotHomeAt(path.join(root, 'acc'), { signedIn: true, trusted: [cwd] })
    const { m } = managerOf(profileDir, [account(dir)], { ...V, homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: 'ext_0000c0b2', cwd }, { callerBoxed: false })
    expect(await m.lastAnswer(row.id)).toBeNull()
    const at = path.join(dir, 'session-state', m.record(row.id)?.conversationId ?? '')
    fs.mkdirSync(at, { recursive: true })
    fs.writeFileSync(path.join(at, 'workspace.yaml'), `id: ${m.record(row.id)?.conversationId}\ncwd: ${cwd}\n`)
    fs.writeFileSync(path.join(at, 'events.jsonl'), `${JSON.stringify({ type: 'assistant.message', timestamp: '2026-12-16T13:00:00.000Z', data: { content: ' the answer ' } })}\n`)
    expect(await m.lastAnswer(row.id)).toBe('the answer')
  })
})

// S5b Task 5: where a session stands. agy's state is its OSC 7501 records in the pty's output; OpenCode's is the status
// file its plugin writes. agy's status file gives its conversation, model and usage, and its state only until a record
// arrives. A person is told of a turn into waiting (the manager's `notify`), never of the first state after the start.
describe('agent terminals: state', () => {
  it('agy: working, blocked permission and done from the pty give working, waiting permission and waiting', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ptyId = ptys.opened[0].id
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    ptys.data(ptyId, `\x1b[2Jhello ${osc('state=working')} more`)
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'working', prompt: null })
    expect(m.list()[0]).toMatchObject({ id: row.id, state: 'working' })
    // A record cut across two chunks
    const blocked = osc('state=blocked:kind=permission')
    ptys.data(ptyId, blocked.slice(0, 9))
    expect(m.turnOf(row.id)?.state).toBe('working')
    ptys.data(ptyId, blocked.slice(9))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    // A child's record says nothing about the session
    ptys.data(ptyId, osc('state=working:id=sub1'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    ptys.data(ptyId, osc('state=done'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
    expect(m.list()[0]).toMatchObject({ state: 'waiting' })
    // Another pty's output is not this session's
    ptys.data('another-pty', osc('state=working'))
    expect(m.turnOf(row.id)?.state).toBe('waiting')
    // clear: the program no longer says
    ptys.data(ptyId, osc('state=clear'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    expect(m.turnOf('agt_000000000000')).toBeNull()
  })

  it('the first state after start never notifies; working to waiting notifies once', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const told: Array<[string, AgentTerminalSignal]> = []
    const off = m.subscribe((id, s) => told.push([id, s]))
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ptyId = ptys.opened[0].id
    ptys.data(ptyId, osc(`state=working:title=${b64('빌드 고치기')}`))
    // The same state again is no news at all
    ptys.data(ptyId, osc('state=working'))
    ptys.data(ptyId, osc('state=idle'))
    ptys.data(ptyId, osc('state=done'))
    ptys.data(ptyId, osc('state=working'))
    ptys.data(ptyId, osc('state=blocked:kind=permission'))
    ptys.data(ptyId, osc('state=blocked:kind=permission'))
    // A question after a permission is another prompt
    ptys.data(ptyId, osc('state=blocked:kind=question'))
    ptys.data(ptyId, osc('state=idle'))
    expect(told).toEqual([
      [row.id, { state: 'working', prompt: null, title: '빌드 고치기', alive: true, notify: false }],
      [row.id, { state: 'waiting', prompt: null, alive: true, notify: true }],
      [row.id, { state: 'working', prompt: null, alive: true, notify: false }],
      [row.id, { state: 'waiting', prompt: 'permission', alive: true, notify: true }],
      [row.id, { state: 'waiting', prompt: 'question', alive: true, notify: true }],
      [row.id, { state: 'waiting', prompt: null, alive: true, notify: false }]
    ])
    // A subscriber that throws does not stop the others or the session
    m.subscribe(() => {
      throw new Error('a bad subscriber')
    })
    ptys.data(ptyId, osc('state=working'))
    expect(told[told.length - 1]).toEqual([row.id, { state: 'working', prompt: null, alive: true, notify: false }])
    off()
    ptys.data(ptyId, osc('state=idle'))
    expect(told).toHaveLength(7)
    expect(m.turnOf(row.id)?.state).toBe('waiting')
  })

  it('a state reported before a send reads unknown to the wait that began after it', async () => {
    const { profileDir, cwd } = folders()
    let clock = 1_000_000
    const { m, ptys } = managerOf(profileDir, [AGY], { now: () => new Date(clock) })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ptyId = ptys.opened[0].id
    ptys.data(ptyId, osc('state=idle'))
    clock = 1_000_500
    // The send began at 1_000_200: the idle is the turn before's
    expect(m.turnOf(row.id, 1_000_200)).toEqual({ alive: true, state: 'unknown', prompt: null })
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
    // The same state said again after the send is still the turn before's: only a change is stamped
    ptys.data(ptyId, osc('state=idle'))
    expect(m.turnOf(row.id, 1_000_200)).toEqual({ alive: true, state: 'unknown', prompt: null })
    ptys.data(ptyId, osc('state=working'))
    expect(m.turnOf(row.id, 1_000_200)).toEqual({ alive: true, state: 'working', prompt: null })
    clock = 1_000_900
    ptys.data(ptyId, osc('state=idle'))
    expect(m.turnOf(row.id, 1_000_200)).toEqual({ alive: true, state: 'waiting', prompt: null })
  })

  it("a status file's state is stamped with the file's own time, and a rewrite that changes no state is not a new one", async () => {
    const { profileDir, cwd } = folders()
    // The Host's clock is long past every send here: only the files' times can place their states
    const { m } = managerOf(profileDir, [AGY, OPENCODE], { now: () => new Date(9_000_000) })
    const agy = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const since = 2_000_000
    // agy before any OSC 7501 record: the turn before ended at 1_999_000, and each statusLine run after the send
    // rewrites the file with a new time and the same state
    await writeStatus(statusFileOf(profileDir, agy.id), { at: 1_999_000, agent_state: 'idle' })
    await until(() => m.turnOf(agy.id)?.state === 'waiting')
    expect(m.turnOf(agy.id, since)).toEqual({ alive: true, state: 'unknown', prompt: null })
    await writeStatus(statusFileOf(profileDir, agy.id), { at: 2_000_500, agent_state: 'idle', model: { id: 'gemini-3-pro' } })
    await until(() => m.modelOf(agy.id) === 'gemini-3-pro')
    expect(m.turnOf(agy.id, since)).toEqual({ alive: true, state: 'unknown', prompt: null })
    await writeStatus(statusFileOf(profileDir, agy.id), { at: 2_001_000, agent_state: 'working' })
    await until(() => m.turnOf(agy.id)?.state === 'working')
    expect(m.turnOf(agy.id, since)).toEqual({ alive: true, state: 'working', prompt: null })
    // OpenCode: a turn end written just before the send, though read after it, is the turn before's
    await writeStatus(statusFileOf(profileDir, oc.id), { at: 1_999_900, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await until(() => m.turnOf(oc.id)?.state === 'waiting')
    expect(m.turnOf(oc.id, since)).toEqual({ alive: true, state: 'unknown', prompt: null })
    await writeStatus(statusFileOf(profileDir, oc.id), { at: 2_000_100, state: 'working', prompt: null, sessionId: 'ses_1' })
    await until(() => m.turnOf(oc.id)?.state === 'working')
    await writeStatus(statusFileOf(profileDir, oc.id), { at: 2_000_900, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await until(() => m.turnOf(oc.id)?.state === 'waiting')
    expect(m.turnOf(oc.id, since)).toEqual({ alive: true, state: 'waiting', prompt: null })
  })

  // S5b Task 7 (carried from Task 5's review): OpenCode's plugin writes only on a change, so a file whose own time is
  // newer than the session's state is a turn the Host's read missed the middle of (busy, then an error at once, within
  // the 30 ms a watch is let settle): the same state, timed anew, so a send's wait sees its turn end. agy's statusLine
  // rewrites its file on a timer, so there a rewrite saying the same is not (the test above)
  it("an OpenCode file newer than the session's state times it anew though it says the same, and tells nobody", async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [OPENCODE], { now: () => new Date(9_000_000) })
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const file = statusFileOf(profileDir, oc.id)
    const since = 2_000_000
    await writeStatus(file, { at: 1_999_000, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await until(() => m.turnOf(oc.id)?.state === 'waiting')
    expect(m.turnOf(oc.id, since)).toEqual({ alive: true, state: 'unknown', prompt: null })
    // The send's turn, busy and then an error at once: the Host reads only the last write
    await writeStatus(file, { at: 2_000_400, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await until(() => m.turnOf(oc.id, since)?.state === 'waiting')
    expect(m.turnOf(oc.id, since)).toEqual({ alive: true, state: 'waiting', prompt: null })
    // A file older than the state it gave is no later turn: its time stands
    await writeStatus(file, { at: 2_000_100, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await sleep(150)
    expect(m.turnOf(oc.id, 2_000_300)).toEqual({ alive: true, state: 'waiting', prompt: null })
    // Nothing changed for anyone listening: only the first state was told, and silently, and once more with the session's
    // conversation (the file's first read gave it)
    expect(told).toEqual([
      { state: 'waiting', prompt: null, alive: true, notify: false },
      { state: 'waiting', prompt: null, alive: true, notify: false }
    ])
  })

  it('a session that ends before it reported anything, or after a clear, still tells its end', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const told: Array<[string, AgentTerminalSignal]> = []
    m.subscribe((id, s) => told.push([id, s]))
    const quiet = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const cleared = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const [quietPty, clearedPty] = ptys.opened.map((o) => o.id)
    ptys.exit(quietPty)
    ptys.data(clearedPty, osc('state=working'))
    ptys.data(clearedPty, osc('state=clear'))
    ptys.exit(clearedPty)
    // A second exit of the same pty is no second end
    ptys.exit(clearedPty)
    expect(told).toEqual([
      [quiet.id, { state: 'unknown', prompt: null, alive: false, notify: false }],
      [cleared.id, { state: 'working', prompt: null, alive: true, notify: false }],
      [cleared.id, { state: 'unknown', prompt: null, alive: true, notify: false }],
      [cleared.id, { state: 'unknown', prompt: null, alive: false, notify: false }]
    ])
  })

  it('opencode: status.json busy then permission gives working then waiting permission', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE])
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const file = statusFileOf(profileDir, row.id)
    await writeStatus(file, { at: 1, state: 'working', prompt: null, sessionId: 'ses_one' })
    await until(() => m.turnOf(row.id)?.state === 'working')
    await writeStatus(file, { at: 2, state: 'waiting', prompt: 'permission', sessionId: 'ses_one' })
    await until(() => m.turnOf(row.id)?.state === 'waiting')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    expect(m.list()[0]).toMatchObject({ state: 'waiting' })
    expect(told).toEqual([
      { state: 'working', prompt: null, alive: true, notify: false },
      // the file's first read also gave the conversation: the state told again, to nobody
      { state: 'working', prompt: null, alive: true, notify: false },
      { state: 'waiting', prompt: 'permission', alive: true, notify: true }
    ])
    // A half-written file, and one that is not the plugin's, keep the last good state
    fs.writeFileSync(file, '{"at": 3, "state": "work')
    await sleep(150)
    await writeStatus(file, '[1, 2, 3]')
    await sleep(150)
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    // OSC 7501 in an OpenCode pty is not its source
    ptys.data(ptys.opened[0].id, osc('state=working'))
    expect(m.turnOf(row.id)?.state).toBe('waiting')
    // OpenCode reports no usage
    expect(m.usageOf(row.id)).toBeNull()
  })

  it("agy: the status file gives the state only until an OSC 7501 record arrives, and the model and usage always", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const file = statusFileOf(profileDir, row.id)
    await writeStatus(file, { agent_state: 'working' })
    await until(() => m.turnOf(row.id)?.state === 'working')
    ptys.data(ptys.opened[0].id, osc('state=idle'))
    expect(m.turnOf(row.id)?.state).toBe('waiting')
    await writeStatus(file, { agent_state: 'working', model: { display_name: 'Gemini 3 Pro' } })
    await until(() => m.modelOf(row.id) === 'Gemini 3 Pro')
    expect(m.turnOf(row.id)?.state).toBe('waiting')
    expect(m.usageOf(row.id)).toBeNull()
  })

  it('a status file change the folder watch reports is read at once', async () => {
    const { profileDir, cwd } = folders()
    const watches: Array<{ dir: string; cb: (event: string, name: string | null) => void; closed: boolean }> = []
    const { m, ptys } = managerOf(profileDir, [OPENCODE], {
      // Only the watch reads it: the poll is far off
      statusPollMs: 60_000,
      watch: (dir, cb) => {
        const w = { dir, cb, closed: false }
        watches.push(w)
        return { close: () => void (w.closed = true), on: () => undefined }
      }
    })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(watches.map((w) => w.dir)).toEqual([path.join(terminalsDir(profileDir), row.id)])
    // The first read at the start found no file yet
    await sleep(50)
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, state: 'working', prompt: null, sessionId: null })
    watches[0].cb('rename', 'status.json')
    await until(() => m.turnOf(row.id)?.state === 'working')
    // Its end closes the watch
    ptys.exit(ptys.opened[0].id)
    expect(watches[0].closed).toBe(true)
  })

  it('two sessions in one cwd keep their own states', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE])
    const agyA = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const agyB = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ocA = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const ocB = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=working'))
    ptys.data(ptys.opened[1].id, osc('state=blocked:kind=question'))
    await writeStatus(statusFileOf(profileDir, ocA.id), { at: 1, state: 'waiting', prompt: 'permission', sessionId: 'ses_a' })
    await writeStatus(statusFileOf(profileDir, ocB.id), { at: 1, state: 'working', prompt: null, sessionId: 'ses_b' })
    await until(() => m.turnOf(ocA.id)?.state === 'waiting' && m.turnOf(ocB.id)?.state === 'working')
    expect(m.turnOf(agyA.id)).toEqual({ alive: true, state: 'working', prompt: null })
    expect(m.turnOf(agyB.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    expect(m.turnOf(ocA.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    expect(m.turnOf(ocB.id)).toEqual({ alive: true, state: 'working', prompt: null })
  })

  it('the conversation id reaches the registry and the pty note', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE])
    const agy = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const [agyPty, ocPty] = ptys.opened.map((o) => o.id)
    const conversations = async (): Promise<Record<string, string | undefined>> =>
      Object.fromEntries((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.conversationId]))
    await writeStatus(statusFileOf(profileDir, agy.id), { agent_state: 'idle', conversation_id: 'conv-1' })
    await writeStatus(statusFileOf(profileDir, oc.id), { at: 1, state: 'waiting', prompt: null, sessionId: 'ses_1' })
    await untilAsync(async () => {
      const c = await conversations()
      return c[agy.id] === 'conv-1' && c[oc.id] === 'ses_1'
    })
    // The same id again is not written again; a new one is
    await writeStatus(statusFileOf(profileDir, agy.id), { agent_state: 'working', conversation_id: 'conv-1', model: { id: 'gemini-3-pro' } })
    await until(() => m.modelOf(agy.id) === 'gemini-3-pro')
    await writeStatus(statusFileOf(profileDir, agy.id), { agent_state: 'idle', conversation_id: 'conv-2' })
    await untilAsync(async () => (await conversations())[agy.id] === 'conv-2')
    expect(ptys.notes.filter(([id]) => id === agyPty)).toEqual([
      [agyPty, { conversationId: 'conv-1' }],
      [agyPty, { conversationId: 'conv-2' }]
    ])
    expect(ptys.notes.filter(([id]) => id === ocPty)).toEqual([[ocPty, { conversationId: 'ses_1' }]])
    // The record keeps everything else it had
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === agy.id)).toMatchObject({ agentId: AGY.id, preset: 'antigravity', cwd, status: 'osc7501' })
  })

  it("agy usage reaches sessions facts; an opencode row's usage is null", async () => {
    const { profileDir, cwd } = folders()
    // Its OpenCode store is under a home that holds none: the person's own is never read by a test
    const { m } = managerOf(profileDir, [AGY, OPENCODE], { homedir: () => path.join(profileDir, 'nowhere') })
    const agy = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, agy.id), {
      agent_state: 'idle',
      model: { id: 'gemini-3-pro', display_name: 'Gemini 3 Pro' },
      context_window: { used_percentage: 41.6, total_input_tokens: 83_200, context_window_size: 200_000 },
      quota: { gemini_weekly: { remaining_fraction: 0.75, reset_time: '2026-12-14T00:00:00Z' } }
    })
    await writeStatus(statusFileOf(profileDir, oc.id), { at: 1, state: 'waiting', prompt: 'question', sessionId: 'ses_1' })
    await until(() => m.usageOf(agy.id) !== null && m.turnOf(oc.id)?.state === 'waiting')
    // The Host's own reads: the rows and turns through the sessions it lists, the usage from the manager
    const sessions = registrySessions({
      ptys: { list: () => [] } as never,
      procs: { list: () => [] } as never,
      hookEventsDir: path.join(profileDir, 'hook-events'),
      accounts: async () => [],
      agentTerminals: m
    })
    const facts = createSessionFacts({
      sessionById: (id) => sessions.sessionById!(id),
      sessionTurn: (id) => sessions.sessionTurn(id),
      statusLinePayload: async () => null,
      rolloutOf: () => null,
      lastWrite: () => null,
      chats: null,
      agentTerminals: m
    })
    expect(await facts.factsOf(agy.id)).toEqual({
      id: agy.id,
      alive: true,
      status: 'waiting',
      prompt: null,
      usage: { context: { usedPercent: 42, usedTokens: 83_200, windowSize: 200_000 }, session: null, weekly: { usedPercent: 25, resetsAt: '2026-12-14T00:00:00Z' } },
      model: 'Gemini 3 Pro',
      sources: { status: 'osc7501', prompt: 'osc7501', usage: 'agent-statusline', conversation: 'store' }
    })
    expect(await facts.factsOf(oc.id)).toEqual({
      id: oc.id,
      alive: true,
      status: 'waiting',
      prompt: 'question',
      usage: null,
      model: null,
      sources: { status: 'plugin', prompt: 'plugin', usage: 'none', conversation: 'store' }
    })
  })

  it('pty exit makes the state unknown and alive false', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ptyId = ptys.opened[0].id
    const file = statusFileOf(profileDir, row.id)
    ptys.data(ptyId, osc('state=working'))
    await writeStatus(file, { agent_state: 'working', conversation_id: 'conv-1' })
    await untilAsync(async () => (await readAgentTerminalRegistry(profileDir))[0]?.conversationId === 'conv-1')
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    // Its last words before it ended: the file is read once more at the end, for the conversation a resume needs
    await writeStatus(file, { agent_state: 'idle', conversation_id: 'conv-2' })
    ptys.exit(ptyId)
    expect(m.turnOf(row.id)).toEqual({ alive: false, state: 'unknown', prompt: null })
    expect(m.list()[0]).toMatchObject({ id: row.id, alive: false, state: 'unknown' })
    expect(told).toEqual([{ state: 'unknown', prompt: null, alive: false, notify: false }])
    await untilAsync(async () => (await readAgentTerminalRegistry(profileDir))[0]?.conversationId === 'conv-2')
    expect(m.turnOf(row.id)).toEqual({ alive: false, state: 'unknown', prompt: null })
    // Nothing after its end moves it, and its status file is no longer read
    ptys.data(ptyId, osc('state=working'))
    await sleep(100)
    await writeStatus(file, { agent_state: 'working', conversation_id: 'conv-3' })
    await sleep(200)
    expect(m.turnOf(row.id)).toEqual({ alive: false, state: 'unknown', prompt: null })
    expect(told).toEqual([{ state: 'unknown', prompt: null, alive: false, notify: false }])
    expect((await readAgentTerminalRegistry(profileDir))[0]?.conversationId).toBe('conv-2')
    // One data and one exit listener for the whole manager, whatever its sessions
    expect(ptys.listeners()).toBe(2)
  })
})

/** A session that reported `conversation` in its status file and then ended, once its record holds the conversation. */
async function endedWith(profileDir: string, ptys: ReturnType<typeof fakePtys>, row: { id: string; ptyId?: string }, preset: 'antigravity' | 'opencode', conversation: string): Promise<void> {
  const file = statusFileOf(profileDir, row.id)
  await writeStatus(file, preset === 'antigravity' ? { agent_state: 'idle', conversation_id: conversation } : { at: 1, state: 'waiting', prompt: null, sessionId: conversation })
  await untilAsync(async () => (await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.conversationId === conversation)
  ptys.exit(row.ptyId!)
}

/** The Host's launch gate over `profileDir`, as index.ts builds it, with the real agent store: its registrations are
 *  `regs()`, and each check it is asked is kept. */
function hostGate(profileDir: string, regs: () => Promise<readonly ExternalReviewer[]>) {
  const store = agentSecretStore(profileDir)
  const trust = agentTrust(store)
  const gate = createLaunchGate({ actor: 'host', registrations: regs, trust, secrets: agentSecrets(store) })
  const asked: Array<{ id: string; ctx: LaunchContext | undefined }> = []
  const launch: LaunchGate = {
    check: (r, ctx) => {
      asked.push({ id: r.id, ctx })
      return gate.check(r, ctx)
    }
  }
  return { launch, trust, asked }
}

// Custom agents Task 6: no registered agent's program runs in a terminal, `--version` included, before the launch gate
// answers; the registration's env goes over agentChildEnv's and under Astera's own values.
describe('agent terminals: the launch gate', () => {
  it('refuses an untrusted terminal the same way', async () => {
    const { profileDir, cwd } = folders()
    const g = hostGate(profileDir, async () => [AGY])
    // The store's key exists already, so nothing is marked as confirmed on this first check
    await g.trust.confirm([])
    const { m, ptys, asked, versions } = managerOf(profileDir, [AGY], { launch: g.launch })
    expect(await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))).toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'Google Antigravity' })
    // No PTY, no version asked, no command looked up, nothing written
    expect(ptys.opened).toEqual([])
    expect(versions).toEqual([])
    expect(asked).toEqual([])
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
    expect(m.list()).toEqual([])
  })

  it('a gate that fails stops the start too: it is never read as an answer', async () => {
    const { profileDir, cwd } = folders()
    const broken: LaunchGate = {
      check: async () => {
        throw new Error('the gate broke')
      }
    }
    const { m, ptys, versions } = managerOf(profileDir, [AGY], { launch: broken })
    expect((await errorOf(m.create({ agentId: AGY.id, cwd }, { callerBoxed: false }))).message).toBe('the gate broke')
    expect(ptys.opened).toEqual([])
    expect(versions).toEqual([])
  })

  it("adds the registration env after agentChildEnv and before Astera's own, over a hidden name, the version check's too", async () => {
    // The base env from d.env(cwd) has no MY_API_KEY (Credentials hid it) and a MY_REGION of its own; the gate answers both,
    // and an Astera name it could never hold (reserved) to show Astera's own value is set after it
    const { profileDir, cwd } = folders()
    const versionEnvs: NodeJS.ProcessEnv[] = []
    const lookupEnvs: Array<NodeJS.ProcessEnv | undefined> = []
    const asked: Array<LaunchContext | undefined> = []
    const launch: LaunchGate = {
      check: async (_r, ctx) => {
        asked.push(ctx)
        return { ok: true, env: { MY_REGION: 'ap-northeast-2', MY_API_KEY: 'sk-test-12345678', ASTERA_SESSION: 'from-the-gate' }, secretNames: ['MY_API_KEY'] }
      }
    }
    const { m, ptys } = managerOf(profileDir, [AGY], {
      launch,
      env: () => ({ PATH: '/usr/bin', MY_REGION: 'from-the-host' }),
      checkVersion: async (_a, env) => {
        versionEnvs.push(env)
        return { version: '1.19.6', min: null, refusal: null }
      },
      resolveCommand: async (r, _p, env) => {
        lookupEnvs.push(env)
        return { ok: true, file: r.command, args: r.args }
      }
    })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const spawnedEnv = ptys.opened[0].opts.env as Record<string, string | undefined>
    expect(spawnedEnv.MY_API_KEY).toBe('sk-test-12345678')
    expect(spawnedEnv.MY_REGION).toBe('ap-northeast-2')
    expect(spawnedEnv.NO_BROWSER).toBe('true')
    expect(spawnedEnv.ASTERA_SESSION).toBe(row.id)
    expect(versionEnvs[0].MY_API_KEY).toBe('sk-test-12345678')
    expect(versionEnvs[0].MY_REGION).toBe('ap-northeast-2')
    // The program is looked up on the PATH the agent gets: the same environment
    expect(lookupEnvs[0]?.MY_API_KEY).toBe('sk-test-12345678')
    // Asked once, with the session's id
    expect(asked).toEqual([{ sessionId: row.id }])
    // Nothing of it in the record
    expect(JSON.stringify(await readAgentTerminalRegistry(profileDir))).not.toContain('sk-test-12345678')
  })

  it('a resume of a registration changed and not confirmed is refused, and starts once it is', async () => {
    const { profileDir, cwd } = folders()
    let agents = [AGY]
    const g = hostGate(profileDir, async () => agents)
    await g.trust.confirm([AGY])
    const { m, ptys, versions } = managerOf(profileDir, [], { agents: async () => agents, launch: g.launch })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-g')
    const changed: ExternalReviewer = { ...AGY, args: ['acp', '--verbose'] }
    agents = [changed]
    expect(await errorOf(m.resume(row.id, { callerBoxed: false }))).toMatchObject({ code: 'AGENT_UNTRUSTED', agent: 'Google Antigravity' })
    expect(ptys.opened).toHaveLength(1)
    expect(versions).toHaveLength(1)
    await g.trust.confirm([changed])
    const before = g.asked.length
    expect(await m.resume(row.id, { callerBoxed: false })).toMatchObject({ id: row.id, alive: true })
    expect(g.asked.slice(before)).toEqual([{ id: AGY.id, ctx: { sessionId: row.id } }])
    expect(ptys.opened).toHaveLength(2)
  })
})

// S5b Task 6: a stop kills the pty and keeps the record and the folder; a resume relaunches the agent on its own
// conversation in the same session (same id, folder, cwd, title and record); after a Host restart the records list as
// ended and resume the same way.
describe('agent terminals: stop and resume', () => {
  it('stop kills the pty and a second stop reads already-closed', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const ptyId = ptys.opened[0].id
    expect(await m.stop(row.id)).toEqual({ via: 'killed' })
    expect(ptys.killed).toEqual([ptyId])
    // Its end comes through the pty's exit, as any end does
    expect(m.list()[0].alive).toBe(true)
    ptys.exit(ptyId)
    expect(m.list()[0]).toMatchObject({ id: row.id, alive: false, state: 'unknown' })
    expect(await m.stop(row.id)).toEqual({ via: 'already-closed' })
    expect(ptys.killed).toEqual([ptyId])
    // A resume needs the record and the folder: a stop leaves both
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => r.id)).toEqual([row.id])
    expect(fs.existsSync(path.join(terminalsDir(profileDir), row.id, 'agy-settings.json'))).toBe(true)
    expect((await errorOf(m.stop('agt_000000000000'))).code).toBe('NOT_FOUND')
  })

  it('resume relaunches agy with --conversation <id> on the same session id', async () => {
    const { profileDir, cwd } = folders()
    let bypass = true
    const { m, ptys, asked, versions } = managerOf(profileDir, [AGY], { bypass: async () => bypass })
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    const row = await m.create({ agentId: AGY.id, cwd, title: 'agy work' }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    const settingsPath = path.join(terminalsDir(profileDir), row.id, 'agy-settings.json')
    // Asking is read again at the relaunch
    bypass = false
    told.length = 0
    const resumed = await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(2)
    const o = ptys.opened[1]
    expect(o).toMatchObject({ file: 'agy', args: ['--settings', settingsPath, '--conversation', 'conv-1'], opts: { cwd } })
    expect(o.id).not.toBe(ptys.opened[0].id)
    expect(o.meta).toEqual({ kind: 'agent', id: row.id, restore: { agentId: AGY.id, cwd, title: 'agy work', conversationId: 'conv-1' } })
    expect(o.opts.env).toMatchObject({ ASTERA_SESSION: row.id, AGY_CLI_OSC7501: 'on', ASTERA_AGENT_STATUS_OUT: statusFileOf(profileDir, row.id) })
    // The version gate and the command lookup run again; the session's settings are written again, now asking
    expect(versions).toEqual([AGY.id, AGY.id])
    expect(asked[1]).toEqual({ command: 'agy', args: ['--settings', settingsPath, '--conversation', 'conv-1'] })
    expect((JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as Record<string, unknown>).agentMode).toBe('')
    // The same session: one row, one record, updated
    // Under the new setting the relaunch skips no checks, so the row no longer says it
    const { skipsChecks: _was, ...asked1 } = row
    expect(row.skipsChecks).toBe(true)
    expect(resumed).toEqual({ ...asked1, alive: true, state: 'unknown', ptyId: o.id })
    expect(m.list()).toEqual([resumed])
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([
      { id: row.id, agentId: AGY.id, name: 'Google Antigravity', preset: 'antigravity', command: 'agy', cwd, title: 'agy work', createdAt: AT.toISOString(), startedAt: AT.toISOString(), ask: true, status: 'osc7501', conversationId: 'conv-1' }
    ])
    // Told it is live again, then its new run's states, from the new pty alone
    expect(told).toEqual([{ state: 'unknown', prompt: null, alive: true, notify: false }])
    ptys.data(ptys.opened[0].id, osc('state=working'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    ptys.data(o.id, osc('state=working'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'working', prompt: null })
    // And it ends as any session does
    ptys.exit(o.id)
    expect(m.turnOf(row.id)).toEqual({ alive: false, state: 'unknown', prompt: null })
  })

  // Release step 2, Task 3: an agent coordinator's launch prompt is its start's first prompt, on the command line; a resume
  // goes back into the conversation it left and is never handed the prompt again
  it('a start carries its initial prompt on the command line, and a resume never does', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [AGY])
    const P = 'Read C:/x/orch/specs/coordinator-run_1.md and follow the instructions in it'
    const row = await m.create({ agentId: AGY.id, cwd, startedBy: 'agent', initialPrompt: P }, { callerBoxed: false })
    const settingsPath = path.join(terminalsDir(profileDir), row.id, 'agy-settings.json')
    expect(asked[0]).toEqual({ command: 'agy', args: ['--settings', settingsPath, '-i', P] })
    expect(ptys.opened[0].args).toEqual(['--settings', settingsPath, '-i', P])
    // Nothing of it is kept for later: not in the record, not in the pty's note
    expect(JSON.stringify(await readAgentTerminalRegistry(profileDir))).not.toContain(P)
    expect(JSON.stringify(ptys.opened[0].meta)).not.toContain(P)
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened[1].args).toEqual(['--settings', settingsPath, '--conversation', 'conv-1'])
    expect(asked[1]).toEqual({ command: 'agy', args: ['--settings', settingsPath, '--conversation', 'conv-1'] })
  })

  it('resume relaunches opencode with --session <id> and writes its plugin again', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE])
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'opencode', 'ses_1')
    const plugin = path.join(terminalsDir(profileDir), 'opencode', 'plugins', 'astera-status.js')
    fs.writeFileSync(plugin, '// an older plugin')
    await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened[1]).toMatchObject({ file: 'opencode', args: ['--session', 'ses_1'], opts: { cwd, env: { OPENCODE_CONFIG_DIR: path.join(terminalsDir(profileDir), 'opencode') } } })
    expect(fs.readFileSync(plugin, 'utf8')).toBe(OPENCODE_STATUS_PLUGIN)
  })

  it('resume without a conversation id is refused 409 NO_CONVERSATION', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, versions } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    ptys.exit(ptys.opened[0].id)
    const e = await errorOf(m.resume(row.id, { callerBoxed: false }))
    expect(e.code).toBe('NO_CONVERSATION')
    expect(e.message).toContain('Google Antigravity')
    expect(e.message).toContain('start a new session')
    expect(ptys.opened).toHaveLength(1)
    expect(versions).toEqual([AGY.id])
    expect(m.list()[0].alive).toBe(false)
  })

  it('resume of a live session is refused 409 BUSY', async () => {
    const { profileDir, cwd } = folders()
    let hold: Promise<void> | null = null
    const { m, ptys } = managerOf(profileDir, [AGY], {
      checkVersion: async () => {
        if (hold) await hold
        return null
      }
    })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const live = await errorOf(m.resume(row.id, { callerBoxed: false }))
    expect(live.code).toBe('BUSY')
    expect(live.message).toContain(row.id)
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    // A resume under way: a second one, and a stop, wait for it to be over
    let release = (): void => {}
    hold = new Promise<void>((resolve) => (release = resolve))
    const first = m.resume(row.id, { callerBoxed: false })
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).code).toBe('BUSY')
    expect((await errorOf(m.stop(row.id))).code).toBe('BUSY')
    release()
    expect(await first).toMatchObject({ id: row.id, alive: true })
    expect(ptys.opened).toHaveLength(2)
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).code).toBe('BUSY')
  })

  it('a registration removed after start is refused on resume naming the agent', async () => {
    const { profileDir, cwd } = folders()
    const agents = [AGY]
    const { m, ptys, versions } = managerOf(profileDir, agents)
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    agents.splice(0)
    const e = await errorOf(m.resume(row.id, { callerBoxed: false }))
    expect(e.code).toBe('NOT_FOUND')
    expect(e.message).toContain('Google Antigravity')
    expect(e.message).toContain(AGY.id)
    expect(ptys.opened).toHaveLength(1)
    expect(versions).toEqual([AGY.id])
    // The record stays, for a registration that comes back
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ id: row.id, conversationId: 'conv-1' })])
  })

  it('resume is refused as a start is: Enforce, a sandboxed caller, and a registration that no longer opens in a terminal', async () => {
    const { profileDir, cwd } = folders()
    const agents = [AGY]
    let policy: 'compatibility' | 'enforce' = 'compatibility'
    const { m, ptys, versions } = managerOf(profileDir, agents, { policyMode: async () => policy })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    policy = 'enforce'
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).message).toBe('ENFORCE_UNAVAILABLE: agent-terminal')
    policy = 'compatibility'
    expect((await errorOf(m.resume(row.id, { callerBoxed: true }))).message).toBe('SANDBOX_UNAVAILABLE: agent-terminal')
    // The same registration, now an agent that keeps the chat
    agents.splice(0, 1, { ...GEMINI, id: AGY.id })
    const other = await errorOf(m.resume(row.id, { callerBoxed: false }))
    expect(other.code).toBe('UNSUPPORTED_AGENT')
    expect(other.message).toContain('Gemini CLI')
    // The same registration, now the other terminal agent: the conversation is not its
    agents.splice(0, 1, { ...OPENCODE, id: AGY.id })
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).code).toBe('UNSUPPORTED_AGENT')
    // A folder gone since the start
    agents.splice(0, 1, AGY)
    fs.rmSync(cwd, { recursive: true })
    expect((await errorOf(m.resume(row.id, { callerBoxed: false }))).message).toBe(`CWD_MISSING: ${cwd} does not exist`)
    expect(ptys.opened).toHaveLength(1)
    expect(versions).toEqual([AGY.id])
    expect(m.list()[0].alive).toBe(false)
  })

  it('a resume whose program is no longer found on PATH is refused as a start is, and the session stays ended', async () => {
    const { profileDir, cwd } = folders()
    let missing = false
    const { m, ptys } = managerOf(profileDir, [AGY], {
      resolveCommand: async (r) => (missing ? { ok: false, error: `File not found: ${r.command}`, missing: true } : { ok: true, file: r.command, args: r.args })
    })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    missing = true
    const e = await errorOf(m.resume(row.id, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'PROVIDER_CRASH', agent: 'Google Antigravity', message: 'Google Antigravity could not be started: File not found: agy' })
    expect(ptys.opened).toHaveLength(1)
    expect(m.list()[0].alive).toBe(false)
  })

  it("a resume starts the session's status afresh: the last run's file is gone and the new run's first state is silent", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const told: AgentTerminalSignal[] = []
    m.subscribe((_id, s) => told.push(s))
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const file = statusFileOf(profileDir, row.id)
    // The last run had OSC 7501 records (the file no longer gave its state) and a known state
    ptys.data(ptys.opened[0].id, osc('state=working'))
    // Its last words: a permission pending, which that run never took as its state
    const last = { agent_state: 'idle', tool_confirmation_pending: true, conversation_id: 'conv-1' }
    await writeStatus(file, last)
    await untilAsync(async () => (await readAgentTerminalRegistry(profileDir))[0]?.conversationId === 'conv-1')
    expect(m.turnOf(row.id)?.state).toBe('working')
    ptys.exit(ptys.opened[0].id)
    told.length = 0
    await m.resume(row.id, { callerBoxed: false })
    expect(fs.existsSync(file)).toBe(false)
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'unknown', prompt: null })
    // The new run writes the very same text: it is the new run's, read, and its state taken before any OSC record
    await writeStatus(file, last)
    await until(() => m.turnOf(row.id)?.state === 'waiting')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    // Its first state is no news, as a start's is
    expect(told).toEqual([
      { state: 'unknown', prompt: null, alive: true, notify: false },
      { state: 'waiting', prompt: 'permission', alive: true, notify: false }
    ])
  })

  it('after a Host restart the record lists as not alive and resumes', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY, OPENCODE])
    const agy = await before.m.create({ agentId: AGY.id, cwd, title: 'before' }, { callerBoxed: false })
    const oc = await before.m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, agy, 'antigravity', 'conv-1')
    // The Host ends, and its ptys with it
    before.ptys.exit(oc.ptyId!)
    const after = managerOf(profileDir, [AGY, OPENCODE])
    expect(after.m.list()).toEqual([])
    await after.m.boot()
    const ended = (r: typeof agy) => {
      const { ptyId: _, ...rest } = r
      return { ...rest, alive: false, state: 'unknown' }
    }
    expect(after.m.list()).toEqual([ended(agy), ended(oc)])
    expect(after.m.has(agy.id)).toBe(true)
    expect(after.m.turnOf(agy.id)).toEqual({ alive: false, state: 'unknown', prompt: null })
    expect(after.m.record(agy.id)).toMatchObject({ id: agy.id, conversationId: 'conv-1' })
    // A stop has nothing to end
    expect(await after.m.stop(agy.id)).toEqual({ via: 'already-closed' })
    // It resumes on its conversation, in the same session
    const resumed = await after.m.resume(agy.id, { callerBoxed: false })
    const o = after.ptys.opened[0]
    expect(o.args).toEqual(['--settings', path.join(terminalsDir(profileDir), agy.id, 'agy-settings.json'), '--conversation', 'conv-1'])
    expect(resumed).toEqual({ ...agy, alive: true, state: 'unknown', ptyId: o.id })
    // The OpenCode one never reported a conversation
    expect((await errorOf(after.m.resume(oc.id, { callerBoxed: false }))).code).toBe('NO_CONVERSATION')
    // A second boot adds nothing and leaves the live one alone
    await after.m.boot()
    expect(after.m.list()).toEqual([resumed, ended(oc)])
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => r.id)).toEqual([agy.id, oc.id])
  })

  it('boot lists nothing from a registry it cannot read, and passes over a record it cannot use', async () => {
    const { profileDir } = folders()
    // A folder where the registry file should be: it cannot be read
    fs.mkdirSync(path.join(terminalsDir(profileDir), 'registry.json'), { recursive: true })
    const logs: string[] = []
    const unread = managerOf(profileDir, [AGY], { log: (l) => logs.push(l) })
    await unread.m.boot()
    expect(unread.m.list()).toEqual([])
    expect(logs.join('\n')).toContain('could not be read')
    fs.rmSync(path.join(terminalsDir(profileDir), 'registry.json'), { recursive: true })
    const good = { id: 'agt_0123456789ab', agentId: AGY.id, name: 'Google Antigravity', preset: 'antigravity', command: 'agy', cwd: '/w', title: null, createdAt: AT.toISOString(), ask: false, status: 'osc7501' }
    const records = [good, { id: 'agt_ba9876543210', agentId: AGY.id }, { ...good, id: 'not-an-agent-terminal' }]
    fs.writeFileSync(path.join(terminalsDir(profileDir), 'registry.json'), JSON.stringify({ schemaVersion: 1, sessions: records }))
    const read = managerOf(profileDir, [AGY])
    await read.m.boot()
    expect(read.m.list().map((r) => r.id)).toEqual([good.id])
  })
})

// Final review, Task 4 minor: the command lookup a start makes by default. Off win32 the program is looked up as execvp
// will look it up, on the PATH the agent gets; on win32 node-pty's own open refuses a missing one, and the command is
// handed on as the reviewers resolve it.
describe('resolveTerminalCommand', () => {
  const found = (files: string[]) => {
    const asked: string[] = []
    return { asked, isExecutable: (f: string) => (asked.push(f), files.includes(f)) }
  }
  const resolve = async (r: { command: string; args: string[] }) => ({ ok: true as const, file: r.command, args: r.args })

  it('off win32, a name not on the PATH the agent gets is missing; one found is handed on as resolved', async () => {
    const x = found(['/opt/agy/bin/agy'])
    expect(await resolveTerminalCommand({ command: 'opencode', args: [] }, 'darwin', { PATH: '/usr/bin:/opt/agy/bin' }, { resolve, isExecutable: x.isExecutable })).toEqual({
      ok: false,
      error: 'File not found: opencode',
      missing: true
    })
    expect(x.asked).toEqual(['/usr/bin/opencode', '/opt/agy/bin/opencode'])
    expect(await resolveTerminalCommand({ command: 'agy', args: ['--settings', '/s'] }, 'linux', { PATH: '/usr/bin:/opt/agy/bin' }, { resolve, isExecutable: x.isExecutable })).toEqual({
      ok: true,
      file: 'agy',
      args: ['--settings', '/s']
    })
  })

  it('off win32, an absolute command is looked at where it is', async () => {
    const x = found(['/opt/agy/bin/agy'])
    expect(await resolveTerminalCommand({ command: '/opt/agy/bin/agy', args: [] }, 'darwin', { PATH: '' }, { resolve, isExecutable: x.isExecutable })).toMatchObject({ ok: true, file: '/opt/agy/bin/agy' })
    expect(await resolveTerminalCommand({ command: '/gone/agy', args: [] }, 'darwin', { PATH: '/opt/agy/bin' }, { resolve, isExecutable: x.isExecutable })).toEqual({
      ok: false,
      error: 'File not found: /gone/agy',
      missing: true
    })
  })

  it('on win32, and for a command the reviewers refuse, nothing is looked up', async () => {
    const x = found([])
    expect(await resolveTerminalCommand({ command: 'agy', args: [] }, 'win32', { PATH: 'C:\\bin' }, { resolve, isExecutable: x.isExecutable })).toEqual({ ok: true, file: 'agy', args: [] })
    const refused = async () => ({ ok: false as const, error: 'the command ./agy is a relative path' })
    expect(await resolveTerminalCommand({ command: './agy', args: [] }, 'linux', { PATH: '/usr/bin' }, { resolve: refused, isExecutable: x.isExecutable })).toEqual({
      ok: false,
      error: 'the command ./agy is a relative path'
    })
    expect(x.asked).toEqual([])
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
    // Its OSC 7501 record comes through the pty (ConPTY included) to the session's state
    registry.write(ptyId, 'osc state=blocked:kind=permission\r')
    await until(() => m.turnOf(row.id)?.state === 'waiting')
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    // Its conversation reaches the real pty's note
    registry.write(ptyId, 'status {"conversation_id":"conv-1"}\r')
    await until(() => registry.metaOf(ptyId)?.restore?.conversationId === 'conv-1')
    // It ends itself, as an agent the person quits
    registry.write(ptyId, 'exit 0\r')
    await exited
    expect(m.list()[0]).toMatchObject({ id: row.id, alive: false, state: 'unknown' })
  })
})

// S5c Task 3: agy's last quota is kept in the profile for the app to read (R1); nothing else writes it.
describe('agent terminals: usage', () => {
  const BUCKETS = {
    'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' },
    'gemini-daily': { remainingFraction: 1, resetTime: '2026-12-12T00:00:00Z' }
  }
  const QUOTA = {
    'gemini-weekly': { remaining_fraction: 0.86, reset_time: '2026-12-17T01:34:40Z' },
    'gemini-daily': { remaining_fraction: 1, reset_time: '2026-12-12T00:00:00Z' }
  }
  const at = { now: () => new Date('2026-12-11T03:00:00.000Z') }

  it('agy usage is kept per registration with every bucket and when it was read', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY], at)
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, agent_state: 'idle', quota: QUOTA })
    let rec: unknown
    await untilAsync(async () => ((rec = (await readAgentUsage(profileDir))[AGY.id]), rec !== undefined))
    expect(rec).toEqual({ buckets: BUCKETS, checkedAt: '2026-12-11T03:00:00.000Z' })
  })

  it('a status with no quota writes no usage', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY], at)
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, agent_state: 'idle', model: { id: 'gemini-3-pro' } })
    await until(() => m.modelOf(row.id) === 'gemini-3-pro')
    expect(fs.existsSync(agentUsageFile(profileDir))).toBe(false)
  })

  it('an OpenCode status never writes usage', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [OPENCODE], at)
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, state: 'working', prompt: null, sessionId: 'ses_one', quota: QUOTA })
    await until(() => m.turnOf(row.id)?.state === 'working')
    await sleep(100)
    expect(fs.existsSync(agentUsageFile(profileDir))).toBe(false)
  })

  it('a usage file that cannot be written is logged and the status still reads', async () => {
    const { profileDir, cwd } = folders()
    const lines: string[] = []
    const { m } = managerOf(profileDir, [AGY], { ...at, log: (l) => lines.push(l) })
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    // A directory where the file goes: the rename over it fails
    fs.mkdirSync(agentUsageFile(profileDir), { recursive: true })
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, agent_state: 'idle', model: { id: 'gemini-3-pro' }, quota: QUOTA })
    await until(() => lines.some((l) => l.includes('its usage could not be kept')))
    expect(m.modelOf(row.id)).toBe('gemini-3-pro')
  })
})

// Release step 1, Task 2: OpenCode 2.x opens on a private server under a conversation id Astera names, and says its state
// in OSC 7501 itself.
describe('agent terminals: OpenCode 2.x', () => {
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
  const sessionArgOf = (args: string[] | string): string => (args as string[])[(args as string[]).indexOf('--session') + 1]

  it("records an OpenCode 2.x session's conversation before its pty opens", async () => {
    const { profileDir, cwd } = folders()
    const ptys = fakePtys()
    const seen: Array<Array<{ id: string; conversationId?: string }>> = []
    const open = ptys.open
    ptys.open = (a) => {
      const file = path.join(terminalsDir(profileDir), 'registry.json')
      seen.push(fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { sessions: Array<{ id: string; conversationId?: string }> }).sessions : [])
      return open(a)
    }
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, ptys })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const arg = sessionArgOf(ptys.opened[0].args)
    expect(ptys.opened[0].args).toEqual(['--standalone', '--session', arg])
    expect(arg).toMatch(/^ses_/)
    expect(seen[0]).toEqual([expect.objectContaining({ id: row.id, conversationId: arg })])
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ conversationId: arg, status: 'osc7501' })])
    expect(row.sources).toEqual({ status: 'osc7501', prompt: 'osc7501', usage: 'none', conversation: 'store' })
  })

  it('gives two OpenCode 2.x sessions in one folder different conversations', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const [a, b] = await Promise.all([m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }), m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })])
    const ids = ptys.opened.map((o) => sessionArgOf(o.args))
    expect(ids[0]).not.toBe(ids[1])
    const recs = await readAgentTerminalRegistry(profileDir)
    expect(recs.map((r) => r.conversationId).sort()).toEqual([...ids].sort())
    expect(recs.map((r) => r.id).sort()).toEqual([a.id, b.id].sort())
  })

  it('resumes an OpenCode 2.x session on its minted conversation after a Host restart', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [OPENCODE], V2)
    const row = await before.m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const minted = sessionArgOf(before.ptys.opened[0].args)
    before.ptys.exit(row.ptyId!)
    const after = managerOf(profileDir, [OPENCODE], V2)
    await after.m.boot()
    await after.m.resume(row.id, { callerBoxed: false })
    expect(after.ptys.opened[0].args).toEqual(['--standalone', '--session', minted])
  })

  it("reads an OpenCode 2.x session's state from OSC 7501", async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const pty = ptys.opened[0].id
    ptys.data(pty, osc('state=working:app=opencode'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'working', prompt: null })
    ptys.data(pty, osc('state=blocked:kind=permission:app=opencode'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    ptys.data(pty, osc('state=blocked:kind=auth:app=opencode'))
    // The sign-in reading is agy's: here it is a question like any other
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    ptys.data(pty, osc('state=idle:app=opencode'))
    expect(m.turnOf(row.id)).toEqual({ alive: true, state: 'waiting', prompt: null })
  })

  it('writes no status plugin for an OpenCode 2.x session', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [OPENCODE], V2)
    await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(fs.existsSync(path.join(terminalsDir(profileDir), 'opencode', 'plugins', 'astera-status.js'))).toBe(false)
  })

  describe('a version that cannot be read (release step 1 final review F1)', () => {
    const answering = (versions: Array<string | null>, seen: Array<{ fresh?: boolean; timeoutMs?: number } | undefined> = []) => ({
      checkVersion: async (_a: unknown, _e: unknown, o?: { fresh?: boolean; timeoutMs?: number }) => {
        seen.push(o)
        const v = versions.length > 1 ? versions.shift()! : versions[0]
        return { version: v, min: null, refusal: null }
      }
    })

    it('reads it once more, afresh and with 15 s, and takes the 2.x launch when the second read answers', async () => {
      const { profileDir, cwd } = folders()
      const seen: Array<{ fresh?: boolean; timeoutMs?: number } | undefined> = []
      const { m, ptys } = managerOf(profileDir, [OPENCODE], answering([null, '2.5.1'], seen))
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(seen).toEqual([undefined, { fresh: true, timeoutMs: 15_000 }])
      expect(ptys.opened[0].args).toContain('--standalone')
    })

    it('reads a version it could read once, with no second read', async () => {
      const { profileDir, cwd } = folders()
      const seen: Array<{ fresh?: boolean; timeoutMs?: number } | undefined> = []
      const { m, ptys } = managerOf(profileDir, [OPENCODE], answering(['2.5.1'], seen))
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(seen).toHaveLength(1)
      expect(ptys.opened[0].args).toContain('--standalone')
    })

    it("does not read Antigravity's version a second time", async () => {
      const { profileDir, cwd } = folders()
      const seen: Array<{ fresh?: boolean; timeoutMs?: number } | undefined> = []
      const { m } = managerOf(profileDir, [AGY], answering([null], seen))
      await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
      expect(seen).toHaveLength(1)
    })

    it("starts a plain OpenCode with nothing a shared service could carry when the second read fails too", async () => {
      const { root, profileDir, cwd } = folders()
      const lines: string[] = []
      const skillsPath = path.join(root, 'skills')
      fs.mkdirSync(skillsPath, { recursive: true })
      fs.writeFileSync(path.join(skillsPath, 'orchestration-stub.md'), '---\nname: astera-orchestration\n---\nUse `astera`.\n')
      const orchEnv = () => ({ cliPath: path.join(root, 'orch', 'astera'), skillsPath })
      const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...answering([null]), orchEnv, bypass: async () => false, log: (l) => void lines.push(l) })
      const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      const o = ptys.opened[0]
      for (const k of ['ASTERA_CLI', 'ASTERA_PROFILE_DIR', 'ASTERA_SKILLS', 'ASTERA_SESSION', 'ASTERA_GATEWAY_TOKEN', 'ASTERA_GATEWAY_GRANT']) expect(o.opts.env, k).not.toHaveProperty(k)
      expect(String(o.opts.env.PATH ?? '')).not.toContain(path.join(root, 'orch'))
      expect(o.args).toEqual([])
      expect(o.args).not.toContain('--add-dir')
      expect(fs.existsSync(path.join(terminalsDir(profileDir), 'opencode', 'skills'))).toBe(false)
      // Asks on either major
      expect(o.opts.env.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
      expect(JSON.parse(o.opts.env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } })
      expect(m.list().map((r) => r.id)).toEqual([row.id])
      expect(ptys.killed).toEqual([])
      expect(lines.filter((l) => l.includes("opencode version unreadable: opencode; started without Astera's commands, asking through both permission variables"))).toHaveLength(1)
    })

    it('does not claim asking in the unreadable-version line under bypass', async () => {
      const { profileDir, cwd } = folders()
      const lines: string[] = []
      const { m } = managerOf(profileDir, [OPENCODE], { ...answering([null]), bypass: async () => true, log: (l) => void lines.push(l) })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      const line = lines.filter((l) => l.includes('opencode version unreadable'))
      expect(line).toHaveLength(1)
      expect(line[0]).toContain("opencode version unreadable: opencode; started without Astera's commands, permission mode bypass")
      expect(line[0]).not.toContain('asking')
    })

    it("gives a ticked session no --auto and no ask variables when the version cannot be read: OpenCode's own mode", async () => {
      const { profileDir, cwd } = folders()
      const lines: string[] = []
      const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...answering([null]), bypass: async () => false, log: (l) => void lines.push(l) })
      await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: true }, { callerBoxed: false })
      expect(ptys.opened[0].args).toEqual([])
      expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_PERMISSION')
      expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      const line = lines.filter((l) => l.includes('opencode version unreadable'))
      expect(line).toHaveLength(1)
      expect(line[0]).toContain("OpenCode's own mode")
    })

    it('logs the launch kind of every OpenCode start', async () => {
      const { profileDir, cwd } = folders()
      const lines: string[] = []
      const v1 = managerOf(profileDir, [OPENCODE], { ...answering(['1.19.6']), log: (l) => void lines.push(l) })
      await v1.m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      const v2 = managerOf(profileDir, [OPENCODE], { ...answering(['2.5.1']), log: (l) => void lines.push(l) })
      await v2.m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(lines.some((l) => l.includes('opencode 1.19.6 → 1.x launch'))).toBe(true)
      expect(lines.some((l) => l.includes('opencode 2.5.1 → 2.x launch'))).toBe(true)
    })
  })

  describe('the pre-written record of a 2.x create is taken back (final review F5, F6)', () => {
    const noTraceOf = async (profileDir: string, m: ReturnType<typeof managerOf>['m']): Promise<void> => {
      expect(await readAgentTerminalRegistry(profileDir)).toEqual([])
      expect(m.list()).toEqual([])
      expect(fs.readdirSync(terminalsDir(profileDir)).filter((n) => AGENT_TERMINAL_ID.test(n))).toEqual([])
    }

    it('a pty open that throws leaves no record, no listing and no folder, and the original error is what create rejects with', async () => {
      const { profileDir, cwd } = folders()
      const ptys = fakePtys()
      const seen: string[] = []
      ptys.open = () => {
        // the record was written before the open, which is what has to be taken back
        seen.push(fs.readFileSync(path.join(terminalsDir(profileDir), 'registry.json'), 'utf8'))
        throw new Error('pty spawn blew up')
      }
      const { m } = managerOf(profileDir, [OPENCODE], { ...V2, ptys })
      const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }))
      expect(e.message).toBe('pty spawn blew up')
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('conversationId')
      await noTraceOf(profileDir, m)
    })

    it('a record that cannot be written is rethrown as it is, its pty never opened, and the failed take-back is logged', async () => {
      const { profileDir, cwd } = folders()
      // A folder where the registry file should be: it can be neither read nor written
      fs.mkdirSync(path.join(terminalsDir(profileDir), 'registry.json'), { recursive: true })
      const lines: string[] = []
      const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, log: (l) => void lines.push(l) })
      const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }))
      expect(e.message).not.toContain('take')
      expect(ptys.opened).toEqual([])
      expect(m.list()).toEqual([])
      expect(fs.readdirSync(terminalsDir(profileDir)).filter((n) => AGENT_TERMINAL_ID.test(n))).toEqual([])
      const logged = lines.filter((l) => /agt_[0-9a-f]{12}: its early record could not be taken back/.test(l))
      expect(logged).toHaveLength(1)
    })

    it('a take-back that fails is logged with the session and the error, and the pty error stays the one thrown', async () => {
      const { profileDir, cwd } = folders()
      const lines: string[] = []
      const ptys = fakePtys()
      ptys.open = () => {
        // the registry file becomes a folder: the record written before is there, and cannot be rewritten
        const file = path.join(terminalsDir(profileDir), 'registry.json')
        fs.rmSync(file, { force: true })
        fs.mkdirSync(file)
        throw new Error('pty spawn blew up')
      }
      const { m } = managerOf(profileDir, [OPENCODE], { ...V2, ptys, log: (l) => void lines.push(l) })
      const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false }))
      expect(e.message).toBe('pty spawn blew up')
      expect(lines.filter((l) => /agt_[0-9a-f]{12}: its early record could not be taken back \(.+\)/.test(l))).toHaveLength(1)
    })

    it("a 2.x ask launch's inline config reaches the pty over an inherited one, keeping the person's own keys", async () => {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, bypass: async () => false, env: () => ({ PATH: '/usr/bin', OPENCODE_CONFIG_CONTENT: '{"model":"x/y","permission":{"bash":"allow"}}' }) })
      await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
      expect(JSON.parse(ptys.opened[0].opts.env.OPENCODE_CONFIG_CONTENT!)).toEqual({ model: 'x/y', permission: { edit: 'ask', bash: 'ask', webfetch: 'ask' } })
    })
  })

  it('keeps the minted conversation whatever a status file says', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const minted = sessionArgOf(ptys.opened[0].args)
    await writeStatus(statusFileOf(profileDir, row.id), { at: 5, state: 'working', sessionId: 'ses_other' })
    await sleep(300)
    expect((await readAgentTerminalRegistry(profileDir))[0].conversationId).toBe(minted)
  })
})

describe('agent terminals: a new terminal on a past conversation (release step 6, Task 3)', () => {
  const UUID = '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10'
  const SES = 'ses_a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const V1 = { checkVersion: async () => ({ version: '1.19.6', min: null, refusal: null }) }
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
  const NONE = { checkVersion: async () => ({ version: null, min: null, refusal: null }) }
  const noTrace = async (profileDir: string, m: ReturnType<typeof managerOf>['m'], ptys: ReturnType<typeof fakePtys>): Promise<void> => {
    expect(ptys.opened).toEqual([])
    expect(m.list()).toEqual([])
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir)) ? fs.readdirSync(terminalsDir(profileDir)).filter((n) => AGENT_TERMINAL_ID.test(n)) : []).toEqual([])
  }

  it('agy starts with --conversation <id>, and its record names the conversation before the pty opens', async () => {
    const { profileDir, cwd } = folders()
    const ptys = fakePtys()
    const seen: string[] = []
    const open = ptys.open
    ptys.open = (a) => {
      seen.push(fs.readFileSync(path.join(terminalsDir(profileDir), 'registry.json'), 'utf8'))
      return open(a)
    }
    const { m } = managerOf(profileDir, [AGY], { ptys })
    const row = await m.create({ agentId: AGY.id, cwd, conversation: { id: UUID, store: 'agy' } }, { callerBoxed: false })
    expect(ptys.opened[0].args).toEqual(expect.arrayContaining(['--conversation', UUID]))
    expect(ptys.opened[0].args.slice(ptys.opened[0].args.indexOf('--conversation'))).toEqual(['--conversation', UUID])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain(UUID)
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([expect.objectContaining({ id: row.id, conversationId: UUID })])
  })

  it('OpenCode 2.x with opencode-v2 starts --standalone --session <id>; 1.x with opencode-v1 starts --session <id>', async () => {
    const { profileDir, cwd } = folders()
    const two = managerOf(profileDir, [OPENCODE], V2)
    const a = await two.m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(two.ptys.opened[0].args).toEqual(['--standalone', '--session', SES])
    const one = managerOf(profileDir, [OPENCODE], V1)
    const b = await one.m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v1' } }, { callerBoxed: false })
    expect(one.ptys.opened[0].args).toEqual(['--session', SES])
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => [r.id, r.conversationId])).toEqual([[a.id, SES], [b.id, SES]])
  })

  it('a 2.x with opencode-v1 and a 1.x with opencode-v2 are CONVERSATION_STORE_MISMATCH with details, and nothing is written or started', async () => {
    for (const [v, store, major] of [[V2, 'opencode-v1', 2], [V1, 'opencode-v2', 1]] as const) {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [OPENCODE], v)
      const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store } }, { callerBoxed: false }))
      expect(e).toMatchObject({ code: 'CONVERSATION_STORE_MISMATCH', details: { store, agentMajor: major } })
      await noTrace(profileDir, m, ptys)
    }
  })

  it('a Grok Build opens what its own version keeps, and nothing of the other', async () => {
    for (const [v, store, major] of [['2.0.21', 'grok-v1', 2], ['1.0.112', 'grok-v2', 1], [null, 'grok-v1', null]] as const) {
      const { profileDir, cwd } = folders()
      const { m, ptys } = managerOf(profileDir, [GROK], { checkVersion: async () => ({ version: v, min: null, refusal: null }) })
      const e = await errorOf(m.create({ agentId: GROK.id, cwd, conversation: { id: UUID, store } }, { callerBoxed: false }))
      expect(e).toMatchObject(major === null ? { code: 'CONVERSATION_VERSION_UNKNOWN' } : { code: 'CONVERSATION_STORE_MISMATCH', details: { store, agentMajor: major } })
      await noTrace(profileDir, m, ptys)
    }
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [GROK], { checkVersion: async () => ({ version: '2.0.21', min: null, refusal: null }) })
    await m.create({ agentId: GROK.id, cwd, conversation: { id: UUID, store: 'grok-v2' } }, { callerBoxed: false })
    expect((ptys.opened[0].args as string[]).slice(0, 2)).toEqual(['--resume', UUID])
  })

  it('an OpenCode whose version cannot be read is CONVERSATION_VERSION_UNKNOWN, after its second read, with nothing written', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], NONE)
    const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false }))
    expect(e.code).toBe('CONVERSATION_VERSION_UNKNOWN')
    await noTrace(profileDir, m, ptys)
  })

  it("a store of the other agent is CONVERSATION_AGENT_MISMATCH, before anything is minted or written", async () => {
    const { profileDir, cwd } = folders()
    let minted = 0
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE, COPILOT, GROK], { ...V2, mintGateway: () => (minted++, { ASTERA_GATEWAY_TOKEN: 't', ASTERA_GATEWAY_GRANT: '' }) })
    for (const [agentId, store] of [[AGY.id, 'opencode-v2'], [AGY.id, 'opencode-v1'], [AGY.id, 'copilot'], [OPENCODE.id, 'agy'], [COPILOT.id, 'agy'], [COPILOT.id, 'opencode-v2'], [GROK.id, 'qwen'], [COPILOT.id, 'grok-v1']] as const) {
      const e = await errorOf(m.create({ agentId, cwd, conversation: { id: store.startsWith('opencode') ? SES : UUID, store } }, { callerBoxed: false }))
      expect(e.code).toBe('CONVERSATION_AGENT_MISMATCH')
    }
    expect(minted).toBe(0)
    await noTrace(profileDir, m, ptys)
  })

  it('bypassPermissions beside a conversation behaves as on a plain start', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { ...V2, bypass: async () => false })
    const agy = await m.create({ agentId: AGY.id, cwd, bypassPermissions: true, conversation: { id: UUID, store: 'agy' } }, { callerBoxed: false })
    await m.create({ agentId: OPENCODE.id, cwd, bypassPermissions: true, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(ptys.opened[0].args).toContain('--dangerously-skip-permissions')
    expect(ptys.opened[0].args).toEqual(expect.arrayContaining(['--conversation', UUID]))
    expect(ptys.opened[1].args).toEqual(['--standalone', '--session', SES, '--auto'])
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === agy.id)).toMatchObject({ bypass: true, ask: false })
  })

  it('a pty that cannot open takes the early record back, for agy too', async () => {
    const { profileDir, cwd } = folders()
    const ptys = fakePtys()
    ptys.open = () => {
      throw new Error('pty spawn blew up')
    }
    const { m } = managerOf(profileDir, [AGY], { ptys })
    expect((await errorOf(m.create({ agentId: AGY.id, cwd, conversation: { id: UUID, store: 'agy' } }, { callerBoxed: false }))).message).toBe('pty spawn blew up')
    expect(await readAgentTerminalRegistry(profileDir)).toEqual([])
    expect(m.list()).toEqual([])
  })

  it('a later resume of that session opens the same conversation', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], {})
    const row = await m.create({ agentId: AGY.id, cwd, conversation: { id: UUID, store: 'agy' } }, { callerBoxed: false })
    ptys.exit(row.ptyId!)
    await m.resume(row.id, { callerBoxed: false })
    expect(ptys.opened[1].args).toEqual(expect.arrayContaining(['--conversation', UUID]))
  })

  // Two processes on one conversation: what agy or OpenCode do with two writers on it was never checked. noTrace's
  // question, asked of a Host that already holds a session: the refusal adds nothing to what was there before it.
  const traceOf = async (profileDir: string, m: ReturnType<typeof managerOf>['m'], ptys: ReturnType<typeof fakePtys>) => ({
    opened: ptys.opened.length,
    rows: m.list().map((r) => [r.id, r.alive]),
    registry: await readAgentTerminalRegistry(profileDir),
    folders: fs.existsSync(terminalsDir(profileDir)) ? fs.readdirSync(terminalsDir(profileDir)).filter((n) => AGENT_TERMINAL_ID.test(n)).sort() : []
  })

  it('a conversation a running session holds is CONVERSATION_OPEN naming that session, and nothing is minted, written or started', async () => {
    const cases = [
      [AGY.id, { id: UUID, store: 'agy' }],
      [OPENCODE.id, { id: SES, store: 'opencode-v2' }]
    ] as const
    for (const [agentId, conversation] of cases) {
      const { profileDir, cwd } = folders()
      let minted = 0
      const { m, ptys } = managerOf(profileDir, [AGY, OPENCODE], { ...V2, mintGateway: () => (minted++, { ASTERA_GATEWAY_TOKEN: 't', ASTERA_GATEWAY_GRANT: '' }) })
      const held = await m.create({ agentId, cwd, conversation }, { callerBoxed: false })
      const before = await traceOf(profileDir, m, ptys)
      const mintedBefore = minted
      const e = await errorOf(m.create({ agentId, cwd, conversation }, { callerBoxed: false }))
      expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: held.id } })
      expect(await traceOf(profileDir, m, ptys)).toEqual(before)
      expect(minted).toBe(mintedBefore)
    }
  })

  it('once the holding session ended, the conversation opens again', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const conversation = { id: SES, store: 'opencode-v2' } as const
    const held = await m.create({ agentId: OPENCODE.id, cwd, conversation }, { callerBoxed: false })
    ptys.exit(held.ptyId!)
    await m.create({ agentId: OPENCODE.id, cwd, conversation }, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(2)
  })

  it('two starts on one conversation at once open it once', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const o = { agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } as const }
    const both = await Promise.allSettled([m.create(o, { callerBoxed: false }), m.create(o, { callerBoxed: false })])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const won = both.find((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof m.create>>> => r.status === 'fulfilled')!.value
    expect(both.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: won.id } })
    expect(ptys.opened).toHaveLength(1)
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => r.id)).toEqual([won.id])
  })

  it('a resume onto a conversation another running session holds is CONVERSATION_OPEN naming it, nothing is started, and it resumes once that one ended', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY], {})
    const conversation = { id: UUID, store: 'agy' } as const
    const first = await m.create({ agentId: AGY.id, cwd, conversation }, { callerBoxed: false })
    ptys.exit(first.ptyId!)
    const second = await m.create({ agentId: AGY.id, cwd, conversation }, { callerBoxed: false })
    const before = await traceOf(profileDir, m, ptys)
    const e = await errorOf(m.resume(first.id, { callerBoxed: false }))
    expect(e).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: second.id } })
    expect(await traceOf(profileDir, m, ptys)).toEqual(before)
    ptys.exit(second.ptyId!)
    await m.resume(first.id, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(3)
  })

  // Round 3, R10 (review I4 of step 6): CONVERSATION_OPEN both ways. A chat session of the Host's ACP manager that holds the
  // conversation (live, or starting on it) refuses a terminal's start and resume on it, as one of this manager's does
  it('a conversation a chat session holds is CONVERSATION_OPEN naming it, for a start and a resume, and nothing is minted, written or started', async () => {
    const { profileDir, cwd } = folders()
    let chat: string | undefined
    const asked: string[] = []
    const { m, ptys } = managerOf(profileDir, [AGY], { conversationHolder: (c) => (asked.push(c), c === UUID ? chat : undefined) })
    const conversation = { id: UUID, store: 'agy' } as const
    const first = await m.create({ agentId: AGY.id, cwd, conversation }, { callerBoxed: false })
    ptys.exit(first.ptyId!)
    chat = 'acp_0123456789ab'
    const before = await traceOf(profileDir, m, ptys)
    expect(await errorOf(m.create({ agentId: AGY.id, cwd, conversation }, { callerBoxed: false }))).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: chat } })
    expect(await errorOf(m.resume(first.id, { callerBoxed: false }))).toMatchObject({ code: 'CONVERSATION_OPEN', details: { sessionId: chat } })
    expect(await traceOf(profileDir, m, ptys)).toEqual(before)
    expect(asked).toContain(UUID)
    // Once the chat session ended
    chat = undefined
    await m.resume(first.id, { callerBoxed: false })
    expect(ptys.opened).toHaveLength(2)
  })

  it('names the live terminal session that holds a conversation, and the one starting on it, for the chat sessions; none once it ended', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], V2)
    const conversation = { id: SES, store: 'opencode-v2' } as const
    expect(m.conversationHolder(SES)).toBeUndefined()
    const starting = m.create({ agentId: OPENCODE.id, cwd, conversation }, { callerBoxed: false })
    const claimed = await until(() => m.conversationHolder(SES))
    const row = await starting
    expect(claimed).toBe(row.id)
    expect(m.conversationHolder(SES)).toBe(row.id)
    ptys.exit(row.ptyId!)
    expect(m.conversationHolder(SES)).toBeUndefined()
  })
})

/** `until` for a check that reads asynchronously. */
async function untilAsync(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const t0 = Date.now()
  while (!(await check())) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await sleep(25)
  }
}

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

describe('agent terminals: a new conversation id is told (release step 6, Task 5)', () => {
  it('a new conversation id is told once, as the same state with notify false, the record already holding it', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, row.id), { agent_state: 'working' })
    await until(() => m.turnOf(row.id)?.state === 'working')
    const told: Array<{ s: AgentTerminalSignal; conversationId?: string }> = []
    m.subscribe((id, s) => told.push({ s, conversationId: m.record(id)?.conversationId }))
    await writeStatus(statusFileOf(profileDir, row.id), { agent_state: 'working', conversation_id: 'conv-1' })
    await until(() => told.length > 0)
    expect(told).toEqual([{ s: { state: 'working', prompt: null, alive: true, notify: false }, conversationId: 'conv-1' }])
    // The same id again says nothing more
    await writeStatus(statusFileOf(profileDir, row.id), { agent_state: 'working', conversation_id: 'conv-1', model: { id: 'gemini-3-pro' } })
    await until(() => m.modelOf(row.id) === 'gemini-3-pro')
    expect(told).toHaveLength(1)
    ptys.exit(row.ptyId!)
  })
})

describe('agent terminals: the last answer of a terminal (release step 6, Task 5)', () => {
  const SES = 'ses_a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }

  /** An OpenCode 2.x database under a scratch data folder, `ses` holding one answer. */
  function seedOpencode(dataHome: string, ses: string, answer: string): void {
    fs.mkdirSync(path.join(dataHome, 'opencode'), { recursive: true })
    const db = new DatabaseSync(path.join(dataHome, 'opencode', 'opencode.db'))
    db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run(ses, null, 'F:/a', 'T', 1796871072832, null)
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_1', ses, 'assistant', 1, 1796871001000, 0, '{}')
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run('msg_1', 0, ses, 'text', JSON.stringify({ text: answer }))
    db.close()
  }

  it('is null for a session this manager does not hold, and for one with no conversation yet, reading nothing', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY, OPENCODE], { homedir: () => path.join(profileDir, 'nowhere') })
    expect(await m.lastAnswer('agt_000000000000')).toBeNull()
    const agy = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const oc = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(m.record(agy.id)?.conversationId).toBeUndefined()
    expect(await m.lastAnswer(agy.id)).toBeNull()
    expect(await m.lastAnswer(oc.id)).toBeNull()
  })

  it("reads an OpenCode's answer from the database its own environment names, not the Host's", async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    seedOpencode(dataHome, SES, '  the answer \n')
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.lastAnswer(row.id)).toBe('the answer')
  })

  // An Antigravity account of its own (agyAccount.ts) keeps its conversations in its own folder
  it("reads an Antigravity account's answer from that account's folder, not the PC's", async () => {
    const { profileDir, cwd, root } = folders()
    const PC = '3f2b6c1e-0d4a-4c55-9a77-1b2c3d4e5f60'
    const OWN = '3f2b6c1e-0d4a-4c55-9a77-1b2c3d4e5f61'
    const seedAgy = (dir: string, conv: string, answer: string): void => {
      const logs = path.join(dir, 'antigravity-cli', 'brain', conv, '.system_generated', 'logs')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: answer }) + '\n')
    }
    const own = path.join(root, 'work')
    seedAgy(path.join(root, '.gemini'), PC, "the PC's")
    seedAgy(own, OWN, "the account's")
    const WORK: ExternalReviewer = { ...AGY, id: 'ext_0000a9aa', args: ['acp', `--gemini_dir=${own}`] }
    const { m } = managerOf(profileDir, [AGY, WORK], { homedir: () => root })
    const pc = await m.create({ agentId: AGY.id, cwd, conversation: { id: PC, store: 'agy' } }, { callerBoxed: false })
    const work = await m.create({ agentId: WORK.id, cwd, conversation: { id: OWN, store: 'agy' } }, { callerBoxed: false })
    expect(await m.lastAnswer(pc.id)).toBe("the PC's")
    expect(await m.lastAnswer(work.id)).toBe("the account's")
  })

  it('is null for an empty answer or a conversation the store does not hold', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    seedOpencode(dataHome, SES, '   ')
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }) })
    const a = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    const b = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: 'ses_other0000000000000000000', store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.lastAnswer(a.id)).toBeNull()
    expect(await m.lastAnswer(b.id)).toBeNull()
  })

  it('gives its conversation a page at a time, from its account\u2019s own folder, and says when it has none to give', async () => {
    const { profileDir, cwd, root } = folders()
    const OWN = '3f2b6c1e-0d4a-4c55-9a77-1b2c3d4e5f61'
    const own = path.join(root, 'work')
    const logs = path.join(own, 'antigravity-cli', 'brain', OWN, '.system_generated', 'logs')
    fs.mkdirSync(logs, { recursive: true })
    const at = (i: number): string => new Date(AT.getTime() + i * 1000).toISOString()
    const lines = Array.from({ length: 130 }, (_, i) => [
      { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `question ${i}`, created_at: at(2 * i) },
      { source: 'MODEL', type: 'PLANNER_RESPONSE', content: `answer ${i}`, created_at: at(2 * i + 1) }
    ]).flat()
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const WORK: ExternalReviewer = { ...AGY, id: 'ext_0000a9aa', args: ['acp', `--gemini_dir=${own}`] }
    const { m } = managerOf(profileDir, [AGY, WORK], { homedir: () => root })
    const row = await m.create({ agentId: WORK.id, cwd, conversation: { id: OWN, store: 'agy' } }, { callerBoxed: false })
    const pages = [await m.conversation(row.id)]
    while (pages[0]?.more) pages.unshift(await m.conversation(row.id, pages[0].from))
    expect(pages.map((p) => [p?.from, p?.turns.length, p?.available])).toEqual([[0, 60, true], [60, 100, true], [160, 100, true]])
    const turns = pages.flatMap((p) => p?.turns ?? [])
    expect(new Set(turns.map((t) => t.id)).size).toBe(260)
    expect(turns.at(-1)).toMatchObject({ role: 'assistant', parts: [{ kind: 'text', text: 'answer 129' }] })
    expect(await m.lastSaid(row.id)).toEqual({ text: 'answer 129', at: at(259) })
    // Not known yet, and an id nobody holds
    const fresh = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    expect(await m.conversation(fresh.id)).toEqual({ turns: [], from: 0, more: false, available: false })
    expect(await m.lastSaid(fresh.id)).toBeNull()
    expect(await m.conversation('agt_000000000000')).toBeNull()
  })

  it("is null for a store that cannot be read, and that is told in the Host's log", async () => {
    const { profileDir, cwd, root } = folders()
    const db = path.join(root, 'broken.db')
    fs.writeFileSync(db, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const logs: string[] = []
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', OPENCODE_DB: db }), log: (l) => logs.push(l) })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.lastAnswer(row.id)).toBeNull()
    expect(logs.filter((l) => l.includes('agent history: could not read broken.db'))).toHaveLength(1)
  })

  it("reads an agy session's answer from the home it is given, null when that home holds no such conversation", async () => {
    const { profileDir, cwd, root } = folders()
    const { m } = managerOf(profileDir, [AGY], { homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: AGY.id, cwd, conversation: { id: '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10', store: 'agy' } }, { callerBoxed: false })
    expect(await m.lastAnswer(row.id)).toBeNull()
  })
})

// Model profiles Task 9 (design 3.9): an OpenCode terminal's usage by model, and the model of its last answer, read from
// OpenCode's own store (a copy of it) by its conversation; read again only once the store changed, and at most every so
// often unless asked fresh, since the status bar asks every few seconds and each read copies the whole database.
describe('agent terminals: usage by model from OpenCode’s store (model profiles Task 9)', () => {
  const SES = 'ses_a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
  const answer = (modelId: string, input: number): string => JSON.stringify({ model: { id: modelId, providerID: 'ollama' }, tokens: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 })

  /** An OpenCode 2.x database under a scratch data folder, `ses` holding the answers `inputs` (one model each). */
  function seed(dataHome: string, rows: Array<[modelId: string, input: number]>): string {
    fs.mkdirSync(path.join(dataHome, 'opencode'), { recursive: true })
    const file = path.join(dataHome, 'opencode', 'opencode.db')
    const db = new DatabaseSync(file)
    db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
    rows.forEach(([modelId, input], i) => db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(`msg_${i}`, SES, 'assistant', i, i, i, answer(modelId, input)))
    db.close()
    return file
  }
  /** One more answer, written as OpenCode writes it: the file changes. */
  function append(file: string, modelId: string, input: number): void {
    const db = new DatabaseSync(file)
    const n = (db.prepare('SELECT count(*) AS n FROM session_message').get() as { n: number }).n
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(`msg_${n}`, SES, 'assistant', n, n, n, answer(modelId, input))
    db.close()
  }
  const attemptsOf = (u: { totals: Array<{ attempts: number }> } | null | undefined): number => (u?.totals ?? []).reduce((a, r) => a + r.attempts, 0)

  it('reads an OpenCode terminal’s usage by model and its last answer’s model from the store its environment names', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    seed(dataHome, [['gpt-oss:20b', 10], ['qwen3:4b', 3]])
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.modelUsageOf(row.id)).toEqual({
      totals: [
        { agentId: OPENCODE.id, modelProviderId: 'ollama', modelId: 'gpt-oss:20b', modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, tokens: { total: 11, input: 10, output: 1, thought: 0, cachedRead: 0, cachedWrite: 0 } },
        { agentId: OPENCODE.id, modelProviderId: 'ollama', modelId: 'qwen3:4b', modelProfileId: null, runtimeId: 'local', billingKind: 'unknown', attempts: 1, tokens: { total: 4, input: 3, output: 1, thought: 0, cachedRead: 0, cachedWrite: 0 } }
      ],
      last: { modelProviderId: 'ollama', modelId: 'qwen3:4b' }
    })
  })

  it('is null for an id it does not hold, an Antigravity session, and a store that is not there', async () => {
    const { profileDir, cwd, root } = folders()
    const { m } = managerOf(profileDir, [AGY, OPENCODE], {
      checkVersion: async (a) => ({ version: a.preset === 'opencode' ? '2.5.1' : '1.19.6', min: null, refusal: null }),
      homedir: () => path.join(root, 'nowhere')
    })
    expect(await m.modelUsageOf('agt_000000000000')).toBeNull()
    const agy = await m.create({ agentId: AGY.id, cwd, conversation: { id: '0b6f2c1e-9a4d-4e53-8c1a-7d2f5e9b3a10', store: 'agy' } }, { callerBoxed: false })
    expect(await m.modelUsageOf(agy.id)).toBeNull()
    const oc = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.modelUsageOf(oc.id)).toBeNull()
  })

  it('reads the store again only once it changed, and at most every 15 s unless asked fresh', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = seed(dataHome, [['gpt-oss:20b', 10]])
    let at = AT.getTime()
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, now: () => new Date(at), env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(1)
    append(file, 'gpt-oss:20b', 5)
    at += 5_000
    // Changed, but read 5 s ago: the last read stands
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(1)
    // `sessions read` asks fresh
    expect(attemptsOf(await m.modelUsageOf(row.id, { fresh: true }))).toBe(2)
    append(file, 'gpt-oss:20b', 1)
    at += 15_000
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(3)
  })

  it('an ended session reads its store once more, whatever the 15 s, so its last answers count; then holds that', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = seed(dataHome, [['gpt-oss:20b', 10]])
    let at = AT.getTime()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, now: () => new Date(at), env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(1)
    // Its last answer, written 5 s after that read and before it ended
    append(file, 'gpt-oss:20b', 5)
    at += 5_000
    ptys.exit(ptys.opened[0].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(2)
    // Another OpenCode on the same store wrote since; this session had ended, and its store is not read again
    append(file, 'gpt-oss:20b', 1)
    at += 60_000
    expect(attemptsOf(await m.modelUsageOf(row.id, { fresh: true }))).toBe(2)
  })

  it('an ended session whose read after its end gave null reads again only once the store changed, then holds that', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = path.join(dataHome, 'opencode', 'opencode.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const logs: string[] = []
    let at = AT.getTime()
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, now: () => new Date(at), env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere'), log: (l) => logs.push(l) })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    ptys.exit(ptys.opened[0].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(await m.modelUsageOf(row.id)).toBeNull()
    expect(await m.modelUsageOf(row.id, { fresh: true })).toBeNull()
    expect(logs.filter((l) => l.includes('could not read opencode.db'))).toHaveLength(1)
    // The store is a database now: it changed (and the 15 s passed), so it is read, and what it gave is held
    fs.rmSync(file)
    seed(dataHome, [['gpt-oss:20b', 10]])
    at += 15_000
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(1)
    append(file, 'gpt-oss:20b', 1)
    expect(attemptsOf(await m.modelUsageOf(row.id, { fresh: true }))).toBe(1)
  })

  // Fix round 3: a store other OpenCodes keep writing changes at every poll; an ended session holding null still copies it
  // at most once per 15 s, unless asked fresh
  it('an ended session holding null reads again only once the store changed and 15 s passed, unless asked fresh', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = path.join(dataHome, 'opencode', 'opencode.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    let at = AT.getTime()
    let reads = 0
    const { m, ptys } = managerOf(profileDir, [OPENCODE], {
      ...V2,
      now: () => new Date(at),
      env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }),
      homedir: () => path.join(root, 'nowhere'),
      readModelUsage: (...a) => ((reads += 1), readOpencodeUsage(...a))
    })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    ptys.exit(ptys.opened[0].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(await m.modelUsageOf(row.id)).toBeNull()
    expect(reads).toBe(1)
    for (let i = 0; i < 14; i++) {
      fs.appendFileSync(file, `write ${i}`)
      at += 1_000
      expect(await m.modelUsageOf(row.id)).toBeNull()
    }
    expect(reads).toBe(1)
    fs.appendFileSync(file, 'write 14')
    at += 1_000
    expect(await m.modelUsageOf(row.id)).toBeNull()
    expect(reads).toBe(2)
    // Fresh (`sessions read`) reads a changed store at once, and never an unchanged one
    expect(await m.modelUsageOf(row.id, { fresh: true })).toBeNull()
    expect(reads).toBe(2)
    fs.appendFileSync(file, 'write 15')
    expect(await m.modelUsageOf(row.id, { fresh: true })).toBeNull()
    expect(reads).toBe(3)
  })

  it('a read that throws is held as null with its time: not tried again before 15 s, and told once', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = seed(dataHome, [['gpt-oss:20b', 10]])
    let at = AT.getTime()
    let reads = 0
    const logs: string[] = []
    const { m, ptys } = managerOf(profileDir, [OPENCODE], {
      ...V2,
      now: () => new Date(at),
      env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }),
      homedir: () => path.join(root, 'nowhere'),
      log: (l) => logs.push(l),
      readModelUsage: async () => {
        reads += 1
        throw new Error('boom')
      }
    })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    ptys.exit(ptys.opened[0].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(await m.modelUsageOf(row.id)).toBeNull()
    append(file, 'gpt-oss:20b', 1)
    at += 5_000
    expect(await m.modelUsageOf(row.id)).toBeNull()
    expect(reads).toBe(1)
    at += 10_000
    expect(await m.modelUsageOf(row.id)).toBeNull()
    expect(reads).toBe(2)
    expect(logs.filter((l) => l.includes('its usage could not be read'))).toHaveLength(1)
  })

  it('a resumed session counts its new run: its second end reads the store once more', async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    const file = seed(dataHome, [['gpt-oss:20b', 10]])
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    ptys.exit(ptys.opened[0].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(1)
    await m.resume(row.id, { callerBoxed: false })
    append(file, 'gpt-oss:20b', 5)
    ptys.exit(ptys.opened[1].id)
    await until(() => m.list().find((r) => r.id === row.id)?.alive === false)
    expect(attemptsOf(await m.modelUsageOf(row.id))).toBe(2)
  })

  it("redacts the store's model names, as a chat's are: the totals and the last answer's", async () => {
    const { profileDir, cwd, root } = folders()
    const dataHome = path.join(root, 'scratch-data')
    seed(dataHome, [['password=hunter2', 10]])
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: dataHome }), homedir: () => path.join(root, 'nowhere') })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    const got = await m.modelUsageOf(row.id)
    expect(got?.totals.map((r) => r.modelId)).toEqual(['password=[redacted]'])
    expect(got?.last).toEqual({ modelProviderId: 'ollama', modelId: 'password=[redacted]' })
  })

  it('a store that cannot be read gives null, told in the Host’s log once for the session', async () => {
    const { profileDir, cwd, root } = folders()
    const db = path.join(root, 'broken.db')
    fs.writeFileSync(db, 'this is not a database, just text that is long enough to look like a header'.repeat(20))
    const logs: string[] = []
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, env: () => ({ PATH: '/usr/bin', OPENCODE_DB: db }), log: (l) => logs.push(l) })
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: SES, store: 'opencode-v2' } }, { callerBoxed: false })
    expect(await m.modelUsageOf(row.id, { fresh: true })).toBeNull()
    fs.appendFileSync(db, 'more text')
    expect(await m.modelUsageOf(row.id, { fresh: true })).toBeNull()
    expect(logs.filter((l) => l.includes('could not read broken.db'))).toHaveLength(1)
  })
})

// Release step 7, Task 1: the name a person gives an Antigravity or OpenCode terminal session, kept on its record by the
// Host. It is the row's title while it is set, and every state the app is told carries it.
describe('agent terminals: the name a person gives a session (release step 7, Task 1)', () => {
  const onDisk = async (profileDir: string, id: string) => (await readAgentTerminalRegistry(profileDir)).find((r) => r.id === id)

  it('rename writes the name to the record, the next row has it as its title, and the app is told it in a state', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd, title: 'Start title' }, { callerBoxed: false })
    const told: Array<{ s: AgentTerminalSignal; customTitle?: string }> = []
    m.subscribe((id, s) => told.push({ s, customTitle: m.record(id)?.customTitle }))
    const sent: HostMessage[] = []
    attachAgentTerminalPush({ terminals: m, broadcast: (msg) => sent.push(msg) })

    expect(await m.rename(row.id, '쿠폰 고치기')).toBe(true)
    expect(await onDisk(profileDir, row.id)).toMatchObject({ title: 'Start title', customTitle: '쿠폰 고치기' })
    expect(m.list().find((r) => r.id === row.id)).toMatchObject({ title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    expect(m.record(row.id)).toMatchObject({ title: 'Start title', customTitle: '쿠폰 고치기' })
    // Told once, as the same state with notify false, the record already holding the name
    expect(told).toEqual([{ s: { state: 'unknown', prompt: null, alive: true, notify: false }, customTitle: '쿠폰 고치기' }])
    expect(sent).toEqual([expect.objectContaining({ t: 'agent-terminal-state', id: row.id, state: 'unknown', alive: true, notify: false, customTitle: '쿠폰 고치기' })])

    // Normalized as the command normalizes it
    expect(await m.rename(row.id, '  쿠폰   다시 ')).toBe(true)
    expect(m.record(row.id)?.customTitle).toBe('쿠폰 다시')

    // Cleared: the field goes from the record, and the row's title is the start title again
    expect(await m.rename(row.id, null)).toBe(true)
    expect(await onDisk(profileDir, row.id)).not.toHaveProperty('customTitle')
    const cleared = m.list().find((r) => r.id === row.id)
    expect(cleared?.title).toBe('Start title')
    expect(cleared).not.toHaveProperty('customTitle')
    expect(m.record(row.id)).not.toHaveProperty('customTitle')
    expect(sent.at(-1)).toMatchObject({ id: row.id, customTitle: null })
    // A blank name clears it too
    await m.rename(row.id, 'x')
    expect(await m.rename(row.id, '   ')).toBe(true)
    expect(m.record(row.id)).not.toHaveProperty('customTitle')
    ptys.exit(row.ptyId!)
  })

  it('an unknown id is false, and nothing is written or told', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const before = fs.readFileSync(path.join(terminalsDir(profileDir), 'registry.json'), 'utf8')
    const told: string[] = []
    m.subscribe((id) => told.push(id))
    expect(await m.rename('agt_000000000000', '쿠폰 고치기')).toBe(false)
    expect(fs.readFileSync(path.join(terminalsDir(profileDir), 'registry.json'), 'utf8')).toBe(before)
    expect(told).toEqual([])
    expect(m.list().find((r) => r.id === row.id)?.title).toBeNull()
    ptys.exit(row.ptyId!)
  })

  it('an ended session is renamed with no state told, and keeps its name across a Host restart and a resume', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd, title: 'before' }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, row, 'antigravity', 'conv-1')
    const told: string[] = []
    before.m.subscribe((id) => told.push(id))
    expect(await before.m.rename(row.id, '쿠폰 고치기')).toBe(true)
    expect(told).toEqual([])
    const after = managerOf(profileDir, [AGY])
    await after.m.boot()
    expect(after.m.list().find((r) => r.id === row.id)).toMatchObject({ alive: false, title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    const resumed = await after.m.resume(row.id, { callerBoxed: false })
    expect(resumed).toMatchObject({ alive: true, title: '쿠폰 고치기', customTitle: '쿠폰 고치기' })
    expect(await onDisk(profileDir, row.id)).toMatchObject({ title: 'before', customTitle: '쿠폰 고치기', conversationId: 'conv-1' })
    // The pty's note keeps the start title: the app's adoption reads that, and the Host's state tells the name
    expect(after.ptys.opened[0].meta).toMatchObject({ restore: { title: 'before' } })
    after.ptys.exit(resumed.ptyId!)
  })

  it('a name an edit spoiled in the registry is not listed', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd, title: 'before' }, { callerBoxed: false })
    before.ptys.exit(row.ptyId!)
    await updateAgentTerminalRegistry(profileDir, (rs) => rs.map((r) => ({ ...r, customTitle: 7 as unknown as string })))
    const after = managerOf(profileDir, [AGY])
    await after.m.boot()
    const listed = after.m.list().find((r) => r.id === row.id)
    expect(listed?.title).toBe('before')
    expect(listed).not.toHaveProperty('customTitle')
  })
})

// Release step 9, Task 1: what the limit-resume module reads from the manager, and the choice and the wait it keeps
describe('agent terminals: limit resume (release step 9)', () => {
  it('an Antigravity status read tells onAgyEvent its output tokens and buckets', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY])
    const told: Array<[string, unknown]> = []
    m.onAgyEvent((id, e) => told.push([id, e]))
    const row = await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    const resetTime = '2026-12-13T00:00:00Z'
    await writeStatus(statusFileOf(profileDir, row.id), { agent_state: 'idle', context_window: { total_output_tokens: 7 }, quota: { 'gemini-weekly': { remaining_fraction: 0, reset_time: resetTime } } })
    await until(() => told.some(([, e]) => (e as { t: string }).t === 'status'))
    expect(told.find(([, e]) => (e as { t: string }).t === 'status')).toEqual([
      row.id,
      { t: 'status', outputTokens: 7, buckets: { 'gemini-weekly': { remainingFraction: 0, resetTime } } }
    ])
  })

  it('an OpenCode status read tells nothing', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [OPENCODE])
    const told: unknown[] = []
    m.onAgyEvent((_id, e) => told.push(e))
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    await writeStatus(statusFileOf(profileDir, row.id), { at: 1, state: 'working', prompt: null, sessionId: null })
    await until(() => m.turnOf(row.id)?.state === 'working')
    expect(told).toEqual([])
  })

  it('an OSC 7501 record is told raw', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const told: Array<{ t: string }> = []
    m.onAgyEvent((_id, e) => told.push(e))
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=error'))
    expect(told).toEqual([{ t: 'osc', state: 'error' }])
    ptys.data(ptys.opened[0].id, osc('state=blocked:kind=auth'))
    expect(told[1]).toEqual({ t: 'osc', state: 'blocked', kind: 'auth' })
    // A child's record (it carries an id) is not agy's own
    ptys.data(ptys.opened[0].id, osc('state=working:id=child-1'))
    expect(told).toHaveLength(2)
    const id = m.list()[0].id
    expect(m.turnOf(id)?.state).toBe('waiting')
  })

  it('stop tells onAgyEvent stop before it kills, and once more on a session already closed', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [OPENCODE])
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    const killedWhenTold: number[] = []
    m.onAgyEvent((_id, e) => e.t === 'stop' && killedWhenTold.push(ptys.killed.length))
    await m.stop(row.id)
    expect(killedWhenTold).toEqual([0])
    expect(ptys.killed).toHaveLength(1)
    ptys.exit(ptys.opened[0].id)
    // Ruling R9: a stop of a session already closed is the person's stop too (a closed tab), told once, with no kill
    expect(await m.stop(row.id)).toEqual({ via: 'already-closed' })
    expect(killedWhenTold).toEqual([0, 1])
    expect(ptys.killed).toHaveLength(1)
  })

  // Ruling R9: a tab closed on an ended session (every session after a Host restart) ends its limit wait, which only a
  // `stop` event tells
  it('a stop of an ended session tells stop; a stop of an unknown id tells nothing, one during a resume is refused and told', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, row, 'antigravity', 'conv-1')
    let hold: Promise<void> | null = null
    const after = managerOf(profileDir, [AGY], {
      checkVersion: async () => {
        if (hold) await hold
        return null
      }
    })
    await after.m.boot()
    const told: Array<[string, unknown]> = []
    after.m.onAgyEvent((id, e) => told.push([id, e]))
    expect(await after.m.stop(row.id)).toEqual({ via: 'already-closed' })
    expect(told).toEqual([[row.id, { t: 'stop' }]])
    expect(after.ptys.killed).toEqual([])
    // An unknown id is refused and tells nothing
    expect((await errorOf(after.m.stop('agt_000000000000'))).code).toBe('NOT_FOUND')
    expect(told).toEqual([[row.id, { t: 'stop' }]])
    let release = (): void => {}
    hold = new Promise<void>((resolve) => (release = resolve))
    const resuming = after.m.resume(row.id, { callerBoxed: false })
    // M5: the stop is refused BUSY, and still told, so the limit wait of a tab closed during a reopen ends
    expect((await errorOf(after.m.stop(row.id))).code).toBe('BUSY')
    expect(told).toEqual([[row.id, { t: 'stop' }], [row.id, { t: 'stop' }]])
    release()
    expect(await resuming).toMatchObject({ id: row.id, alive: true })
    expect(after.ptys.killed).toEqual([])
  })

  it('a subscriber that throws stops neither the others nor the session', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const told: unknown[] = []
    const off = m.onAgyEvent(() => {
      throw new Error('boom')
    })
    m.onAgyEvent((_id, e) => told.push(e))
    await m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    ptys.data(ptys.opened[0].id, osc('state=working'))
    expect(told).toEqual([{ t: 'osc', state: 'working' }])
    off()
  })

  it('a stop of an ended session whose limit wait was set answers wait-ended, and tells stop', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, row, 'antigravity', 'conv-1')
    const after = managerOf(profileDir, [AGY])
    await after.m.boot()
    await after.m.setLimitWait(row.id, { resetTime: null, weekly: false, retryAt: '2026-12-13T00:00:00.000Z', outputAtArm: 5 })
    const told: Array<[string, unknown]> = []
    after.m.onAgyEvent((id, e) => told.push([id, e]))
    expect(await after.m.stop(row.id)).toEqual({ via: 'wait-ended' })
    expect(told).toEqual([[row.id, { t: 'stop' }]])
    expect(after.ptys.killed).toEqual([])
  })

  // The real limit-resume watcher clears the wait synchronously when it hears `stop`: the answer is decided before that
  it('a stop answers wait-ended even when a stop listener clears the wait synchronously', async () => {
    const { profileDir, cwd } = folders()
    const before = managerOf(profileDir, [AGY])
    const row = await before.m.create({ agentId: AGY.id, cwd }, { callerBoxed: false })
    await endedWith(profileDir, before.ptys, row, 'antigravity', 'conv-1')
    const after = managerOf(profileDir, [AGY])
    await after.m.boot()
    await after.m.setLimitWait(row.id, { resetTime: null, weekly: false, retryAt: '2026-12-13T00:00:00.000Z', outputAtArm: 5 })
    after.m.onAgyEvent((id, e) => {
      if (e.t === 'stop') void after.m.setLimitWait(id, null)
    })
    expect(await after.m.stop(row.id)).toEqual({ via: 'wait-ended' })
    expect(after.m.limitOf(row.id)?.limitWait).toBeUndefined()
  })

  it('limitResume is kept in the record and survives a resume', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd, limitResume: { prompt: 'go on' } }, { callerBoxed: false })
    expect(m.limitOf(row.id)).toEqual({ agentId: AGY.id, preset: 'antigravity', limitResume: { prompt: 'go on' } })
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.limitResume).toEqual({ prompt: 'go on' })
    m.setLimitWait(row.id, { resetTime: null, weekly: false, retryAt: '2026-12-13T00:00:00.000Z', outputAtArm: 5 })
    await endedWith(profileDir, ptys, row, 'antigravity', 'conv-1')
    await m.resume(row.id, { callerBoxed: false })
    expect(m.limitOf(row.id)).toMatchObject({ conversationId: 'conv-1', limitResume: { prompt: 'go on' }, limitWait: { retryAt: '2026-12-13T00:00:00.000Z' } })
    // On, with no prompt
    const bare = await m.create({ agentId: AGY.id, cwd, limitResume: {} }, { callerBoxed: false })
    expect(m.limitOf(bare.id)?.limitResume).toEqual({})
    expect(m.limitOf('agt_000000000000')).toBeUndefined()
  })

  it('setLimitWait writes and clears the record field', async () => {
    const { profileDir, cwd } = folders()
    const { m } = managerOf(profileDir, [AGY])
    const row = await m.create({ agentId: AGY.id, cwd, limitResume: {} }, { callerBoxed: false })
    const w = { resetTime: '2026-12-13T00:00:00Z', weekly: true, retryAt: '2026-12-13T00:01:00.000Z', outputAtArm: null }
    const written = m.setLimitWait(row.id, w)
    await m.setLimitWait('agt_000000000000', w) // an unknown id is ignored
    expect(m.limitOf(row.id)?.limitWait).toEqual(w)
    // The promise settles once the registry has the wait (M4)
    await written
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.limitWait).toEqual(w)
    await m.setLimitWait(row.id, null)
    expect(m.limitOf(row.id)).not.toHaveProperty('limitWait')
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.limitWait).toBeUndefined()
  })

  it('a limitResume for an OpenCode registration is refused and nothing is written', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, versions } = managerOf(profileDir, [OPENCODE])
    const e = await errorOf(m.create({ agentId: OPENCODE.id, cwd, limitResume: {} }, { callerBoxed: false }))
    expect(e.code).toBe('LIMIT_RESUME_UNSUPPORTED')
    expect(ptys.opened).toEqual([])
    expect(versions).toEqual([])
    expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
    expect(m.list()).toEqual([])
  })
})

// Model profiles (design 3.3, 3.10): an OpenCode terminal started on a profile gets the profile's inline config in its
// environment, and its record and row hold what it started on. The profile is read and its Ollama checked through the
// port (a fake here: no test reaches an Ollama), once per create, before anything is written or started.
describe('agent terminals: a model profile', () => {
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
  const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
    id: 'mp_0123456789ab',
    revision: 2,
    name: 'GPT OSS',
    agentProviderId: 'opencode',
    modelProviderId: 'ollama',
    modelId: 'gpt-oss:20b',
    runtimeId: 'local',
    authKind: 'local-no-auth',
    endpoint: { baseUrl: 'http://127.0.0.1:11434' },
    billingKind: 'local',
    allowInCollaboration: false,
    status: 'active',
    createdAt: AT.toISOString(),
    updatedAt: AT.toISOString(),
    ...over
  })
  const GPT = profileOf()
  const QWEN = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Qwen', modelId: 'qwen3:4b', revision: 1 })
  const OLD = profileOf({ id: 'mp_bbbbbbbbbbbb', name: 'Old', status: 'archived', archivedAt: AT.toISOString() })
  /** A port over `profiles`; `check` answers each check, recorded with the endpoints it was given. */
  function portOf(profiles: ModelProfile[], check: (p: ModelProfile) => Promise<{ ok: true } | { ok: false; reason: OllamaFailure }> = async () => ({ ok: true })) {
    const checks: Array<{ id: string; allowed: readonly string[] }> = []
    const reads: number[] = []
    const port: ModelProfilesPort = {
      read: async () => {
        reads.push(reads.length)
        return { version: 1, profiles, allowedEndpoints: ['http://10.0.0.5:11434'] }
      },
      check: async (p, allowed) => {
        checks.push({ id: p.id, allowed })
        return check(p)
      }
    }
    return { port, checks, reads }
  }
  const configOf = (o: Opened): Record<string, unknown> => JSON.parse(String(o.opts.env?.OPENCODE_CONFIG_CONTENT)) as Record<string, unknown>

  it("starts an OpenCode terminal on the profile, by id or by name: the child's inline config, the record and the row", async () => {
    const { profileDir, cwd } = folders()
    const { port, checks, reads } = portOf([GPT, QWEN])
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, bypass: async () => true, modelProfiles: port })
    const row = await m.create({ agentId: OPENCODE.id, cwd, modelProfile: GPT.id }, { callerBoxed: false })
    // Read once and checked once, against the endpoints of the same read
    expect(reads).toHaveLength(1)
    expect(checks).toEqual([{ id: GPT.id, allowed: ['http://10.0.0.5:11434'] }])
    expect(ptys.opened).toHaveLength(1)
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(GPT)))
    expect(row.model).toEqual(bindingOf(GPT))
    expect(m.list()[0].model).toEqual(bindingOf(GPT))
    expect((await readAgentTerminalRegistry(profileDir))[0].modelBinding).toEqual(bindingOf(GPT))
    // By its name, in any case
    const named = await m.create({ agentId: OPENCODE.id, cwd, modelProfile: 'qwen' }, { callerBoxed: false })
    expect(configOf(ptys.opened[1])).toEqual(opencodeProfileConfig(bindingOf(QWEN)))
    expect(named.model).toEqual(bindingOf(QWEN))
  })

  it('asks as it would without one: a 1.x asking start keeps OPENCODE_PERMISSION, and its inline config holds the profile alone', async () => {
    const { profileDir, cwd } = folders()
    const { port } = portOf([GPT])
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { modelProfiles: port })
    await m.create({ agentId: OPENCODE.id, cwd, modelProfile: GPT.id }, { callerBoxed: false })
    expect(ptys.opened[0].opts.env?.OPENCODE_PERMISSION).toBe('{"edit":"ask","bash":"ask","webfetch":"ask"}')
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(GPT)))
  })

  it('a start without one is as before: no inline config, no binding, no model on the row', async () => {
    const { profileDir, cwd } = folders()
    const { port, reads } = portOf([GPT])
    const { m, ptys } = managerOf(profileDir, [OPENCODE], { ...V2, bypass: async () => true, modelProfiles: port })
    const row = await m.create({ agentId: OPENCODE.id, cwd }, { callerBoxed: false })
    expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(row).not.toHaveProperty('model')
    expect((await readAgentTerminalRegistry(profileDir))[0]).not.toHaveProperty('modelBinding')
    expect(reads).toEqual([])
  })

  it('refuses an unknown or archived profile, another agent, and a failed check, and starts and writes nothing', async () => {
    // The store's refusals read no version; the check runs after the version (fix round 1), and still nothing is written
    const cases: Array<[string, ExternalReviewer, ModelProfilesPort | undefined, Record<string, unknown>]> = [
      ['mp_000000000000', OPENCODE, portOf([GPT]).port, { code: 'MODEL_PROFILE_UNKNOWN' }],
      // A Host that keeps no store knows no profile
      [GPT.id, OPENCODE, undefined, { code: 'MODEL_PROFILE_UNKNOWN' }],
      [OLD.id, OPENCODE, portOf([OLD]).port, { code: 'MODEL_PROFILE_ARCHIVED' }],
      [GPT.id, AGY, portOf([GPT]).port, { code: 'MODEL_PROFILE_UNSUPPORTED', reason: 'agent' }],
      [GPT.id, OPENCODE, portOf([GPT], async () => ({ ok: false, reason: 'model-missing' })).port, { code: 'MODEL_PROFILE_CHECK_FAILED', reason: 'model-missing' }]
    ]
    for (const [modelProfile, reg, port, expected] of cases) {
      const { profileDir, cwd } = folders()
      // The manager's own version read, which records each agent it reads
      const { m, ptys, versions } = managerOf(profileDir, [reg], port !== undefined ? { modelProfiles: port } : {})
      const e = await errorOf(m.create({ agentId: reg.id, cwd, modelProfile }, { callerBoxed: false }))
      expect(e, String(expected.code)).toMatchObject(expected)
      expect(ptys.opened).toEqual([])
      expect(versions).toEqual(expected.code === 'MODEL_PROFILE_CHECK_FAILED' ? [reg.id] : [])
      expect(fs.existsSync(terminalsDir(profileDir))).toBe(false)
      expect(m.list()).toEqual([])
    }
  })

  // Fix round 1: the profile's Ollama is asked only once the cheap refusals have passed
  it("answers a missing folder, a refused version and a held conversation before asking the profile's Ollama", async () => {
    const { profileDir, cwd, root } = folders()
    const failing = () => portOf([GPT], async () => ({ ok: false, reason: 'unreachable' }))
    const missing = path.join(root, 'gone')
    const noFolder = failing()
    const a = managerOf(profileDir, [OPENCODE], { ...V2, modelProfiles: noFolder.port })
    expect((await errorOf(a.m.create({ agentId: OPENCODE.id, cwd: missing, modelProfile: GPT.id }, { callerBoxed: false }))).message).toBe(`CWD_MISSING: ${missing} does not exist`)
    expect(noFolder.checks).toEqual([])
    const tooOld = failing()
    const b = managerOf(profileDir, [OPENCODE], { checkVersion: async () => ({ version: '1.0.0', min: '1.19.6', refusal: 'OpenCode 1.0.0 is older than 1.19.6' }), modelProfiles: tooOld.port })
    expect(await errorOf(b.m.create({ agentId: OPENCODE.id, cwd, modelProfile: GPT.id }, { callerBoxed: false }))).toMatchObject({ code: 'UNSUPPORTED_VERSION', agent: 'OpenCode' })
    expect(tooOld.checks).toEqual([])
    // A conversation another session of this manager holds
    const held = portOf([GPT])
    const c = managerOf(profileDir, [OPENCODE], { ...V2, bypass: async () => true, modelProfiles: held.port })
    const conversation = { id: 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3', store: 'opencode-v2' as const }
    const first = await c.m.create({ agentId: OPENCODE.id, cwd, conversation }, { callerBoxed: false })
    expect(await errorOf(c.m.create({ agentId: OPENCODE.id, cwd, conversation, modelProfile: GPT.id }, { callerBoxed: false }))).toMatchObject({ code: 'CONVERSATION_OPEN' })
    expect(held.checks).toEqual([])
    expect([...a.ptys.opened, ...b.ptys.opened]).toEqual([])
    expect(c.ptys.opened.map((o) => o.meta?.id)).toEqual([first.id])
  })

  // Review Focus 4: two starts at once on different profiles each get their own model; nothing is shared between them
  it('gives two starts at once on different profiles each its own model', async () => {
    const { profileDir, cwd, root } = folders()
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    // The first one's check answers once the second one's pty is open: the two are in flight together
    const ptys = fakePtys()
    const { port } = portOf([GPT, QWEN], async (p) => {
      while (p.id === GPT.id && ptys.opened.length === 0) await sleep(5)
      return { ok: true }
    })
    const { m } = managerOf(profileDir, [OPENCODE], { ...V2, bypass: async () => true, modelProfiles: port, ptys })
    const [a, b] = await Promise.all([
      m.create({ agentId: OPENCODE.id, cwd, modelProfile: GPT.id }, { callerBoxed: false }),
      m.create({ agentId: OPENCODE.id, cwd: other, modelProfile: QWEN.id }, { callerBoxed: false })
    ])
    expect(ptys.opened.map((o) => o.meta?.id)).toEqual([b.id, a.id])
    const byId = new Map(ptys.opened.map((o) => [o.meta?.id, o]))
    expect(configOf(byId.get(a.id)!)).toEqual(opencodeProfileConfig(bindingOf(GPT)))
    expect(configOf(byId.get(b.id)!)).toEqual(opencodeProfileConfig(bindingOf(QWEN)))
    expect([a.model?.modelId, b.model?.modelId]).toEqual(['gpt-oss:20b', 'qwen3:4b'])
  })
})

// Model profiles, Task 7 (design 3.5): a terminal reopened on its conversation, in place or as a new session from History,
// whose profile changed since. Refused MODEL_PROFILE_CHANGED with what changed, before anything is spawned or written;
// accepted, it starts on the profile as it is now, and the record keeps that. A 2.x terminal goes on with the
// conversation's last model (measured, r12), so that model stays in the menu beside the new one.
describe('agent terminals: reopening a conversation whose model profile changed', () => {
  const V2 = { checkVersion: async () => ({ version: '2.5.1', min: null, refusal: null }) }
  const V1 = { checkVersion: async () => ({ version: '1.19.6', min: null, refusal: null }) }
  const ID = 'agt_00000000c0de'
  const CONV = 'ses_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3'
  const BASE = 'http://127.0.0.1:11434'
  const profileOf = (over: Partial<ModelProfile> = {}): ModelProfile => ({
    id: 'mp_0123456789ab',
    revision: 1,
    name: 'GPT OSS',
    agentProviderId: 'opencode',
    modelProviderId: 'ollama',
    modelId: 'gpt-oss:20b',
    runtimeId: 'local',
    authKind: 'local-no-auth',
    endpoint: { baseUrl: BASE },
    billingKind: 'local',
    allowInCollaboration: false,
    status: 'active',
    createdAt: AT.toISOString(),
    updatedAt: AT.toISOString(),
    ...over
  })
  /** What the session started on, and the same profile since moved to another model. */
  const STARTED = profileOf()
  const MOVED = profileOf({ revision: 2, modelId: 'qwen3:4b' })
  function portOf(profiles: ModelProfile[]) {
    const checks: string[] = []
    const reads: number[] = []
    const port: ModelProfilesPort = {
      read: async () => {
        reads.push(reads.length)
        return { version: 1, profiles, allowedEndpoints: [] }
      },
      check: async (p) => {
        checks.push(`${p.id}@${p.revision}`)
        return { ok: true }
      }
    }
    return { port, checks, reads }
  }
  /** An ended OpenCode session an earlier Host left, on CONV, started on `binding` (none: OpenCode's own settings). */
  async function leftBehind(profileDir: string, cwd: string, over: Record<string, unknown> = {}): Promise<void> {
    await updateAgentTerminalRegistry(profileDir, () => [
      { id: ID, agentId: OPENCODE.id, name: 'OpenCode', preset: 'opencode', command: 'opencode', cwd, title: null, createdAt: AT.toISOString(), bypass: true, ask: false, status: 'plugin', conversationId: CONV, modelBinding: bindingOf(STARTED), ...over }
    ])
  }
  const configOf = (o: Opened): Record<string, unknown> => JSON.parse(String(o.opts.env?.OPENCODE_CONFIG_CONTENT)) as Record<string, unknown>
  const modelsOf = (o: Opened): string[] => Object.keys(((configOf(o).provider as Record<string, Record<string, unknown>>).ollama.models as Record<string, unknown>) ?? {})
  async function booted(profileDir: string, profiles: ModelProfile[], over: Partial<AgentTerminalDeps> = V2) {
    const p = portOf(profiles)
    const made = managerOf(profileDir, [OPENCODE], { ...over, modelProfiles: p.port })
    await made.m.boot()
    return { ...made, ...p }
  }

  it('refuses a resume as MODEL_PROFILE_CHANGED, saying what changed, and starts, checks and writes nothing', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const before = await readAgentTerminalRegistry(profileDir)
    const { m, ptys, checks } = await booted(profileDir, [MOVED])
    const e = (await errorOf(m.resume(ID, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
    expect(e.code).toBe('MODEL_PROFILE_CHANGED')
    expect(e.details).toEqual({ change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: BASE }, to: { modelId: 'qwen3:4b', baseUrl: BASE } }, terminalKeepsLast: true })
    // The CLI's sentence names the models, never a revision
    expect(e.message).toContain('qwen3:4b')
    expect(e.message).not.toMatch(/revision/)
    expect(ptys.opened).toEqual([])
    expect(checks).toEqual([])
    expect(await readAgentTerminalRegistry(profileDir)).toEqual(before)
    expect(fs.existsSync(path.join(terminalsDir(profileDir), ID))).toBe(false)
    expect(m.list()[0]).toMatchObject({ id: ID, alive: false, model: bindingOf(STARTED) })
  })

  it('accepted on 2.x: starts on the moved profile with the last model still in the menu, checks it, and the record keeps it', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const { m, ptys, checks } = await booted(profileDir, [MOVED])
    const row = await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
    expect(checks).toEqual([`${MOVED.id}@2`])
    expect(ptys.opened).toHaveLength(1)
    expect(ptys.opened[0].args).toEqual(['--standalone', '--session', CONV, '--auto'])
    expect(configOf(ptys.opened[0])).toMatchObject({ model: 'ollama/qwen3:4b' })
    expect(modelsOf(ptys.opened[0])).toEqual(['qwen3:4b', 'gpt-oss:20b'])
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(MOVED), ['gpt-oss:20b']))
    expect(row.model).toEqual(bindingOf(MOVED))
    expect((await readAgentTerminalRegistry(profileDir))[0].modelBinding).toEqual(bindingOf(MOVED))
  })

  // Task 12 real run, check 3: the app's status bar names a session's profile from its tab, which only a row or a push
  // tells, and a resume from the CLI or another window answers no tab. The push the resume makes, and the list right after
  // it, carry the profile it runs on now: the moved one (its new revision) once accepted, and null for one gone and accepted
  it('the push a resume makes, and the row listed after it, carry the profile it runs on now: the moved one, or none for one gone', async () => {
    for (const [profiles, model] of [[[MOVED], bindingOf(MOVED)], [[], null]] as const) {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const { m } = await booted(profileDir, [...profiles])
      const sent: HostMessage[] = []
      const push = attachAgentTerminalPush({ terminals: m, broadcast: (msg) => sent.push(msg) })
      await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      const resumed = sent.filter((x): x is Extract<HostMessage, { t: 'agent-terminal-state' }> => x.t === 'agent-terminal-state' && x.id === ID && x.alive)
      expect(resumed).not.toHaveLength(0)
      for (const x of resumed) expect(x.model).toEqual(model)
      if (model !== null) expect(resumed[0].model?.revision).toBe(2)
      expect(m.list().find((r) => r.id === ID)?.model ?? null).toEqual(model)
      push.dispose()
    }
  })

  it('on 1.x the refusal says the terminal does not keep its last model, and the accepted start lists the new model alone', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const { m, ptys } = await booted(profileDir, [MOVED], V1)
    const e = (await errorOf(m.resume(ID, { callerBoxed: false }))) as Error & { details?: { terminalKeepsLast?: boolean } }
    expect(e.details?.terminalKeepsLast).toBe(false)
    await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
    expect(modelsOf(ptys.opened[0])).toEqual(['qwen3:4b'])
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(MOVED)))
  })

  it('an OpenCode whose version cannot be read is taken for 2.x: it keeps its last model', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const { m } = await booted(profileDir, [MOVED], { checkVersion: async () => ({ version: null, min: null, refusal: null }) })
    const e = (await errorOf(m.resume(ID, { callerBoxed: false }))) as Error & { details?: { terminalKeepsLast?: boolean } }
    expect(e.details?.terminalKeepsLast).toBe(true)
  })

  it('an address that moved adds no model on 2.x: the model is the same one', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const moved = profileOf({ revision: 2, endpoint: { baseUrl: 'http://10.0.0.5:11434' } })
    const { m, ptys } = await booted(profileDir, [moved])
    const e = (await errorOf(m.resume(ID, { callerBoxed: false }))) as Error & { details?: unknown }
    expect(e.details).toEqual({ change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: BASE }, to: { modelId: 'gpt-oss:20b', baseUrl: 'http://10.0.0.5:11434' } }, terminalKeepsLast: true })
    await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(moved)))
  })

  it('an archived or deleted profile is gone; accepted, the terminal starts on OpenCode’s own settings and the record drops it', async () => {
    for (const profiles of [[profileOf({ status: 'archived', archivedAt: AT.toISOString() })], []]) {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const { m, ptys, checks } = await booted(profileDir, profiles)
      const e = (await errorOf(m.resume(ID, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual({ change: { kind: 'gone', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: BASE } }, terminalKeepsLast: true })
      expect(ptys.opened).toEqual([])
      const row = await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      expect(checks).toEqual([])
      // The record's own bypass: no permission map either, so no inline config at all
      expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      expect(row).not.toHaveProperty('model')
      expect((await readAgentTerminalRegistry(profileDir))[0]).not.toHaveProperty('modelBinding')
    }
  })

  it('a profile that has not changed is put on again: a plain resume never drops it, and its Ollama is checked', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    // Renamed since: a name is no change of model or address, so no new revision
    const { m, ptys, checks } = await booted(profileDir, [profileOf({ name: 'Renamed' })])
    const row = await m.resume(ID, { callerBoxed: false })
    expect(checks).toEqual([`${STARTED.id}@1`])
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(STARTED)))
    expect(row.model).toEqual(bindingOf(STARTED))
    expect((await readAgentTerminalRegistry(profileDir))[0].modelBinding).toEqual(bindingOf(STARTED))
  })

  it('a record without a binding resumes exactly as before: no profile read, no inline config', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd, { modelBinding: undefined })
    const { m, ptys, reads } = await booted(profileDir, [MOVED])
    const row = await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
    expect(reads).toEqual([])
    expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(row).not.toHaveProperty('model')
    expect((await readAgentTerminalRegistry(profileDir))[0]).not.toHaveProperty('modelBinding')
  })

  it('a new terminal on the conversation from History is refused the same way, and accepted starts on the profile as it is now', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const { m, ptys } = await booted(profileDir, [MOVED])
    const conversation = { id: CONV, store: 'opencode-v2' as const }
    const e = (await errorOf(m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
    expect(e.code).toBe('MODEL_PROFILE_CHANGED')
    expect(e.details).toEqual({ change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: BASE }, to: { modelId: 'qwen3:4b', baseUrl: BASE } }, terminalKeepsLast: true })
    expect(ptys.opened).toEqual([])
    expect((await readAgentTerminalRegistry(profileDir)).map((r) => r.id)).toEqual([ID])
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true, acceptModelChange: true }, { callerBoxed: false })
    expect(row.id).not.toBe(ID)
    expect(modelsOf(ptys.opened[0])).toEqual(['qwen3:4b', 'gpt-oss:20b'])
    expect(row.model).toEqual(bindingOf(MOVED))
    expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.modelBinding).toEqual(bindingOf(MOVED))
  })

  it('a new terminal on the conversation that names a profile itself starts on that one, with nothing compared', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd)
    const other = profileOf({ id: 'mp_aaaaaaaaaaaa', name: 'Qwen', modelId: 'qwen3:4b' })
    const { m, ptys } = await booted(profileDir, [MOVED, other])
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: CONV, store: 'opencode-v2' }, bypassPermissions: true, modelProfile: other.id }, { callerBoxed: false })
    expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(other)))
    expect(row.model).toEqual(bindingOf(other))
  })

  it('a new terminal on a conversation no session of a profile held starts as before', async () => {
    const { profileDir, cwd } = folders()
    await leftBehind(profileDir, cwd, { modelBinding: undefined })
    const { m, ptys, reads } = await booted(profileDir, [MOVED])
    const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: CONV, store: 'opencode-v2' }, bypassPermissions: true }, { callerBoxed: false })
    expect(reads).toEqual([])
    expect(ptys.opened[0].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    expect(row).not.toHaveProperty('model')
  })

  // Fix round 1 of Task 7 (the controller's rulings 1 to 4)
  describe('fix round 1', () => {
    /** Each start a second later than the last, all after the records left behind (AT) */
    const ticking = (): { now: () => Date } => {
      let t = AT.getTime() + 60_000
      return { now: () => new Date((t += 1000)) }
    }

    it('a 2.x terminal keeps its earlier model on every resume after a change it accepted', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const { m, ptys } = await booted(profileDir, [MOVED], { ...V2, ...ticking() })
      await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      expect(modelsOf(ptys.opened[0])).toEqual(['qwen3:4b', 'gpt-oss:20b'])
      expect((await readAgentTerminalRegistry(profileDir))[0].modelKept).toEqual(['gpt-oss:20b'])
      ptys.exit(ptys.opened[0].id)
      // The same revision now: no question, and the earlier model is still in the menu
      await m.resume(ID, { callerBoxed: false })
      expect(modelsOf(ptys.opened[1])).toEqual(['qwen3:4b', 'gpt-oss:20b'])
      expect(configOf(ptys.opened[1])).toEqual(opencodeProfileConfig(bindingOf(MOVED), ['gpt-oss:20b']))
      expect((await readAgentTerminalRegistry(profileDir))[0].modelKept).toEqual(['gpt-oss:20b'])
    })

    it('a 1.x terminal never lists an earlier model, on the change or after it', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const { m, ptys } = await booted(profileDir, [MOVED], { ...V1, ...ticking() })
      await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      ptys.exit(ptys.opened[0].id)
      await m.resume(ID, { callerBoxed: false })
      expect(modelsOf(ptys.opened[1])).toEqual(['qwen3:4b'])
      // Kept from a 2.x start before: still not listed on 1.x
      const other = folders('profile-b', 'work-b')
      await leftBehind(other.profileDir, other.cwd, { modelBinding: bindingOf(MOVED), modelKept: ['gpt-oss:20b'] })
      const b = await booted(other.profileDir, [MOVED], V1)
      await b.m.resume(ID, { callerBoxed: false })
      expect(modelsOf(b.ptys.opened[0])).toEqual(['qwen3:4b'])
    })

    it('the earlier models go to a new terminal on the conversation, and the model it is on now is never one of them', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd, { modelBinding: bindingOf(MOVED), modelKept: ['gpt-oss:20b'] })
      const { m, ptys } = await booted(profileDir, [MOVED], { ...V2, ...ticking() })
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const row = await m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true }, { callerBoxed: false })
      expect(modelsOf(ptys.opened[0])).toEqual(['qwen3:4b', 'gpt-oss:20b'])
      expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.modelKept).toEqual(['gpt-oss:20b'])
      // Back to the first model since (a new revision): accepted, the model it left is kept and the one it is on is not
      ptys.exit(ptys.opened[0].id)
      const back = profileOf({ revision: 3, modelId: 'gpt-oss:20b' })
      const d = folders('profile-d', 'work-d')
      await leftBehind(d.profileDir, d.cwd, { modelBinding: bindingOf(MOVED), modelKept: ['gpt-oss:20b'] })
      const h = await booted(d.profileDir, [back], { ...V2, ...ticking() })
      await h.m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      expect(modelsOf(h.ptys.opened[0])).toEqual(['gpt-oss:20b', 'qwen3:4b'])
      expect((await readAgentTerminalRegistry(d.profileDir))[0].modelKept).toEqual(['qwen3:4b'])
    })

    it('a profile edited and edited back to the same model and address is no change: put on again, the record on the new revision', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const back = profileOf({ revision: 3 })
      const { m, ptys, checks } = await booted(profileDir, [back])
      const row = await m.resume(ID, { callerBoxed: false })
      expect(checks).toEqual([`${STARTED.id}@3`])
      expect(configOf(ptys.opened[0])).toEqual(opencodeProfileConfig(bindingOf(back)))
      expect(row.model).toEqual(bindingOf(back))
      expect((await readAgentTerminalRegistry(profileDir))[0].modelBinding).toEqual(bindingOf(back))
    })

    it('History compares against the conversation’s last session, with or without a profile', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd)
      const profiles: ModelProfile[] = []
      const { m, ptys, reads } = await booted(profileDir, profiles, { ...V2, ...ticking() })
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const open = (accept = false) => m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true, ...(accept ? { acceptModelChange: true } : {}) }, { callerBoxed: false })
      expect((await errorOf(open())).code).toBe('MODEL_PROFILE_CHANGED')
      const gone = await open(true)
      expect(gone).not.toHaveProperty('model')
      ptys.exit(ptys.opened[0].id)
      // The last session ran on OpenCode's own settings: nothing to compare
      const readsBefore = reads.length
      const again = await open()
      expect(again).not.toHaveProperty('model')
      expect(reads.length).toBe(readsBefore)
      ptys.exit(ptys.opened[1].id)
      // The profile restored: still none, and no question, since the last session ran without one
      profiles.push(STARTED)
      const restored = await open()
      expect(restored).not.toHaveProperty('model')
      expect(ptys.opened[2].opts.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
    })

    it('the last session is the one started last: a resume of an older one makes it the last', async () => {
      const { profileDir, cwd } = folders()
      const OLD = 'agt_00000000beef'
      // The bound session first, a session on OpenCode's own settings after it
      await updateAgentTerminalRegistry(profileDir, () => [
        { id: OLD, agentId: OPENCODE.id, name: 'OpenCode', preset: 'opencode', command: 'opencode', cwd, title: null, createdAt: new Date(AT.getTime() - 3_600_000).toISOString(), bypass: true, ask: false, status: 'plugin', conversationId: CONV, modelBinding: bindingOf(STARTED) },
        { id: ID, agentId: OPENCODE.id, name: 'OpenCode', preset: 'opencode', command: 'opencode', cwd, title: null, createdAt: AT.toISOString(), bypass: true, ask: false, status: 'plugin', conversationId: CONV }
      ])
      const { m, ptys } = await booted(profileDir, [STARTED], { ...V2, ...ticking() })
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const plain = await m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true }, { callerBoxed: false })
      expect(plain).not.toHaveProperty('model')
      ptys.exit(ptys.opened[0].id)
      // The bound one resumed: started last now, so History holds a new one to its profile
      await m.resume(OLD, { callerBoxed: false })
      expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === OLD)?.startedAt).toBeDefined()
      ptys.exit(ptys.opened[1].id)
      const bound = await m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true }, { callerBoxed: false })
      expect(bound.model).toEqual(bindingOf(STARTED))
    })

    it('a conversation last open in a chat on a profile is held to it in a new terminal; a later terminal session wins over an earlier chat', async () => {
      const { profileDir, cwd } = folders()
      const conversation = { id: CONV, store: 'opencode-v2' as const }
      const later = new Date(AT.getTime() + 3_600_000).toISOString()
      const earlier = new Date(AT.getTime() - 3_600_000).toISOString()
      // No terminal ever held it; a chat on STARTED did
      const fromChat = await booted(profileDir, [MOVED], { ...V2, conversationBinding: () => ({ binding: bindingOf(STARTED), at: later }) })
      const e = (await errorOf(fromChat.m.create({ agentId: OPENCODE.id, cwd, conversation, bypassPermissions: true }, { callerBoxed: false }))) as Error & { code?: string; details?: unknown }
      expect(e.code).toBe('MODEL_PROFILE_CHANGED')
      expect(e.details).toEqual({ change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: BASE }, to: { modelId: 'qwen3:4b', baseUrl: BASE } }, terminalKeepsLast: true })
      expect(fromChat.ptys.opened).toEqual([])
      // A chat after the terminal session on OpenCode's own settings: nothing to compare
      const b = folders('profile-b', 'work-b')
      await leftBehind(b.profileDir, b.cwd)
      const chatLater = await booted(b.profileDir, [MOVED], { ...V2, conversationBinding: () => ({ at: later }) })
      expect(await chatLater.m.create({ agentId: OPENCODE.id, cwd: b.cwd, conversation, bypassPermissions: true }, { callerBoxed: false })).not.toHaveProperty('model')
      // A chat before the terminal session: the terminal's profile is the one compared
      const c = folders('profile-c', 'work-c')
      await leftBehind(c.profileDir, c.cwd)
      const chatEarlier = await booted(c.profileDir, [MOVED], { ...V2, conversationBinding: () => ({ at: earlier }) })
      expect((await errorOf(chatEarlier.m.create({ agentId: OPENCODE.id, cwd: c.cwd, conversation, bypassPermissions: true }, { callerBoxed: false }))).code).toBe('MODEL_PROFILE_CHANGED')
    })

    it('tells the chats the profile, the earlier models and the start of its last session on a conversation', async () => {
      const { profileDir, cwd } = folders()
      await leftBehind(profileDir, cwd, { modelKept: ['llama3:8b'] })
      const { m } = await booted(profileDir, [STARTED])
      expect(m.conversationBinding(CONV)).toEqual({ binding: bindingOf(STARTED), kept: ['llama3:8b'], at: AT.toISOString() })
      expect(m.conversationBinding('ses_' + 'zzzzzzzzzzzzzzzzzzzzzzzzzz')).toBeUndefined()
      const b = folders('profile-b', 'work-b')
      await leftBehind(b.profileDir, b.cwd, { modelBinding: undefined })
      const none = await booted(b.profileDir, [STARTED])
      expect(none.m.conversationBinding(CONV)).toEqual({ at: AT.toISOString() })
    })
  })

  // Final review I1: a terminal's usage is read from its whole conversation on every read. After the person accepts a
  // model change, the answers on the model it left (before the change, and a 2.x terminal's after it, on the model it
  // keeps) stay counted under the binding that answered them: its profile and its billing, never "no profile, unknown"
  describe('the usage of a terminal that accepted a model change (final review I1)', () => {
    const A = bindingOf(STARTED)
    const B = bindingOf(MOVED)
    const v2Answer = (modelId: string, input: number): string => JSON.stringify({ model: { id: modelId, providerID: 'ollama' }, tokens: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 })
    const v1Answer = (modelId: string, input: number): string => JSON.stringify({ role: 'assistant', modelID: modelId, providerID: 'ollama', tokens: { input, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 })
    /** OpenCode's store under a scratch data folder: 2.x's `session_message`, or 1.x's `message`, CONV holding `rows`. */
    function seed(dataHome: string, store: 'v1' | 'v2', rows: Array<[modelId: string, input: number]>): string {
      fs.mkdirSync(path.join(dataHome, 'opencode'), { recursive: true })
      const file = path.join(dataHome, 'opencode', 'opencode.db')
      const db = new DatabaseSync(file)
      if (store === 'v2') {
        db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
          CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
          CREATE TABLE session_part (message_id TEXT, ordinal INTEGER, session_id TEXT, type TEXT, data TEXT, PRIMARY KEY (message_id, ordinal))`)
      } else {
        db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER, time_archived INTEGER);
          CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
          CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)`)
      }
      db.close()
      append(file, store, rows)
      return file
    }
    function append(file: string, store: 'v1' | 'v2', rows: Array<[modelId: string, input: number]>): void {
      const db = new DatabaseSync(file)
      const table = store === 'v2' ? 'session_message' : 'message'
      let n = (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
      for (const [modelId, input] of rows) {
        if (store === 'v2') db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(`msg_${n}`, CONV, 'assistant', n, n, n, v2Answer(modelId, input))
        else db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(`msg_${String(n).padStart(4, '0')}`, CONV, n, n, v1Answer(modelId, input))
        n += 1
      }
      db.close()
    }
    const scratch = (root: string) => ({ env: () => ({ PATH: '/usr/bin', XDG_DATA_HOME: path.join(root, 'scratch-data') }), homedir: () => path.join(root, 'nowhere') })
    const rowsOf = (u: Awaited<ReturnType<ReturnType<typeof createAgentTerminals>['modelUsageOf']>>) => (u?.totals ?? []).map((r) => [r.modelId, r.modelProfileId, r.billingKind, r.attempts])

    it('1.x, A to B accepted: the answers on A stay under the profile as it was on A, those on B under the new binding', async () => {
      const { profileDir, cwd, root } = folders()
      await leftBehind(profileDir, cwd)
      const file = seed(path.join(root, 'scratch-data'), 'v1', [['gpt-oss:20b', 10], ['gpt-oss:20b', 4]])
      const { m, ptys } = await booted(profileDir, [MOVED], { ...V1, ...scratch(root) })
      const row = await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      append(file, 'v1', [['qwen3:4b', 3]])
      const got = await m.modelUsageOf(ID, { fresh: true })
      expect(rowsOf(got)).toEqual([
        ['gpt-oss:20b', STARTED.id, 'local', 2],
        ['qwen3:4b', MOVED.id, 'local', 1]
      ])
      // The record holds the binding it left; the row, the push and every answer stay as they were
      expect((await readAgentTerminalRegistry(profileDir))[0].modelHeld).toEqual([A])
      expect((await readAgentTerminalRegistry(profileDir))[0].modelBinding).toEqual(B)
      expect(row).not.toHaveProperty('modelHeld')
      expect(m.list()[0]).not.toHaveProperty('modelHeld')
      // A second resume on the same binding holds nothing more, and the earlier answers still count under A
      ptys.exit(ptys.opened[0].id)
      await until(() => m.list()[0]?.alive === false)
      await m.resume(ID, { callerBoxed: false })
      expect((await readAgentTerminalRegistry(profileDir))[0].modelHeld).toEqual([A])
      expect(rowsOf(await m.modelUsageOf(ID, { fresh: true }))[0]).toEqual(['gpt-oss:20b', STARTED.id, 'local', 2])
    })

    it('2.x accepted, still answering on the model it keeps: every answer is the profile’s and local, so the bar shows no count', async () => {
      const { profileDir, cwd, root } = folders()
      await leftBehind(profileDir, cwd)
      const file = seed(path.join(root, 'scratch-data'), 'v2', [['gpt-oss:20b', 10]])
      const { m } = await booted(profileDir, [MOVED], { ...V2, ...scratch(root) })
      await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
      expect((await readAgentTerminalRegistry(profileDir))[0].modelKept).toEqual(['gpt-oss:20b'])
      // OpenCode 2.x goes on with the conversation's last model
      append(file, 'v2', [['gpt-oss:20b', 5], ['gpt-oss:20b', 2]])
      const got = await m.modelUsageOf(ID, { fresh: true })
      expect(rowsOf(got)).toEqual([['gpt-oss:20b', STARTED.id, 'local', 3]])
      // agentStatusBar's allLocal: the tab's profile is local and so is every row
      expect(m.list()[0].model?.billingKind).toBe('local')
      expect(got?.totals.every((r) => r.billingKind === 'local')).toBe(true)
    })

    it('archived or deleted and accepted: the answers the profile gave stay under it, though the record is on no profile now', async () => {
      for (const profiles of [[profileOf({ status: 'archived', archivedAt: AT.toISOString() })], []]) {
        const { profileDir, cwd, root } = folders()
        await leftBehind(profileDir, cwd)
        const file = seed(path.join(root, 'scratch-data'), 'v2', [['gpt-oss:20b', 10]])
        const { m } = await booted(profileDir, profiles, { ...V2, ...scratch(root) })
        await m.resume(ID, { callerBoxed: false, acceptModelChange: true })
        append(file, 'v2', [['big-pickle', 1]])
        expect(rowsOf(await m.modelUsageOf(ID, { fresh: true }))).toEqual([
          ['gpt-oss:20b', STARTED.id, 'local', 1],
          ['big-pickle', null, 'unknown', 1]
        ])
        const rec = (await readAgentTerminalRegistry(profileDir))[0]
        expect(rec).not.toHaveProperty('modelBinding')
        expect(rec.modelHeld).toEqual([A])
      }
    })

    it('a new terminal on the conversation, the change accepted, holds the binding the conversation left', async () => {
      const { profileDir, cwd, root } = folders()
      await leftBehind(profileDir, cwd)
      seed(path.join(root, 'scratch-data'), 'v2', [['gpt-oss:20b', 10]])
      const { m } = await booted(profileDir, [MOVED], { ...V2, ...scratch(root) })
      const row = await m.create({ agentId: OPENCODE.id, cwd, conversation: { id: CONV, store: 'opencode-v2' }, bypassPermissions: true, acceptModelChange: true }, { callerBoxed: false })
      expect((await readAgentTerminalRegistry(profileDir)).find((r) => r.id === row.id)?.modelHeld).toEqual([A])
      expect(rowsOf(await m.modelUsageOf(row.id, { fresh: true }))).toEqual([['gpt-oss:20b', STARTED.id, 'local', 1]])
    })

    it('a record from before the field reads as having held only its current binding: answers on another model as before', async () => {
      const { profileDir, cwd, root } = folders()
      await leftBehind(profileDir, cwd, { modelBinding: B, modelKept: ['gpt-oss:20b'] })
      seed(path.join(root, 'scratch-data'), 'v2', [['gpt-oss:20b', 10], ['qwen3:4b', 3]])
      const { m } = await booted(profileDir, [MOVED], { ...V2, ...scratch(root) })
      expect(rowsOf(await m.modelUsageOf(ID, { fresh: true }))).toEqual([
        ['gpt-oss:20b', null, 'unknown', 1],
        ['qwen3:4b', MOVED.id, 'local', 1]
      ])
    })
  })
})

// Provider plugin SDK §7: a declared agent's terminal side opens from the arguments its plugin declares, its record keeps
// the plugin key, and its state comes from OSC 7501 when it declares so
describe('agent terminals: a declared agent', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const REG: ExternalReviewer = { id: 'ext_0000d0c1', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' }
  const declare = (terminal: Record<string, unknown>, row: Record<string, unknown> = {}) =>
    setDeclaredAgents(
      declaredAgentsOf({
        plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], ...row, contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'coordinator'], terminal }] } }]
      })
    )
  const TERMINAL = { args: [], prompt: { args: ['--prompt', '{prompt}'] }, sessionId: { args: ['--session-id', '{id}'] }, resume: { args: ['--resume', '{id}'] }, ask: { args: [] }, skip: { args: ['--yes'] }, status: 'osc7501' }

  it('opens with the declared slots, keeps the plugin key, and reads its state from OSC 7501', async () => {
    declare(TERMINAL)
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [REG], { platform: 'linux' })
    const row = await m.create({ agentId: REG.id, cwd, initialPrompt: 'hi' }, { callerBoxed: false })
    const sid = asked[0].args[1]
    expect(asked).toEqual([{ command: 'mock-agent', args: ['--session-id', sid, '--prompt', 'hi'] }])
    expect(m.record(row.id)).toMatchObject({ preset: 'plugin', plugin: '@acme/mock-agents:mock', status: 'osc7501', conversationId: sid })
    // Nothing a plugin declares says where its agent keeps what was said
    expect(row.sources?.conversation).toBe('none')
    expect(await m.conversation(row.id)).toMatchObject({ turns: [], available: false })
    expect(ptys.opened[0].opts.env).toMatchObject({ ASTERA_SESSION: row.id, OSC7577_TOKEN: expect.any(String) })
    expect(row).toMatchObject({ agent: { id: '@acme/mock-agents:mock', instanceId: REG.id, adapter: 'pty' }, sources: { status: 'osc7501', prompt: 'osc7501' } })
    expect(fs.existsSync(guidePathsOf(terminalsDir(profileDir)).agySkill)).toBe(false)
    ptys.data(ptys.opened[0].id, osc('state=working'))
    expect(m.list()[0].state).toBe('working')
    ptys.data(ptys.opened[0].id, osc('state=blocked:kind=permission'))
    expect(m.list()[0].state).toBe('waiting')
  })

  it('goes back into its conversation by the resume slot', async () => {
    declare(TERMINAL)
    const { profileDir, cwd } = folders()
    const { m, ptys, asked } = managerOf(profileDir, [REG], { platform: 'linux' })
    const row = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    const sid = asked[0].args[1]
    ptys.exit(ptys.opened[0].id)
    await m.resume(row.id, { callerBoxed: false })
    expect(asked[1]).toEqual({ command: 'mock-agent', args: ['--resume', sid] })
  })

  it('a declaration with no status gives no sources, and does not coordinate a Run', async () => {
    declare({ ...TERMINAL, status: 'none' })
    const { profileDir, cwd } = folders()
    const { m, ptys } = managerOf(profileDir, [REG], { platform: 'linux' })
    expect(await errorOf(m.create({ agentId: REG.id, cwd, coordinator: true, initialPrompt: 'Run it' }, { callerBoxed: false }))).toMatchObject({ code: 'UNSUPPORTED_AGENT' })
    expect(ptys.opened).toEqual([])
    const row = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    expect(row.sources).toMatchObject({ status: 'none', prompt: 'none' })
  })

  it('one asleep, gone or not read yet is refused PLUGIN_AGENT_UNAVAILABLE before anything starts', async () => {
    const { profileDir, cwd } = folders()
    const { m, ptys, versions } = managerOf(profileDir, [REG], { platform: 'linux' })
    expect(await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))).toMatchObject({ code: 'PLUGIN_AGENT_UNAVAILABLE' })
    declare(TERMINAL, { enabled: false })
    const off = await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))
    expect(off).toMatchObject({ code: 'PLUGIN_AGENT_UNAVAILABLE', message: expect.stringContaining('Mock Agents is turned off') })
    // The agent's key beside its name, as a chat's refusal has it: the app words the refusal by it (Task 14 app check)
    expect(off).toMatchObject({ agent: 'Mock', agentId: '@acme/mock-agents:mock' })
    expect(agentTerminalStartRefusal(off)).toMatchObject({ status: 424, body: { code: 'PLUGIN_AGENT_UNAVAILABLE', agent: 'Mock', agentId: '@acme/mock-agents:mock' } })
    expect(ptys.opened).toEqual([])
    expect(versions).toEqual([])
  })
})
