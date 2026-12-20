// UA-48 (universal agent platform spec §11 비밀정보 유출, §12): no secret in a log, an export, an IPC answer or a registry.
// Not one more test of the redactor (shared.test.ts, redact.test.ts and the journal's own tests do that), but a sweep:
// unique canary values are planted wherever a secret enters Astera that this process can reach, real flows run over them
// with an agent that hands every one of them back in every way an agent can (leakyAgent.mjs), and then everything Astera
// produced is searched for each value, plain, JSON-escaped, URL-encoded and in base64.
//
// - **Planted:** a custom ACP agent's secret variable (Settings › Agents' save, into the agent store); a plugin-declared
//   agent's account (`account.homeEnv`) with a secret variable of its own; a variable of the PC's environment the account
//   must not inherit (`account.clearEnv`); the account's sign-in file; the Astera tools' gateway token each chat is handed
//   (chatTools.ts); a plugin's secret setting.
// - **Driven:** main's save, Test and agent list (Settings › Agents); the Host's chats through the CLI's commands (a start
//   that fails, a turn that asks a permission, one that says each value in two chunks, one that fails, one that crashes,
//   a checkpoint restart, a Host restart) and the facts, commands and conversation the app and controllers read;
//   `agents list/inspect/doctor --probe`; the credentials list; the plugin manager's reads.
// - **Searched:** every file under the scratch folder (the profile, the account, the temp folder Astera's own temporary
//   folders go to), every log line, every answer of those commands and reads, every message the Host pushes to the app,
//   and every call and answer between main and the Host.
//
// A value may be only where ALLOWED says, each with why, or where KNOWN lists a gap reported and left for a decision;
// anywhere else fails the sweep, naming the place and the text in front of the value.
//
// main and the Host are two processes, each remembering the secret values its own launch gate handed out (redact.ts) and
// each holding its own list of declared agents (declared.ts): main's part runs on a second copy of the modules
// (vi.resetModules), so a redaction one of them forgets is not done for it by the other.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPluginManager, type PluginManager } from './plugins/manager'
import { copyPluginFolder } from './plugins/copyFolder'
import { pluginFolderName } from '../core/plugins/manifest'
import { secretsDir } from './plugins/pluginData'
import { createAcpSessionManager, type AcpSessionManager } from './acpSessions'
import { attachAcpSessionPush } from './acpSessionPush'
import { createChatTools } from './chatTools'
import { createHostAgents } from './agents'
import { createRemoteSessions, type RemoteSessionDeps, type RemoteSessions } from './remoteSessions'
import { createHostCredentials } from './credentials/commands'
import { createUseRecorder } from './credentials/recordUses'
import { asteraMcpServer } from '../core/acp/mcpServer'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'
import { createLaunchGate } from '../core/agents/launchGate'
import { agentTrust } from '../core/agents/trust'
import { agentSecrets } from '../core/agents/agentSecrets'
import { agentSecretStore } from '../core/agents/agentStore'
import { createAgentChecksStore } from '../core/agents/agentChecksFile'
import { readReviewerSettings } from '../core/settings/externalReviewersFile'
import type { ExternalReviewer } from '../core/settings/externalReviewers'
import { hostWorkerBaseEnv } from '../core/host/spawn'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { ProcFactory, ProcLike } from '../core/sessions/proc'
import { profilePaths } from '../core/profile/paths'
import { handleCommand, type OrchServerDeps } from '../core/orchestration/command'
import { emptyState, type OrchState } from '../core/orchestration/state'
import type { HostCall } from '../main/agentRegistrations'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LEAKY = path.join(HERE, '__fixtures__', 'leakyAgent.mjs')
const ECHO = path.resolve(HERE, '../../examples/plugins/echo-adapter')
const PLUGIN = 'astera-leaky-adapter'
const KEY = `${PLUGIN}:leaky`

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
const sha16 = (v: string): string => createHash('sha256').update(v).digest('hex').slice(0, 16)
const body = (r: { body: unknown }): Record<string, unknown> => r.body as Record<string, unknown>

/** A value no test or product text holds, so any place it shows up is a copy of what was planted. */
const canary = (what: string): string => `ASTERA_CANARY_${what}_${randomBytes(12).toString('hex')}`

/** The secret as each encoding Astera or a library could store it in: JSON escaping, URL encoding, and base64 (and its
 *  URL alphabet) at each of the three alignments a value can have inside a longer encoded text. Only the characters that
 *  the value alone decides are searched for: the first group holds the bytes before it, the last the bytes after it. */
function formsOf(secret: string): { form: string; text: string }[] {
  const out = [{ form: 'plain', text: secret }]
  const add = (form: string, text: string): void => {
    if (text.length >= 12 && !out.some((o) => o.text === text)) out.push({ form, text })
  }
  add('json', JSON.stringify(secret).slice(1, -1))
  add('url', encodeURIComponent(secret))
  const bytes = Buffer.from(secret, 'utf8')
  for (let k = 0; k < 3; k++) {
    const b64 = Buffer.concat([Buffer.alloc(k), bytes]).toString('base64')
    const core = b64.slice(k === 0 ? 0 : 4, (k + bytes.length) % 3 === 0 ? b64.length : b64.length - 4)
    add(`base64+${k}`, core)
    add(`base64url+${k}`, core.replace(/\+/g, '-').replace(/\//g, '_'))
  }
  return out
}

let root = ''
let profile = ''
let work = ''
let home = ''
let tmp = ''
const savedTemp: Record<string, string | undefined> = {}

/** The planted values, by where they came from. GATEWAY holds every token the chat tools minted. */
const C = { CUSTOM: '', DECLARED: '', PCENV: '', ACCOUNT: '', SETTING: '' }
const minted: string[] = []
/** Every output that is not a file: log lines, answers, pushes, calls between main and the Host, thrown errors. */
const seen: { where: string; text: string }[] = []
const textOf = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (v instanceof Error) return `${v.stack ?? v.message}\n${JSON.stringify({ ...v })}`
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}
const keep = (where: string, v: unknown): void => void seen.push({ where, text: textOf(v) })
const log = (who: string) => (line: string) => keep(`${who} log`, line)
/** Every agent process anything here started, with the environment it was given. */
const spawns: { file: string; args: string[]; env: NodeJS.ProcessEnv; proc: ProcLike }[] = []
/** Every session manager made, disposed after the test whatever happened. */
const chats: AcpSessionManager[] = []
const spawn: ProcFactory = (file, args, opts) => {
  const proc = nodeProcFactory(file, args, opts)
  spawns.push({ file, args: [...args], env: { ...opts.env }, proc })
  return proc
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'astera-leak-'))
  profile = path.join(root, 'profile')
  work = path.join(root, 'work')
  home = path.join(root, 'home')
  tmp = path.join(root, 'tmp')
  for (const d of [profile, work, home, tmp]) fs.mkdirSync(d, { recursive: true })
  // Astera's own temporary folders (the Test's and doctor's probe folders) go under the scratch folder, so they are searched
  for (const k of ['TEMP', 'TMP', 'TMPDIR']) {
    savedTemp[k] = process.env[k]
    process.env[k] = tmp
  }
  C.CUSTOM = canary('CUSTOM')
  C.DECLARED = canary('DECLARED')
  C.PCENV = canary('PCENV')
  C.ACCOUNT = canary('ACCOUNT')
  C.SETTING = canary('SETTING')
})
afterAll(async () => {
  for (const m of chats.splice(0)) await m.dispose()
  // A probe or a start that failed half way can leave its agent behind: only the processes this test started are ended
  for (const { proc } of spawns) if (proc.pid > 0 && alive(proc.pid)) proc.kill()
  for (const [k, v] of Object.entries(savedTemp)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  setDeclaredAgents({ agents: [], plugins: [], read: false })
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // an agent still closing holds its folder a moment longer; the suite's sweep takes it later (vitest.globalSetup.ts)
  }
})

/** The Host's environment, as a session's agent gets it before agentChildEnv: the PC's, with a token of the PC's own. */
const hostEnv = (): NodeJS.ProcessEnv => ({ ...hostWorkerBaseEnv(process.env), LEAK_PC_TOKEN: C.PCENV })

describe('UA-48: no secret leaves the places it belongs', () => {
  it('plants a secret wherever one enters, runs every flow over an agent that hands them back, and finds them only where they belong', async () => {
    const appSettings = path.join(profile, 'app-settings.json')
    const readRegs = async (): Promise<ExternalReviewer[]> => (await readReviewerSettings(appSettings)).reviewers

    // The plugin: the Echo sample with the leaky agent in its place, an account of its own and a secret setting
    const source = path.join(root, 'leaky-adapter')
    await copyPluginFolder(ECHO, source)
    const pj = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as Record<string, any>
    pj.name = PLUGIN
    pj.displayName = 'Leaky adapter'
    pj.astera.contributes.agents[0] = {
      ...pj.astera.contributes.agents[0],
      id: 'leaky',
      name: 'Leaky',
      acp: { args: ['--say', 'LEAK_PLUGIN_TOKEN,LEAK_PC_TOKEN,ASTERA_GATEWAY_TOKEN'] },
      account: { homeEnv: 'LEAKY_HOME', secretFiles: ['auth.json'], clearEnv: ['LEAK_PC_TOKEN'], signIn: { in: 'session' }, signedIn: { files: ['auth.json'] } }
    }
    // Settings reach a plugin's host program, so it has one; nothing here runs it
    pj.astera.settingsSchema = { type: 'object', properties: { apiToken: { type: 'string', title: 'API token', secret: true } } }
    pj.astera.entry = 'dist/host.mjs'
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(pj, null, 2))
    fs.writeFileSync(path.join(source, 'dist', 'host.mjs'), 'export {}\n')
    fs.copyFileSync(LEAKY, path.join(source, 'dist', 'echo.mjs'))
    const folder = pluginFolderName(PLUGIN)
    // The account the person added, signed in: its folder under the accounts root, and the sign-in file the agent keeps there
    const account = path.join(home, '.astera-agent-accounts', `${folder}+leaky`, 'work-account')
    fs.mkdirSync(account, { recursive: true })
    const authFile = path.join(account, 'auth.json')
    fs.writeFileSync(authFile, JSON.stringify({ token: C.ACCOUNT }))

    // ---- The Host's parts, as index.ts builds them
    const manager: PluginManager = createPluginManager({
      profileDir: profile,
      hostVersion: '1.5.12',
      agentsInUse: async () => ({ sessions: [], busy: [] }),
      endAgentSessions: async () => {}
    })
    const pluginsList = async (): Promise<unknown> => body(await manager.list())
    const installed = await manager.install({ path: source, grant: ['agents.register'] })
    expect(installed.status, JSON.stringify(installed.body)).toBe(200)
    expect((await manager.configure(PLUGIN, { apiToken: C.SETTING }, [])).status).toBe(200)
    setDeclaredAgents(declaredAgentsOf(await pluginsList()))

    const agentStore = agentSecretStore(profile)
    const trust = agentTrust(agentStore)
    const useRecorder = createUseRecorder({ profileDir: profile, log: log('credential uses') })
    const launch = createLaunchGate({ actor: 'host', registrations: readRegs, trust, secrets: agentSecrets(agentStore), recordUse: (u) => useRecorder.record(u) })
    const hostAgents = createHostAgents({
      registrations: readRegs,
      platform: process.platform,
      env: () => hostEnv(),
      spawn,
      clientVersion: '1.5.12',
      checks: createAgentChecksStore(profilePaths(profile).agentChecks),
      launch,
      trusted: (all) => trust.trusted(all),
      search: async () => null,
      stored: (regs) => agentSecrets(agentStore).stored(regs)
    })
    const credentials = createHostCredentials({ profileDir: profile, record: (u) => useRecorder.record(u), registrations: readRegs, env: hostEnv() })
    const shuttle = path.join(root, 'shuttle', process.platform === 'win32' ? 'astera.cmd' : 'astera')
    const chatTools = createChatTools({
      entry: (id, token) => asteraMcpServer({ platform: process.platform, shuttlePath: shuttle, comSpec: process.env.ComSpec, sessionId: id, token, profileDir: profile }),
      register: () => {},
      forget: () => {},
      mint: () => {
        const t = canary('GATEWAY')
        minted.push(t)
        return t
      }
    })
    const managerOf = (): AcpSessionManager => {
      const m = createAcpSessionManager({
        profileDir: profile,
        clientVersion: '1.5.12',
        platform: process.platform,
        agents: readRegs,
        spawn,
        env: () => hostEnv(),
        // Every permission request is a card a person answers through `chats answer`
        permissionMode: async () => 'manual',
        policyMode: async () => 'compatibility',
        appAttached: () => true,
        onAppChange: () => () => {},
        log: log('acp sessions'),
        launch,
        chatTools
      })
      chats.push(m)
      return m
    }
    let m = managerOf()
    const push = (acp: AcpSessionManager) =>
      attachAcpSessionPush({
        acp: {
          subscribe: (cb) => acp.subscribe(cb),
          live: () => acp.live(),
          stateOf: (id) => {
            const t = acp.turnOf(id)
            return t === undefined ? null : { status: t.status, prompt: t.prompt === null ? null : 'permission' }
          },
          recordOf: (id) => acp.record(id) ?? null
        },
        broadcast: (msg) => keep('the Host to the app (push)', msg),
        log: log('acp push')
      })
    let pushed = push(m)
    // The Host's reads of a session for the app and controllers, over its agent sessions alone
    const remoteOf = (acp: AcpSessionManager): RemoteSessions =>
      createRemoteSessions({
        ptys: { metaOf: () => undefined, lastWrite: () => null } as unknown as RemoteSessionDeps['ptys'],
        procs: { list: () => [] },
        sessions: { listSessions: async () => [], sessionTurn: async () => null, sessionById: async () => null },
        holdersOf: () => null,
        hasApp: () => true,
        askApp: async () => null,
        statusLinePayload: async () => null,
        accounts: async () => [],
        chats: null,
        acp
      })
    let remote = remoteOf(m)
    const box = { state: emptyState() as OrchState }
    const orchDeps = (): OrchServerDeps =>
      ({
        getState: () => box.state,
        setState: async (next: OrchState) => {
          box.state = next
        },
        listAccounts: () => [],
        now: () => new Date().toISOString(),
        listSessions: async () => [],
        readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
        sendSession: async () => {},
        readChat: async () => [],
        chatSend: async () => ({ sent: true as const }),
        chatPending: async () => null,
        chatTurn: async () => undefined,
        chatPrompts: async () => ({ prompts: [], complete: true }),
        chatAnswer: async () => ({ answered: true as const }),
        acpSessions: m,
        agents: hostAgents
      }) as unknown as OrchServerDeps
    const shell = { sessionId: '', role: 'cli' as const }
    const app = { sessionId: '', role: 'app' as const }
    /** A command of the CLI or the app, its answer kept. */
    const cli = async (cmd: string, args: Record<string, unknown>, caller: { sessionId: string; role: 'cli' | 'app' } = shell) => {
      const r = await handleCommand(orchDeps(), caller, cmd, args)
      keep(`astera ${cmd} (${caller.role})`, r)
      return r
    }
    /** main's calls to the Host (registerIpc's orch-call), each call and answer kept: what crosses the pipe. */
    const hostCall: HostCall = async ({ cmd, args, sessionId }) => {
      keep(`main to the Host: ${cmd}`, args)
      const r = cmd.startsWith('credentials-') ? await credentials.command({ cmd, args, role: 'app', marks: { effects: 0 } }) : await handleCommand(orchDeps(), { sessionId, role: 'app' }, cmd, args)
      keep(`the Host to main: ${cmd}`, r)
      return r
    }

    // ---- main (Settings › Agents), on its own copy of the modules
    const CUSTOM: ExternalReviewer = {
      id: 'ext_1eac0001',
      name: 'Leaky',
      command: process.execPath,
      args: [LEAKY, '--say', 'LEAK_API_KEY,ASTERA_GATEWAY_TOKEN'],
      env: [
        { name: 'LEAK_API_KEY', secret: true },
        { name: 'LEAK_REGION', secret: false, value: 'eu-west-1' }
      ]
    }
    const BROKEN: ExternalReviewer = { id: 'ext_1eac0002', name: 'Leaky at start', command: process.execPath, args: [LEAKY, '--say', 'LEAK_API_KEY', '--exit-at-start'], env: [{ name: 'LEAK_API_KEY', secret: true }] }
    let declaredId = ''
    {
      vi.resetModules()
      const main = await import('../main/agentRegistrations')
      const { AppSettingsStore } = await import('../main/appSettingsStore')
      const { probeReviewer } = await import('../core/acp/probe')
      const { PROBE_FOLDER_PREFIX } = await import('../core/acp/probeFolders')
      const declared = await import('../core/agents/declared')
      const { declaredAccountFields } = await import('../core/agents/declaredAccount')
      // main's list of declared agents, read from the Host's plugins-list as declaredRead does
      const fresh = async (): Promise<void> => declared.setDeclaredAgents(declared.declaredAgentsOf(await pluginsList()))
      await fresh()
      const settings = new AppSettingsStore(appSettings)
      await settings.load()
      const registrations = main.createAgentRegistrations({
        profileDir: profile,
        appSettings: settings,
        recordUse: main.hostAgentUseRecorder({ call: () => hostCall, log: log('main') }),
        log: log('main')
      })
      const ipc = (channel: string, v: unknown): void => keep(`main to the app: ${channel}`, v)
      // Saved as Settings saves them: the custom agents with their secret, then the declared agent's account with one
      ipc(
        'settings.saveAgentRegistrations',
        await registrations.save(
          { reviewers: [CUSTOM, BROKEN], reviewBy: null },
          {
            confirm: [CUSTOM.id, BROKEN.id],
            secrets: [
              { id: CUSTOM.id, name: 'LEAK_API_KEY', value: C.CUSTOM },
              { id: BROKEN.id, name: 'LEAK_API_KEY', value: C.CUSTOM }
            ]
          }
        )
      )
      const registered = await registrations.registerDeclared(KEY)
      ipc('settings.registerDeclaredAgent', registered)
      if (!registered.ok) throw new Error(`the declared agent was not registered: ${JSON.stringify(registered.message)}`)
      declaredId = registered.id
      const fields = declaredAccountFields(declared.declaredAgentOf(KEY)!, account)
      const s = settings.getReviewerSettings()
      ipc(
        'settings.saveAgentRegistrations',
        await registrations.save(
          { ...s, reviewers: s.reviewers.map((r) => (r.id === declaredId ? { ...r, ...fields, env: [...(fields.env ?? []), { name: 'LEAK_PLUGIN_TOKEN', secret: true }] } : r)) },
          { confirm: [declaredId], secrets: [{ id: declaredId, name: 'LEAK_PLUGIN_TOKEN', value: C.DECLARED }] }
        )
      )
      ipc('settings.agentStates', await registrations.states())
      // Test this agent, as settings.testExternalReviewer runs it, each answer recorded with the Host
      const recorder = main.hostAgentCheckRecorder({ call: () => hostCall, log: log('main') })
      for (const id of [CUSTOM.id, BROKEN.id, declaredId]) {
        const answer = await main.testAgentRegistration({
          input: { id },
          registrations: () => settings.getReviewerSettings().reviewers,
          gate: registrations.gate,
          baseEnv: hostEnv(),
          platform: process.platform,
          onAnswer: recorder.record,
          fresh,
          probe: async (r, env) => {
            const cwd = fs.mkdtempSync(path.join(os.tmpdir(), PROBE_FOLDER_PREFIX.test))
            try {
              return await probeReviewer({ reviewer: r, cwd, spawn, baseEnv: env, platform: process.platform, clientVersion: '1.5.12' })
            } finally {
              // As ipc.ts does: an agent still closing holds the folder on Windows, and a folder left is the probe
              // folders' sweep's (probeFolders.ts); the sweep below searches it meanwhile
              await fs.promises.rm(cwd, { recursive: true, force: true }).catch(() => {})
            }
          }
        })
        ipc(`settings.testExternalReviewer ${id}`, answer)
      }
      ipc('agentList.read', await main.readAgentList(hostCall))
    }

    // ---- The Host's chats, through the CLI's commands
    /** What each turn of a session's journal ended with, oldest first, and its whole text. */
    const journalOf = (id: string): { stops: string[]; text: string; deltas: { key: string; text: string }[] } => {
      const out = { stops: [] as string[], text: '', deltas: [] as { key: string; text: string }[] }
      for (const name of ['events.1.jsonl', 'events.jsonl']) {
        const file = path.join(profilePaths(profile).acpSessions, id, name)
        if (!fs.existsSync(file)) continue
        const text = fs.readFileSync(file, 'utf8')
        out.text += text
        for (const line of text.split('\n')) {
          if (line.trim() === '') continue
          const e = JSON.parse(line) as { kind: string; turnId?: string; payload: { stopReason?: string; messageId?: string; role?: string; text?: string } }
          if (e.kind === 'turn.finished') out.stops.push(String(e.payload.stopReason))
          if (e.kind === 'message.delta') out.deltas.push({ key: `${e.turnId ?? ''}/${e.payload.messageId ?? ''}/${e.payload.role ?? ''}`, text: e.payload.text ?? '' })
        }
      }
      return out
    }
    const readyAfter = async (id: string, turns: number): Promise<void> => {
      await until(() => expect(journalOf(id).stops).toHaveLength(turns))
      await until(() => expect(m.record(id)?.lifecycle).toBe('ready'))
    }
    /** Waits for the one card `id` asks, reads it as `chats pending` does, and answers it as the app. */
    const answerCard = async (id: string, allow: boolean): Promise<void> => {
      await until(() => expect(m.gate.open(id)).toHaveLength(1))
      keep('the Host to the app: the open card', m.gate.open(id))
      const pending = body(await cli('chats-pending', { session: id })) as { prompts: { id: string }[] }
      expect(pending.prompts).toHaveLength(1)
      expect((await cli('chats-answer', { session: id, id: pending.prompts[0].id, ...(allow ? { allow: true } : { deny: true }) }, app)).status).toBe(200)
    }
    /** Everything the app, the CLI and a controller read of a session: the facts, commands and conversation as the Host
     *  answers them (remoteSessions.ts, what main and a remote controller ask), its screen and the agent sessions' rows. */
    const views = async (id: string, when: string): Promise<void> => {
      for (const cmd of ['sessions-facts', 'sessions-commands', 'sessions-conversation']) {
        const r = await remote.read(cmd, { id })
        keep(`${when}: astera ${cmd}`, r)
        expect(r?.status, `${cmd} ${JSON.stringify(r?.body)}`).toBe(200)
      }
      expect((await cli('sessions-read', { id })).status).toBe(200)
      expect((await cli('sessions-list', { acp: true })).status).toBe(200)
    }

    // A start that fails: the agent says its key on stderr and exits before initialize
    expect((await cli('sessions-create', { agent: BROKEN.id, cwd: work, prompt: 'hello' })).status).not.toBe(200)

    // The custom agent: a turn that says everything and asks a permission, one that says each value in two halves, a
    // failing turn, a crash, a checkpoint restart
    const started = await cli('sessions-create', { agent: CUSTOM.id, cwd: work, prompt: 'leak everything' })
    expect(started.status, JSON.stringify(started.body)).toBe(200)
    const first = body(started).id as string
    await answerCard(first, true)
    await readyAfter(first, 1)
    await views(first, 'after a turn that leaks')
    expect((await cli('sessions-send', { id: first, text: 'split them' })).status).toBe(200)
    await readyAfter(first, 2)
    expect((await cli('sessions-send', { id: first, text: 'fail now' })).status).toBe(200)
    await readyAfter(first, 3)
    expect((await cli('sessions-send', { id: first, text: 'crash now' })).status).toBe(200)
    await until(() => expect(m.record(first)?.lifecycle).toBe('disconnected'))
    await views(first, 'after a crash')
    const restart = await m.resume(first, { checkpoint: true }, { callerBoxed: false })
    keep('sessions resume --checkpoint', restart)
    await readyAfter(restart.id, 1)
    await views(restart.id, 'after a checkpoint restart')

    // The declared agent's account: a turn that says everything, its card denied
    const declaredStart = await cli('sessions-create', { agent: declaredId, cwd: work, prompt: 'leak everything' })
    expect(declaredStart.status, JSON.stringify(declaredStart.body)).toBe(200)
    const second = body(declaredStart).id as string
    await answerCard(second, false)
    await readyAfter(second, 1)
    await views(second, 'after the declared agent’s turn')

    // The agents, credentials and plugin reads the app and the CLI make
    await cli('agents-list', {})
    for (const agent of [CUSTOM.id, BROKEN.id, declaredId, KEY]) await cli('agents-inspect', { agent })
    for (const agent of [CUSTOM.id, BROKEN.id, declaredId]) await cli('agents-doctor', { agent, probe: true })
    const credential = async (cmd: string, args: Record<string, unknown> = {}) => {
      const r = await credentials.command({ cmd, args, role: 'app', marks: { effects: 0 } })
      keep(`astera ${cmd}`, r)
      return r
    }
    await useRecorder.flush()
    const listed = body(await credential('credentials-list')) as { entries?: { id: string }[] }
    for (const e of listed.entries ?? []) await credential('credentials-show', { id: e.id })
    await credential('credentials-uses')
    await credential('credentials-doctor')
    for (const [what, r] of [
      ['plugins list', await manager.list()],
      ['plugins get', await manager.get(PLUGIN)],
      ['plugins settings', await manager.settings(PLUGIN)],
      ['plugins doctor', await manager.doctor(PLUGIN)],
      ['plugins logs', await manager.logs(PLUGIN, 200)],
      ['plugins audit', await manager.audit(PLUGIN, 200)]
    ] as const)
      keep(`astera ${what}`, r)

    // A Host restart: the sessions read back from the registry and the journals
    for (const id of [first, restart.id, second]) await m.stop(id)
    pushed.dispose()
    await m.dispose()
    m = managerOf()
    pushed = push(m)
    remote = remoteOf(m)
    await m.start()
    for (const id of [first, restart.id, second]) await views(id, 'after a Host restart')
    pushed.dispose()
    remote.dispose()
    for (const c of chats) await c.dispose()
    await useRecorder.flush()
    // Every agent process is gone, so nothing still writes while the files are read
    await until(() => expect(spawns.filter((x) => x.proc.pid > 0 && alive(x.proc.pid)).map((x) => x.proc.pid)).toEqual([]))

    // ---- Each secret reached the agent it is for, and only that one
    const customSpawn = spawns.find((x) => x.args.includes(LEAKY) && x.args.includes('LEAK_API_KEY,ASTERA_GATEWAY_TOKEN'))!
    expect(customSpawn.env.LEAK_API_KEY).toBe(C.CUSTOM)
    // A custom agent runs on the PC's environment, so the PC's token reaches it, and the account below does not get it
    expect(customSpawn.env.LEAK_PC_TOKEN).toBe(C.PCENV)
    const declaredSpawns = spawns.filter((x) => x.args.some((a) => a.endsWith(path.join('dist', 'echo.mjs'))))
    expect(declaredSpawns.length).toBeGreaterThan(0)
    for (const x of declaredSpawns) {
      expect(x.env.LEAK_PLUGIN_TOKEN).toBe(C.DECLARED)
      expect(x.env.LEAKY_HOME).toBe(account)
      expect(x.env.LEAK_PC_TOKEN).toBeUndefined()
    }
    expect(minted.length).toBeGreaterThan(0)
    // The agent said each one, so the text around it reached the journal: the proof is there, and the value is not
    const firstJournal = journalOf(first)
    expect(firstJournal.text).toContain(`LEAK_API_KEY hashes to ${sha16(C.CUSTOM)}`)
    // A token is minted at each open, the one that failed included
    expect(minted.some((t) => firstJournal.text.includes(`ASTERA_GATEWAY_TOKEN hashes to ${sha16(t)}`))).toBe(true)
    expect(firstJournal.text).toContain('[redacted]')
    expect(journalOf(second).text).toContain(`LEAK_PLUGIN_TOKEN hashes to ${sha16(C.DECLARED)}`)

    // ---- The sweep
    /** Where a secret may be, and why. Two more places hold one and are not searched: the environment each agent child is
     *  started with (its own variables, checked above to be its alone) and the agent's stdin (session/new hands it the
     *  gateway token its Astera tools need). */
    const ALLOWED: { why: string; holds: (file: string) => boolean }[] = [
      { why: 'the agent store (agentStore.ts): owner-only files, the one place a registration’s secret value is kept', holds: (f) => within(profilePaths(profile).agentSecrets, f) },
      { why: 'the plugin’s secret store (pluginData.ts secretsDir): owner-only files, where its secret settings are kept', holds: (f) => within(secretsDir(profile, folder), f) },
      { why: 'the account’s own sign-in file, which its agent writes and Astera only measures (declaredSignedIn)', holds: (f) => f === authFile }
    ]
    const registry = path.join(profilePaths(profile).acpSessions, 'registry.json')
    /** Where a secret is that it does not belong, each reported (UA-48) and left for a decision rather than fixed here.
     *  Each must still be found: a fix makes the sweep fail on its line, asking for the line to go. */
    const KNOWN: { why: string; file: string; part: (text: string) => { found: string; rest: string } }[] = [
      {
        why: 'registry.json keeps the options the agent offered as it offered them (acpSessions.ts: "the live options, as the connection holds them; never the journal’s redacted copy"), names included; the app and controllers read them redacted (remoteSessions.ts redactedOptions)',
        file: registry,
        part: (text) => {
          const found: unknown[] = []
          const r = JSON.parse(text) as { sessions: Record<string, unknown>[] }
          const rest = { ...r, sessions: r.sessions.map(({ configOptions, ...x }) => (found.push(configOptions), x)) }
          return { found: JSON.stringify(found), rest: JSON.stringify(rest) }
        }
      }
    ]
    const secrets: [string, string][] = [...Object.entries(C), ...minted.map((t, i): [string, string] => [`GATEWAY#${i + 1}`, t])]
    const hits: { secret: string; form: string; where: string; near: string; allowed?: string; known?: string }[] = []
    const search = (where: string, text: string, as: { allowed?: string; known?: string } = {}): void => {
      for (const [secret, value] of secrets)
        for (const { form, text: f } of formsOf(value)) {
          const at = text.indexOf(f)
          // The text around the first copy names the field it sits in, without the value
          if (at >= 0) hits.push({ secret, form, where, near: `${text.slice(Math.max(0, at - 60), at)}<${secret}>`, ...as })
        }
    }
    const files = walk(root)
    for (const f of files) {
      const where = path.relative(root, f)
      const text = fs.readFileSync(f).toString('latin1')
      const known = KNOWN.find((k) => k.file === f)
      const allowed = ALLOWED.find((a) => a.holds(f))?.why
      if (known === undefined) search(where, text, { allowed })
      else {
        const { found, rest } = known.part(text)
        search(where, rest)
        search(where, found, { known: known.why })
      }
    }
    for (const s of seen) search(s.where, s.text)
    const leaks = hits.filter((h) => h.allowed === undefined && h.known === undefined).map((h) => `${h.secret} (${h.form}) in ${h.where}: …${h.near}`)
    expect([...new Set(leaks)]).toEqual([])
    for (const k of KNOWN) expect(hits.some((h) => h.known === k.why), `no longer found, so its KNOWN line can go: ${k.why}`).toBe(true)
    // Known too (journal.ts writeDelta, "known gap (controller ruling)"): a value said in two chunks that land on two
    // journal lines is on the disk in two halves, the first written before the second arrived. Each half alone is no
    // secret the sweep above looks for, so the halves are looked for here, and must still be found as the line above
    const halves = [C.CUSTOM, ...minted].flatMap((v) => [v.slice(0, Math.floor(v.length / 2)), v.slice(Math.floor(v.length / 2))])
    const splitOnDisk = journalOf(first).deltas.filter((d) => halves.some((h) => d.text.includes(h)))
    expect(splitOnDisk.length, 'the halves of a split value are no longer on the disk: this check can go').toBeGreaterThanOrEqual(2)
    // The sweep sees what it looks for: each stored value is found in its store, the sign-in file in its place
    const found = (secret: string): boolean => hits.some((h) => h.secret === secret && h.allowed !== undefined)
    expect([found('CUSTOM'), found('DECLARED'), found('SETTING'), found('ACCOUNT')]).toEqual([true, true, true, true])
    // And it searched what was made: the journals, the registry, the logs and the answers
    expect(files.some((f) => f.endsWith('registry.json'))).toBe(true)
    expect(seen.length).toBeGreaterThan(50)
  }, 180_000)
})

const within = (dir: string, file: string): boolean => {
  const rel = path.relative(dir, file)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Every file under `dir`. */
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []))
}
