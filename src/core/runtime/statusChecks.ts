// What a fresh server still needs before a Runtime works (headless Host package design §4): `astera runtime status`
// collects the facts (statusProbe.ts beside this, and the Host's own answer), and this judges them. Pure, so every
// verdict is a test. The order is the design's, and a script reads the ids.
//
// Each verdict that is not well also names its case with a `code` and `params` (remote status design §7.4, §9.3): the
// app words a check in the person's language from those, and never shows the sentence. The sentences themselves do not
// move: `src/cli/runtimesSsh.ts` reads one by its words, and must go on reading an older remote's.

import { compareVersions } from '../versions'
import { DISK_DANGER_BYTES, DISK_WARN_BYTES, gbFigure, gbTenths, type OverviewCheck, type OverviewCheckId } from '../remote/overview'
import { admit, type RuntimeLimits } from '../remote/limits'
import type { SettingsSummary } from '../settings/headlessSettings'
import type { InstallInfo } from './installKind'

export type ToolName = 'claude' | 'codex' | 'git'
/** What a sandboxed Claude Task runs on (src/core/i18n/messages/en.ts session.spawn.sandbox.runtimeMissing). */
export type SandboxTool = 'bwrap' | 'socat' | 'rg'
export const SANDBOX_TOOLS: readonly SandboxTool[] = ['bwrap', 'socat', 'rg']
const SANDBOX_PACKAGE: Record<SandboxTool, string> = { bwrap: 'bubblewrap', socat: 'socat', rg: 'ripgrep' }
export type ToolLookup = Record<ToolName, string | null>
const TOOLS: readonly ToolName[] = ['claude', 'codex', 'git']

export interface StatusCheckInput {
  platform: NodeJS.Platform
  install: InstallInfo
  terminal: { ok: true } | { ok: false; error: string }
  settings: { state: 'ok'; summary: SettingsSummary } | { state: 'missing' } | { state: 'unreadable'; error: string }
  accounts:
    | { state: 'ok'; list: Array<{ id: string; label?: string; provider: string; dir: string; exists: boolean; mode: number | null }> }
    | { state: 'unreadable'; error: string }
  /** Where each tool was found: on the shell's PATH, the running Host's (null: no Host answered) and the installed
   *  astera-runtime unit's (null: no unit). */
  tools: { shell: ToolLookup; host: ToolLookup | null; unit: ToolLookup | null }
  service:
    | { state: 'no-systemd' }
    | { state: 'no-bus'; error: string }
    | { state: 'ok'; installed: boolean; enabled: boolean; active: boolean; linger: boolean }
  /** Linux only; null elsewhere. `missing`: which of the programs the sandbox runs are not on the PATH. */
  sandbox: { missing: SandboxTool[]; usernsRestricted: boolean } | null
  /** The running Host's version; null when none answered. */
  hostVersion: string | null
  /** The tightest disk, in bytes; null when none could be read. `host`: the running Host's answer, over the disks its
   *  projects and Astera's own folders are on. `profile-only`: no Host answered, so only the profile folder's was read. */
  disk: { free: number; total: number; scope: 'host' | 'profile-only' } | null
  /** Whether ffprobe was found: on the running Host's PATH, or with no Host answering on the shell's. */
  ffprobe: { found: boolean; scope: 'host' | 'shell' }
  /** The limits in force while other computers may connect to this one (remote short resources design §5.10); null or
   *  absent on a computer that is not used as a remote, where no Job work is held back. */
  remote?: { limits: RuntimeLimits } | null
  /** The memory as the running Host reads it, in bytes; null or absent when nobody told. */
  memory?: { total: number; available: number } | null
  /** The Job worktrees the Runtime gave up removing, by path. */
  leftover?: readonly string[]
  /** Who is signed in (remote logs and diagnosis design §5.9): how many accounts were asked, and the labels of those that
   *  are signed out. Null or absent when nobody looked. */
  signIns?: { checked: number; out: ReadonlyArray<{ id: string; label?: string }> } | null
  /** The Gateway's port while Remote is on, and whether another program holds it. Null or absent with Remote off. */
  gateway?: { port: number; inUse: boolean } | 'no answer' | null
}

export type CheckId = 'terminal' | 'settings' | 'accounts' | 'login' | 'agents' | 'service' | 'port' | 'sandbox' | 'version' | 'disk' | 'memory' | 'worktrees' | 'media' | 'desk'
export interface StatusCheck {
  id: CheckId
  status: 'ok' | 'warn' | 'fail' | 'skipped'
  message: string
  fix?: string
  /** Which case this is (remote status design §9.3), on a `warn` or a `fail`. With two cases at once, the first by that
   *  table's order. */
  code?: string
  params?: Record<string, string | number>
}

/** A case by its code, with what its words need. */
type Case = string | { code: string; params: Record<string, string | number> }
const caseOf = (c: Case): Pick<StatusCheck, 'code' | 'params'> => (typeof c === 'string' ? { code: c } : c)

const ok = (id: CheckId, message: string): StatusCheck => ({ id, status: 'ok', message })
const warn = (id: CheckId, c: Case, message: string, fix?: string): StatusCheck => ({ id, status: 'warn', message, ...(fix ? { fix } : {}), ...caseOf(c) })
const fail = (id: CheckId, c: Case, message: string, fix?: string): StatusCheck => ({ id, status: 'fail', message, ...(fix ? { fix } : {}), ...caseOf(c) })
const skipped = (id: CheckId, message: string): StatusCheck => ({ id, status: 'skipped', message })

const list = (names: readonly string[]): string => names.join(', ')
const folderOf = (file: string): string => file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))) || file

function terminal(i: StatusCheckInput): StatusCheck {
  if (i.terminal.ok) return ok('terminal', 'the terminal module (node-pty) loads')
  return fail(
    'terminal',
    'terminal.unloadable',
    `the terminal module (node-pty) does not load, so no agent session can start: ${i.terminal.error}`,
    i.install.kind === 'host-package' ? 'the Host package needs x64 Linux with glibc 2.35 or later (Ubuntu 22.04 or later)' : undefined
  )
}

function settings(i: StatusCheckInput): StatusCheck {
  const s = i.settings
  if (s.state === 'missing') return warn('settings', 'settings.missing', 'this profile has no app-settings.json yet', 'astera runtime start creates it with the headless defaults')
  if (s.state === 'unreadable')
    return fail('settings', 'settings.unreadable', `app-settings.json cannot be read: ${s.error}`, 'repair the file, or move it aside and run astera runtime start for the headless defaults')
  const issues: string[] = []
  const fixes: string[] = []
  const codes: string[] = []
  if (s.summary.permissionMode === 'skip') {
    issues.push('agents act without asking (permission mode skip)')
    fixes.push('astera settings set --permission-mode ask')
    codes.push('settings.skip')
  }
  if (!s.summary.jobContinuity) {
    issues.push('Job Continuity is off, so a Host restart loses running Jobs')
    fixes.push('astera settings set --job-continuity on')
    codes.push('settings.continuityOff')
  }
  if (issues.length === 0) return ok('settings', 'agents ask before they act, and Job Continuity is on')
  return warn('settings', codes[0], issues.join('; '), fixes.join(' and '))
}

/** An account as the app's line names it: by the label the person gave it, and by its id only when it has none. The command
 *  line's own sentences keep the id, which is what its commands take, and which a diagnostic file may hold. */
const shown = (x: { id: string; label?: string }): string => x.label?.trim() || x.id

function accounts(i: StatusCheckInput): StatusCheck {
  const a = i.accounts
  if (a.state === 'unreadable') return fail('accounts', 'accounts.unreadable', `accounts.json cannot be read: ${a.error}`, 'repair the file, or remove it and add the accounts again')
  if (a.list.length === 0)
    return warn('accounts', 'accounts.none', 'no account is registered, so no agent can sign in', 'astera accounts add --provider claude --label <name> (or --provider codex)')
  const missing = a.list.filter((x) => !x.exists)
  if (missing.length > 0)
    return fail('accounts', { code: 'accounts.folderMissing', params: { ids: list(missing.map(shown)) } }, `the folder of ${list(missing.map((x) => x.id))} is missing`, 'astera accounts remove --id <id>, then add the account again')
  // Windows reports no Unix modes worth reading; the probe answers null there.
  const open = i.platform === 'win32' ? [] : a.list.filter((x) => x.mode !== null && (x.mode & 0o077) !== 0)
  if (open.length > 0)
    return warn('accounts', { code: 'accounts.open', params: { ids: list(open.map(shown)) } }, `other users can read the sign-in folder of ${list(open.map((x) => x.id))}`, open.map((x) => `chmod 700 ${x.dir}`).join(' && '))
  return ok('accounts', `${a.list.length} account${a.list.length === 1 ? '' : 's'}, each folder there and owner-only`)
}

function login(i: StatusCheckInput): StatusCheck {
  const s = i.signIns
  if (!s) return skipped('login', 'nobody looked who is signed in')
  if (s.checked === 0) return skipped('login', 'no account here signs in with its own CLI')
  if (s.out.length > 0)
    return warn('login', { code: 'login.none', params: { ids: list(s.out.map(shown)) } }, `not signed in: ${list(s.out.map((x) => x.id))}`, "sign in with the account's own CLI in its folder: CLAUDE_CONFIG_DIR=<folder> claude, or CODEX_HOME=<folder> codex login")
  return ok('login', `${s.checked} account${s.checked === 1 ? ', signed in' : 's, each signed in'}`)
}

function port(i: StatusCheckInput): StatusCheck {
  const g = i.gateway
  if (!g) return skipped('port', 'Remote is off, so no port is used')
  if (g === 'no answer') return skipped('port', 'the Host that holds the port did not answer')
  if (g.inUse)
    return warn('port', { code: 'port.inUse', params: { port: g.port } }, `another program holds port ${g.port}, so no computer can connect to it`, 'end that program, or choose another port with astera runtime start --port')
  return ok('port', `port ${g.port} is free for the Gateway or held by it`)
}

function agents(i: StatusCheckInput): StatusCheck {
  const { shell, host, unit } = i.tools
  // git always; claude and codex when an account uses them: a server with Claude accounts only never runs codex, and a
  // warning that is always there is one a person learns to skip.
  const providers = new Set(i.accounts.state === 'ok' ? i.accounts.list.map((a) => a.provider) : [])
  const needed = TOOLS.filter((t) => t === 'git' || providers.has(t))
  const unused = TOOLS.filter((t) => !needed.includes(t))
  // The unit's PATH counts once it is installed: a Host started from the shell first keeps the shell's PATH only
  // until the unit starts the next one.
  const seen = unit ?? host
  const where = unit ? "the astera-runtime unit's PATH" : host ? "the running Host's PATH" : null
  const notUsed = (lookup: ToolLookup, there: string): string[] => {
    const gone = unused.filter((t) => !lookup[t])
    return gone.length === 0 ? [] : [`${list(gone)} not found${there}, and no account uses ${gone.length === 1 ? 'it' : 'them'}`]
  }
  if (!seen) {
    const scope =
      i.platform === 'linux'
        ? "only the shell's PATH was read (no running Host told its PATH, and no astera-runtime unit is installed)"
        : "only the shell's PATH was read (no running Host told its PATH)"
    const absent = needed.filter((t) => !shell[t])
    const found = needed.filter((t) => shell[t])
    if (absent.length === 0) return ok('agents', [`found: ${list(found)}`, ...notUsed(shell, ''), scope].join('; '))
    return warn('agents', { code: 'agents.absent', params: { tools: list(absent) } }, [`not found: ${list(absent)}`, scope].join('; '), `install ${list(absent)}, or add ${absent.length === 1 ? 'its' : 'their'} folder to PATH`)
  }
  const hidden = needed.filter((t) => !seen[t] && shell[t])
  const absent = needed.filter((t) => !seen[t] && !shell[t])
  // A Host a shell or an SSH command started before the service keeps that PATH: the service only watches it, so what the
  // unit has is not found by anything it runs until that Host has ended (release checks design §5.11). So does the
  // service's own Host, once its unit was given another PATH
  const outside = unit && host ? needed.filter((t) => unit[t] && !host[t]) : []
  if (hidden.length === 0 && absent.length === 0 && outside.length > 0)
    return warn(
      'agents',
      { code: 'agents.hidden', params: { tools: list(outside) } },
      `${list(outside)} ${outside.length === 1 ? 'is' : 'are'} on the astera-runtime unit's PATH but not on the running Host's, which was started with another PATH`,
      'astera host stop, then systemctl --user restart astera-runtime'
    )
  if (hidden.length === 0 && absent.length === 0) return ok('agents', [`found on ${where}: ${list(needed)}`, ...notUsed(seen, ' there')].join('; '))
  const parts: string[] = []
  const fixes: string[] = []
  if (hidden.length > 0) {
    parts.push(`${list(hidden)} found by the shell but not on ${where}`)
    const folders = list([...new Set(hidden.map((t) => folderOf(shell[t] as string)))])
    fixes.push(
      unit
        ? `add ${folders} to the unit's PATH (systemctl --user edit astera-runtime), then astera host stop and systemctl --user restart astera-runtime`
        : `start the Host again where ${folders} is on PATH: astera runtime stop, astera host stop, then astera runtime start`
    )
  }
  if (absent.length > 0) {
    parts.push(`not found on the shell's PATH or ${where}: ${list(absent)}`)
    fixes.push(`install ${list(absent)}`)
  }
  // Found nowhere is the case the app has words for; found by the shell alone is the remote CLI's to explain
  const which: Case = absent.length > 0 ? { code: 'agents.absent', params: { tools: list(absent) } } : { code: 'agents.hidden', params: { tools: list(hidden) } }
  return warn('agents', which, parts.join('; '), fixes.join('; '))
}

function service(i: StatusCheckInput): StatusCheck {
  const s = i.service
  if (s.state === 'no-systemd') return skipped('service', 'no systemctl here: keep the Runtime running another way')
  if (s.state === 'no-bus') return skipped('service', `no user systemd session to ask (${s.error})`)
  if (!s.installed)
    return warn(
      'service',
      'service.notInstalled',
      'the astera-runtime user unit is not installed, so the Runtime does not start on its own',
      'copy share/systemd/astera-runtime.service to ~/.config/systemd/user/, then systemctl --user enable --now astera-runtime'
    )
  if (!s.enabled) return warn('service', 'service.notEnabled', 'the astera-runtime unit is installed but not enabled', 'systemctl --user enable --now astera-runtime')
  if (!s.linger) return warn('service', 'service.noLinger', 'the astera-runtime unit is enabled without lingering, so it stops at logout', 'sudo loginctl enable-linger $USER')
  if (!s.active) return warn('service', 'service.notActive', 'the astera-runtime unit is enabled but not running', 'systemctl --user start astera-runtime; journalctl --user -u astera-runtime says why it stopped')
  return ok('service', 'the astera-runtime unit is enabled and running, and lingers after logout')
}

function sandbox(i: StatusCheckInput): StatusCheck {
  const s = i.sandbox
  if (!s) return skipped('sandbox', 'checked on Linux only')
  const issues: string[] = []
  const fixes: string[] = []
  const cases: Case[] = []
  if (s.missing.length > 0) {
    issues.push(`not on the PATH: ${list(s.missing)}, so sandboxed Claude Tasks cannot run`)
    fixes.push(`sudo apt install ${s.missing.map((t) => SANDBOX_PACKAGE[t]).join(' ')}`)
    cases.push({ code: 'sandbox.missing', params: { tools: list(s.missing) } })
  }
  if (s.usernsRestricted) {
    issues.push("Ubuntu's AppArmor profile for bubblewrap keeps a sandboxed Claude Task from running commands")
    fixes.push('an AppArmor profile that grants userns to the binaries the sandbox runs; see the Ubuntu note in the README of @anthropic-ai/sandbox-runtime')
    cases.push('sandbox.userns')
  }
  if (issues.length === 0) return ok('sandbox', 'bwrap, socat and rg are there, and user namespaces are not restricted')
  return warn('sandbox', cases[0], issues.join('; '), fixes.join('; '))
}

function version(i: StatusCheckInput): StatusCheck {
  if (i.hostVersion === null) return skipped('version', 'no running Host told its version')
  if (i.hostVersion === i.install.version) return ok('version', `the running Host is this install's version (${i.hostVersion})`)
  return warn(
    'version',
    { code: 'version.mismatch', params: { running: i.hostVersion, installed: i.install.version } },
    `the running Host is ${i.hostVersion} and this install is ${i.install.version}: it was replaced under a running Host`,
    compareVersions(i.install.version, i.hostVersion) > 0
      ? `astera runtime update changes to ${i.install.version} once the work is done; --now does it at once`
      : `install ${i.hostVersion} or later again: ${i.install.version} does not start on what ${i.hostVersion} wrote`
  )
}

function disk(i: StatusCheckInput): StatusCheck {
  const d = i.disk
  if (!d) return skipped('disk', 'no disk could be read')
  const free = gbFigure(d.free)
  const room = `${free} GB free of ${gbFigure(d.total)} GB`
  // With a Host answering this is the tightest of the disks the projects and Astera's own folders are on
  const scope = d.scope === 'host' ? '' : "; only the profile folder's disk was read (no running Host told where the projects are)"
  // On a computer used as a remote the line is the amount it keeps free, which is where its gate holds a Job's new
  // work back (remote short resources design §5.10): asked of the gate itself, so the two never disagree. A kept
  // amount of zero never waits, and then the fixed threshold stands, as it does without Remote
  const keeps = i.remote ? i.remote.limits.freeDiskGb > 0 : false
  if (i.remote && keeps) {
    const gate = admit({ limits: i.remote.limits, disk: { free: d.free }, memory: null, open: 0, shortageOnly: true })
    if (!gate.ok) return fail('disk', { code: 'disk.holding', params: { free } }, `${room}, so new Job work waits${scope}`, 'free space on that disk')
  } else if (d.free < DISK_DANGER_BYTES) return fail('disk', { code: 'disk.critical', params: { free } }, `${room}, so new work can fail${scope}`, 'free space on that disk')
  if (d.free < DISK_WARN_BYTES)
    return warn('disk', { code: 'disk.low', params: { free } }, `${room}, so render outputs and Job worktrees may not fit${scope}`, 'free space on that disk')
  return ok('disk', `${room}${scope}`)
}

function memory(i: StatusCheckInput): StatusCheck {
  const m = i.memory
  if (!m || !Number.isFinite(m.total) || !Number.isFinite(m.available) || !(m.total > 0)) return skipped('memory', 'no running Host told its memory')
  const used = gbTenths(m.total - m.available)
  const total = gbFigure(m.total)
  const use = `${used} of ${total} GB in use`
  // Only a computer used as a remote holds work back for memory, and its gate is asked (design §5.10)
  const gate = i.remote ? admit({ limits: i.remote.limits, disk: null, memory: m, open: 0, shortageOnly: true }) : null
  if (gate && !gate.ok)
    return fail(
      'memory',
      { code: 'memory.holding', params: { used, total } },
      `${use}, so new Job work waits`,
      'end something that runs there, or keep less with astera runtime limits --free-memory'
    )
  return ok('memory', use)
}

/** How many of the left-behind worktrees a check names; the count says the rest. */
const LEFTOVER_NAMED = 5

function worktrees(i: StatusCheckInput): StatusCheck {
  const left = i.leftover ?? []
  if (left.length === 0) return ok('worktrees', 'no Job worktree was left behind')
  const named = left.slice(0, LEFTOVER_NAMED)
  const more = left.length - named.length
  return warn(
    'worktrees',
    { code: 'worktrees.leftover', params: { n: left.length, paths: named.join('\n') } },
    `${left.length} Job ${left.length === 1 ? 'worktree' : 'worktrees'} could not be removed: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    'remove them on this computer'
  )
}

function media(i: StatusCheckInput): StatusCheck {
  const f = i.ffprobe
  const scope = f.scope === 'host' ? '' : "; only the shell's PATH was read (no running Host told its PATH)"
  const where = f.scope === 'host' ? "the running Host's PATH" : "the shell's PATH"
  if (f.found) return ok('media', `ffprobe found on ${where}${scope}`)
  return warn(
    'media',
    'media.noFfprobe',
    `ffprobe not found on ${where}, so a video's length and size are not shown${scope}`,
    f.scope === 'host' ? 'install ffmpeg where the Host finds it, then start the Runtime again' : 'install ffmpeg, or add its folder to PATH'
  )
}

function desk(i: StatusCheckInput): StatusCheck {
  if (i.install.kind === 'host-package') return skipped('desk', 'the Linux Desk is not available in the Host package')
  return skipped('desk', 'the Desk is not checked here')
}

export function statusChecks(i: StatusCheckInput): StatusCheck[] {
  return [terminal(i), settings(i), accounts(i), login(i), agents(i), service(i), port(i), sandbox(i), version(i), disk(i), memory(i), worktrees(i), media(i), desk(i)]
}

/** What an asker has to read for a check that came later: with the limits (2), and with the diagnosis (3). One that reads
 *  less does not know the id. */
const SINCE_READS: ReadonlyMap<CheckId, number> = new Map([
  ['memory', 2],
  ['worktrees', 2],
  ['login', 3],
  ['port', 3]
])

/** The checks as an overview carries them (remote status design §7.4): the desk left out, since it is always skipped
 *  there, and no sentence, since the app words each case itself. `reads` is what the asker says it reads (remote short
 *  resources design §5.10): a window from before a check would drop the whole overview at an id it does not know, so it
 *  is not sent that check. */
export function overviewChecks(checks: readonly StatusCheck[], reads = 1): OverviewCheck[] {
  return checks
    .filter((c): c is StatusCheck & { id: OverviewCheckId } => c.id !== 'desk' && reads >= (SINCE_READS.get(c.id) ?? 0))
    .map((c) => ({ id: c.id, status: c.status, ...(c.code !== undefined ? { code: c.code } : {}), ...(c.params ? { params: c.params } : {}) }))
}
