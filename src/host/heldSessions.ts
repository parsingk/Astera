import type { AcpSessionManager } from './acpSessions'

/** The live sessions that hold this Host: what keeps it from leaving idle, what `host stop` refuses over, and what
 *  `status` reports as `sessionsRunning`. A session with its own pty (never a server shell or a server run, which end
 *  with the Host: registry.holdingCount), a Claude or Codex chat's process, and an external agent's chat, whose process
 *  this Host also runs: left out, the Host left a minute after its last client and ended an open chat with it. */
export function heldSessions(d: {
  registry: { holdingCount(): number }
  procs: { liveCount(): number }
  acp: { live(): readonly Pick<ReturnType<AcpSessionManager['live']>[number], 'id'>[] } | null
}): number {
  return d.registry.holdingCount() + d.procs.liveCount() + (d.acp?.live().length ?? 0)
}
