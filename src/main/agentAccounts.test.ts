import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAgentAccounts, type AgentAccountsDeps } from './agentAccounts'
import { accountDirOf, accountFields, type AccountPreset } from '../core/agents/agentAccount'
import { agyAccountDirOf, agyAccountFields } from '../core/agents/agyAccount'
import type { AgentAccountInput } from '../core/types'
import { MANAGED_ENV_KEYS } from '../core/sessions/cliEnvKeys'
import { narrowedReviewerSettings, type ExternalReviewer, type ReviewerSettings } from '../core/settings/externalReviewers'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'

const AGY = path.resolve('/tools/agy')
const pc: ExternalReviewer = { id: 'ext_00000001', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }
const COPILOT = path.resolve('/tools/copilot')
const OC: ExternalReviewer = { id: 'ext_00000002', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode', source: 'detected' }

let home: string
let current: ReviewerSettings
let confirmed: string[]
let ran: { args: string[]; file: string | undefined }[]
/** The email each folder is signed in with; '' is the PC's own. */
let signedIn: Map<string, string>
let users: { agentId: string; title: string }[] | 'unknown'
let changes: number
/** The PC logins taken out of the list before. */
let dismissed: Set<string>

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-acc-'))
  current = { reviewers: [], reviewBy: null }
  confirmed = []
  ran = []
  signedIn = new Map()
  users = []
  changes = 0
  dismissed = new Set()
})
afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

const makeAll = (o: Partial<AgentAccountsDeps> = {}) => {
  let n = 0
  return createAgentAccounts({
    homedir: home,
    settings: () => structuredClone(current),
    change: async (fn) => {
      const r = fn(structuredClone(current))
      current = narrowedReviewerSettings(r.next)
      confirmed.push(...(r.confirm ?? []))
      return structuredClone(current)
    },
    command: async (preset) => (preset === 'antigravity' ? AGY : COPILOT),
    version: async () => '1.5.32',
    envOf: async (r) => Object.fromEntries((r.env ?? []).map((v) => [v.name, v.secret ? undefined : v.value])),
    baseEnv: () => ({}),
    run: async (_command, args, env) => {
      ran.push({ args, file: env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE })
      const dir = agyAccountDirOf({ args }) ?? ''
      if (args.includes('logout')) {
        signedIn.delete(dir)
        return { code: 0, out: '', err: '' }
      }
      const email = signedIn.get(dir)
      return email === undefined ? { code: 1, out: '', err: 'Error: not signed in' } : { code: 0, out: `Signed in as ${email} (Google OAuth).\n`, err: '' }
    },
    users: async () => users,
    hostCannot: () => false,
    pcLoginDismissed: { get: (preset) => dismissed.has(preset), set: async (preset, v) => void (v ? dismissed.add(preset) : dismissed.delete(preset)) },
    newId: () => `ext_aaaa000${++n}`,
    onChanged: () => void changes++,
    log: () => undefined,
    ...o
  })
}
/** The same, where only Antigravity is on this PC and is what is added. */
const make = (o: Partial<AgentAccountsDeps> = {}) => {
  const p = makeAll({ ...o, command: async (preset) => (preset === 'antigravity' ? (o.command ?? (async () => AGY))(preset) : null) })
  return {
    ...p,
    add: (input: Omit<Extract<AgentAccountInput, { preset: AccountPreset }>, 'preset'>) => p.add({ preset: 'antigravity', ...input }),
    candidates: async (withRemoved: boolean) => (await p.candidates(withRemoved)).map(({ preset: _preset, ...c }) => c)
  }
}
const root = (): string => path.join(home, '.antigravity-accounts')

describe('adding an Antigravity account', () => {
  it('makes a folder named by the nickname and registers it, confirmed, beside the PC login', async () => {
    current = { reviewers: [pc, OC], reviewBy: null }
    const r = await make().add({ label: ' 회사 계정 ' })
    expect(r).toEqual({ ok: true, id: 'ext_aaaa0001' })
    const dir = path.join(root(), '회사-계정')
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
    expect(current.reviewers[2]).toEqual({ id: 'ext_aaaa0001', name: '회사 계정', command: AGY, preset: 'antigravity', source: 'detected', ...agyAccountFields(dir) })
    expect(confirmed).toEqual(['ext_aaaa0001'])
    expect(changes).toBe(1)
  })
  it('a nickname used before gets a folder of its own', async () => {
    await fs.mkdir(path.join(root(), 'work'), { recursive: true })
    await make().add({ label: 'work' })
    expect(agyAccountDirOf(current.reviewers[0])).toBe(path.join(root(), 'work-2'))
  })
  it('copies the PC login’s settings when asked, and nothing of its sign-in or conversations', async () => {
    const from = path.join(home, '.gemini')
    await fs.mkdir(path.join(from, 'antigravity-cli', 'brain', 'c1'), { recursive: true })
    await fs.mkdir(path.join(from, 'config', 'rules'), { recursive: true })
    await fs.mkdir(path.join(from, 'skills', 'a'), { recursive: true })
    await fs.writeFile(path.join(from, 'GEMINI.md'), 'be kind')
    await fs.writeFile(path.join(from, 'antigravity-cli', 'settings.json'), '{"theme":"dark"}')
    await fs.writeFile(path.join(from, 'antigravity-cli', 'antigravity-oauth-token'), 'secret')
    await fs.writeFile(path.join(from, 'config', 'mcp_config.json'), '{"mcpServers":{"a":{"command":"x"}}}')
    await fs.writeFile(path.join(from, 'config', 'rules', 'r.md'), 'rule')
    await fs.writeFile(path.join(from, 'skills', 'a', 'SKILL.md'), 'skill')
    await make().add({ label: 'work', copySettings: true })
    const to = path.join(root(), 'work')
    expect(await fs.readFile(path.join(to, 'GEMINI.md'), 'utf8')).toBe('be kind')
    expect(JSON.parse(await fs.readFile(path.join(to, 'antigravity-cli', 'settings.json'), 'utf8'))).toEqual({ theme: 'dark' })
    expect(JSON.parse(await fs.readFile(path.join(to, 'config', 'mcp_config.json'), 'utf8'))).toEqual({ mcpServers: { a: { command: 'x' } } })
    expect(await fs.readFile(path.join(to, 'config', 'rules', 'r.md'), 'utf8')).toBe('rule')
    expect(await fs.readFile(path.join(to, 'skills', 'a', 'SKILL.md'), 'utf8')).toBe('skill')
    expect(await fs.readdir(path.join(to, 'antigravity-cli'))).toEqual(['settings.json'])
  })
  // The Host of an older version stays up over an update while it holds sessions
  it('with a Host that would start it on the PC’s sign-in, only the PC login is added', async () => {
    const old = make({ hostCannot: (_preset, ownFolder) => ownFolder })
    const refused = { ok: false, message: { key: 'account.agent.hostOld', params: { agent: 'Antigravity' } } }
    expect(await old.add({ label: 'work' })).toEqual(refused)
    await expect(fs.stat(root())).rejects.toThrow()
    await fs.mkdir(path.join(root(), 'left'), { recursive: true })
    expect(await old.add({ label: 'left', dir: path.join(root(), 'left') })).toEqual(refused)
    expect(current.reviewers).toEqual([])
    expect(await old.add({ label: 'mine', dir: null })).toMatchObject({ ok: true })
    expect(current.reviewers.map((r) => r.name)).toEqual(['mine'])
  })
  it('is refused with no agy on this PC, a full list or a name the settings would drop, and leaves no folder', async () => {
    expect(await make({ command: async () => null }).add({ label: 'a' })).toEqual({ ok: false, message: { key: 'account.agent.notInstalled', params: { agent: 'Antigravity' } } })
    expect(await make().add({ label: 'x'.repeat(41) })).toEqual({ ok: false, message: { key: 'account.agent.nameTooLong', params: { max: 40 } } })
    expect(await make().add({ label: '  ' })).toMatchObject({ ok: false })
    current = { reviewers: Array.from({ length: 50 }, (_, i) => ({ id: `ext_100000${String(i).padStart(2, '0')}`, name: `C${i}`, command: 'copilot', args: ['--acp'] })), reviewBy: null }
    expect(await make().add({ label: 'a' })).toEqual({ ok: false, message: { key: 'settings.reviewer.limit', params: { max: 50 } } })
    await expect(fs.access(root())).rejects.toThrow()
  })
  it('a save that fails says why and leaves no folder, so the nickname is free again', async () => {
    const failing = make({ change: async () => { throw new Error('EIO: disk') } })
    expect(await failing.add({ label: 'work' })).toEqual({ ok: false, message: { key: 'account.error.raw', params: { detail: 'EIO: disk' } } })
    expect(await fs.readdir(root())).toEqual([])
    expect(changes).toBe(0)
  })
})

describe('the sign-ins found on this PC', () => {
  it('offers the PC login under its email, and a folder no account has, and registers the one picked', async () => {
    await fs.mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    await fs.mkdir(path.join(root(), 'old'), { recursive: true })
    signedIn.set('', 'me@example.com')
    const p = make()
    expect(await p.candidates(true)).toEqual([
      { dir: null, path: path.join(home, '.gemini'), label: 'me@example.com', loggedIn: true, removed: false },
      { dir: path.join(root(), 'old'), path: path.join(root(), 'old'), label: 'old', loggedIn: false, removed: true }
    ])
    expect(await p.add({ label: '내 것', dir: null })).toEqual({ ok: true, id: 'ext_aaaa0001' })
    expect(await p.add({ label: '옛 계정', dir: path.join(root(), 'old') })).toEqual({ ok: true, id: 'ext_aaaa0002' })
    expect(current.reviewers.map((r) => [r.name, agyAccountDirOf(r)])).toEqual([['내 것', null], ['옛 계정', path.join(root(), 'old')]])
    expect(await p.candidates(true)).toEqual([])
  })
  // The app looks by itself at each start with no Claude or Codex account: what a person took out would come back each time
  it('what a person took out is offered only when they ask, and then said to be so; adding it again ends that', async () => {
    const work = path.join(root(), 'work')
    await fs.mkdir(work, { recursive: true })
    current = { reviewers: [{ ...pc, name: '나' }, { ...pc, id: 'ext_00000003', name: '회사', ...agyAccountFields(work) }], reviewBy: null }
    signedIn.set('', 'me@example.com')
    const p = make()
    await p.remove(pc.id, false)
    await p.remove('ext_00000003', false)
    ran = []
    expect(await p.candidates(false)).toEqual([])
    expect(ran).toEqual([])
    expect((await p.candidates(true)).map((c) => [c.dir, c.removed])).toEqual([[null, true], [work, true]])
    await p.add({ label: '나', dir: null })
    expect(dismissed.size).toBe(0)
    expect(await p.candidates(false)).toEqual([])
  })
  it('the PC login never in the list is offered by itself', async () => {
    signedIn.set('', 'me@example.com')
    expect((await make().candidates(false)).map((c) => [c.dir, c.removed])).toEqual([[null, false]])
  })
  it('a PC login taken out of the list by an older version is offered, and comes back under the new name', async () => {
    current = { reviewers: [{ ...pc, hidden: true }], reviewBy: null }
    signedIn.set('', 'me@example.com')
    const p = make()
    expect(await p.candidates(false)).toEqual([])
    expect((await p.candidates(true)).map((c) => c.dir)).toEqual([null])
    expect(await p.add({ label: '나', dir: null })).toEqual({ ok: true, id: pc.id })
    expect(current.reviewers).toEqual([{ ...pc, name: '나' }])
    expect(confirmed).toEqual([pc.id])
  })
  // The person picked a sign-in, not a command line: one written by hand since is theirs to confirm on its own
  it('one whose command, arguments or variables were changed comes back unconfirmed, as it is', async () => {
    const changed: ExternalReviewer = { ...pc, hidden: true, env: [{ name: 'NODE_OPTIONS', secret: false, value: '--require x' }] }
    current = { reviewers: [changed], reviewBy: null }
    expect(await make().add({ label: '나', dir: null })).toEqual({ ok: true, id: pc.id })
    const { hidden: _hidden, ...shown } = changed
    expect(current.reviewers).toEqual([{ ...shown, name: '나' }])
    expect(confirmed).toEqual([])
  })
  it('with two registrations on the PC login, the one in the list is it', async () => {
    current = { reviewers: [{ ...pc, hidden: true }, { ...pc, id: 'ext_00000004', name: '나' }], reviewBy: null }
    signedIn.set('', 'me@example.com')
    const p = make()
    expect(await p.candidates(true)).toEqual([])
    expect(await p.add({ label: '새 이름', dir: null })).toEqual({ ok: true, id: 'ext_00000004' })
    expect(current.reviewers[0]).toEqual({ ...pc, hidden: true })
  })
  it('offers nothing with no agy, with agy never used here, or for a folder outside the accounts’ own', async () => {
    expect(await make({ command: async () => null }).candidates(true)).toEqual([])
    expect(await make().candidates(true)).toEqual([])
    expect(await make().add({ label: 'a', dir: home })).toMatchObject({ ok: false })
  })
})

describe('who is signed in', () => {
  it('asks agy of each account with its own folder and file, and answers its email', async () => {
    const dir = path.join(root(), 'work')
    current = { reviewers: [{ ...pc, name: '나' }, { ...pc, id: 'ext_00000003', name: '회사', ...agyAccountFields(dir) }, OC], reviewBy: null }
    signedIn.set(dir, 'w@example.com')
    expect(await make().signIn()).toEqual({ states: { [pc.id]: { loggedIn: false, who: null }, ext_00000003: { loggedIn: true, who: 'w@example.com' } }, renamed: false })
    expect(ran).toEqual([
      { args: ['login', '--status'], file: undefined },
      { args: [`--gemini_dir=${dir}`, 'login', '--status'], file: '1' }
    ])
  })
  it('gives the account the search once named "Antigravity" its email for a name, once', async () => {
    current = { reviewers: [pc], reviewBy: null }
    signedIn.set('', 'me@example.com')
    const p = make()
    expect((await p.signIn()).renamed).toBe(true)
    expect(current.reviewers[0].name).toBe('me@example.com')
    expect((await p.signIn()).renamed).toBe(false)
  })
  it('says nothing of an agy too old to ask, one a person has not confirmed, or one that did not answer', async () => {
    current = { reviewers: [pc], reviewBy: null }
    expect((await make({ version: async () => '1.5.27' }).signIn()).states).toEqual({})
    expect((await make({ version: async () => null }).signIn()).states).toEqual({})
    expect((await make({ envOf: async () => null }).signIn()).states).toEqual({})
    expect(ran).toEqual([])
    expect((await make({ run: async () => ({ code: null, out: '', err: '' }) }).signIn()).states).toEqual({})
  })
  it('asks once for callers at the same moment', async () => {
    current = { reviewers: [{ ...pc, name: '나' }], reviewBy: null }
    const p = make()
    await Promise.all([p.signIn(), p.signIn()])
    expect(ran).toHaveLength(1)
  })
})

describe('taking an account out', () => {
  const dir = (): string => path.join(root(), 'work')
  const work = (): ExternalReviewer => ({ ...pc, id: 'ext_00000003', name: '회사', ...agyAccountFields(dir()) })
  it('removes the registration and keeps its folder', async () => {
    await fs.mkdir(dir(), { recursive: true })
    current = { reviewers: [pc, work()], reviewBy: work().id }
    expect(await make().remove(work().id, false)).toEqual({ ok: true, titles: [] })
    expect(current).toEqual({ reviewers: [pc], reviewBy: null })
    expect((await fs.stat(dir())).isDirectory()).toBe(true)
    expect(changes).toBe(1)
  })
  it('is refused while a session runs on it, by name, or while the Host cannot say', async () => {
    current = { reviewers: [work()], reviewBy: null }
    users = [{ agentId: work().id, title: 'astera' }, { agentId: 'ext_other', title: 'x' }]
    expect(await make().remove(work().id, true)).toEqual({ ok: false, titles: ['astera'] })
    users = 'unknown'
    expect(await make().remove(work().id, true)).toEqual({ ok: false, titles: [] })
    expect(current.reviewers).toHaveLength(1)
  })
  // Signing one out signs out every registration on the same sign-in
  it('is refused with a sign-out while a session runs on another registration of the same sign-in, and not without one', async () => {
    const other: ExternalReviewer = { ...pc, id: 'ext_00000004', name: '둘째' }
    current = { reviewers: [pc, other, work()], reviewBy: null }
    users = [{ agentId: other.id, title: 'astera' }]
    expect(await make().remove(pc.id, true)).toEqual({ ok: false, titles: ['astera'] })
    expect(ran).toEqual([])
    expect((await make().remove(work().id, true)).ok).toBe(true)
    expect(await make().remove(pc.id, false)).toEqual({ ok: true, titles: [] })
    // The PC login is still in the list, under the other registration
    expect(dismissed.size).toBe(0)
  })
  it('takes only an Antigravity account', async () => {
    current = { reviewers: [OC], reviewBy: null }
    await expect(make().remove(OC.id, false)).rejects.toThrow()
    expect(current.reviewers).toEqual([OC])
  })
  it('signs an account of its own out by its file, never running agy logout, which could reach the PC’s sign-in', async () => {
    await fs.mkdir(path.join(dir(), 'antigravity-cli'), { recursive: true })
    await fs.writeFile(path.join(dir(), 'antigravity-cli', 'antigravity-oauth-token'), 'x')
    await fs.writeFile(path.join(dir(), 'antigravity-cli', 'settings.json'), '{}')
    current = { reviewers: [work()], reviewBy: null }
    expect(await make().remove(work().id, true)).toEqual({ ok: true, titles: [] })
    expect(current.reviewers).toEqual([])
    expect(await fs.readdir(path.join(dir(), 'antigravity-cli'))).toEqual(['settings.json'])
    expect(ran.filter((r) => r.args.includes('logout'))).toEqual([])
  })
  // Google documents no name for the file, so any agy sign-in file goes, and agy is asked whether that was it
  it('removes a sign-in file under another name too, and says so when agy is still signed in after it', async () => {
    await fs.mkdir(path.join(dir(), 'antigravity-cli'), { recursive: true })
    await fs.writeFile(path.join(dir(), 'antigravity-cli', 'jetski-oauth-token'), 'x')
    current = { reviewers: [work()], reviewBy: null }
    signedIn.set(dir(), 'me@example.com')
    expect(await make().remove(work().id, true)).toEqual({ ok: true, titles: [], logoutFailed: { key: 'account.error.logoutFailed' } })
    expect(await fs.readdir(path.join(dir(), 'antigravity-cli'))).toEqual([])
    expect(current.reviewers).toEqual([])
  })
  it('signs the PC login out with agy logout, and takes it out all the same when that fails, saying why', async () => {
    current = { reviewers: [pc], reviewBy: null }
    signedIn.set('', 'me@example.com')
    expect(await make().remove(pc.id, true)).toEqual({ ok: true, titles: [] })
    expect(signedIn.size).toBe(0)
    current = { reviewers: [pc], reviewBy: null }
    expect(await make({ run: async () => ({ code: 1, out: '', err: 'no keyring' }) }).remove(pc.id, true)).toEqual({ ok: true, titles: [], logoutFailed: { key: 'account.error.raw', params: { detail: 'no keyring' } } })
    expect(current.reviewers).toEqual([])
  })
})

describe('importing the PC login’s settings later', () => {
  it('merges: what only the account has stays, the rest is the PC login’s; nothing to take is said', async () => {
    const dir = path.join(root(), 'work')
    const r: ExternalReviewer = { ...pc, id: 'ext_00000003', name: '회사', ...agyAccountFields(dir) }
    current = { reviewers: [pc, r], reviewBy: null }
    // Not a failure, as for a Claude account (core.ts accountSyncSettings)
    expect(await make().syncSettings(r.id)).toEqual({ ok: true, message: { key: 'account.sync.nothingToCopy' } })
    await fs.mkdir(path.join(home, '.gemini', 'config'), { recursive: true })
    await fs.mkdir(path.join(dir, 'config'), { recursive: true })
    await fs.writeFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"a":{"command":"new"}}}')
    await fs.writeFile(path.join(dir, 'config', 'mcp_config.json'), '{"mcpServers":{"a":{"command":"old"},"b":{"command":"mine"}}}')
    expect(await make().syncSettings(r.id)).toEqual({ ok: true })
    expect(JSON.parse(await fs.readFile(path.join(dir, 'config', 'mcp_config.json'), 'utf8'))).toEqual({ mcpServers: { a: { command: 'new' }, b: { command: 'mine' } } })
    expect(await make().syncSettings(pc.id)).toEqual({ ok: false, message: { key: 'account.sync.isDefaultSource' } })
  })
  it('an empty or broken file of the PC login is skipped and the account’s own stays', async () => {
    const dir = path.join(root(), 'work')
    const r: ExternalReviewer = { ...pc, id: 'ext_00000003', name: '회사', ...agyAccountFields(dir) }
    current = { reviewers: [r], reviewBy: null }
    await fs.mkdir(path.join(home, '.gemini', 'config'), { recursive: true })
    await fs.mkdir(path.join(dir, 'config'), { recursive: true })
    await fs.writeFile(path.join(home, '.gemini', 'GEMINI.md'), 'x')
    await fs.writeFile(path.join(home, '.gemini', 'config', 'mcp_config.json'), '')
    await fs.writeFile(path.join(dir, 'config', 'mcp_config.json'), '{"mcpServers":{"b":{}}}')
    expect(await make().syncSettings(r.id)).toEqual({ ok: true })
    expect(await fs.readFile(path.join(dir, 'config', 'mcp_config.json'), 'utf8')).toBe('{"mcpServers":{"b":{}}}')
  })
})

// A DeepSeek account keeps the dsh-tui beside its dsh, which the person confirms with it (design, Terminal)
describe('DeepSeek accounts and their dsh-tui', () => {
  it('are added with the dsh-tui beside their dsh, and with none when there is none there', async () => {
    const bin = path.join(home, 'npm')
    await fs.mkdir(bin, { recursive: true })
    const dsh = path.join(bin, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
    // One store: its ids are counted from one
    const p = makeAll({ command: async () => dsh, run: async () => { throw new Error('nothing is run') } })
    expect(await p.add({ preset: 'deepseek-harness', label: 'plain' })).toMatchObject({ ok: true })
    expect(current.reviewers[0].terminal).toBeUndefined()
    const tui = path.join(bin, process.platform === 'win32' ? 'dsh-tui.cmd' : 'dsh-tui')
    await fs.writeFile(tui, '')
    expect(await p.add({ preset: 'deepseek-harness', label: 'work' })).toMatchObject({ ok: true })
    expect(current.reviewers[1]).toMatchObject({ preset: 'deepseek-harness', command: dsh, terminal: tui })
  })

  // Signing in is `dsh web` in a terminal tab of the account's own (design, Accounts): its folder, none of the PC's key
  it('sign in from a terminal on their own folder, the PC’s DeepSeek variables taken away, once the account is confirmed', async () => {
    const dsh = path.resolve('/tools/dsh')
    process.env.DEEPSEEK_API_KEY = 'pc key'
    try {
      const p = makeAll({ command: async () => dsh, run: async () => { throw new Error('nothing is run') } })
      await p.add({ preset: 'deepseek-harness', label: 'work' })
      const dir = path.join(home, '.dsh-accounts', 'work')
      const opened = await p.signInTerminal('ext_aaaa0001')
      expect(opened).toEqual({ ok: true, program: dsh, args: ['web'], label: 'work', badge: 'deepseek-harness', env: expect.objectContaining({ DSH_HOME: dir, DEEPSEEK_API_KEY: null }) })
      // An account nobody confirmed runs nothing
      const refused = await makeAll({ envOf: async () => null }).signInTerminal('ext_aaaa0001')
      expect(refused).toEqual({ ok: false, message: { key: 'account.signIn.unconfirmed', params: { agent: 'DeepSeek Harness' } } })
    } finally {
      delete process.env.DEEPSEEK_API_KEY
    }
  })

  it('the PC’s own signs in on the PC’s folder, and an account of another agent is no DeepSeek sign-in', async () => {
    const dsh = path.resolve('/tools/dsh')
    // One store, its ids counted from one
    const p = makeAll({ command: async (preset) => (preset === 'copilot' ? COPILOT : dsh), run: async () => { throw new Error('nothing is run') } })
    await fs.mkdir(path.join(home, '.dsh'), { recursive: true })
    await p.add({ preset: 'deepseek-harness', label: 'DeepSeek Harness', dir: null })
    expect(await p.signInTerminal('ext_aaaa0001')).toEqual({ ok: true, program: dsh, args: ['web'], label: 'DeepSeek Harness', badge: 'deepseek-harness', env: {} })
    await p.add({ preset: 'copilot', label: 'gh' })
    const copilot = current.reviewers.find((r) => r.preset === 'copilot')!
    expect(await p.signInTerminal(copilot.id)).toMatchObject({ ok: false })
  })
})

describe('the folders History reads', () => {
  it('are each account’s and each one left under the accounts’ own root, once', async () => {
    const a = path.join(root(), 'a')
    const b = path.join(root(), 'b')
    await fs.mkdir(a, { recursive: true })
    await fs.mkdir(b, { recursive: true })
    const elsewhere = path.join(home, 'elsewhere')
    current = { reviewers: [pc, { ...pc, id: 'ext_00000003', ...agyAccountFields(a) }, { ...pc, id: 'ext_00000004', ...agyAccountFields(elsewhere) }], reviewBy: null }
    expect(make().accountDirs()).toEqual({ antigravity: [a, elsewhere, b], copilot: [], grok: [], kimi: [], qwen: [], pi: [], 'deepseek-harness': [], hermes: [] })
  })
})

// Copilot (design 2026-12-16): an account's folder is its COPILOT_HOME, who is signed in is in that folder's config.json,
// and the token is in the operating system's store, where every folder of that GitHub user shares it. So nothing is run.
describe('Copilot accounts', () => {
  const rootOf = (): string => path.join(home, '.copilot-accounts')
  const pcHome = (): string => path.join(home, '.copilot')
  const copilotAt = async (dir: string, login?: string): Promise<void> => {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'config.json'), `// This file is managed automatically.\n${JSON.stringify(login === undefined ? { firstLaunchAt: 'x' } : { lastLoggedInUser: { host: 'https://github.com', login } })}`)
  }
  const work = (dir: string): ExternalReviewer => ({ id: 'ext_00000009', name: '회사', command: COPILOT, preset: 'copilot', source: 'detected', ...accountFields('copilot', dir) })
  const pcCopilot: ExternalReviewer = { id: 'ext_00000008', name: 'Copilot', command: COPILOT, args: ['--acp'], preset: 'copilot', source: 'detected' }

  it('are added under a nickname beside Antigravity’s, each in its own folder', async () => {
    const p = makeAll()
    expect(await p.add({ preset: 'copilot', label: 'work' })).toEqual({ ok: true, id: 'ext_aaaa0001' })
    expect(await p.add({ preset: 'antigravity', label: 'work' })).toEqual({ ok: true, id: 'ext_aaaa0002' })
    const dir = path.join(rootOf(), 'work')
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
    expect(current.reviewers[0]).toEqual({ id: 'ext_aaaa0001', name: 'work', command: COPILOT, preset: 'copilot', source: 'detected', args: ['--acp'], env: [{ name: 'COPILOT_HOME', secret: false, value: dir }] })
    expect(agyAccountDirOf(current.reviewers[1])).toBe(path.join(root(), 'work'))
    expect(confirmed).toEqual(['ext_aaaa0001', 'ext_aaaa0002'])
  })
  it('tell the Host check where in the list they would be', async () => {
    const asked: number[] = []
    const p = makeAll({ hostCannot: (_preset, _own, before) => asked.push(before) > 2 })
    for (const label of ['a', 'b']) expect(await p.add({ preset: 'copilot', label })).toMatchObject({ ok: true })
    expect(await p.add({ preset: 'copilot', label: 'a', dir: path.join(rootOf(), 'a') })).toMatchObject({ ok: false })
    expect(asked).toEqual([0, 1, 0])
  })
  it('are refused by name where the Host cannot hold them or the program is not there', async () => {
    expect(await makeAll({ hostCannot: (preset) => preset === 'copilot' }).add({ preset: 'copilot', label: 'work', dir: null })).toEqual({ ok: false, message: { key: 'account.agent.hostOld', params: { agent: 'Copilot' } } })
    expect(await makeAll({ command: async () => null }).add({ preset: 'copilot', label: 'work' })).toEqual({ ok: false, message: { key: 'account.agent.notInstalled', params: { agent: 'Copilot' } } })
    expect(current.reviewers).toEqual([])
  })
  it('take the PC login’s settings, and nothing of its sign-in, trusted folders, approvals or conversations', async () => {
    await copilotAt(pcHome(), 'me')
    for (const d of ['session-state/c1', 'mcp-oauth-config', 'skills/a', 'agents']) await fs.mkdir(path.join(pcHome(), d), { recursive: true })
    for (const [f, text] of [
      ['settings.json', '{"theme":"dark"}'], ['mcp-config.json', '{"mcpServers":{"a":{"command":"x"}}}'], ['copilot-instructions.md', 'be kind'],
      ['permissions-config.json', '{}'], ['session-store.db', 'db'], ['mcp-oauth-config/a.json', 'secret'], ['skills/a/SKILL.md', 'skill'], ['agents/r.agent.md', 'agent']
    ]) await fs.writeFile(path.join(pcHome(), f), text)
    await makeAll().add({ preset: 'copilot', label: 'work', copySettings: true })
    const to = path.join(rootOf(), 'work')
    expect((await fs.readdir(to)).sort()).toEqual(['agents', 'copilot-instructions.md', 'mcp-config.json', 'settings.json', 'skills'])
    expect(JSON.parse(await fs.readFile(path.join(to, 'settings.json'), 'utf8'))).toEqual({ theme: 'dark' })
    expect(await fs.readFile(path.join(to, 'skills', 'a', 'SKILL.md'), 'utf8')).toBe('skill')
  })
  it('read who is signed in from each folder, running nothing; the PC’s own with no name there is not known', async () => {
    const dir = path.join(rootOf(), 'work')
    current = { reviewers: [pcCopilot, work(dir)], reviewBy: null }
    await copilotAt(dir)
    const p = makeAll()
    // The PC's Copilot also runs on a token variable or the GitHub CLI's user, which its folder does not say
    expect(await p.signIn()).toEqual({ states: { [work(dir).id]: { loggedIn: false, who: null } }, renamed: false })
    await copilotAt(dir, 'octo-work')
    await copilotAt(pcHome(), 'octocat')
    expect(await p.signIn()).toEqual({ states: { [pcCopilot.id]: { loggedIn: true, who: 'octocat' }, [work(dir).id]: { loggedIn: true, who: 'octo-work' } }, renamed: true })
    expect(current.reviewers.map((r) => r.name)).toEqual(['octocat', '회사'])
    expect(ran).toEqual([])
  })
  it('offer the PC login under its GitHub name, and a folder left behind', async () => {
    await copilotAt(pcHome(), 'octocat')
    await copilotAt(path.join(rootOf(), 'old'), 'gone')
    signedIn.set('', 'me@example.com')
    expect(await makeAll().candidates(true)).toEqual([
      { preset: 'antigravity', dir: null, path: path.join(home, '.gemini'), label: 'me@example.com', loggedIn: true, removed: false },
      { preset: 'copilot', dir: null, path: pcHome(), label: 'octocat', loggedIn: true, removed: false },
      { preset: 'copilot', dir: path.join(rootOf(), 'old'), path: path.join(rootOf(), 'old'), label: 'old', loggedIn: true, removed: true }
    ])
  })
  it('the PC’s folder is the one COPILOT_HOME names when it is set', async () => {
    const elsewhere = path.join(home, 'elsewhere')
    await copilotAt(elsewhere, 'octocat')
    expect(await makeAll({ baseEnv: () => ({ COPILOT_HOME: elsewhere }) }).candidates(false)).toEqual([{ preset: 'copilot', dir: null, path: elsewhere, label: 'octocat', loggedIn: true, removed: false }])
  })
  it('one taken out is not signed out, and the PC login then stays out on its own', async () => {
    const dir = path.join(rootOf(), 'work')
    await copilotAt(dir, 'octocat')
    current = { reviewers: [pcCopilot, work(dir)], reviewBy: null }
    const p = makeAll()
    expect(await p.remove(work(dir).id, true)).toEqual({ ok: true, titles: [] })
    expect(await p.remove(pcCopilot.id, false)).toEqual({ ok: true, titles: [] })
    expect(current.reviewers).toEqual([])
    expect(await fs.readdir(dir)).toEqual(['config.json'])
    expect([...dismissed]).toEqual(['copilot'])
    expect(ran).toEqual([])
  })
  it('keep their conversations in their own folders, listed for History', async () => {
    const dir = path.join(rootOf(), 'work')
    await fs.mkdir(dir, { recursive: true })
    current = { reviewers: [pcCopilot, work(dir)], reviewBy: null }
    expect(makeAll().accountDirs()).toEqual({ antigravity: [], copilot: [dir], grok: [], kimi: [], qwen: [], pi: [], 'deepseek-harness': [], hermes: [] })
    expect(accountDirOf(current.reviewers[0])).toBeNull()
  })
})

// Grok Build, Kimi Code, Qwen Code, Pi and DeepSeek Harness: one folder each, whose files say whether somebody is signed in and never who
describe.each<[AccountPreset, string, string, string, string, string]>([
  ['grok', '.grok-accounts', '.grok', 'GROK_HOME', 'auth.json', '{"a":{}}'],
  ['kimi', '.kimi-accounts', '.kimi-code', 'KIMI_CODE_HOME', 'credentials/kimi-code.json', '{}'],
  ['qwen', '.qwen-accounts', '.qwen', 'QWEN_HOME', 'settings.json', '{"security":{"auth":{"selectedType":"openai"}}}'],
  ['pi', '.pi-accounts', '.pi/agent', 'PI_CODING_AGENT_DIR', 'auth.json', '{"anthropic":{}}'],
  ['deepseek-harness', '.dsh-accounts', '.dsh', 'DSH_HOME', '.credentials.yaml', 'deepseek: {}']
])('%s accounts', (preset, rootName, pcName, variable, signInFile, signedInText) => {
  const program = path.resolve(`/tools/${preset === 'deepseek-harness' ? 'dsh' : preset}`)
  const store = (o: Partial<AgentAccountsDeps> = {}) => makeAll({ command: async () => program, run: async () => { throw new Error('nothing is run') }, ...o })
  const signInAt = async (dir: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(dir, signInFile)), { recursive: true })
    await fs.writeFile(path.join(dir, signInFile), signedInText)
  }

  it('are added in a folder of their own, and say from it whether somebody is signed in', async () => {
    const p = store()
    expect(await p.add({ preset, label: 'work' })).toEqual({ ok: true, id: 'ext_aaaa0001' })
    const dir = path.join(home, rootName, 'work')
    expect(accountDirOf(current.reviewers[0])).toBe(dir)
    expect(current.reviewers[0].env).toEqual([{ name: variable, secret: false, value: dir }])
    expect(await p.signIn()).toEqual({ states: { ext_aaaa0001: { loggedIn: false, who: null } }, renamed: false })
    await signInAt(dir)
    expect(await p.signIn()).toEqual({ states: { ext_aaaa0001: { loggedIn: true, who: null } }, renamed: false })
  })

  it('the PC login is offered under the agent’s name, and is not known to be signed out: a key in the environment is one too', async () => {
    const pcDir = path.join(home, pcName)
    expect(await store().candidates(false)).toEqual([])
    await fs.mkdir(pcDir, { recursive: true })
    expect((await store().candidates(false)).filter((c) => c.preset === preset)).toEqual([expect.objectContaining({ preset, dir: null, path: pcDir, loggedIn: null })])
    await signInAt(pcDir)
    expect((await store().candidates(false)).filter((c) => c.preset === preset)).toEqual([expect.objectContaining({ dir: null, loggedIn: true })])
  })

  it('are taken out without signing anybody out', async () => {
    const p = store()
    await p.add({ preset, label: 'work' })
    const dir = path.join(home, rootName, 'work')
    await signInAt(dir)
    expect(await p.remove('ext_aaaa0001', true)).toEqual({ ok: true, titles: [] })
    expect(await fs.readFile(path.join(dir, signInFile), 'utf8')).toBe(signedInText)
  })
})

// Hermes Agent (spec 2026-12-19): an account is a profile of the person's own Hermes, <root>/profiles/astera-<name>. Here the
// root is what HERMES_HOME names; Astera writes nothing of the person's own profiles or of the root's.
describe('Hermes accounts', () => {
  const program = path.resolve('/tools/hermes')
  const hroot = (): string => path.join(home, 'hroot')
  const profile = (name: string): string => path.join(hroot(), 'profiles', name)
  const store = (o: Partial<AgentAccountsDeps> = {}) =>
    makeAll({ command: async () => program, baseEnv: () => ({ HERMES_HOME: hroot() }), run: async () => { throw new Error('nothing is run') }, ...o })
  const put = async (file: string, text: string): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, text)
  }

  it('are profiles named astera- and the nickname, and leave the person’s own root and profiles as they were', async () => {
    await put(path.join(hroot(), 'config.yaml'), 'model:\n  provider: nous\n')
    await put(path.join(profile('work'), 'config.yaml'), 'model:\n  provider: custom\n')
    const p = store()
    expect(await p.add({ preset: 'hermes', label: 'Work Laptop!' })).toEqual({ ok: true, id: 'ext_aaaa0001' })
    expect(current.reviewers[0]).toMatchObject({ command: program, args: ['acp'], preset: 'hermes', env: [{ name: 'HERMES_HOME', secret: false, value: profile('astera-work-laptop') }] })
    expect((await fs.stat(profile('astera-work-laptop'))).isDirectory()).toBe(true)
    expect(await fs.readFile(path.join(hroot(), 'config.yaml'), 'utf8')).toBe('model:\n  provider: nous\n')
    expect(await fs.readdir(profile('work'))).toEqual(['config.yaml'])
  })

  it('never take a profile the person made under a name Astera would give: the nickname gets a number', async () => {
    await fs.mkdir(profile('astera-x'), { recursive: true })
    const p = store()
    await p.add({ preset: 'hermes', label: 'x' })
    expect(accountDirOf(current.reviewers[0])).toBe(profile('astera-x-2'))
  })

  // `hermes profile delete` keeps the name for good (profiles/.deleted/<name>), and Hermes refuses a profile of it after
  it('never take a name Hermes keeps as deleted: the nickname gets a number', async () => {
    await put(path.join(hroot(), 'profiles', '.deleted', 'astera-x'), 'deleted\n')
    const p = store()
    await p.add({ preset: 'hermes', label: 'x' })
    expect(accountDirOf(current.reviewers[0])).toBe(profile('astera-x-2'))
  })

  it('name a nickname of no letters a profile takes astera-account, and a second one astera-account-2', async () => {
    const p = store()
    await p.add({ preset: 'hermes', label: '개인' })
    await p.add({ preset: 'hermes', label: '업무' })
    expect(current.reviewers.map((r) => accountDirOf(r))).toEqual([profile('astera-account'), profile('astera-account-2')])
    expect(current.reviewers.map((r) => r.name)).toEqual(['개인', '업무'])
  })

  it('say they are signed in once their config names a provider', async () => {
    const p = store()
    await p.add({ preset: 'hermes', label: 'work' })
    expect((await p.signIn()).states.ext_aaaa0001).toEqual({ loggedIn: false, who: null })
    await put(path.join(profile('astera-work'), 'config.yaml'), 'model:\n  provider: openrouter\n')
    expect((await p.signIn()).states.ext_aaaa0001).toEqual({ loggedIn: true, who: null })
  })

  it('offer the PC’s own Hermes, and of the profiles left only Astera’s, named without astera-', async () => {
    await put(path.join(hroot(), 'config.yaml'), 'model:\n  provider: nous\n')
    await fs.mkdir(profile('work'), { recursive: true })
    await fs.mkdir(profile('astera-old'), { recursive: true })
    await fs.mkdir(profile('.deleted'), { recursive: true })
    const found = (await store().candidates(true)).filter((c) => c.preset === 'hermes')
    expect(found).toEqual([
      expect.objectContaining({ dir: null, path: hroot(), label: 'Hermes Agent', loggedIn: true }),
      expect.objectContaining({ dir: profile('astera-old'), label: 'old', removed: true })
    ])
    expect(store().accountDirs().hermes).toEqual([profile('astera-old')])
  })

  // Signing in is `hermes model` in a terminal tab of the account's own (spec 2026-12-19): its profile, and like its
  // chats and terminals, none of Astera's session, only the mark that the shell is an agent's
  it('sign in with hermes model in a terminal on their own profile, handed no Astera session', async () => {
    const p = store()
    await p.add({ preset: 'hermes', label: 'work' })
    const opened = await p.signInTerminal('ext_aaaa0001')
    expect(opened).toMatchObject({ ok: true, program, args: ['model'], label: 'work', badge: 'hermes' })
    const env = (opened as { env: Record<string, string | null> }).env
    expect(env).toMatchObject({ HERMES_HOME: profile('astera-work'), ASTERA_AGENT_SHELL: '1' })
    for (const k of MANAGED_ENV_KEYS) if (k !== 'ASTERA_AGENT_SHELL') expect(env[k], k).toBeNull()
    // An account nobody confirmed runs nothing
    expect(await store({ envOf: async () => null }).signInTerminal('ext_aaaa0001')).toEqual({ ok: false, message: { key: 'account.signIn.unconfirmed', params: { agent: 'Hermes Agent' } } })
  })

  it('the PC’s own signs in on the profile Hermes has in use, no HERMES_HOME given', async () => {
    await put(path.join(hroot(), 'config.yaml'), 'model:\n  provider: nous\n')
    const p = store()
    await p.add({ preset: 'hermes', label: 'Hermes Agent', dir: null })
    const opened = await p.signInTerminal('ext_aaaa0001')
    expect(opened).toMatchObject({ ok: true, args: ['model'], badge: 'hermes', env: expect.objectContaining({ ASTERA_AGENT_SHELL: '1', ASTERA_SESSION: null }) })
    expect((opened as { env: Record<string, string | null> }).env).not.toHaveProperty('HERMES_HOME')
  })

  it('are in the root Hermes uses on this PC when nothing names another', async () => {
    const p = makeAll({ command: async () => program, baseEnv: () => ({ LOCALAPPDATA: path.join(home, 'L') }), run: async () => { throw new Error('nothing is run') } })
    await p.add({ preset: 'hermes', label: 'w' })
    const root = process.platform === 'win32' ? path.join(home, 'L', 'hermes') : path.join(home, '.hermes')
    expect(accountDirOf(current.reviewers[0])).toBe(path.join(root, 'profiles', 'astera-w'))
  })
})

// Provider plugin SDK D2: a declared agent whose plugin declares accounts has them as the built-in agents do, each a folder
// of its own under Astera's root of declared accounts, named to the agent by the variable the plugin declares
describe('a declared agent\u2019s accounts', () => {
  const KEY = '@acme/mock-agents:mock'
  const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: ['auth.json'], secretDirs: [], clearEnv: ['MOCK_API_KEY'], signIn: { in: 'terminal', args: ['login'] }, signedIn: { files: ['auth.json'] } }
  const declare = (account: Record<string, unknown> | null = ACCOUNT, installed = true) =>
    setDeclaredAgents(
      declaredAgentsOf({
        plugins: installed
          ? [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' }, ...(account !== null ? { account } : {}) }] } }]
          : []
      })
    )
  const accounts = (): string => path.join(home, '.astera-agent-accounts', '@acme+mock-agents+mock')
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('adds one under its nickname in a folder of its own, confirmed, and a second of the same name beside it', async () => {
    declare()
    const p = makeAll({ command: async () => null })
    expect(await p.add({ plugin: KEY, label: '회사' })).toEqual({ ok: true, id: 'ext_aaaa0001' })
    expect(await p.add({ plugin: KEY, label: '회사' })).toEqual({ ok: true, id: 'ext_aaaa0002' })
    const dir = path.join(accounts(), '회사')
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
    expect((await fs.stat(`${dir}-2`)).isDirectory()).toBe(true)
    expect(current.reviewers[0]).toEqual({ id: 'ext_aaaa0001', name: '회사', command: '', args: [], plugin: KEY, source: 'detected', env: [{ name: 'MOCK_HOME', secret: false, value: dir }] })
    expect(confirmed).toEqual(['ext_aaaa0001', 'ext_aaaa0002'])
  })

  it('is refused for an agent whose plugin declares no accounts, one asleep, and one the list does not hold', async () => {
    const p = makeAll()
    declare(null)
    expect(await p.add({ plugin: KEY, label: 'x' })).toMatchObject({ ok: false })
    declare(ACCOUNT, false)
    expect(await p.add({ plugin: KEY, label: 'x' })).toEqual({ ok: false, message: { key: 'agentList.orphan.not-installed', params: { plugin: '@acme/mock-agents' } } })
    expect(current.reviewers).toEqual([])
  })

  it('offers the PC folder and a folder left behind once the plugin is back, and says who is signed in by its file', async () => {
    declare()
    await fs.mkdir(path.join(home, '.mock'), { recursive: true })
    await fs.writeFile(path.join(home, '.mock', 'auth.json'), '{"t":1}')
    await fs.mkdir(path.join(accounts(), 'old'), { recursive: true })
    await fs.writeFile(path.join(accounts(), 'old', 'auth.json'), '')
    const p = makeAll({ command: async () => null })
    expect(await p.candidates(false)).toEqual([{ plugin: KEY, dir: null, path: path.join(home, '.mock'), label: 'Mock Agent', loggedIn: true, removed: false }])
    expect(await p.candidates(true)).toEqual([
      { plugin: KEY, dir: null, path: path.join(home, '.mock'), label: 'Mock Agent', loggedIn: true, removed: false },
      { plugin: KEY, dir: path.join(accounts(), 'old'), path: path.join(accounts(), 'old'), label: 'old', loggedIn: false, removed: true }
    ])
    await p.add({ plugin: KEY, label: '예전', dir: path.join(accounts(), 'old') })
    await p.add({ plugin: KEY, label: 'Mock Agent', dir: null })
    expect(current.reviewers.map((r) => [r.name, r.env])).toEqual([
      ['예전', [{ name: 'MOCK_HOME', secret: false, value: path.join(accounts(), 'old') }]],
      ['Mock Agent', undefined]
    ])
    const { states } = await p.signIn()
    expect(states).toEqual({ ext_aaaa0001: { loggedIn: false, who: null }, ext_aaaa0002: { loggedIn: true, who: null } })
  })

  it('takes one out and keeps its folder; the PC login taken out is not offered by itself again', async () => {
    declare()
    await fs.mkdir(path.join(home, '.mock'), { recursive: true })
    const p = makeAll({ command: async () => null })
    await p.add({ plugin: KEY, label: 'work' })
    await p.add({ plugin: KEY, label: 'Mock Agent', dir: null })
    expect(await p.remove('ext_aaaa0001', false)).toEqual({ ok: true, titles: [] })
    expect(await p.remove('ext_aaaa0002', false)).toEqual({ ok: true, titles: [] })
    expect((await fs.stat(path.join(accounts(), 'work'))).isDirectory()).toBe(true)
    expect(dismissed).toEqual(new Set([KEY]))
    expect(await p.candidates(false)).toEqual([])
  })

  it('opens its sign-in tab with the declared words on its own folder, none of what it reads before it, and its plugin key for a badge', async () => {
    declare()
    const p = makeAll({ command: async () => null })
    await p.add({ plugin: KEY, label: 'work' })
    expect(await p.signInTerminal('ext_aaaa0001')).toEqual({
      ok: true, program: 'mock-agent', args: ['login'], env: { MOCK_HOME: path.join(accounts(), 'work'), MOCK_API_KEY: null }, label: 'work', badge: KEY
    })
    expect(await makeAll({ envOf: async () => null }).signInTerminal('ext_aaaa0001')).toEqual({ ok: false, message: { key: 'account.signIn.unconfirmed', params: { agent: 'Mock Agent' } } })
    declare({ ...ACCOUNT, signIn: { in: 'session' } })
    expect(await p.signInTerminal('ext_aaaa0001')).toMatchObject({ ok: false })
    // Gone from the list: it runs nothing
    declare(ACCOUNT, false)
    expect(await p.signInTerminal('ext_aaaa0001')).toMatchObject({ ok: false })
  })

  // A plugin turned off or revoked outside this app a moment ago (the CLI, the catalog) runs nothing from a list main read
  // before it: the Host's list is read again first
  it('reads the list again before it opens a sign-in tab, and opens none for a plugin gone since', async () => {
    declare()
    let reads = 0
    const p = makeAll({ command: async () => null, freshDeclared: async () => void (reads++, declare(ACCOUNT, false)) })
    await p.add({ plugin: KEY, label: 'work' })
    expect(await p.signInTerminal('ext_aaaa0001')).toEqual({ ok: false, message: expect.anything() })
    expect(reads).toBe(1)
  })
})
