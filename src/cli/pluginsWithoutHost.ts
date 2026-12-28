// The plugin commands the CLI edits in the profile when no Host answers (Phase 4 Safe Mode, PE-D part 3, spec §5.3
// "Safe Mode/CLI는 Marketplace UI가 열리지 않아도 서드파티 플러그인 비활성화 및 문제 버전 제거가 가능해야 한다"): Safe Mode,
// turning plugins off, and removing one, for when the Host is what does not start. Each is edited under the plugins
// folder's lock, which a starting Host's plugin manager also takes, and only when the command was never sent: a Host that
// took it and fell before answering may have done it already, and doing it again here could delete what its removal kept
// (final review I2).
import path from 'node:path'
import { FileLockBusy } from '../core/fileLock'
import { spelledCommand } from '../core/orchestration/cliUsage'
import type { CliErrorCode } from '../core/orchestration/cliOutput'
import { OfflineRefused, disableOffline, removeOffline, withPluginsEditLock } from '../host/plugins/offline'
import { setSafeModeOffline } from './pluginCatalog'
import type { HostAnswer } from './follow'

const COMMANDS = new Set(['plugins-safe-mode', 'plugins-disable', 'plugins-remove'])

/** The answer to a plugin command edited with no Host, an error to end with (outside the lock, so it is released), or
 *  null for any other command and for one already sent. */
export async function pluginEditWithoutHost(a: {
  cmd: string
  args: Record<string, unknown>
  profileDir: string
  /** An agent session's or an agent's shell (callerSandboxed.ts agentShellOf): these are a person's commands, never an agent's. */
  agentShell: boolean
  /** The command reached a Host whose answer was lost (run.ts `lostAnswerDetails`). */
  sent: boolean
  /** Whether a Host is at the profile's address now; only nobody there lets the edit go on (final review m4). */
  hostThere: () => Promise<boolean>
  /** For tests: how long to wait for the lock (30 s). */
  lockWaitMs?: number
}): Promise<{ answer: HostAnswer } | { error: { code: CliErrorCode; message: string } } | null> {
  if (!COMMANDS.has(a.cmd) || a.sent) return null
  if (a.agentShell)
    return { error: { code: 'PERMISSION_DENIED', message: `${spelledCommand(a.cmd)} is for a person at their own shell or in the Astera app, not an agent session (an Astera agent session or agent shell)` } }
  try {
    return await withPluginsEditLock(
      path.join(a.profileDir, 'plugins'),
      async () => {
        if (await a.hostThere()) return { error: { code: 'CONFLICT' as const, message: 'a Host started meanwhile; run the command again and the Host will answer it' } }
        return { answer: await edit(a.cmd, a.args, a.profileDir) }
      },
      a.lockWaitMs !== undefined ? { waitMs: a.lockWaitMs } : {}
    )
  } catch (e) {
    if (e instanceof OfflineRefused) return { answer: { status: e.status, body: { error: e.message } } }
    if (e instanceof FileLockBusy) return { error: { code: 'CONFLICT', message: 'the plugins folder is locked (a Host may be starting); try again' } }
    throw e
  }
}

async function edit(cmd: string, args: Record<string, unknown>, profileDir: string): Promise<HostAnswer> {
  if (cmd === 'plugins-safe-mode') return { status: 200, body: await setSafeModeOffline(profileDir, args.on === true) }
  if (cmd === 'plugins-disable')
    return { status: 200, body: await disableOffline(profileDir, { ...(typeof args.id === 'string' ? { id: args.id } : {}), ...(args.all === true ? { all: true } : {}) }) }
  if (typeof args.id !== 'string' || args.id === '') return { status: 400, body: { error: 'plugins-remove needs --id' } }
  return { status: 200, body: await removeOffline(profileDir, { id: args.id, deleteData: args.deleteData === true }) }
}
