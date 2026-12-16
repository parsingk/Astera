// The app's side of Antigravity accounts (agy accounts design, 2026-12-16): adding one under a nickname, who is signed in
// to each, taking one out, and importing the PC login's settings, as accounts.* does for Claude and Codex. An account is a
// registration whose agy runs on a folder of its own (core/agents/agyAccount.ts). Signing in is the person's own step in a
// session's terminal; nothing here reads a sign-in, and `agy logout` runs only for the PC's own.
import { execFile } from 'node:child_process'
import { existsSync, promises as fs, readdirSync } from 'node:fs'
import path from 'node:path'
import { slugify, uniqueDir } from '../core/accounts/registry'
import { syncAgySettings } from '../core/accounts/settingsSync'
import { resolveAgentCommand } from '../core/acp/spawn'
import {
  AGY_ACCOUNTS_ROOT, AGY_LOGIN_MIN_VERSION, AGY_SIGN_IN_DIR, agyAccountDirOf, agyAccountFields, agyDirFlag, agyEmailOf, agyNameOfEmail, isAgySignInFile,
  isPcLogin, namedByEmail
} from '../core/agents/agyAccount'
import { DETECTED_NAME } from '../core/agents/detect'
import { canonicalOf } from '../core/agents/trustView'
import { comparablePath } from '../core/files/tree'
import type { Message } from '../core/i18n'
import { atLeast } from '../core/sessions/versionCompare'
import {
  MAX_EXTERNAL_REVIEWERS, MAX_REVIEWER_NAME, newExternalReviewerId, presetOf, type ExternalReviewer, type ReviewerSettings
} from '../core/settings/externalReviewers'
import type { AgyAccountInput, AgyCandidate, AgySignIn } from '../core/types'

type Env = Record<string, string | undefined>
type Answer = { ok: true } | { ok: false; message: Message }
export interface AgyRun { code: number | null; out: string; err: string }

export interface AgyAccountsPort {
  /** `warning`: the account is there, and its settings could not be copied. */
  add(input: AgyAccountInput): Promise<{ ok: true; id: string; warning?: Message } | { ok: false; message: Message }>
  /** The sign-ins on this PC no account has: agy's own, and an account folder left on the disk. `withRemoved`: those a
   *  person took out of the list too, which the app never offers by itself. */
  candidates(withRemoved: boolean): Promise<AgyCandidate[]>
  /** Who is signed in to each account. An account missing from `states` could not be asked. `renamed`: an account took its
   *  email for a name, so the list has to be read again. */
  signIn(): Promise<{ states: Record<string, AgySignIn>; renamed: boolean }>
  /** Takes an account out of the list, signed out first when `logout`; its folder stays. Refused while a session runs on it,
   *  or with `logout` on any registration of the same sign-in (`titles`: theirs, empty when the Host could not say), and
   *  then nothing is signed out either. `logoutFailed`: it is out of the list, and still signed in. */
  remove(id: string, logout: boolean): Promise<{ ok: boolean; titles: string[]; logoutFailed?: Message }>
  syncSettings(id: string): Promise<{ ok: boolean; message?: Message }>
  /** The accounts' own folders, whose conversations History lists: each registered one's and each left under the root. */
  historyDirs(): string[]
}

export interface AgyAccountsDeps {
  homedir: string
  settings(): ReviewerSettings
  /** One change of the saved registrations, read and written with no other between; `confirm`: the ids the person added. */
  change(fn: (s: ReviewerSettings) => { next: ReviewerSettings; confirm?: string[] }): Promise<ReviewerSettings>
  /** Where agy is on this PC, or null. */
  command(): Promise<string | null>
  version(command: string): Promise<string | null>
  /** The environment a registration's agy runs with, through the launch gate; null when the gate refuses it. */
  envOf(r: ExternalReviewer): Promise<Env | null>
  /** The environment of an agy no registration is for. */
  baseEnv(): Env
  run(command: string, args: string[], env: Env): Promise<AgyRun>
  /** Who runs on which registration now; 'unknown' when the Host did not answer. */
  users(): Promise<ReadonlyArray<{ agentId: string; title: string }> | 'unknown'>
  /** Whether the attached Host is one that would start an account on the PC's sign-in (hostIgnoresAgyAccounts). */
  hostIgnoresFolders(): boolean
  /** Whether the person took the PC login out of the list, so it is not offered by itself again. A folder left under the
   *  accounts' root needs no such record: it is there because it was an account (core/accounts/suggest.ts). */
  pcLoginDismissed: { get(): boolean; set(v: boolean): Promise<void> }
  newId?: () => string
  /** The accounts changed: History has other folders to read. */
  onChanged(): void
  log(m: string): void
}

const RUN_TIMEOUT_MS = 15_000

const raw = (detail: string): { ok: false; message: Message } => ({ ok: false, message: { key: 'account.error.raw', params: { detail } } })
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** Runs agy and answers what it printed; a run that could not start or took too long answers `code: null`. */
export async function runAgy(command: string, args: string[], env: Env): Promise<AgyRun> {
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
export function agyAccountInputOf(v: unknown): AgyAccountInput {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  if (typeof o.label !== 'string' || !(o.dir === undefined || o.dir === null || typeof o.dir === 'string'))
    throw new Error('INVALID_AGENT_ACCOUNT: an account is { label, dir?, copySettings? }')
  return { label: o.label, ...(o.dir !== undefined ? { dir: o.dir } : {}), ...(o.copySettings === true ? { copySettings: true } : {}) }
}

export function createAgyAccounts(d: AgyAccountsDeps): AgyAccountsPort {
  const newId = d.newId ?? newExternalReviewerId
  const root = path.join(d.homedir, AGY_ACCOUNTS_ROOT)
  const pcDir = path.join(d.homedir, '.gemini')
  const isAgy = (r: ExternalReviewer): boolean => presetOf(r) === 'antigravity'
  const accountOf = (id: string): ExternalReviewer => {
    const r = d.settings().reviewers.find((x) => x.id === id)
    if (r === undefined || !isAgy(r)) throw new Error(`no Antigravity account has the id ${id}`)
    return r
  }
  const hasDir = (s: ReviewerSettings, dir: string): ExternalReviewer | undefined =>
    s.reviewers.find((r) => {
      const own = isAgy(r) ? agyAccountDirOf(r) : null
      return own !== null && comparablePath(own) === comparablePath(dir)
    })
  /** The registration on the PC login: the one in the list, else one an older version hid. */
  const pcLoginIn = (s: ReviewerSettings): ExternalReviewer | undefined => {
    const all = s.reviewers.filter(isPcLogin)
    return all.find((r) => r.hidden !== true) ?? all[0]
  }
  const sameSignIn = (a: ExternalReviewer, b: ExternalReviewer): boolean => {
    const [x, y] = [agyAccountDirOf(a), agyAccountDirOf(b)]
    return isAgy(a) && isAgy(b) && (x === null || y === null ? x === y : comparablePath(x) === comparablePath(y))
  }
  const foldersLeft = (): string[] => {
    try {
      return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name))
    } catch {
      return [] // no account folder yet
    }
  }

  /** Who is signed in to the agy of `dir` (null: the PC's own). Null when it cannot be asked: an agy without `login` would
   *  take the word for a prompt, so one whose version is older or not known is not run. */
  const askSignIn = async (command: string, dir: string | null, env: Env): Promise<AgySignIn | null> => {
    const version = await d.version(command)
    if (version === null || !atLeast(version, AGY_LOGIN_MIN_VERSION)) return null
    const r = await d.run(command, [...(dir !== null ? [agyDirFlag(dir)] : []), 'login', '--status'], env)
    if (r.code === null) return null
    return { loggedIn: r.code === 0, email: r.code === 0 ? agyEmailOf(r.out) : null }
  }

  const readSignIn = async (): Promise<{ states: Record<string, AgySignIn>; renamed: boolean }> => {
    const states: Record<string, AgySignIn> = {}
    const accounts = d.settings().reviewers.filter((r) => isAgy(r) && r.hidden !== true)
    const answers = await Promise.all(
      accounts.map(async (r) => {
        try {
          const env = await d.envOf(r)
          return env === null ? null : await askSignIn(r.command, agyAccountDirOf(r), env)
        } catch (e) {
          d.log(`antigravity accounts: ${r.id} could not be asked who is signed in (${messageOf(e)})`)
          return null
        }
      })
    )
    accounts.forEach((r, i) => {
      const a = answers[i]
      if (a !== null) states[r.id] = a
    })
    const emails = new Map(Object.entries(states).flatMap(([id, s]) => (s.email !== null ? [[id, s.email] as const] : [])))
    const before = d.settings()
    if (namedByEmail(before, emails) === before) return { states, renamed: false }
    await d.change((s) => ({ next: namedByEmail(s, emails) }))
    return { states, renamed: true }
  }
  let reading: ReturnType<typeof readSignIn> | null = null

  /** A record that cannot be written undoes nothing: the list is saved already, and the PC login is at worst offered again. */
  const keepDismissed = async (v: boolean): Promise<void> => {
    if (d.pcLoginDismissed.get() === v) return
    await d.pcLoginDismissed.set(v).catch((e) => d.log(`antigravity accounts: whether the PC login was taken out could not be saved (${messageOf(e)})`))
  }

  // One at a time: two adds of one nickname would find the same folder free
  let adding: Promise<unknown> = Promise.resolve()

  const add = async (input: AgyAccountInput): Promise<{ ok: true; id: string; warning?: Message } | { ok: false; message: Message }> => {
    const name = input.label.trim()
    if (name === '') return raw('an account needs a name')
    if (name.length > MAX_REVIEWER_NAME) return { ok: false, message: { key: 'account.agy.nameTooLong', params: { max: MAX_REVIEWER_NAME } } }
    // Refused here, where every account of its own begins, so no session, Job or CLI start can run one on the wrong sign-in
    if (input.dir !== null && d.hostIgnoresFolders()) return { ok: false, message: { key: 'account.agy.hostOld' } }
    const command = await d.command()
    if (command === null) return { ok: false, message: { key: 'account.agy.notInstalled' } }

    const now = d.settings()
    const known = input.dir === undefined ? undefined : input.dir === null ? pcLoginIn(now) : hasDir(now, input.dir)
    if (known === undefined && now.reviewers.length >= MAX_EXTERNAL_REVIEWERS)
      return { ok: false, message: { key: 'settings.reviewer.limit', params: { max: MAX_EXTERNAL_REVIEWERS } } }

    let dir = input.dir ?? null
    if (dir !== null && known === undefined) {
      const given = comparablePath(dir)
      if (!foldersLeft().some((f) => comparablePath(f) === given)) return raw(`not an Antigravity account folder: ${dir}`)
    }
    const fresh = input.dir === undefined
    if (fresh) {
      dir = await uniqueDir(root, slugify(name))
      await fs.mkdir(dir, { recursive: true })
    }

    let id = ''
    try {
      const saved = await d.change((s) => {
        const old = dir === null ? pcLoginIn(s) : hasDir(s, dir)
        id = old?.id ?? newId()
        const r: ExternalReviewer = { id, name, command, args: ['acp'], preset: 'antigravity', source: 'detected', ...(dir !== null ? agyAccountFields(dir) : {}) }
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
    if (dir === null) await keepDismissed(false)
    d.onChanged()
    if (fresh && dir !== null && input.copySettings === true) {
      try {
        await syncAgySettings(pcDir, dir)
      } catch (e) {
        return { ok: true, id, warning: { key: 'account.add.syncFailed', params: { detail: messageOf(e) } } }
      }
    }
    return { ok: true, id }
  }

  const signOut = async (r: ExternalReviewer): Promise<Answer> => {
    const dir = agyAccountDirOf(r)
    try {
      const env = await d.envOf(r)
      if (dir !== null) {
        const at = path.join(dir, AGY_SIGN_IN_DIR)
        const files = await fs.readdir(at).catch(() => [] as string[]) // no folder yet: nobody signed in
        await Promise.all(files.filter(isAgySignInFile).map((f) => fs.rm(path.join(at, f), { force: true })))
        const still = env !== null && (await askSignIn(r.command, dir, env))?.loggedIn === true
        return still ? { ok: false, message: { key: 'account.error.logoutFailed' } } : { ok: true }
      }
      const version = await d.version(r.command)
      if (env === null || version === null || !atLeast(version, AGY_LOGIN_MIN_VERSION)) return { ok: false, message: { key: 'account.error.logoutFailed' } }
      const ran = await d.run(r.command, ['logout'], env)
      if (ran.code === 0) return { ok: true }
      const detail = (ran.err || ran.out).trim()
      return detail === '' ? { ok: false, message: { key: 'account.error.logoutFailed' } } : raw(detail)
    } catch (e) {
      return raw(messageOf(e))
    }
  }

  return {
    add: (input) => {
      const run = adding.then(() => add(input))
      adding = run.catch(() => undefined)
      return run
    },

    async candidates(withRemoved) {
      const command = await d.command()
      if (command === null) return []
      const s = d.settings()
      const out: AgyCandidate[] = []
      const ask = async (dir: string | null): Promise<AgySignIn | null> => {
        try {
          return await askSignIn(command, dir, dir === null ? d.baseEnv() : { ...d.baseEnv(), ...Object.fromEntries((agyAccountFields(dir).env ?? []).map((v) => [v.name, v.secret ? '' : v.value])) })
        } catch {
          return null
        }
      }
      const pc = pcLoginIn(s)
      const removed = pc?.hidden === true || d.pcLoginDismissed.get()
      if ((pc === undefined || pc.hidden === true) && (withRemoved || !removed)) {
        const a = await ask(null)
        if (a?.email != null || existsSync(path.join(pcDir, AGY_SIGN_IN_DIR)))
          out.push({ dir: null, path: pcDir, label: a?.email != null ? agyNameOfEmail(a.email) : DETECTED_NAME.antigravity, loggedIn: a?.loggedIn ?? null, removed })
      }
      if (!withRemoved) return out
      const left = foldersLeft().filter((dir) => hasDir(s, dir) === undefined)
      const asked = await Promise.all(left.map(ask))
      left.forEach((dir, i) => out.push({ dir, path: dir, label: path.basename(dir), loggedIn: asked[i]?.loggedIn ?? null, removed: true }))
      return out
    },

    signIn() {
      if (reading === null) reading = readSignIn().finally(() => { reading = null })
      return reading
    },

    async remove(id, logout) {
      const r = accountOf(id)
      const users = await d.users()
      if (users === 'unknown') return { ok: false, titles: [] }
      const ids = new Set(logout ? d.settings().reviewers.filter((x) => sameSignIn(x, r)).map((x) => x.id) : [id])
      const titles = users.filter((u) => ids.has(u.agentId)).map((u) => u.title)
      if (titles.length > 0) return { ok: false, titles }
      const out = logout ? await signOut(r) : { ok: true as const }
      const saved = await d.change((s) => ({ next: { ...s, reviewers: s.reviewers.filter((x) => x.id !== id), reviewBy: s.reviewBy === id ? null : s.reviewBy } }))
      if (isPcLogin(r) && pcLoginIn(saved) === undefined) await keepDismissed(true)
      d.onChanged()
      return { ok: true, titles: [], ...(out.ok ? {} : { logoutFailed: out.message }) }
    },

    async syncSettings(id) {
      const dir = agyAccountDirOf(accountOf(id))
      if (dir === null) return { ok: false, message: { key: 'account.sync.isDefaultSource' } }
      try {
        return (await syncAgySettings(pcDir, dir)) ? { ok: true } : { ok: true, message: { key: 'account.sync.nothingToCopy' } }
      } catch (e) {
        return raw(messageOf(e))
      }
    },

    historyDirs() {
      const seen = new Set<string>()
      const own = d.settings().reviewers.flatMap((r) => (isAgy(r) ? (agyAccountDirOf(r) ?? []) : []))
      return [...own, ...foldersLeft()].filter((dir) => {
        const key = comparablePath(dir)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }
  }
}
