// What a fresh server still needs before a Runtime works (headless Host package design §4): `astera runtime status`
// collects the facts (src/cli/runtime/statusProbe.ts, and the Host's own answer), and this judges them. Pure, so every
// verdict is a test. The order is the design's, and a script reads the ids.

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
    | { state: 'ok'; list: Array<{ id: string; provider: string; dir: string; exists: boolean; mode: number | null }> }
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
}

export type CheckId = 'terminal' | 'settings' | 'accounts' | 'agents' | 'service' | 'sandbox' | 'version' | 'desk'
export interface StatusCheck {
  id: CheckId
  status: 'ok' | 'warn' | 'fail' | 'skipped'
  message: string
  fix?: string
}

const ok = (id: CheckId, message: string): StatusCheck => ({ id, status: 'ok', message })
const warn = (id: CheckId, message: string, fix?: string): StatusCheck => ({ id, status: 'warn', message, ...(fix ? { fix } : {}) })
const fail = (id: CheckId, message: string, fix?: string): StatusCheck => ({ id, status: 'fail', message, ...(fix ? { fix } : {}) })
const skipped = (id: CheckId, message: string): StatusCheck => ({ id, status: 'skipped', message })

const list = (names: readonly string[]): string => names.join(', ')
const folderOf = (file: string): string => file.slice(0, Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))) || file

function terminal(i: StatusCheckInput): StatusCheck {
  if (i.terminal.ok) return ok('terminal', 'the terminal module (node-pty) loads')
  return fail(
    'terminal',
    `the terminal module (node-pty) does not load, so no agent session can start: ${i.terminal.error}`,
    i.install.kind === 'host-package' ? 'the Host package needs x64 Linux with glibc 2.35 or later (Ubuntu 22.04 or later)' : undefined
  )
}

function settings(i: StatusCheckInput): StatusCheck {
  const s = i.settings
  if (s.state === 'missing') return warn('settings', 'this profile has no app-settings.json yet', 'astera runtime start creates it with the headless defaults')
  if (s.state === 'unreadable')
    return fail('settings', `app-settings.json cannot be read: ${s.error}`, 'repair the file, or move it aside and run astera runtime start for the headless defaults')
  const issues: string[] = []
  const fixes: string[] = []
  if (s.summary.permissionMode === 'skip') {
    issues.push('agents act without asking (permission mode skip)')
    fixes.push('astera settings set --permission-mode ask')
  }
  if (!s.summary.jobContinuity) {
    issues.push('Job Continuity is off, so a Host restart loses running Jobs')
    fixes.push('astera settings set --job-continuity on')
  }
  if (issues.length === 0) return ok('settings', 'agents ask before they act, and Job Continuity is on')
  return warn('settings', issues.join('; '), fixes.join(' and '))
}

function accounts(i: StatusCheckInput): StatusCheck {
  const a = i.accounts
  if (a.state === 'unreadable') return fail('accounts', `accounts.json cannot be read: ${a.error}`, 'repair the file, or remove it and add the accounts again')
  if (a.list.length === 0)
    return warn('accounts', 'no account is registered, so no agent can sign in', 'astera accounts add --provider claude --label <name> (or --provider codex)')
  const missing = a.list.filter((x) => !x.exists)
  if (missing.length > 0)
    return fail('accounts', `the folder of ${list(missing.map((x) => x.id))} is missing`, 'astera accounts remove --id <id>, then add the account again')
  // Windows reports no Unix modes worth reading; the probe answers null there.
  const open = i.platform === 'win32' ? [] : a.list.filter((x) => x.mode !== null && (x.mode & 0o077) !== 0)
  if (open.length > 0)
    return warn('accounts', `other users can read the sign-in folder of ${list(open.map((x) => x.id))}`, open.map((x) => `chmod 700 ${x.dir}`).join(' && '))
  return ok('accounts', `${a.list.length} account${a.list.length === 1 ? '' : 's'}, each folder there and owner-only`)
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
    return warn('agents', [`not found: ${list(absent)}`, scope].join('; '), `install ${list(absent)}, or add ${absent.length === 1 ? 'its' : 'their'} folder to PATH`)
  }
  const hidden = needed.filter((t) => !seen[t] && shell[t])
  const absent = needed.filter((t) => !seen[t] && !shell[t])
  if (hidden.length === 0 && absent.length === 0) return ok('agents', [`found on ${where}: ${list(needed)}`, ...notUsed(seen, ' there')].join('; '))
  const parts: string[] = []
  const fixes: string[] = []
  if (hidden.length > 0) {
    parts.push(`${list(hidden)} found by the shell but not on ${where}`)
    const folders = list([...new Set(hidden.map((t) => folderOf(shell[t] as string)))])
    fixes.push(
      unit
        ? `add ${folders} to the unit's PATH (systemctl --user edit astera-runtime), then systemctl --user restart astera-runtime`
        : `start the Host again where ${folders} is on PATH: astera runtime stop, astera host stop, then astera runtime start`
    )
  }
  if (absent.length > 0) {
    parts.push(`not found on the shell's PATH or ${where}: ${list(absent)}`)
    fixes.push(`install ${list(absent)}`)
  }
  return warn('agents', parts.join('; '), fixes.join('; '))
}

function service(i: StatusCheckInput): StatusCheck {
  const s = i.service
  if (s.state === 'no-systemd') return skipped('service', 'no systemctl here: keep the Runtime running another way')
  if (s.state === 'no-bus') return skipped('service', `no user systemd session to ask (${s.error})`)
  if (!s.installed)
    return warn(
      'service',
      'the astera-runtime user unit is not installed, so the Runtime does not start on its own',
      'copy share/systemd/astera-runtime.service to ~/.config/systemd/user/, then systemctl --user enable --now astera-runtime'
    )
  if (!s.enabled) return warn('service', 'the astera-runtime unit is installed but not enabled', 'systemctl --user enable --now astera-runtime')
  if (!s.linger) return warn('service', 'the astera-runtime unit is enabled without lingering, so it stops at logout', 'sudo loginctl enable-linger $USER')
  if (!s.active) return warn('service', 'the astera-runtime unit is enabled but not running', 'systemctl --user start astera-runtime; journalctl --user -u astera-runtime says why it stopped')
  return ok('service', 'the astera-runtime unit is enabled and running, and lingers after logout')
}

function sandbox(i: StatusCheckInput): StatusCheck {
  const s = i.sandbox
  if (!s) return skipped('sandbox', 'checked on Linux only')
  const issues: string[] = []
  const fixes: string[] = []
  if (s.missing.length > 0) {
    issues.push(`not on the PATH: ${list(s.missing)}, so sandboxed Claude Tasks cannot run`)
    fixes.push(`sudo apt install ${s.missing.map((t) => SANDBOX_PACKAGE[t]).join(' ')}`)
  }
  if (s.usernsRestricted) {
    issues.push("Ubuntu's AppArmor profile for bubblewrap keeps a sandboxed Claude Task from running commands")
    fixes.push('an AppArmor profile that grants userns to the binaries the sandbox runs; see the Ubuntu note in the README of @anthropic-ai/sandbox-runtime')
  }
  if (issues.length === 0) return ok('sandbox', 'bwrap, socat and rg are there, and user namespaces are not restricted')
  return warn('sandbox', issues.join('; '), fixes.join('; '))
}

function version(i: StatusCheckInput): StatusCheck {
  if (i.hostVersion === null) return skipped('version', 'no running Host told its version')
  if (i.hostVersion === i.install.version) return ok('version', `the running Host is this install's version (${i.hostVersion})`)
  return warn(
    'version',
    `the running Host is ${i.hostVersion} and this install is ${i.install.version}: it was replaced under a running Host`,
    'systemctl --user stop astera-runtime and astera host stop, then start it again'
  )
}

function desk(i: StatusCheckInput): StatusCheck {
  if (i.install.kind === 'host-package') return skipped('desk', 'the Linux Desk is not available in the Host package')
  return skipped('desk', 'the Desk is not checked here')
}

export function statusChecks(i: StatusCheckInput): StatusCheck[] {
  return [terminal(i), settings(i), accounts(i), agents(i), service(i), sandbox(i), version(i), desk(i)]
}
