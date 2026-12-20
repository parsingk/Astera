// `astera settings get` and `astera settings set`, answered in the CLI process (headless runtime design §2): the few
// settings a Runtime no app runs needs, read and changed on its own shell. The app owns app-settings.json, so a change is
// refused while it is attached (its Settings is the place then) and in an agent session; the Host is only asked whether
// the app is attached and, after a change, to read Job Continuity again. Never through `--runtime`, never on MCP.
import type { CliError } from '../core/orchestration/cliOutput'
import { readAppSettingsObject } from '../core/settings/settingsObject'
import { readSettingsSummary, updateAppSettings, type AppSettingsPatch } from '../core/settings/headlessSettings'
import { RepairNeeded } from '../core/settings/repairNeeded'
import type { HostCommandResult } from './host'

/** What this profile's Host says, asked without starting one: no Host, one that answered, or why it could not be asked. */
export type HostPresence = { up: false } | { up: true; appAttached: boolean } | { error: CliError }

export interface SettingsDeps {
  settingsFile: string
  /** Run inside an agent session or agent shell (security audit SEC-10). */
  agentSession: boolean
  hostStatus(): Promise<HostPresence>
  /** Asks the running Host to read Job Continuity again (`journal-reload`). */
  journalReload(): Promise<void>
}

/** Shown when `skip` is set (design §2): the one thing a person at this shell can do that Astera never does for them. */
export const SKIP_CONSENT_NOTE =
  "A Claude account that has never accepted Claude's own consent for skipping permissions stops at it: run claude once with that account's folder on this machine and accept it."

const failure = (code: CliError['code'], message: string, details?: Record<string, unknown>): HostCommandResult => ({
  ok: false,
  error: { code, message, ...(details ? { details } : {}) }
})

/** A profile file only the app repairs, refused as `skills` and `agents capabilities` refuse it (`repair` naming it). */
const unreadable = (err: unknown): HostCommandResult =>
  failure('CONFLICT', err instanceof Error ? err.message : String(err), { repair: err instanceof RepairNeeded ? err.file : 'app-settings.json' })

/** The writes' shared refusals, before anything is read or written: an agent, the app attached, a Host that cannot be
 *  asked. Answers the Host's presence when the write may go ahead. Shared with `accounts add` and `accounts remove`. */
export async function profileWriteRefusal(
  d: Pick<SettingsDeps, 'agentSession' | 'hostStatus'>,
  spelled: string,
  appPlace: string
): Promise<{ refused: HostCommandResult } | { host: HostPresence & { error?: never } }> {
  if (d.agentSession)
    return {
      refused: failure('PERMISSION_DENIED', `astera ${spelled} is for a person at their own shell, not an agent session (an Astera agent session or agent shell)`)
    }
  const host = await d.hostStatus()
  if ('error' in host) return { refused: { ok: false, error: host.error } }
  if (host.up && host.appAttached)
    return { refused: failure('CONFLICT', `the Astera app is running on this profile and owns this file: change it in the app's ${appPlace}`) }
  return { host }
}

const PERMISSION_WORDS: Record<string, 'manual' | 'yolo'> = { ask: 'manual', skip: 'yolo' }
const CONTINUITY_WORDS: Record<string, boolean> = { on: true, off: false }

export async function runSettingsCommand(cmd: string, args: Record<string, unknown>, d: SettingsDeps): Promise<HostCommandResult> {
  if (cmd === 'settings-get') {
    try {
      await readAppSettingsObject(d.settingsFile)
    } catch (err) {
      return unreadable(err)
    }
    return { ok: true, body: { ...(await readSettingsSummary(d.settingsFile)) } }
  }
  if (cmd !== 'settings-set') return failure('INVALID_ARGUMENTS', `unknown command ${cmd}`)

  const patch: AppSettingsPatch = {}
  if (args.permissionMode !== undefined) {
    const mode = typeof args.permissionMode === 'string' ? PERMISSION_WORDS[args.permissionMode] : undefined
    if (mode === undefined) return failure('INVALID_ARGUMENTS', '--permission-mode takes ask or skip')
    patch.agentPermissionMode = mode
  }
  if (args.jobContinuity !== undefined) {
    const on = typeof args.jobContinuity === 'string' ? CONTINUITY_WORDS[args.jobContinuity] : undefined
    if (on === undefined) return failure('INVALID_ARGUMENTS', '--job-continuity takes on or off')
    patch.jobContinuityEnabled = on
  }
  if (Object.keys(patch).length === 0) return failure('INVALID_ARGUMENTS', 'settings set needs --permission-mode or --job-continuity')

  const gate = await profileWriteRefusal(d, 'settings set', 'Settings')
  if ('refused' in gate) return gate.refused
  let created: boolean
  try {
    created = (await updateAppSettings(d.settingsFile, patch)).created
  } catch (err) {
    return unreadable(err)
  }
  // A running Host reads Job Continuity at its start and on this call; the permission mode it reads on each spawn.
  if (gate.host.up) await d.journalReload()
  return {
    ok: true,
    body: {
      ...(await readSettingsSummary(d.settingsFile)),
      ...(created ? { created: true } : {}),
      ...(patch.agentPermissionMode === 'yolo' ? { note: SKIP_CONSENT_NOTE } : {})
    }
  }
}
