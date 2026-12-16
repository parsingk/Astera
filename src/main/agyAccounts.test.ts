import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createAgyAccounts, type AgyAccountsDeps } from './agyAccounts'
import { agyAccountDirOf, agyAccountFields } from '../core/agents/agyAccount'
import { narrowedReviewerSettings, type ExternalReviewer, type ReviewerSettings } from '../core/settings/externalReviewers'

const AGY = path.resolve('/tools/agy')
const pc: ExternalReviewer = { id: 'ext_00000001', name: 'Antigravity', command: AGY, args: ['acp'], preset: 'antigravity', source: 'detected' }
const OC: ExternalReviewer = { id: 'ext_00000002', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode', source: 'detected' }

let home: string
let current: ReviewerSettings
let confirmed: string[]
let ran: { args: string[]; file: string | undefined }[]
/** The email each folder is signed in with; '' is the PC's own. */
let signedIn: Map<string, string>
let users: { agentId: string; title: string }[] | 'unknown'
let changes: number
/** Whether the PC login was taken out of the list before. */
let dismissed: boolean

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-acc-'))
  current = { reviewers: [], reviewBy: null }
  confirmed = []
  ran = []
  signedIn = new Map()
  users = []
  changes = 0
  dismissed = false
})
afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

const make = (o: Partial<AgyAccountsDeps> = {}) => {
  let n = 0
  return createAgyAccounts({
    homedir: home,
    settings: () => structuredClone(current),
    change: async (fn) => {
      const r = fn(structuredClone(current))
      current = narrowedReviewerSettings(r.next)
      confirmed.push(...(r.confirm ?? []))
      return structuredClone(current)
    },
    command: async () => AGY,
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
    hostIgnoresFolders: () => false,
    pcLoginDismissed: { get: () => dismissed, set: async (v) => void (dismissed = v) },
    newId: () => `ext_aaaa000${++n}`,
    onChanged: () => void changes++,
    log: () => undefined,
    ...o
  })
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
    const old = make({ hostIgnoresFolders: () => true })
    const refused = { ok: false, message: { key: 'account.agy.hostOld' } }
    expect(await old.add({ label: 'work' })).toEqual(refused)
    await expect(fs.stat(root())).rejects.toThrow()
    await fs.mkdir(path.join(root(), 'left'), { recursive: true })
    expect(await old.add({ label: 'left', dir: path.join(root(), 'left') })).toEqual(refused)
    expect(current.reviewers).toEqual([])
    expect(await old.add({ label: 'mine', dir: null })).toMatchObject({ ok: true })
    expect(current.reviewers.map((r) => r.name)).toEqual(['mine'])
  })
  it('is refused with no agy on this PC, a full list or a name the settings would drop, and leaves no folder', async () => {
    expect(await make({ command: async () => null }).add({ label: 'a' })).toEqual({ ok: false, message: { key: 'account.agy.notInstalled' } })
    expect(await make().add({ label: 'x'.repeat(41) })).toEqual({ ok: false, message: { key: 'account.agy.nameTooLong', params: { max: 40 } } })
    expect(await make().add({ label: '  ' })).toMatchObject({ ok: false })
    current = { reviewers: Array.from({ length: 10 }, (_, i) => ({ id: `ext_1000000${i}`, name: `C${i}`, command: 'copilot', args: ['--acp'] })), reviewBy: null }
    expect(await make().add({ label: 'a' })).toEqual({ ok: false, message: { key: 'settings.reviewer.limit', params: { max: 10 } } })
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
    expect(dismissed).toBe(false)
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
    expect(await make().signIn()).toEqual({ states: { [pc.id]: { loggedIn: false, email: null }, ext_00000003: { loggedIn: true, email: 'w@example.com' } }, renamed: false })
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
    expect(dismissed).toBe(false)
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

describe('the folders History reads', () => {
  it('are each account’s and each one left under the accounts’ own root, once', async () => {
    const a = path.join(root(), 'a')
    const b = path.join(root(), 'b')
    await fs.mkdir(a, { recursive: true })
    await fs.mkdir(b, { recursive: true })
    const elsewhere = path.join(home, 'elsewhere')
    current = { reviewers: [pc, { ...pc, id: 'ext_00000003', ...agyAccountFields(a) }, { ...pc, id: 'ext_00000004', ...agyAccountFields(elsewhere) }], reviewBy: null }
    expect(make().historyDirs()).toEqual([a, elsewhere, b])
  })
})
