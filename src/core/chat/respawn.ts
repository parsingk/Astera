// What a roll's respawn of a chat session hands ChatSessionManager.spawn (chat takeover Task 2). The
// app's roll callbacks and the Host's both build the manager's options from the coordinators' respawn
// request by this one mapping, so the two never disagree about what a rolled chat session carries: the
// thread to resume, the carry-on, the chain, the person's model pick, the toolchain bypass the chain was
// granted, and the old session's unattended policy (the policy is the session's, and the session is the
// chain, so it rides the roll).
//
// Imports only core, so the Host bundle can carry it.
import type { Account } from '../types'
import type { RollSpawnExtra } from '../rolling/snapshot'
import type { BypassSignal } from '../sessions/retryBypass'
import type { UnattendedPermission } from './types'
import type { ChatSpawnOpts } from './manager'

/** A coordinator's respawn request for a chat session, in the coordinators' own words
 *  (`resumeSessionId`, not the manager's `resumeThreadId`). */
export interface ChatRollSpawn {
  account: Account
  cwd: string
  resumeSessionId?: string
  initialPrompt?: string
  rollAccountIds?: string[]
  rollPrompt?: string
  slackNotify?: boolean
  bypassPermissions?: boolean
  title?: string
  model?: string | null
  effort?: string | null
  startWithBypass?: boolean
  restoreExtra?: RollSpawnExtra
  /** Who started the chain (SessionInfo.startedBy), kept by the roll. */
  startedBy?: 'agent'
  /** The agent profile the session is started from (SessionInfo.agentProfileId). */
  agentProfileId?: string
  /** The chain runs in Codex's sandbox (SessionInfo.sandboxed), kept by the roll; its folder was read for it by the
   *  roll's preparation, before the kill. */
  sandbox?: boolean
  /** The chain must be sandboxed (SessionInfo.sandboxRequired), kept by the roll: a Claude chat on Windows whose shell
   *  has lost its route into Codex's sandbox is refused rather than respawned with less (claude shell sandbox design D5). */
  sandboxRequired?: boolean
  /** The session's own policy, when the request names one: a fresh session (`sessions create --kind
   *  chat --unattended`) has no old session to ask. Absent, the policy is asked of the old session. */
  unattendedPermission?: UnattendedPermission
}

/** The manager's spawn options for a roll respawn. The policy is asked of the session the roll came
 *  from (`restoreExtra.rolledFrom`), and of `undefined` when the request names none, which answers
 *  'hold'. `hostStarting` is set only by the Host, for a proc it spawns (plan ruling P5). Every optional
 *  key is present only when the request gave it, so the manager's own defaults hold otherwise. */
export function chatSpawnOptsOf(
  o: ChatRollSpawn,
  d: { unattendedOf(sessionId: string | undefined): UnattendedPermission; bypassSignal: BypassSignal; hostStarting?: boolean }
): ChatSpawnOpts {
  return {
    account: o.account,
    cwd: o.cwd,
    ...(o.resumeSessionId !== undefined ? { resumeThreadId: o.resumeSessionId } : {}),
    ...(o.initialPrompt !== undefined ? { initialPrompt: o.initialPrompt } : {}),
    ...(o.rollAccountIds !== undefined ? { rollAccountIds: o.rollAccountIds } : {}),
    ...(o.rollPrompt !== undefined ? { rollPrompt: o.rollPrompt } : {}),
    ...(o.slackNotify !== undefined ? { slackNotify: o.slackNotify } : {}),
    ...(o.bypassPermissions !== undefined ? { bypassPermissions: o.bypassPermissions } : {}),
    ...(o.title !== undefined ? { title: o.title } : {}),
    ...(o.model !== undefined ? { model: o.model } : {}),
    ...(o.effort !== undefined ? { effort: o.effort } : {}),
    ...(o.startWithBypass !== undefined ? { startWithBypass: o.startWithBypass } : {}),
    ...(o.restoreExtra !== undefined ? { restoreExtra: o.restoreExtra } : {}),
    ...(o.startedBy ? { startedBy: o.startedBy } : {}),
    ...(o.agentProfileId ? { agentProfileId: o.agentProfileId } : {}),
    ...(o.sandbox ? { sandbox: true } : {}),
    ...(o.sandboxRequired ? { sandboxRequired: true } : {}),
    bypassSignal: d.bypassSignal,
    unattendedPermission: o.unattendedPermission ?? d.unattendedOf(o.restoreExtra?.rolledFrom),
    ...(d.hostStarting ? { hostStarting: true } : {})
  }
}
