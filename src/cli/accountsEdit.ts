// `astera accounts add` and `astera accounts remove`, answered in the CLI process (headless runtime design §3): a Runtime
// no app runs registers the agent account folders its workers run with. The app owns accounts.json (accountsFile.ts),
// so these are refused while it is attached and in an agent session, as `settings set` is. Signing in stays the
// person's, in the CLI's own login: the answer says which command does it for that folder. Never through `--runtime`,
// never on MCP, never offered to a controller.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AccountRegistry } from '../core/accounts/registry'
import { readAccountEntries } from '../core/accounts/accountsFile'
import { comparablePath } from '../core/files/tree'
import type { CliError } from '../core/orchestration/cliOutput'
import { providerOf } from '../core/providers/meta'
import { RepairNeeded } from '../core/settings/repairNeeded'
import type { HostCommandResult } from './host'
import { profileWriteRefusal, type SettingsDeps } from './settings'

export interface AccountsEditDeps {
  accountsFile: string
  registry(): AccountRegistry
  home: string
  cwd: string
  agentSession: boolean
  hostStatus: SettingsDeps['hostStatus']
}

const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})

/** Each provider's folder when `--config-dir` is not given: the one its CLI uses by itself. */
const AMBIENT = { claude: '.claude', codex: '.codex' } as const
type EditProvider = keyof typeof AMBIENT
const isEditProvider = (v: unknown): v is EditProvider => v === 'claude' || v === 'codex'

/** `~` and `~/x` from the person's home, anything else relative to where they typed it: stored absolute. */
function absoluteDir(raw: string, home: string, cwd: string): string {
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(home, raw.slice(2))
  return path.resolve(cwd, raw)
}

const shellWord = (s: string): string => (/\s/.test(s) ? `"${s}"` : s)

/** The command that signs this folder in, in the CLI's own login. */
function signInFor(provider: EditProvider, dir: string, home: string): string {
  const ambient = comparablePath(dir) === comparablePath(path.join(home, AMBIENT[provider]))
  if (provider === 'claude') return ambient ? 'claude' : `CLAUDE_CONFIG_DIR=${shellWord(dir)} claude`
  return ambient ? 'codex login' : `CODEX_HOME=${shellWord(dir)} codex login`
}

export async function runAccountsEdit(cmd: string, args: Record<string, unknown>, d: AccountsEditDeps): Promise<HostCommandResult> {
  if (cmd === 'accounts-add') {
    if (!isEditProvider(args.provider)) return failure('INVALID_ARGUMENTS', '--provider takes claude or codex')
    const label = typeof args.label === 'string' ? args.label.trim() : ''
    if (label === '') return failure('INVALID_ARGUMENTS', 'accounts add needs --label <name>')
    if (args.configDir !== undefined && (typeof args.configDir !== 'string' || args.configDir.trim() === ''))
      return failure('INVALID_ARGUMENTS', '--config-dir takes a folder')
    const provider = args.provider
    const dir = absoluteDir(typeof args.configDir === 'string' ? args.configDir.trim() : `~/${AMBIENT[provider]}`, d.home, d.cwd)
    const gate = await profileWriteRefusal(d, 'accounts add', 'Settings › Accounts')
    if ('refused' in gate) return gate.refused
    const entries = await readEntries(d.accountsFile)
    if ('refused' in entries) return entries.refused
    const taken = entries.list.find((a) => comparablePath(a.configDir) === comparablePath(dir))
    if (taken) return failure('CONFLICT', `that folder is already the account ${taken.label} (${taken.id})`, { id: taken.id })
    try {
      // A folder made here holds a sign-in, so it is owner-only (Host package design §4, the accounts check). A
      // recursive mkdir leaves a folder that is already there as it is, mode included.
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EEXIST' || code === 'ENOTDIR') return failure('INVALID_ARGUMENTS', `--config-dir names a file, not a folder: ${dir}`)
      return failure('FAILED', `the folder for --config-dir could not be made (${code ?? 'error'}): ${dir}`)
    }
    const registry = d.registry()
    await registry.load()
    const account = await registry.import({ label, configDir: dir, provider })
    return {
      ok: true,
      body: { id: account.id, provider: providerOf(account), label: account.label, configDir: account.configDir, signIn: signInFor(provider, dir, d.home) }
    }
  }
  if (cmd === 'accounts-remove') {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id === '') return failure('INVALID_ARGUMENTS', 'accounts remove needs --id <accountId>')
    const gate = await profileWriteRefusal(d, 'accounts remove', 'Settings › Accounts')
    if ('refused' in gate) return gate.refused
    const entries = await readEntries(d.accountsFile)
    if ('refused' in entries) return entries.refused
    if (!entries.list.some((a) => a.id === id)) return failure('NOT_FOUND', `no account ${id} (see \`astera accounts list\`)`)
    const registry = d.registry()
    await registry.load()
    await registry.remove(id)
    return { ok: true, body: { id, removed: true } }
  }
  return failure('INVALID_ARGUMENTS', `unknown command ${cmd}`)
}

/** The list as the app's rule reads it, without the registry's recovery: a damaged file is the app's to repair, and the
 *  registry would set it aside and start an empty list that the next write saves over every account. */
async function readEntries(file: string): Promise<{ list: Awaited<ReturnType<typeof readAccountEntries>> } | { refused: HostCommandResult }> {
  try {
    return { list: await readAccountEntries(file) }
  } catch (err) {
    return {
      refused: failure('CONFLICT', err instanceof Error ? err.message : String(err), { repair: err instanceof RepairNeeded ? err.file : 'accounts.json' })
    }
  }
}
