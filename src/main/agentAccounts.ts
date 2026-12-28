// The app's side of an agent's accounts, every terminal agent's but OpenCode's (agy accounts design, 2026-12-16): adding
// one under a nickname, who is signed in to each, taking one out, and importing the PC login's settings, as accounts.* does
// for Claude and Codex. An account is a registration whose agent runs on a folder of its own (core/agents/agentAccount.ts).
// Signing in is the person's own step in a session's terminal; nothing here reads a sign-in, and `agy logout` runs only for
// the PC's own.
import { execFile } from 'node:child_process'
import { existsSync, promises as fs, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { slugify, uniqueDir } from '../core/accounts/registry'
import { syncAgySettings, syncHomeSettings } from '../core/accounts/settingsSync'
import { resolveAgentCommand } from '../core/acp/spawn'
import { ACCOUNT_PRESETS, ACCOUNT_ROOT, accountDirOf, accountFields, isAccountPreset, isPcLogin, namedBySignIn, nameOfSignIn, type AccountPreset } from '../core/agents/agentAccount'
import { AGY_LOGIN_MIN_VERSION, AGY_SIGN_IN_DIR, agyDirFlag, agyEmailOf, isAgySignInFile } from '../core/agents/agyAccount'
import { copilotLoginOf } from '../core/agents/copilotSignIn'
import { DETECTED_NAME } from '../core/agents/detect'
import { dshTuiBeside } from '../core/agents/dshTui'
import { HERMES_PROFILE_PREFIX, hermesProfileName, hermesRootOf, isAsteraProfile } from '../core/agents/hermesHome'
import { HOME_AGENTS, HOME_PRESETS, type HomePreset } from '../core/agents/homeAgents'
import { homeOf, homeSignInOf } from '../core/agents/homeSignIn'
import { canonicalOf } from '../core/agents/trustView'
import { comparablePath } from '../core/files/tree'
import type { Message } from '../core/i18n'
import { AGENT_SHELL_ENV, MANAGED_ENV_KEYS } from '../core/sessions/cliEnvKeys'
import { atLeast } from '../core/sessions/versionCompare'
import {
  MAX_EXTERNAL_REVIEWERS, MAX_REVIEWER_NAME, newExternalReviewerId, presetOf, REVIEWER_PRESETS, type ExternalReviewer, type ReviewerSettings
} from '../core/settings/externalReviewers'
import type { AgentAccountInput, AgentCandidate, AgentSignIn } from '../core/types'
import { declaredAgentOf, declaredAgents, declaredRefusal, declaredStartOf, type DeclaredAgent } from '../core/agents/declared'
import { declaredAccountFields, declaredAccountRoot, declaredSignedIn } from '../core/agents/declaredAccount'
import { declaredCommandOf } from '../core/agents/declaredStart'
import { DECLARED_AGENT_KEY } from '../core/agents/declaredKey'

/** A declared agent's key (`<plugin id>:<agent id>`), by which its PC login is remembered as taken out. */
type DeclaredKey = string

type Env = Record<string, string | undefined>
type Answer = { ok: true } | { ok: false; message: Message }
/** The agents whose account signs in from a terminal tab of its own, which says whose it is: DeepSeek's and Hermes's, or a
 *  declared agent's by its plugin key (provider plugin SDK D2). */
export type SignInTerminalAgent = 'deepseek-harness' | 'hermes' | (string & {})
export interface AgentRun { code: number | null; out: string; err: string }

export interface AgentAccountStore {
  /** `warning`: the account is there, and its settings could not be copied. */
  add(input: AgentAccountInput): Promise<{ ok: true; id: string; warning?: Message } | { ok: false; message: Message }>
  /** The sign-ins no account in the list has: each agent's PC login and, with `withRemoved`, what a person took out before. */
  candidates(withRemoved: boolean): Promise<AgentCandidate[]>
  /** Who is signed in to each account. An account missing from `states` could not be asked. `renamed`: an account took who
   *  is signed in for a name, so the list has to be read again. */
  signIn(): Promise<{ states: Record<string, AgentSignIn>; renamed: boolean }>
  /** Takes an account out of the list, signed out first when `logout`; its folder stays. Refused while a session runs on it,
   *  or with `logout` on any registration of the same sign-in (`titles`: theirs, empty when the Host could not say), and
   *  then nothing is signed out either. `logoutFailed`: it is out of the list, and still signed in. */
  remove(id: string, logout: boolean): Promise<{ ok: boolean; titles: string[]; logoutFailed?: Message }>
  syncSettings(id: string): Promise<{ ok: boolean; message?: Message }>
  /** What a DeepSeek or Hermes account's sign-in tab runs (`dsh web`, `hermes model`, as Orca does): its confirmed program
   *  and the word after it, the variables over the app's (its own folder, and none of the PC's variables of that agent,
   *  null; nothing for the PC's own; for Hermes none of Astera's session either, and the mark of an agent's shell), its name
   *  and whose it is. Refused for another agent's account, and for one the person has not confirmed, which runs nothing. */
  signInTerminal(id: string): Promise<
    | { ok: true; program: string; args: string[]; env: Record<string, string | null>; label: string; badge: SignInTerminalAgent }
    | { ok: false; message: Message }
  >
  /** The accounts' own folders, whose conversations History lists: each registered one's and each left under its root. */
  accountDirs(): Record<AccountPreset, string[]>
}

export interface AgentAccountsDeps {
  homedir: string
  settings(): ReviewerSettings
  /** One change of the saved registrations, read and written with no other between; `confirm`: the ids the person added. */
  change(fn: (s: ReviewerSettings) => { next: ReviewerSettings; confirm?: string[] }): Promise<ReviewerSettings>
  /** Where an agent's program is on this PC, or null. */
  command(preset: AccountPreset): Promise<string | null>
  version(command: string): Promise<string | null>
  /** The environment a registration's agent runs with, through the launch gate; null when the gate refuses it. */
  envOf(r: ExternalReviewer): Promise<Env | null>
  /** The environment of an agent no registration is for. */
  baseEnv(): Env
  run(command: string, args: string[], env: Env): Promise<AgentRun>
  /** Who runs on which registration now; 'unknown' when the Host did not answer. */
  users(): Promise<ReadonlyArray<{ agentId: string; title: string }> | 'unknown'>
  /** Whether the attached Host is an older one that could not run the account: one on its own folder, or the PC's login. */
  hostCannot(preset: AccountPreset, ownFolder: boolean, before: number): boolean
  /** Whether the person took an agent's PC login out of the list, so it is not offered by itself again. A folder left under
   *  the accounts' root needs no such record: it is there because it was an account (core/accounts/suggest.ts). */
  pcLoginDismissed: { get(kind: AccountPreset | DeclaredKey): boolean; set(kind: AccountPreset | DeclaredKey, v: boolean): Promise<void> }
  newId?: () => string
  /** The accounts changed: History has other folders to read. */
  onChanged(): void
  log(m: string): void
  /** Reads the Host's list of declared agents into this process's again, before a declared agent's sign-in tab runs its
   *  program, so a plugin turned off or revoked outside this app a moment ago runs nothing (it leaves the list as it was
   *  when the Host cannot answer). Absent: the list main holds. */
  freshDeclared?(): Promise<void>
}

/** What is an agent's own about its accounts. */
interface AccountKind {
  /** The folder its PC login is in. */
  pcDir(): string
  /** Whether it was ever used on this PC, when who is signed in is not known. */
  pcUsed(): boolean
  /** Who is signed in to the folder `dir` (null: the PC login). Null when that is not known. */
  signInOf(command: string, dir: string | null, env: Env): Promise<AgentSignIn | null>
  /** Absent: Astera signs nobody out of it. */
  signOut?(r: ExternalReviewer, dir: string | null): Promise<Answer>
  /** Copies the PC login's settings into an account's folder; false when there was nothing to copy. */
  syncSettings(from: string, to: string): Promise<boolean>
}

const RUN_TIMEOUT_MS = 15_000

const raw = (detail: string): { ok: false; message: Message } => ({ ok: false, message: { key: 'account.error.raw', params: { detail } } })
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Runs an agent's program and answers what it printed; a run that could not start or took too long answers `code: null`. */
export async function runAgent(command: string, args: string[], env: Env): Promise<AgentRun> {
  const r = await resolveAgentCommand({ command, args }, process.platform)
  if (!r.ok) return { code: null, out: '', err: r.error }
  return new Promise((resolve) => {
    const child = execFile(r.file, r.args, { env: env as NodeJS.ProcessEnv, windowsHide: true, timeout: RUN_TIMEOUT_MS, encoding: 'utf8' }, (e, out, err) =>
      resolve({ code: e === null ? 0 : typeof e.code === 'number' ? e.code : null, out, err: err || (e !== null && typeof e.code !== 'number' ? e.message : '') })
    )
    child.stdin?.end()
  })
}

/** What agentAccounts.add is given, as the renderer sends it. */
export function agentAccountInputOf(v: unknown): AgentAccountInput {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  // A declared agent's (provider plugin SDK D2)
  if (o.plugin !== undefined) {
    if (typeof o.plugin !== 'string' || !DECLARED_AGENT_KEY.test(o.plugin) || typeof o.label !== 'string' || !(o.dir === undefined || o.dir === null || typeof o.dir === 'string'))
      throw new Error('INVALID_AGENT_ACCOUNT: an account of a declared agent is { plugin, label, dir? }')
    return { plugin: o.plugin, label: o.label, ...(o.dir !== undefined ? { dir: o.dir } : {}) }
  }
  const preset = ACCOUNT_PRESETS.find((p) => p === o.preset)
  if (preset === undefined || typeof o.label !== 'string' || !(o.dir === undefined || o.dir === null || typeof o.dir === 'string'))
    throw new Error('INVALID_AGENT_ACCOUNT: an account is { preset, label, dir?, copySettings? }')
  return { preset, label: o.label, ...(o.dir !== undefined ? { dir: o.dir } : {}), ...(o.copySettings === true ? { copySettings: true } : {}) }
}

function antigravityKind(d: AgentAccountsDeps): AccountKind {
  const pcDir = path.join(d.homedir, '.gemini')
  /** An agy without `login` would take the word for a prompt, so one whose version is older or not known is not run. */
  const signInOf: AccountKind['signInOf'] = async (command, dir, env) => {
    const version = await d.version(command)
    if (version === null || !atLeast(version, AGY_LOGIN_MIN_VERSION)) return null
    const r = await d.run(command, [...(dir !== null ? [agyDirFlag(dir)] : []), 'login', '--status'], env)
    if (r.code === null) return null
    return { loggedIn: r.code === 0, who: r.code === 0 ? agyEmailOf(r.out) : null }
  }
  return {
    pcDir: () => pcDir,
    pcUsed: () => existsSync(path.join(pcDir, AGY_SIGN_IN_DIR)),
    signInOf,
    syncSettings: syncAgySettings,
    async signOut(r, dir) {
      const env = await d.envOf(r)
      if (dir !== null) {
        const at = path.join(dir, AGY_SIGN_IN_DIR)
        const files = await fs.readdir(at).catch(() => [] as string[]) // no folder yet: nobody signed in
        await Promise.all(files.filter(isAgySignInFile).map((f) => fs.rm(path.join(at, f), { force: true })))
        const still = env !== null && (await signInOf(r.command, dir, env))?.loggedIn === true
        return still ? { ok: false, message: { key: 'account.error.logoutFailed' } } : { ok: true }
      }
      const version = await d.version(r.command)
      if (env === null || version === null || !atLeast(version, AGY_LOGIN_MIN_VERSION)) return { ok: false, message: { key: 'account.error.logoutFailed' } }
      const ran = await d.run(r.command, ['logout'], env)
      if (ran.code === 0) return { ok: true }
      const detail = (ran.err || ran.out).trim()
      return detail === '' ? { ok: false, message: { key: 'account.error.logoutFailed' } } : raw(detail)
    }
  }
}

/** An agent whose folder says whether it is signed in (homeAgents.ts). Nobody is signed out of one: Copilot's token is in
 *  the operating system's store under its GitHub user, shared by every folder signed in as them, and what the others' own
 *  `/logout` does besides is theirs to know. That is left to it, in a session of the account. */
function homeKind(d: AgentAccountsDeps, preset: HomePreset): AccountKind {
  const pcDir = (): string => homeOf(preset, d.baseEnv(), d.homedir)
  return {
    pcDir,
    pcUsed: () => existsSync(pcDir()),
    async signInOf(_command, dir) {
      const who = preset === 'copilot' ? await copilotLoginOf(dir ?? pcDir()) : null
      const loggedIn = preset === 'copilot' ? who !== null : await homeSignInOf(preset, dir ?? pcDir())
      // The PC's own also runs on a key or a token of the environment, or the GitHub CLI's user, which its folder does not say
      return loggedIn === null || (!loggedIn && dir === null) ? null : { loggedIn, who }
    },
    syncSettings: (from, to) => syncHomeSettings(preset, from, to)
  }
}

export function createAgentAccounts(d: AgentAccountsDeps): AgentAccountStore {
  const newId = d.newId ?? newExternalReviewerId
  const kinds = { antigravity: antigravityKind(d), ...Object.fromEntries(HOME_PRESETS.map((p) => [p, homeKind(d, p)])) } as Record<AccountPreset, AccountKind>
  // A Hermes account is a profile in the root of the Hermes this PC runs (hermesHome.ts), the others' a folder in the home one
  const rootOf = (preset: AccountPreset): string =>
    preset === 'hermes' ? path.join(hermesRootOf(d.baseEnv(), d.homedir, process.platform), 'profiles') : path.join(d.homedir, ACCOUNT_ROOT[preset])
  const presetOfAccount = (r: ExternalReviewer): AccountPreset | null => {
    const preset = presetOf(r)
    return isAccountPreset(preset) ? preset : null
  }
  const accountOf = (id: string): { r: ExternalReviewer; preset: AccountPreset } => {
    const r = d.settings().reviewers.find((x) => x.id === id)
    const preset = r === undefined ? null : presetOfAccount(r)
    if (r === undefined || preset === null) throw new Error(`no agent account has the id ${id}`)
    return { r, preset }
  }
  const hasDir = (s: ReviewerSettings, preset: AccountPreset, dir: string): ExternalReviewer | undefined =>
    s.reviewers.find((r) => {
      const own = presetOf(r) === preset ? accountDirOf(r) : null
      return own !== null && comparablePath(own) === comparablePath(dir)
    })
  /** The registration on an agent's PC login: the one in the list, else one an older version hid. */
  const pcLoginIn = (s: ReviewerSettings, preset: AccountPreset): ExternalReviewer | undefined => {
    const all = s.reviewers.filter((r) => presetOf(r) === preset && isPcLogin(r))
    return all.find((r) => r.hidden !== true) ?? all[0]
  }
  const sameSignIn = (a: ExternalReviewer, b: ExternalReviewer): boolean => {
    const [x, y] = [accountDirOf(a), accountDirOf(b)]
    return presetOf(a) === presetOf(b) && (x === null || y === null ? x === y : comparablePath(x) === comparablePath(y))
  }
  const foldersLeft = (preset: AccountPreset): string[] => {
    const root = rootOf(preset)
    try {
      // Every other profile of a Hermes root is the person's own
      return readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && (preset !== 'hermes' || isAsteraProfile(e.name)))
        .map((e) => path.join(root, e.name))
    } catch {
      return [] // no account folder yet
    }
  }

  const readSignIn = async (): Promise<{ states: Record<string, AgentSignIn>; renamed: boolean }> => {
    const states: Record<string, AgentSignIn> = {}
    const accounts = d.settings().reviewers.flatMap((r) => {
      const preset = r.hidden === true ? null : presetOfAccount(r)
      return preset === null ? [] : [{ r, preset }]
    })
    const answers = await Promise.all(
      accounts.map(async ({ r, preset }) => {
        try {
          const env = await d.envOf(r)
          return env === null ? null : await kinds[preset].signInOf(r.command, accountDirOf(r), env)
        } catch (e) {
          d.log(`agent accounts: ${r.id} could not be asked who is signed in (${messageOf(e)})`)
          return null
        }
      })
    )
    accounts.forEach(({ r }, i) => {
      const a = answers[i]
      if (a !== null) states[r.id] = a
    })
    // A declared agent's account is signed in by the file its plugin names (provider plugin SDK D2)
    for (const r of d.settings().reviewers) {
      const a = r.hidden === true || r.plugin === undefined ? undefined : declaredAgentOf(r.plugin)
      if (a?.account === undefined || (await d.envOf(r).catch(() => null)) === null) continue
      const answer = declaredSignInOf(a, accountDirOf(r))
      if (answer !== null) states[r.id] = answer
    }
    const who = new Map(Object.entries(states).flatMap(([id, s]) => (s.who !== null ? [[id, s.who] as const] : [])))
    const before = d.settings()
    if (namedBySignIn(before, who) === before) return { states, renamed: false }
    await d.change((s) => ({ next: namedBySignIn(s, who) }))
    return { states, renamed: true }
  }
  let reading: ReturnType<typeof readSignIn> | null = null

  /** A record that cannot be written undoes nothing: the list is saved already, and the PC login is at worst offered again. */
  const keepDismissed = async (preset: AccountPreset | DeclaredKey, v: boolean): Promise<void> => {
    if (d.pcLoginDismissed.get(preset) === v) return
    await d.pcLoginDismissed.set(preset, v).catch((e) => d.log(`agent accounts: whether the PC login was taken out could not be saved (${messageOf(e)})`))
  }

  // One at a time: two adds of one nickname would find the same folder free
  let adding: Promise<unknown> = Promise.resolve()

  const add = async (input: Extract<AgentAccountInput, { preset: AccountPreset }>): Promise<{ ok: true; id: string; warning?: Message } | { ok: false; message: Message }> => {
    const { preset } = input
    const agent = DETECTED_NAME[preset]
    const name = input.label.trim()
    if (name === '') return raw('an account needs a name')
    if (name.length > MAX_REVIEWER_NAME) return { ok: false, message: { key: 'account.agent.nameTooLong', params: { max: MAX_REVIEWER_NAME } } }
    const inList = (s: ReviewerSettings): ExternalReviewer | undefined =>
      input.dir === undefined ? undefined : input.dir === null ? pcLoginIn(s, preset) : hasDir(s, preset, input.dir)
    // Refused here, where every account of its own begins, so no session, Job or CLI start can run one on the wrong sign-in
    const { reviewers } = d.settings()
    const there = inList(d.settings())
    if (d.hostCannot(preset, input.dir !== null, there === undefined ? reviewers.length : reviewers.findIndex((r) => r.id === there.id)))
      return { ok: false, message: { key: 'account.agent.hostOld', params: { agent } } }
    const command = await d.command(preset)
    if (command === null) return { ok: false, message: { key: 'account.agent.notInstalled', params: { agent } } }

    const now = d.settings()
    const known = inList(now)
    if (known === undefined && now.reviewers.length >= MAX_EXTERNAL_REVIEWERS)
      return { ok: false, message: { key: 'settings.reviewer.limit', params: { max: MAX_EXTERNAL_REVIEWERS } } }

    let dir = input.dir ?? null
    if (dir !== null && known === undefined) {
      const given = comparablePath(dir)
      if (!foldersLeft(preset).some((f) => comparablePath(f) === given)) return raw(`not an account folder of ${agent}: ${dir}`)
    }
    const fresh = input.dir === undefined
    if (fresh) {
      const root = rootOf(preset)
      // A name `hermes profile delete` keeps for good (profiles/.deleted/<name>): Hermes refuses a profile of it after
      const retired = preset === 'hermes' ? (n: string) => existsSync(path.join(root, '.deleted', n)) : undefined
      dir = await uniqueDir(root, preset === 'hermes' ? hermesProfileName(name) : slugify(name), retired)
      await fs.mkdir(dir, { recursive: true })
    }

    let id = ''
    try {
      const saved = await d.change((s) => {
        const old = dir === null ? pcLoginIn(s, preset) : hasDir(s, preset, dir)
        id = old?.id ?? newId()
        const own = dir !== null ? accountFields(preset, dir) : { args: [...(REVIEWER_PRESETS.find((p) => p.key === preset)?.args ?? [])] }
        // DeepSeek's terminal program, beside its dsh, is confirmed with the rest (dshTui.ts); the search keeps it after
        const terminal = preset === 'deepseek-harness' ? dshTuiBeside(command, process.platform, existsSync) : null
        const r: ExternalReviewer = { id, name, command, preset, source: 'detected', ...own, ...(terminal !== null ? { terminal } : {}) }
        if (old === undefined) return { next: { ...s, reviewers: [...s.reviewers, r] }, confirm: [id] }
        // The person picked this sign-in, which is no confirm of a command line or variables written by hand since
        const { hidden: _hidden, ...shown } = old
        return { next: { ...s, reviewers: s.reviewers.map((x) => (x.id === id ? { ...shown, name } : x)) }, confirm: canonicalOf(old) === canonicalOf(r) ? [id] : [] }
      })
      if (!saved.reviewers.some((r) => r.id === id)) throw new Error('the account could not be saved')
    } catch (e) {
      if (fresh && dir !== null) await fs.rmdir(dir).catch(() => undefined)
      return raw(messageOf(e))
    }
    if (dir === null) await keepDismissed(preset, false)
    d.onChanged()
    if (fresh && dir !== null && input.copySettings === true) {
      try {
        await kinds[preset].syncSettings(kinds[preset].pcDir(), dir)
      } catch (e) {
        return { ok: true, id, warning: { key: 'account.add.syncFailed', params: { detail: messageOf(e) } } }
      }
    }
    return { ok: true, id }
  }

  const candidatesOf = async (preset: AccountPreset, withRemoved: boolean): Promise<AgentCandidate[]> => {
    const command = await d.command(preset)
    if (command === null) return []
    const kind = kinds[preset]
    const s = d.settings()
    const out: AgentCandidate[] = []
    const ask = async (dir: string | null): Promise<AgentSignIn | null> => {
      try {
        const own = dir === null ? [] : (accountFields(preset, dir).env ?? []).map((v) => [v.name, v.secret ? '' : v.value])
        return await kind.signInOf(command, dir, { ...d.baseEnv(), ...Object.fromEntries(own) })
      } catch {
        return null
      }
    }
    const pc = pcLoginIn(s, preset)
    const removed = pc?.hidden === true || d.pcLoginDismissed.get(preset)
    if ((pc === undefined || pc.hidden === true) && (withRemoved || !removed)) {
      const a = await ask(null)
      if (a?.who != null || kind.pcUsed())
        out.push({ preset, dir: null, path: kind.pcDir(), label: a?.who != null ? nameOfSignIn(a.who) : DETECTED_NAME[preset], loggedIn: a?.loggedIn ?? null, removed })
    }
    if (!withRemoved) return out
    const left = foldersLeft(preset).filter((dir) => hasDir(s, preset, dir) === undefined)
    const asked = await Promise.all(left.map(ask))
    const labelOf = (dir: string): string => (preset === 'hermes' ? path.basename(dir).slice(HERMES_PROFILE_PREFIX.length) : path.basename(dir))
    left.forEach((dir, i) => out.push({ preset, dir, path: dir, label: labelOf(dir), loggedIn: asked[i]?.loggedIn ?? null, removed: true }))
    return out
  }

  // A declared agent's accounts (provider plugin SDK D2): folders under its root of declared accounts in the home folder,
  // its PC folder where its plugin names one, signed in by the files its plugin names. Nobody is signed out of one
  const homePath = (rel: string): string => path.join(d.homedir, ...rel.split('/'))
  const declaredPcDir = (a: DeclaredAgent): string | null => (a.account?.pcDir === undefined ? null : homePath(a.account.pcDir))
  const sizeIn = (dir: string) => (file: string): number | null => {
    try {
      return statSync(path.join(dir, ...file.split('/'))).size
    } catch {
      return null
    }
  }
  /** Who is signed in to the folder `dir` (null: the PC's own); null when that is not known. The PC's own may also run on a
   *  key of the environment, which its folder does not say. */
  const declaredSignInOf = (a: DeclaredAgent, dir: string | null): AgentSignIn | null => {
    const at = dir ?? declaredPcDir(a)
    const loggedIn = at === null ? null : declaredSignedIn(a, sizeIn(at))
    return loggedIn === null || (!loggedIn && dir === null) ? null : { loggedIn, who: null }
  }
  const declaredFoldersLeft = (a: DeclaredAgent): string[] => {
    const root = homePath(declaredAccountRoot(a))
    try {
      return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name))
    } catch {
      return [] // no account folder yet
    }
  }
  const declaredPcLoginIn = (s: ReviewerSettings, key: string): ExternalReviewer | undefined => {
    const all = s.reviewers.filter((r) => r.plugin === key && isPcLogin(r))
    return all.find((r) => r.hidden !== true) ?? all[0]
  }
  const declaredHasDir = (s: ReviewerSettings, key: string, dir: string): ExternalReviewer | undefined =>
    s.reviewers.find((r) => {
      const own = r.plugin === key ? accountDirOf(r) : null
      return own !== null && comparablePath(own) === comparablePath(dir)
    })

  const addDeclared = async (input: Extract<AgentAccountInput, { plugin: string }>): Promise<{ ok: true; id: string } | { ok: false; message: Message }> => {
    const key = input.plugin
    const refused = declaredRefusal(key)
    if (refused !== null) return { ok: false, message: refused }
    const a = declaredAgentOf(key) as DeclaredAgent
    if (a.account === undefined) return raw(`${a.name} has no accounts of its own: it runs on this PC's sign-in`)
    const name = input.label.trim()
    if (name === '') return raw('an account needs a name')
    if (name.length > MAX_REVIEWER_NAME) return { ok: false, message: { key: 'account.agent.nameTooLong', params: { max: MAX_REVIEWER_NAME } } }
    const inList = (s: ReviewerSettings): ExternalReviewer | undefined =>
      input.dir === undefined ? undefined : input.dir === null ? declaredPcLoginIn(s, key) : declaredHasDir(s, key, input.dir)
    const now = d.settings()
    const known = inList(now)
    if (known === undefined && now.reviewers.length >= MAX_EXTERNAL_REVIEWERS)
      return { ok: false, message: { key: 'settings.reviewer.limit', params: { max: MAX_EXTERNAL_REVIEWERS } } }
    let dir = input.dir ?? null
    if (dir !== null && known === undefined) {
      const given = comparablePath(dir)
      if (!declaredFoldersLeft(a).some((f) => comparablePath(f) === given)) return raw(`not an account folder of ${a.name}: ${dir}`)
    }
    const fresh = input.dir === undefined
    if (fresh) {
      dir = await uniqueDir(homePath(declaredAccountRoot(a)), slugify(name))
      await fs.mkdir(dir, { recursive: true })
    }
    let id = ''
    try {
      const saved = await d.change((s) => {
        const old = dir === null ? declaredPcLoginIn(s, key) : declaredHasDir(s, key, dir)
        id = old?.id ?? newId()
        const r: ExternalReviewer = { id, name, command: '', args: [], plugin: key, source: 'detected', ...(dir !== null ? declaredAccountFields(a, dir) : {}) }
        if (old === undefined) return { next: { ...s, reviewers: [...s.reviewers, r] }, confirm: [id] }
        const { hidden: _hidden, ...shown } = old
        return { next: { ...s, reviewers: s.reviewers.map((x) => (x.id === id ? { ...shown, name } : x)) }, confirm: canonicalOf(old) === canonicalOf(r) ? [id] : [] }
      })
      if (!saved.reviewers.some((r) => r.id === id)) throw new Error('the account could not be saved')
    } catch (e) {
      if (fresh && dir !== null) await fs.rmdir(dir).catch(() => undefined)
      return raw(messageOf(e))
    }
    if (dir === null) await keepDismissed(key, false)
    d.onChanged()
    return { ok: true, id }
  }

  const declaredCandidatesOf = (a: DeclaredAgent, withRemoved: boolean): AgentCandidate[] => {
    if (a.account === undefined || a.dormant !== null) return []
    const s = d.settings()
    const out: AgentCandidate[] = []
    const pcDir = declaredPcDir(a)
    const pc = declaredPcLoginIn(s, a.key)
    const removed = pc?.hidden === true || d.pcLoginDismissed.get(a.key)
    if (pcDir !== null && existsSync(pcDir) && (pc === undefined || pc.hidden === true) && (withRemoved || !removed))
      out.push({ plugin: a.key, dir: null, path: pcDir, label: a.name, loggedIn: declaredSignInOf(a, null)?.loggedIn ?? null, removed })
    if (!withRemoved) return out
    for (const dir of declaredFoldersLeft(a).filter((f) => declaredHasDir(s, a.key, f) === undefined))
      out.push({ plugin: a.key, dir, path: dir, label: path.basename(dir), loggedIn: declaredSignInOf(a, dir)?.loggedIn ?? null, removed: true })
    return out
  }

  /** Takes a declared agent's registration out, its plugin there or not; its folder stays. */
  const removeDeclared = async (r: ExternalReviewer): Promise<{ ok: boolean; titles: string[] }> => {
    const users = await d.users()
    if (users === 'unknown') return { ok: false, titles: [] }
    const titles = users.filter((u) => u.agentId === r.id).map((u) => u.title)
    if (titles.length > 0) return { ok: false, titles }
    const pc = isPcLogin(r)
    const saved = await d.change((s) => ({ next: { ...s, reviewers: s.reviewers.filter((x) => x.id !== r.id), reviewBy: s.reviewBy === r.id ? null : s.reviewBy } }))
    if (pc && r.plugin !== undefined && declaredPcLoginIn(saved, r.plugin) === undefined) await keepDismissed(r.plugin, true)
    d.onChanged()
    return { ok: true, titles: [] }
  }

  /** A declared account's sign-in tab: the program its plugin declares and the words of its `signIn`, on its own folder
   *  without what the agent reads before it; refused unless the plugin signs it in from a terminal now. */
  const declaredSignInTerminal = async (r: ExternalReviewer): Promise<Awaited<ReturnType<AgentAccountStore['signInTerminal']>>> => {
    await d.freshDeclared?.()
    const side = r.plugin !== undefined && declaredAgentOf(r.plugin)?.acp !== undefined ? 'acp' : 'terminal'
    const start = declaredStartOf(r, side)
    if (!start.ok) return raw(start.error)
    const a = start.agent
    const signIn = a.account?.signIn
    if (signIn?.in !== 'terminal') return raw(`${r.name} does not sign in from a terminal tab`)
    if ((await d.envOf(r)) === null) return { ok: false, message: { key: 'account.signIn.unconfirmed', params: { agent: a.name } } }
    const line = declaredCommandOf(a, side, process.platform)
    const env: Record<string, string | null> = { ...line.env }
    const dir = accountDirOf(r)
    if (dir !== null) {
      for (const name of (a.account as NonNullable<DeclaredAgent['account']>).clearEnv) env[name] = null
      env[(a.account as NonNullable<DeclaredAgent['account']>).homeEnv] = dir
    }
    return { ok: true, program: line.command, args: [...(a.script !== undefined ? [line.args[0]] : []), ...signIn.args], env, label: r.name, badge: a.key }
  }

  return {
    add: (input) => {
      const run = adding.then(() => ('plugin' in input ? addDeclared(input) : add(input)))
      adding = run.catch(() => undefined)
      return run
    },

    async candidates(withRemoved) {
      const each = await Promise.all(ACCOUNT_PRESETS.map((preset) => candidatesOf(preset, withRemoved)))
      return [...each.flat(), ...declaredAgents().agents.flatMap((a) => declaredCandidatesOf(a, withRemoved))]
    },

    signIn() {
      if (reading === null) reading = readSignIn().finally(() => { reading = null })
      return reading
    },

    async remove(id, logout) {
      const declared = d.settings().reviewers.find((x) => x.id === id && x.plugin !== undefined)
      if (declared !== undefined) return removeDeclared(declared)
      const { r, preset } = accountOf(id)
      const signOut = logout ? kinds[preset].signOut : undefined
      const users = await d.users()
      if (users === 'unknown') return { ok: false, titles: [] }
      const ids = new Set(signOut !== undefined ? d.settings().reviewers.filter((x) => sameSignIn(x, r)).map((x) => x.id) : [id])
      const titles = users.filter((u) => ids.has(u.agentId)).map((u) => u.title)
      if (titles.length > 0) return { ok: false, titles }
      const out: Answer = signOut === undefined ? { ok: true } : await signOut(r, accountDirOf(r)).catch((e) => raw(messageOf(e)))
      const saved = await d.change((s) => ({ next: { ...s, reviewers: s.reviewers.filter((x) => x.id !== id), reviewBy: s.reviewBy === id ? null : s.reviewBy } }))
      if (isPcLogin(r) && pcLoginIn(saved, preset) === undefined) await keepDismissed(preset, true)
      d.onChanged()
      return { ok: true, titles: [], ...(out.ok ? {} : { logoutFailed: out.message }) }
    },

    async signInTerminal(id) {
      const declared = d.settings().reviewers.find((x) => x.id === id && x.plugin !== undefined)
      if (declared !== undefined) return declaredSignInTerminal(declared)
      const { r, preset } = accountOf(id)
      if (preset !== 'deepseek-harness' && preset !== 'hermes') return raw(`${r.name} does not sign in from a terminal tab`)
      if ((await d.envOf(r)) === null) return { ok: false, message: { key: 'account.signIn.unconfirmed', params: { agent: DETECTED_NAME[preset] } } }
      const dir = accountDirOf(r)
      const home = HOME_AGENTS[preset]
      const env: Record<string, string | null> = {}
      // Hermes's shell is handed none of Astera's session, here as in its chats and terminals (spec 2026-12-19)
      if (preset === 'hermes') {
        for (const name of MANAGED_ENV_KEYS) env[name] = null
        env[AGENT_SHELL_ENV] = '1'
      }
      if (dir !== null) {
        for (const name of Object.keys(process.env)) if (home.before?.(name) === true) env[name] = null
        env[home.env] = dir
      }
      return { ok: true, program: r.command, args: [preset === 'hermes' ? 'model' : 'web'], env, label: r.name, badge: preset }
    },

    async syncSettings(id) {
      const { r, preset } = accountOf(id)
      const dir = accountDirOf(r)
      if (dir === null) return { ok: false, message: { key: 'account.sync.isDefaultSource' } }
      try {
        return (await kinds[preset].syncSettings(kinds[preset].pcDir(), dir)) ? { ok: true } : { ok: true, message: { key: 'account.sync.nothingToCopy' } }
      } catch (e) {
        return raw(messageOf(e))
      }
    },

    accountDirs() {
      const s = d.settings()
      const dirsOf = (preset: AccountPreset): string[] => {
        const seen = new Set<string>()
        const own = s.reviewers.flatMap((r) => (presetOf(r) === preset ? (accountDirOf(r) ?? []) : []))
        return [...own, ...foldersLeft(preset)].filter((dir) => {
          const key = comparablePath(dir)
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
      }
      return Object.fromEntries(ACCOUNT_PRESETS.map((p) => [p, dirsOf(p)])) as Record<AccountPreset, string[]>
    }
  }
}
