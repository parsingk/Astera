// The agent chat sessions' (`acp_`) state, to the app (release step 5). The manager (acpSessions.ts) tells each change of a
// session's status; this hands it to every app that reads it, as `acp-session-state`, and tells such an app, right after
// its hello, where every live session stands now (the manager's signals at a Host start are quiet, so a snapshot is the only
// way an app that attaches later learns it). The app's scheduler turns it into busy, idle and exit, and follows a checkpoint
// restart (`restartOf`) to the new id.
//
// Only to the apps whose hello yields `acp-sessions`: an older app has no reader for the message.
import { HOST_YIELD_ACP_SESSIONS, type HostMessage } from '../core/host/protocol'
import type { AcpSessionRecord } from '../core/acpSessions/registry'
import type { AcpSessionManager } from './acpSessions'

export interface AcpSessionPush {
  /** An app has just proved it is the app, or said hello again (server.ts `onAppGreeted`): when it yields `acp-sessions`, it
   *  is sent where each live session stands. */
  greeted(send: (m: HostMessage) => void, yields: ReadonlySet<string>): void
  dispose(): void
}

const readsAcp = (y: ReadonlySet<string>): boolean => y.has(HOST_YIELD_ACP_SESSIONS)

type Stand = { status: 'idle' | 'working' | 'waiting'; prompt: 'permission' | null }

export function attachAcpSessionPush(d: {
  acp: Pick<AcpSessionManager, 'subscribe' | 'live'> & { stateOf(id: string): Stand | null; recordOf(id: string): AcpSessionRecord | null }
  /** server.ts `broadcast`: `to` filters by each app's hello. */
  broadcast(m: HostMessage, to: (yields: ReadonlySet<string>, features: ReadonlySet<string>) => boolean): void
  log?(m: string): void
}): AcpSessionPush {
  /** Null for a session whose record is gone: there is nothing to say of it. */
  const message = (id: string, status: Extract<HostMessage, { t: 'acp-session-state' }>['status'], prompt: 'permission' | null): HostMessage | null => {
    const r = d.acp.recordOf(id)
    if (r === null) return null
    return {
      t: 'acp-session-state',
      id,
      status,
      prompt,
      title: r.title || r.agent.name,
      // The name a person gave it (release step 7), null for none: `title` stays the record's own, which an older app reads
      customTitle: typeof r.customTitle === 'string' && r.customTitle !== '' ? r.customTitle : null,
      name: r.agent.name,
      cwd: r.cwd,
      // The record's own choice: only an explicit true is a Slack thread.
      slack: r.slack === true,
      ...(r.restartOf !== undefined ? { restartOf: r.restartOf } : {})
    }
  }
  const off = d.acp.subscribe((id, s) => {
    // Inside the manager's own signal: a push that cannot go out must not cost the session its state.
    try {
      const m = s.type === 'ended' ? message(id, 'ended', null) : message(id, s.status, s.prompt ?? null)
      if (m !== null) d.broadcast(m, readsAcp)
    } catch (err) {
      d.log?.(`acp-session-state broadcast failed session=${id}: ${String(err)}`)
    }
  })
  return {
    greeted: (send, yields) => {
      if (!readsAcp(yields)) return
      for (const { id } of d.acp.live()) {
        const stand = d.acp.stateOf(id)
        const m = stand === null ? null : message(id, stand.status, stand.prompt)
        if (m !== null) send(m)
      }
    },
    dispose: off
  }
}
