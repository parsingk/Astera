// The provider plugin SDK's gate tests (design §10): a plugin outside src/ that adds an agent goes through the Host's own
// parts in a temporary profile: the plugin manager installs, updates, rolls back and removes it; the declared list is
// read from the manager's answer as the Host reads it after every change (index.ts readDeclaredAgents); the Host's
// agents list it; and the Host's ACP sessions start it for real, a script on this Node as Astera's Node would run it.
// The launch gate's trust and secrets, which every agent passes the same way, are tested with it elsewhere and open here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPluginManager, type PluginManager } from './plugins/manager'
import { agentsInUseOf, createDeclaredReader } from './plugins/agentsInUse'
import { copyPluginFolder } from './plugins/copyFolder'
import { packFolder } from './plugins/pack'
import { generateCatalogKey, signIndex } from './plugins/catalogVerify'
import { deltaReasons, type UpdateChange } from './plugins/updateChange'
import { createAcpSessionManager, type AcpSessionManager } from './acpSessions'
import { createHostAgents } from './agents'
import { declaredAgentOf, declaredAgentsOf, setDeclaredAgents, type DeclaredAgentList } from '../core/agents/declared'
import { ORPHAN_NOTICE } from '../core/agents/catalog'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { ProcFactory, ProcLike } from '../core/sessions/proc'
import type { LaunchGate } from '../core/agents/launchGate'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import type { ChatTurn } from '../core/sessions/chatRead'
import { profilePaths } from '../core/profile/paths'
import { fakeAgent } from '../core/acp/__fixtures__/fakeAcpV1.js'
import { approvalOf } from '../cli/plugins'

const ECHO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../examples/plugins/echo-adapter')
const ID = 'astera-echo-adapter'
const KEY = `${ID}:echo`
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }
/** The Echo agent as a person adds it in Settings, Agents. */
const REG: ExternalReviewer = { id: 'ext_0000ec40', name: 'Echo', command: '', args: [], plugin: KEY }

// A real child process on a loaded machine
const until = <T>(f: () => T | Promise<T>, timeout = 20_000): Promise<T> => vi.waitFor(f, { timeout, interval: 25 })
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const errorOf = async (p: Promise<unknown>): Promise<Error & { code?: string }> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  )
  expect(e).toBeInstanceOf(Error)
  return e as Error & { code?: string }
}
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>

let root = ''
let profile = ''
let cwd = ''
let clock = 1_000
let manager: PluginManager
let regs: ExternalReviewer[] = []
const chats: AcpSessionManager[] = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-declared-gate-'))
  profile = path.join(root, 'profile')
  cwd = path.join(root, 'work')
  for (const d of [profile, cwd]) fs.mkdirSync(d, { recursive: true })
  regs = [REG]
  manager = managerOf()
})
afterEach(async () => {
  for (const m of chats.splice(0)) await m.dispose()
  setDeclaredAgents({ agents: [], plugins: [], read: false })
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** The manager as index.ts builds it for this: the sessions of a plugin's agents are the chats' rows, a person's "end
 *  them first" stops each, and each change of the list is read again by the Host's own reader, which ends the chats of an
 *  agent Safe Mode or a revocation put to sleep. */
function managerOf(): PluginManager {
  const stop = async (ids: readonly string[]): Promise<void> => {
    for (const m of chats) for (const id of ids) if (m.has(id)) await m.stop(id)
  }
  const reader = createDeclaredReader({ list: () => made.listNow(), sessions: () => chats.flatMap((m) => m.rows()), record: () => {}, end: stop, log: () => {} })
  const made: PluginManager = createPluginManager({
    profileDir: profile,
    hostVersion: '1.5.12',
    now: () => clock,
    onListChanged: () => void reader(),
    agentsInUse: async (pluginId) => agentsInUseOf(pluginId, { sessions: chats.flatMap((m) => m.rows()), inFlight: new Set(), state: null, regs }),
    endAgentSessions: stop
  })
  return made
}

/** The Host's declared list, read again from the manager as after every change of the plugins. */
async function refresh(): Promise<DeclaredAgentList> {
  const r = await manager.list()
  expect(r.status).toBe(200)
  const list = declaredAgentsOf(r.body)
  setDeclaredAgents(list)
  return list
}

/** The Host's ACP sessions over `regs`, each spawn kept. */
function chatsOf(timeouts?: { initializeMs?: number; cancelMs?: number }) {
  const spawns: { file: string; args: string[]; proc: ProcLike }[] = []
  const spawn: ProcFactory = (file, args, opts) => {
    const proc = nodeProcFactory(file, args, opts)
    spawns.push({ file, args, proc })
    return proc
  }
  const m = createAcpSessionManager({
    profileDir: profile,
    clientVersion: '1.5.12',
    platform: process.platform,
    agents: async () => regs,
    env: () => process.env,
    permissionMode: async () => 'yolo',
    policyMode: async () => 'compatibility',
    appAttached: () => false,
    onAppChange: () => () => {},
    log: () => {},
    launch: OPEN_GATE,
    spawn,
    ...(timeouts ? { timeouts } : {})
  })
  chats.push(m)
  return { m, spawns }
}

/** The Host's agents over `regs`, finding every program. */
const hostAgents = () =>
  createHostAgents({
    checks: { read: async () => ({}), record: async () => {}, clear: async () => {} },
    search: async () => null,
    stored: async () => ({}),
    registrations: async () => regs,
    platform: process.platform,
    env: () => ({ ...process.env }),
    spawn: () => {
      throw new Error('the list spawns nothing')
    },
    clientVersion: 'test',
    version: async () => ({ version: null, min: null, refusal: null }),
    launch: OPEN_GATE,
    trusted: async (all) => new Set(all.map((r) => r.id)),
    locate: async () => true
  })
const listed = async (): Promise<{ agentId: string; name?: string; notice?: string }[]> =>
  (await hostAgents().command({ cmd: 'agents-list', args: {}, withState: true, accounts: async () => [] })).body as { agentId: string; name?: string; notice?: string }[]

/** What the session's journal says each turn ended with, oldest first. */
function stopReasons(id: string): string[] {
  const out: string[] = []
  const dir = path.join(profilePaths(profile).acpSessions, id)
  for (const name of ['events.1.jsonl', 'events.jsonl']) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      const e = JSON.parse(line) as { kind: string; payload: { stopReason?: string } }
      if (e.kind === 'turn.finished') out.push(String(e.payload.stopReason))
    }
  }
  return out
}
const lastAnswer = async (m: AcpSessionManager, id: string): Promise<ChatTurn | undefined> => (await m.chatTurns(id, 1))[0]

/** A copy of the Echo sample in `folder`, its package.json changed by `edit`, and each extra file written. */
async function echoCopy(folder: string, edit: (pj: Record<string, any>) => void = () => {}, files: Record<string, string> = {}): Promise<string> {
  const at = path.join(root, folder)
  await copyPluginFolder(ECHO, at)
  const pj = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')) as Record<string, any>
  edit(pj)
  fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify(pj, null, 2))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true })
    fs.writeFileSync(path.join(at, rel), text)
  }
  return at
}
const install = (at: string) => manager.install({ path: at, grant: ['agents.register'] })

describe('gate 1: a plugin outside src/ adds an agent, with no change to Astera', () => {
  it('installs, is listed, answers a chat, ends a cancelled turn cancelled, and leaves its registration asleep once removed', async () => {
    expect((await install(ECHO)).status).toBe(200)
    await refresh()
    expect((await listed()).find((r) => r.agentId === KEY)).toMatchObject({ agentId: KEY })
    expect(declaredAgentOf(KEY)?.dormant).toBeNull()

    const { m, spawns } = chatsOf()
    const { id } = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    // Astera's own Node runs the script, from the installed copy, never the folder it was installed from
    expect(spawns[0].file).toBe(process.execPath)
    expect(spawns[0].args[0]).toBe(path.join(declaredAgentOf(KEY)!.plugin.dir, 'dist', 'echo.mjs'))
    expect(spawns[0].args[0].startsWith(ECHO)).toBe(false)
    await m.send(id, 'hello there')
    // The turn's end is written a word's wait after its last word
    await until(() => expect(stopReasons(id)).toEqual(['end_turn']))
    expect(await lastAnswer(m, id)).toMatchObject({ role: 'assistant', text: 'hello there' })
    // The journal says the turn ended a step before the session is ready again (finishTurn, then settled): a send in
    // between is refused BUSY, which a slow runner hit (CI 50550493606, macOS)
    await until(() => expect(m.record(id)?.lifecycle).toBe('ready'))

    await m.send(id, 'word '.repeat(400))
    await until(async () => expect(await lastAnswer(m, id)).toMatchObject({ role: 'assistant', text: expect.stringMatching(/^word/) }))
    expect(await m.cancel(id)).toEqual({ outcome: 'confirmed' })
    await until(() => expect(stopReasons(id)).toEqual(['end_turn', 'cancelled']))

    // Removed while its chat runs: refused, naming the chat; asked to end it first, ends it and removes the plugin
    const refused = await manager.remove(ID)
    expect(refused.status).toBe(409)
    expect(body(refused)).toMatchObject({ code: 'PLUGIN_AGENT_IN_USE', sessions: [expect.objectContaining({ id, agent: KEY })] })
    expect((await manager.remove(ID, { endSessions: true })).status).toBe(200)
    await until(() => expect(alive(spawns[0].proc.pid)).toBe(false))

    const list = await refresh()
    expect(list.agents).toEqual([])
    expect(list.plugins).toEqual([])
    expect((await listed()).filter((r) => r.agentId === KEY)).toEqual([expect.objectContaining({ notice: ORPHAN_NOTICE })])
    const again = await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))
    expect(again.code).toBe('PLUGIN_AGENT_UNAVAILABLE')
    expect(again.message).toContain(`comes from the plugin ${ID}, which is not installed`)
    expect(spawns).toHaveLength(1)
  }, 60_000)
})

describe('gate 2: an agent Astera has built in, or another plugin adds, is refused at install', () => {
  it('refuses a built-in id, a built-in program and another plugin’s program, each with the problem', async () => {
    const builtInId = await echoCopy('claude-id', (pj) => (pj.astera.contributes.agents[0].id = 'claude'))
    expect(body(await install(builtInId)).error).toContain('claude is an agent Astera has built in')
    const builtInProgram = await echoCopy('codex-program', (pj) => {
      const a = pj.astera.contributes.agents[0]
      delete a.script
      a.command = 'codex'
    })
    expect(body(await install(builtInProgram)).error).toContain('runs codex, an agent Astera has built in')
    const mock = path.resolve(ECHO, '../mock-agent')
    expect((await install(mock)).status).toBe(200)
    const same = await echoCopy('same-program', (pj) => {
      pj.name = '@other/agents'
      const a = pj.astera.contributes.agents[0]
      delete a.script
      a.command = 'mock-agent'
    })
    expect(body(await install(same)).error).toBe('astera.contributes.agents: echo runs mock-agent, which Mock Agent already adds')
    expect(((await refresh()).agents).map((a) => a.key)).toEqual(['astera-mock-agent:mock'])
  })
})

describe('gate 3: an update that adds an agent or changes what one runs asks the person again', () => {
  it('is a reason, refused with --yes, and nothing runs the new line before it is approved', async () => {
    // The folder it was installed from, changed as its author changes it
    const next = await echoCopy('echo')
    expect((await install(next)).status).toBe(200)
    const pj = JSON.parse(fs.readFileSync(path.join(next, 'package.json'), 'utf8')) as Record<string, any>
    pj.version = '0.2.0'
    pj.astera.contributes.agents[0].acp.args = ['--loud']
    pj.astera.contributes.agents.push({ id: 'echo2', name: 'Echo Two', publisher: 'Astera examples', script: 'dist/echo2.mjs', roles: ['interactive'], acp: { args: [] } })
    fs.writeFileSync(path.join(next, 'package.json'), JSON.stringify(pj))
    fs.copyFileSync(path.join(next, 'dist', 'echo.mjs'), path.join(next, 'dist', 'echo2.mjs'))
    const inspection = body(await manager.inspect({ path: next }))
    const why = deltaReasons((inspection.installed as { change: UpdateChange }).change)
    expect(why).toContain('new agent echo2')
    expect(why.find((w) => w.startsWith('agent echo runs '))).toMatch(/--loud \(was /)
    const yes = approvalOf(inspection, { yes: true })
    expect(yes).toMatchObject({ status: 400, body: { error: expect.stringContaining('new agent echo2') } })

    // Not approved: a chat runs what was approved
    await refresh()
    const { m, spawns } = chatsOf()
    await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    expect(spawns[0].args).toEqual([path.join(declaredAgentOf(KEY)!.plugin.dir, 'dist', 'echo.mjs')])
    // Approved with the grant named, while that chat runs: it waits for the chat, or ends it first when asked; the next
    // chat runs the new line
    expect(body(await install(next))).toMatchObject({ code: 'PLUGIN_AGENT_IN_USE' })
    expect((await manager.install({ path: next, grant: ['agents.register'], endSessions: true })).status).toBe(200)
    await until(() => expect(alive(spawns[0].proc.pid)).toBe(false))
    await refresh()
    await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    expect(spawns[1].args.slice(1)).toEqual(['--loud'])
  }, 60_000)
})

describe('gate 4: a plugin for an older SDK or an older Astera', () => {
  it('refuses an API 1 plugin with agents, and an API 2 one without the engines floor', async () => {
    const api1 = await echoCopy('api-1', (pj) => {
      pj.astera.apiVersion = '1'
      pj.astera.entry = 'dist/echo.mjs'
    })
    expect((await install(api1)).status).toBe(400)
    expect(body(await install(api1)).error).toContain('agents')
    const noFloor = await echoCopy('no-floor', (pj) => delete pj.engines)
    expect(body(await install(noFloor)).error).toContain('engines.astera must leave out every Astera before 1.5.12')
    const lowFloor = await echoCopy('low-floor', (pj) => (pj.engines = { astera: '>=1.5.0' }))
    expect(body(await install(lowFloor)).error).toContain('engines.astera must leave out every Astera before 1.5.12')
    expect((await refresh()).plugins).toEqual([])
  })
})

/** A plugin whose agent is `script`, installed and in the Host's list, with the Echo registration pointed at it. */
async function brokenAgent(folder: string, script: string): Promise<void> {
  const at = await echoCopy(folder, (pj) => (pj.name = `astera-${folder}`), { 'dist/echo.mjs': script })
  expect((await install(at)).status).toBe(200)
  await refresh()
  regs = [{ ...REG, plugin: `astera-${folder}:echo` }, ...regs.filter((r) => r.id !== REG.id)]
}

describe('gate 5: a failing or hostile plugin', () => {
  const answerOpen = [
    "import { createInterface } from 'node:readline'",
    "const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const m = JSON.parse(line)',
    "  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })",
    "  else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 's1' } })",
    "  else if (m.method === 'session/prompt') onPrompt(m)",
    '})'
  ]
  /** Each adapter that cannot hold a chat, and the error its chat fails with. */
  const BROKEN: Record<string, { script: string; code: string; why: RegExp }> = {
    'exits-at-once': { script: 'process.exit(3)\n', code: 'PROVIDER_CRASH', why: /exited with code 3/ },
    'never-initializes': { script: 'process.stdin.resume()\nsetInterval(() => {}, 1000)\n', code: 'TIMEOUT', why: /^initialize did not answer within 1500 ms$/ },
    floods: {
      script: "const chunk = 'x'.repeat(65536)\nconst pump = () => { while (process.stdout.write(chunk)); process.stdout.once('drain', pump) }\npump()\n",
      code: 'PROTOCOL_ERROR',
      why: /is over the limit of/
    }
  }

  it('fails a chat with a reason, leaves no process, and the Host and another agent go on', async () => {
    const fake = fakeAgent({ turns: [[{ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still here' } } }, { stop: 'end_turn' }]] }, root)
    const other: ExternalReviewer = { id: 'ext_0000fa4e', name: 'Fake', command: fake.command, args: fake.args }
    regs = [REG, other]
    const { m, spawns } = chatsOf({ initializeMs: 1_500, cancelMs: 300 })
    const steady = await m.create({ agentId: other.id, cwd }, { callerBoxed: false })

    for (const [folder, { script, code, why }] of Object.entries(BROKEN)) {
      await brokenAgent(folder, script)
      const before = spawns.length
      const e = await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))
      expect([e.code, e.message], folder).toEqual([code, expect.stringMatching(why)])
      expect(spawns.length, folder).toBe(before + 1)
      await until(() => expect(alive(spawns[before].proc.pid), folder).toBe(false))
    }

    // One that ignores cancel and starts a child of its own: the cancel is not confirmed, and its whole tree ends
    const pidFile = path.join(root, 'child.pid')
    await brokenAgent(
      'ignores-cancel',
      [
        "import { spawn } from 'node:child_process'",
        "import { writeFileSync } from 'node:fs'",
        ...answerOpen,
        'function onPrompt() {',
        "  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })",
        `  writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
        '}'
      ].join('\n') + '\n'
    )
    const { id } = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    const agentPid = spawns.at(-1)!.proc.pid
    await m.send(id, 'go')
    const childPid = await until(() => {
      expect(fs.existsSync(pidFile)).toBe(true)
      return Number(fs.readFileSync(pidFile, 'utf8'))
    })
    expect(await m.cancel(id)).toEqual({ outcome: 'unconfirmed' })
    await until(() => expect([alive(agentPid), alive(childPid)]).toEqual([false, false]))

    // The other agent's chat answers, and the Host's lists still read
    await m.send(steady.id, 'are you there')
    await until(async () => expect(await lastAnswer(m, steady.id)).toMatchObject({ role: 'assistant', text: 'still here' }))
    expect((await manager.list()).status).toBe(200)
    expect((await listed()).some((r) => r.agentId === 'astera-ignores-cancel:echo')).toBe(true)
  }, 120_000)

  it('Safe Mode puts the agent to sleep and ends its chat; turned off, it starts again', async () => {
    expect((await install(ECHO)).status).toBe(200)
    await refresh()
    const { m, spawns } = chatsOf()
    const { id } = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    expect((await manager.safeMode({ on: true })).status).toBe(200)
    const list = await refresh()
    expect(list.agents.find((a) => a.key === KEY)?.dormant?.code).toBe('safe-mode')
    // The Host's reader, told by the manager, ends each chat of an agent it put to sleep
    await until(() => expect(m.rows().find((r) => r.id === id)?.alive).not.toBe(true))
    await until(() => expect(alive(spawns[0].proc.pid)).toBe(false))
    const refused = await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))
    expect(refused.code).toBe('PLUGIN_AGENT_UNAVAILABLE')
    expect(spawns).toHaveLength(1)
    await manager.safeMode({ on: false })
    await refresh()
    await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
    expect(spawns).toHaveLength(2)
  }, 60_000)

  describe('from a catalog', () => {
    const key = generateCatalogKey()
    let registry = ''
    type Pkg = { file: string; sha256: string; sizeBytes: number }
    async function pack(version: string, args: string[]): Promise<Pkg> {
      const at = await echoCopy(`src-${version}`, (pj) => {
        pj.version = version
        pj.astera.contributes.agents[0].acp.args = args
      })
      const { tgz } = await packFolder(at)
      const file = `artifacts/echo-${version}.tgz`
      fs.mkdirSync(path.join(registry, 'artifacts'), { recursive: true })
      fs.writeFileSync(path.join(registry, file), tgz)
      return { file, sha256: createHash('sha256').update(tgz).digest('hex'), sizeBytes: tgz.length }
    }
    const entry = (version: string, p: Pkg) => ({ version, asteraRange: '>=1.5.12', artifactUrl: p.file, sha256: p.sha256, sizeBytes: p.sizeBytes, permissions: ['agents.register'] })
    function publish(sequence: number, versions: unknown[], over: Record<string, unknown> = {}): void {
      const text = JSON.stringify({
        schemaVersion: 1,
        sequence,
        expires: '2099-01-01T00:00:00Z',
        plugins: [{ id: ID, publisher: 'example', name: 'Echo Adapter', category: 'development', trustLevel: 'trusted', versions }],
        ...over
      })
      fs.writeFileSync(path.join(registry, 'index.json'), text)
      fs.writeFileSync(path.join(registry, 'index.json.sig'), signIndex(Buffer.from(text), 'main', key.privateKeyPem))
    }
    const expectOf = async (version: string, older?: true) => {
      const shown = body(await manager.catalogInspect({ id: ID, version, ...(older ? { older } : {}) }))
      return { name: shown.name, version: shown.version, trust: shown.trust, ...(shown.catalog ? { sha256: (shown.catalog as { sha256: string }).sha256 } : {}) }
    }
    beforeEach(async () => {
      registry = path.join(root, 'registry')
      fs.mkdirSync(registry, { recursive: true })
      manager = managerOf()
      expect((await manager.catalogConfigure({ url: path.join(registry, 'index.json'), keys: [{ id: 'main', publicKey: key.publicKey }] })).status).toBe(200)
    })

    it('a revocation ends the chats of its agent and refuses a new one', async () => {
      const p = await pack('0.1.0', [])
      publish(1, [entry('0.1.0', p)])
      await manager.catalog({ refresh: true })
      expect((await manager.catalogInstall({ id: ID, version: '0.1.0', grant: ['agents.register'], expect: await expectOf('0.1.0') })).status).toBe(200)
      await refresh()
      const { m, spawns } = chatsOf()
      const { id } = await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
      publish(2, [entry('0.1.0', p)], { revoked: [{ id: ID, version: '0.1.0', reason: 'leaks a token' }] })
      await manager.catalog({ refresh: true })
      const list = await refresh()
      expect(list.agents.find((a) => a.key === KEY)?.dormant).toMatchObject({ code: 'revoked', reason: expect.stringContaining('leaks a token') })
      // The Host's reader, told by the manager, ends the chat at once
      await until(() => expect(m.rows().find((r) => r.id === id)?.alive).not.toBe(true))
      await until(() => expect(alive(spawns[0].proc.pid)).toBe(false))
      expect((await errorOf(m.create({ agentId: REG.id, cwd }, { callerBoxed: false }))).code).toBe('PLUGIN_AGENT_UNAVAILABLE')
    }, 60_000)

    it('going back restores the declaration the earlier version made', async () => {
      const p1 = await pack('0.1.0', [])
      const p2 = await pack('0.2.0', ['--loud'])
      publish(1, [entry('0.1.0', p1), entry('0.2.0', p2)])
      await manager.catalog({ refresh: true })
      expect((await manager.catalogInstall({ id: ID, version: '0.1.0', grant: ['agents.register'], expect: await expectOf('0.1.0') })).status).toBe(200)
      clock += 1_000
      expect((await manager.catalogInstall({ id: ID, version: '0.2.0', grant: ['agents.register'], expect: await expectOf('0.2.0') })).status).toBe(200)
      await refresh()
      expect(declaredAgentOf(KEY)?.acp?.args).toEqual(['--loud'])
      clock += 1_000
      // Going back without asking for the backup keeps today's data
      const back = await manager.catalogInstall({ id: ID, version: '0.1.0', grant: ['agents.register'], expect: await expectOf('0.1.0', true) })
      expect(back.status, JSON.stringify(back.body)).toBe(200)
      await refresh()
      expect(declaredAgentOf(KEY)?.acp?.args).toEqual([])
      const { m, spawns } = chatsOf()
      await m.create({ agentId: REG.id, cwd }, { callerBoxed: false })
      expect(spawns[0].args).toHaveLength(1)
    }, 60_000)
  })
})
