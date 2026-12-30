// `sessions create` (CLI spec §14): the Host starts an agent session for a person or a script, with
// Astera open or closed.
//
// **No new spawn path.** A terminal session goes through the Host spawner's `createSession`, which is
// the spawn its workers and coordinators take (`spawnSession`: the account, the folder trusted, the
// statusLine and hooks, the D4 environment, and the bypass read from app-settings.json at each spawn).
// A chat session goes through the Host's chat manager (`HostChats.spawn`), which is the spawn its rolls
// take: `hostStarting` is set until the handshake settles, so no app adopts it half started, and
// `rolledBy: 'host'` says the Host rolls its chain.
//
// **What a running app sees.** A terminal session's pty is announced by the spawner itself
// (`pty-opened`), and the app takes it back as a tab. A chat session's proc is announced here once its
// start has settled (`proc-opened`), to the apps that yield chat takeover, which take it back the way
// they take a rolled chat proc. An older app ignores the message and adopts the session at its next
// sweep.
//
// Imports only core modules and the Host's own: this bundles into the Host.
import type { HostSession, SessionCreate } from '../core/orchestration/command'
import { refusedBeforeActing } from '../core/host/orchProtocol'
import { HOST_YIELD_CHAT_TAKEOVER, type HostMessage } from '../core/host/protocol'
import type { Account, SessionInfo } from '../core/types'
import type { HostChats } from './hostChats'
import type { AccountModels } from './accountModels'
import type { HostRolling } from './rolling'
import type { HostSpawner } from './spawner'
import { checkCwd, type ProbeResult } from '../core/sessions/pathProbe'
import { LAUNCH_FORBIDDEN } from '../core/sessions/commands'
import { ensureOnWindowsPath } from '../core/sessions/windowsPath'
import { ensureInstallDirOnPath } from '../core/sessions/installDirPath'
import { providerOf } from '../core/providers/meta'
import { sourcesOf } from './sessions'
import { profileSpawn } from '../core/agentProfiles/permission'

export function createHostSessionStarter(d: {
  /** Null for a Host started without the agent CLI paths: it starts no session. */
  spawner: Pick<HostSpawner, 'createSession'> | null
  /** Null when the Host has no chat manager (no spawner, so no rolling wiring). */
  chats: Pick<HostChats, 'spawn' | 'started' | 'procOf'> & Partial<Pick<HostChats, 'prepare'>> | null
  rolling: Pick<HostRolling, 'adoptSpawned'> | null
  /** The profile's accounts, read now. Rejects on a damaged file (RepairNeeded). */
  readAccounts(): Promise<Account[]>
  /** Resolves the account's shared extensions, with the session's agent profile, before a chat spawn (Agent Control
   *  Plane release 1); a terminal session's own prepare does it. Never rejects. */
  refreshCapabilities?(account: Account, agentProfileId?: string): Promise<void>
  /** Whether Astera's setting runs agents without permission checks, read now. Rejects on a damaged
   *  settings file, which may have said manual, so it is never read as the bypass. */
  bypass(): Promise<boolean>
  /** Where the agent profiles are, for a chat session started from one (Agent Profiles design §5); absent, a chat
   *  session's profile is not applied. A terminal session's is resolved by the spawner. */
  profileDir?: string
  /** Stamps a profile's use once a chat session started from it has started. Never fails or delays the start. */
  touchAgentProfile?(id: string): void
  /** The session folder, probed off the Host's one thread and within the probe limit
   *  (core/sessions/pathProbe.ts); `timeout` refuses it as not reachable. */
  probeCwd(p: string): Promise<ProbeResult>
  /** Refuses a chat whose agent is not on this computer, as the spawner refuses a terminal session's. Absent, none is. */
  requireCli?(name: 'claude' | 'codex'): void
  /** Holds a chat's model to the account's own list (accountModels.ts). Absent, one that names a model is refused. */
  pickModel?: AccountModels['pick']
  /** Tells the apps that take chat sessions back about a new chat proc. Never throws. */
  announceProc(procId: string): void
  /** The Host's session rows, `sessions list`'s. */
  list(): Promise<HostSession[]>
  /** The pty a terminal session runs in (registry `sessionPty`), for a row not listed yet. */
  ptyOf?(sessionId: string): string | null
  log(m: string): void
}): (o: SessionCreate) => Promise<HostSession> {
  // A row not listed yet still names its pty or process, provider and sources, so a controller that just made the
  // session can subscribe to it and read its facts (Phase 9a review M10).
  const rowOf = async (info: SessionInfo, kind: HostSession['kind']): Promise<HostSession> => {
    const listed = (await d.list()).find((r) => r.id === info.id && r.alive)
    if (listed) return listed
    const account = info.accountId ? ((await d.readAccounts().catch(() => [])).find((a) => a.id === info.accountId) ?? null) : null
    const provider = account ? providerOf(account) : undefined
    const ptyId = kind === 'terminal' ? (d.ptyOf?.(info.id) ?? null) : null
    const procId = kind === 'chat' ? (d.chats?.procOf(info.id) ?? null) : null
    return {
      id: info.id,
      kind,
      title: info.title ?? null,
      accountId: info.accountId ?? null,
      cwd: info.cwd ?? null,
      alive: true,
      state: 'unknown',
      ...(ptyId ? { ptyId } : {}),
      ...(procId ? { procId } : {}),
      ...(provider ? { provider } : {}),
      ...(info.agentProfileId !== undefined ? { agentProfileId: info.agentProfileId } : {}),
      ...(info.sandboxed ? { sandboxed: true as const, ...(info.sandboxKind ? { sandboxKind: info.sandboxKind } : {}) } : {}),
      sources: sourcesOf(kind, provider)
    }
  }

  const terminal = async (o: SessionCreate): Promise<HostSession> => {
    if (!d.spawner)
      throw refusedBeforeActing(new Error('this Host starts no sessions: it was started without the agent CLI paths'))
    // The command layer refuses these first; this is the layer that spawns, so it refuses them too
    // (commands.ts LAUNCH_FORBIDDEN — a command-line prompt, cmd.exe on win32)
    if (o.prompt !== undefined && LAUNCH_FORBIDDEN.test(o.prompt))
      throw refusedBeforeActing(new Error('the prompt must not contain " & | < > ^ % or a line break'))
    const info = await d.spawner.createSession({
      accountId: o.accountId,
      cwd: o.cwd,
      ...(o.title !== undefined ? { title: o.title } : {}),
      ...(o.prompt !== undefined ? { initialPrompt: o.prompt } : {}),
      rollAccountIds: o.rollAccountIds,
      ...(o.startedBy ? { startedBy: o.startedBy } : {}),
      ...(o.agentProfileId !== undefined ? { agentProfileId: o.agentProfileId } : {}),
      // A sandboxed caller's session: in the sandbox whatever its profile says, or refused (final fix pass, C3)
      ...(o.sandbox ? { sandbox: true as const } : {})
    })
    d.log(`sessions create: terminal session ${info.id} on ${o.accountId} in ${o.cwd}`)
    return rowOf(info, 'terminal')
  }

  const chat = async (o: SessionCreate): Promise<HostSession> => {
    const chats = d.chats
    if (!chats) throw refusedBeforeActing(new Error('this Host starts no chat sessions: it was started without the agent CLI paths'))
    // Everything that can refuse comes before the spawn, so a refusal starts nothing.
    let account: Account
    let bypass: boolean
    let profile: Awaited<ReturnType<typeof profileSpawn>> = null
    let sandbox = false
    let picked: { model: string; effort: string | null } | null = null
    try {
      const accounts = await d.readAccounts()
      const found = accounts.find((a) => a.id === o.accountId)
      if (!found) throw new Error(`unknown account: ${o.accountId}`)
      account = found
      await checkCwd(o.cwd, d.probeCwd, `CWD_MISSING: ${o.cwd} does not exist`)
      // win32: a CLI installed since this Host started, found on the Path Windows keeps (windowsPath.ts)
      await ensureOnWindowsPath([providerOf(account)])
      await ensureInstallDirOnPath([providerOf(account)]) // macOS and Linux: Claude Code installed since this process started (installDirPath.ts)
      d.requireCli?.(providerOf(account))
      // A Claude chat's model is on its command line, so nothing but a row of the list gets there
      if (o.model !== undefined) {
        if (!d.pickModel) throw new Error('this Host reads no model lists')
        picked = await d.pickModel(account, o.model, o.effort ?? null)
      }
      // The profile it names, as the spawner resolves a terminal session's: its id and its permission's bypass
      if (d.profileDir !== undefined)
        profile = await profileSpawn({ profileDir: d.profileDir, agentProfileId: o.agentProfileId, appWideYolo: d.bypass, log: d.log })
      bypass = profile?.bypassPermissions ?? (await d.bypass())
      // A sandboxed caller's chat starts in the sandbox whatever its profile says, and must have it (final fix pass, C3):
      // its prepare refuses it before anything starts where it cannot (claude shell sandbox design D5)
      sandbox = profile?.sandbox === true || o.sandbox === true
      // The profile's sandbox (sandbox design §6): the folder's git layout read for the spawn, and on Windows the account's
      // Codex home asked whether it is set up (for Claude, its version asked, its settings written and its shell's route
      // decided); a refusal (`SANDBOX_UNAVAILABLE: …`) starts nothing
      if (sandbox) await chats.prepare?.({ account, cwd: o.cwd, sandbox: true, ...(o.sandbox === true ? { sandboxRequired: true } : {}) })
    } catch (err) {
      throw err instanceof Error ? refusedBeforeActing(err) : err
    }
    await d.refreshCapabilities?.(account, profile?.agentProfileId)
    const info = chats.spawn({
      account,
      cwd: o.cwd,
      bypassPermissions: bypass,
      ...(o.title !== undefined ? { title: o.title } : {}),
      ...(o.prompt !== undefined ? { initialPrompt: o.prompt } : {}),
      ...(picked ?? {}),
      ...(o.rollAccountIds.length > 0 ? { rollAccountIds: o.rollAccountIds } : {}),
      unattendedPermission: o.unattended ?? 'hold',
      // Who started it, as the command decided (SessionCreate.startedBy): an agent's tab closes when it ends
      ...(o.startedBy ? { startedBy: o.startedBy } : {}),
      ...(profile ? { agentProfileId: profile.agentProfileId } : {}),
      ...(sandbox ? { sandbox: true } : {}),
      ...(o.sandbox === true ? { sandboxRequired: true } : {})
    })
    // The handshake and the first prompt settle before anyone else may take the session.
    if (!(await chats.started(info.id)))
      throw new Error(`chat session ${info.id} did not finish starting, so it was ended`)
    if (profile) {
      try {
        d.touchAgentProfile?.(profile.agentProfileId)
      } catch (err) {
        d.log(`agent profile ${profile.agentProfileId}: its use could not be stamped: ${String(err)}`)
      }
    }
    if (o.rollAccountIds.length > 0) d.rolling?.adoptSpawned(info, account)
    const procId = chats.procOf(info.id)
    if (procId !== null) d.announceProc(procId)
    d.log(`sessions create: chat session ${info.id} on ${o.accountId} in ${o.cwd}`)
    return rowOf(info, 'chat')
  }

  return (o) => (o.kind === 'chat' ? chat(o) : terminal(o))
}

/** `proc-opened` for a chat proc the Host started, **to the apps that yield chat takeover only**: they
 *  take it back the way they take a rolled chat proc, and an app that does not know chat takeover must
 *  not adopt a proc the Host writes to. A broadcast that throws is logged; the session is running. */
export function announceChatProc(
  server: { broadcast(m: HostMessage, to?: (yields: ReadonlySet<string>) => boolean): void },
  procId: string,
  log: (m: string) => void
): void {
  try {
    server.broadcast({ t: 'proc-opened', procId }, (yields) => yields.has(HOST_YIELD_CHAT_TAKEOVER))
  } catch (err) {
    log(`proc-opened broadcast failed proc=${procId}: ${String(err)}`)
  }
}
