// The facts `astera runtime status` judges, read on this machine (headless Host package design §4): everything but
// what the running Host answers itself. Every reader catches its own failure into a fact, so a damaged file or a
// machine with no user systemd session still gets a report.
//
// It sits in core, not beside the CLI command, because the Host collects the same facts with its own environment for a
// Runtime's overview (remote status design §7.4).

import { execFile } from 'node:child_process'
import { promises as fsp, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { readAccountEntries } from '../accounts/accountsFile'
import type { Account } from '../types'
import { providerOf } from '../providers/meta'
import { readSettingsSummary } from '../settings/headlessSettings'
import { readAppSettingsObject } from '../settings/settingsObject'
import { ubuntuBwrapRestricted } from '../sandbox/startWarnings'
import { installOf, type InstallInfo } from './installKind'
import { findTool } from './toolLookup'
import { defaultProbe } from '../sessions/pathProbe'
import { isLoggedIn } from '../accounts/loginCheck'
import { makeDescriptors } from '../providers/descriptor'
import { signIns, type SignInAccount } from './signIns'
import { SANDBOX_TOOLS, type SandboxTool, type StatusCheckInput, type ToolLookup, type ToolName } from './statusChecks'

export type LocalProbe = Omit<StatusCheckInput, 'tools' | 'hostVersion' | 'disk' | 'ffprobe'> & {
  shellTools: ToolLookup
  unitTools: ToolLookup | null
  /** The disk the profile folder is on, in bytes; null when it could not be read. What `disk` is judged from when no
   *  Host says which disk is tightest. */
  localDisk: { free: number; total: number } | null
  /** Whether ffprobe is on the shell's PATH: what `media` is judged from when no Host says. */
  shellFfprobe: boolean
}

export interface ProbeDeps {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  /** This user's login name, for `loginctl show-user`. */
  user: string
  profileDir: string
  /** The running cli.js: the Host package's manifest sits three folders above it. */
  cliEntry: string
  version: string
  electron: boolean
  /** The version installed where a Host package was launched from (installed.ts), which its running program's own folder
   *  does not say once a link leads elsewhere. Absent or null: that folder's. */
  installedVersion?(): string | null
  /** Runs a program and answers how it ended; rejects (ENOENT) when there is no such program. */
  run(file: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  stat(p: string): Promise<{ mode: number } | null>
  /** The manifest and the AppArmor files; null when unreadable. */
  readFileSync(p: string): string | null
  /** Loads node-pty in this Node; throws its error. */
  loadPty(): void
  /** Where `name` sits on `pathValue`, or null. */
  findTool(pathValue: string, name: string): Promise<string | null>
  /** The free and whole size, in bytes, of the disk `p` is on; null when it cannot be read. */
  statfs(p: string): Promise<{ free: number; total: number } | null>
  /** Who is signed in among these accounts (signIns.ts). Absent: nobody looks. */
  signIns?(accounts: SignInAccount[]): Promise<{ checked: number; out: string[] }>
}

const TOOLS: readonly ToolName[] = ['claude', 'codex', 'git']
const UNIT = 'astera-runtime'
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const firstLine = (s: string): string => s.trim().split('\n')[0] ?? ''

async function toolsOn(d: ProbeDeps, pathValue: string): Promise<ToolLookup> {
  const found = await Promise.all(TOOLS.map((t) => d.findTool(pathValue, t)))
  return { claude: found[0], codex: found[1], git: found[2] }
}

/** `systemctl --user show` lines (`Key=value`) as a map. */
const properties = (stdout: string): Map<string, string> =>
  new Map(
    stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as [string, string])
  )

/** The PATH in a unit's `Environment=` value (space-separated assignments; systemd quotes one with a space in it). */
const pathOf = (environment: string): string | null => /(?:^|\s)"?PATH=([^\s"]+)/.exec(environment)?.[1] ?? null

/** The astera-runtime user unit as systemd tells it, and the PATH it runs with. */
export async function probeService(d: ProbeDeps): Promise<{ service: StatusCheckInput['service']; unitPath: string | null }> {
  if (d.platform !== 'linux') return { service: { state: 'no-systemd' }, unitPath: null }
  let shown: { code: number; stdout: string; stderr: string }
  try {
    shown = await d.run('systemctl', ['--user', 'show', UNIT, '-p', 'LoadState,UnitFileState,ActiveState,Environment'])
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { service: { state: 'no-systemd' }, unitPath: null }
    return { service: { state: 'no-bus', error: messageOf(e) }, unitPath: null }
  }
  if (shown.code !== 0) return { service: { state: 'no-bus', error: firstLine(shown.stderr) || `systemctl exited ${shown.code}` }, unitPath: null }
  const p = properties(shown.stdout)
  const installed = p.get('LoadState') === 'loaded'
  let linger = false
  if (d.user !== '') {
    const l = await d.run('loginctl', ['show-user', d.user, '-p', 'Linger']).catch(() => null)
    linger = l !== null && l.code === 0 && properties(l.stdout).get('Linger') === 'yes'
  }
  return {
    service: { state: 'ok', installed, enabled: installed && p.get('UnitFileState') === 'enabled', active: p.get('ActiveState') === 'active', linger },
    unitPath: installed ? pathOf(p.get('Environment') ?? '') : null
  }
}

async function settings(d: ProbeDeps): Promise<StatusCheckInput['settings']> {
  const file = path.join(d.profileDir, 'app-settings.json')
  try {
    // The strict reader first: the summary's own readers take a damaged file as defaults, and this check must say so.
    if ((await readAppSettingsObject(file)) === null) return { state: 'missing' }
    return { state: 'ok', summary: await readSettingsSummary(file) }
  } catch (e) {
    return { state: 'unreadable', error: messageOf(e) }
  }
}

async function accounts(d: ProbeDeps): Promise<StatusCheckInput['accounts']> {
  try {
    const list = await readAccountEntries(path.join(d.profileDir, 'accounts.json'))
    return {
      state: 'ok',
      list: await Promise.all(
        list.map(async (a) => {
          const st = await d.stat(a.configDir).catch(() => null)
          // Never a credential file: the folder's own mode is all this reads.
          return { id: a.id, label: a.label, provider: providerOf(a), dir: a.configDir, exists: st !== null, mode: st === null || d.platform === 'win32' ? null : st.mode }
        })
      )
    }
  } catch (e) {
    return { state: 'unreadable', error: messageOf(e) }
  }
}

/** Null when there is no way to look, or the look failed: the check is then skipped, never a guess. */
async function whoIsSignedIn(d: ProbeDeps): Promise<{ checked: number; out: string[] } | null> {
  if (!d.signIns) return null
  try {
    const list = await readAccountEntries(path.join(d.profileDir, 'accounts.json'))
    return await d.signIns(list.map((a) => ({ id: a.id, label: a.label, provider: providerOf(a), configDir: a.configDir })))
  } catch {
    return null
  }
}

function terminal(d: ProbeDeps): StatusCheckInput['terminal'] {
  try {
    d.loadPty()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: messageOf(e) }
  }
}

export async function probeLocal(d: ProbeDeps): Promise<LocalProbe> {
  const shellPath = d.env.PATH ?? ''
  const [svc, set, acc, shellTools, sandboxFound, localDisk, ffprobeAt, signedIn] = await Promise.all([
    probeService(d),
    settings(d),
    accounts(d),
    toolsOn(d, shellPath),
    d.platform === 'linux' ? Promise.all(SANDBOX_TOOLS.map((t) => d.findTool(shellPath, t))) : Promise.resolve(null),
    d.statfs(d.profileDir).catch(() => null),
    d.findTool(shellPath, 'ffprobe').catch(() => null),
    whoIsSignedIn(d)
  ])
  const sandboxMissing: SandboxTool[] = sandboxFound === null ? [] : SANDBOX_TOOLS.filter((_, n) => sandboxFound[n] === null)
  return {
    platform: d.platform,
    install: installedNow(d),
    terminal: terminal(d),
    settings: set,
    accounts: acc,
    service: svc.service,
    sandbox: d.platform === 'linux' ? { missing: sandboxMissing, usernsRestricted: ubuntuBwrapRestricted(d.readFileSync) } : null,
    shellTools,
    unitTools: svc.unitPath === null ? null : await toolsOn(d, svc.unitPath),
    localDisk,
    shellFfprobe: ffprobeAt !== null,
    signIns: signedIn
  }
}

/** This install, a Host package at the version that is installed now where it was launched from. */
function installedNow(d: ProbeDeps): InstallInfo {
  const own = installOf({ cliEntry: d.cliEntry, version: d.version, nodeVersion: process.versions.node, arch: process.arch, electron: d.electron, readFile: d.readFileSync })
  const now = own.kind === 'host-package' ? (d.installedVersion?.() ?? null) : null
  return now === null ? own : { ...own, version: now }
}

/** The live machine behind `probeLocal`, for run.ts. */
export function probeDepsFor(a: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; profileDir: string; version: string }): ProbeDeps {
  const cliEntry = process.argv[1] ?? ''
  let user = a.env.USER ?? a.env.LOGNAME ?? ''
  try {
    user = os.userInfo().username
  } catch {
    /* a uid with no passwd entry (some containers): the environment's name, if any */
  }
  return {
    platform: a.platform,
    env: a.env,
    user,
    profileDir: a.profileDir,
    cliEntry,
    version: a.version,
    electron: process.versions.electron !== undefined,
    run: (file, args) =>
      new Promise((resolve, reject) => {
        // C locale: the Key=value lines are read, not shown. A bounded wait: a wedged user bus must not hold status.
        execFile(file, args, { timeout: 5_000, encoding: 'utf8', env: { ...a.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
          if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(err)
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
          resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err ? err.message : '') })
        })
      }),
    stat: (p) => fsp.stat(p).then((s) => ({ mode: s.mode }), () => null),
    readFileSync: (p) => {
      try {
        return readFileSync(p, 'utf8')
      } catch {
        return null
      }
    },
    // node-pty as the Host loads it: from beside cli.js (the Host package's app/node_modules, or the app's).
    loadPty: () => {
      createRequire(cliEntry || path.join(process.cwd(), 'cli.js'))('node-pty')
    },
    findTool: (pathValue, name) => findTool(pathValue, name, { platform: a.platform, probe: defaultProbe, pathext: a.env.PATHEXT }),
    // What an unprivileged process may use (`bavail`), as `df` shows it
    statfs: (p) => fsp.statfs(p).then((s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }), () => null),
    signIns: (accounts) => {
      const descriptors = makeDescriptors(a.platform)
      return signIns(accounts, {
        env: a.env,
        readText: (p) => fsp.readFile(p, 'utf8').catch(() => null),
        exists: (dir) => fsp.stat(dir).then((s) => s.isDirectory(), () => false),
        isLoggedIn: (x) => isLoggedIn({ id: x.id, label: x.label ?? '', provider: x.provider, configDir: x.configDir } as Account, descriptors)
      })
    }
  }
}
